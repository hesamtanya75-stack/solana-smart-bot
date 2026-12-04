import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const workerSource = await readFile(new URL("../worker.js", import.meta.url), "utf8");
const isolatedImports = new Map([
  ["./rpc-response.mjs", new URL("../rpc-response.mjs", import.meta.url).href],
  ["./live-trade-coordinator.mjs", new URL("../live-trade-coordinator.mjs", import.meta.url).href],
  ["./auth-guard.mjs", new URL("../auth-guard.mjs", import.meta.url).href],
  ["./paper-trading-state.mjs", new URL("../paper-trading-state.mjs", import.meta.url).href]
]);
let isolatedWorkerSource = workerSource;
for (const [specifier, fileUrl] of isolatedImports) {
  isolatedWorkerSource = isolatedWorkerSource.replaceAll(JSON.stringify(specifier), JSON.stringify(fileUrl));
}
for (const specifier of isolatedImports.keys()) {
  assert.equal(
    isolatedWorkerSource.includes(JSON.stringify(specifier)),
    false,
    `Worker import ${specifier} must be rewritten for isolated Node loading`
  );
}
assert.notEqual(isolatedWorkerSource, workerSource, "Worker imports must be rewritten for isolated Node loading");
const { default: worker } = await import(
  "data:text/javascript;base64," + Buffer.from(isolatedWorkerSource).toString("base64")
);

function makeEnv({ authenticated = false, expired = false } = {}) {
  const values = new Map([
    ["auth_guard_migration_v1", "complete"],
    ["admin_profile", JSON.stringify({ email: "", phone: "" })]
  ]);
  if (authenticated) {
    values.set("session:123e4567-e89b-42d3-a456-426614174000", JSON.stringify({
      expiresAt: expired ? Date.now() - 1 : Date.now() + 60_000,
      authGeneration: 7
    }));
  }
  const calls = { coordinatorBindingReads: 0, authGuardCalls: 0, kvReads: 0, kvWrites: 0, kvDeletes: 0 };
  const env = {
    BOT_STATE: {
      async get(key, type) {
        calls.kvReads += 1;
        const value = values.get(key);
        if (type === "json") return value == null ? null : JSON.parse(value);
        return value ?? null;
      },
      async put(key, value) { calls.kvWrites += 1; values.set(key, value); },
      async delete(key) { calls.kvDeletes += 1; values.delete(key); }
    },
    AUTH_GUARD_INTERNAL_TOKEN: "test-auth-guard-internal-token-32chars",
    AUTH_GUARD: {
      idFromName(name) { assert.equal(name, "admin"); return name; },
      get(id) {
        assert.equal(id, "admin");
        return {
          async fetch(_url, init) {
            calls.authGuardCalls += 1;
            assert.equal(init.headers.Authorization,
              "Bearer test-auth-guard-internal-token-32chars");
            const body = JSON.parse(init.body);
            assert.deepEqual(body, { operation: "get-profile" });
            return Response.json({ initialized: true, sessionGeneration: 7 });
          }
        };
      }
    }
  };
  Object.defineProperty(env, "LIVE_TRADE_COORDINATOR", {
    configurable: true,
    get() {
      calls.coordinatorBindingReads += 1;
      throw new Error("Worker must not access the live coordinator binding");
    }
  });
  return { env, calls };
}

test("Worker rejects unauthenticated live API paths before routing or coordinator access", async () => {
  const { env, calls } = makeEnv();
  const response = await worker.fetch(
    new Request("https://bot.example/api/live/reserve", { method: "GET" }),
    env
  );
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "Unauthorized" });
  assert.equal(calls.coordinatorBindingReads, 0);
  assert.equal(calls.authGuardCalls, 0);
  assert.equal(calls.kvWrites, 0);
  assert.equal(calls.kvDeletes, 0);
});

test("malformed bearer tokens are rejected before KV or AuthGuard access", async () => {
  const { env, calls } = makeEnv({ authenticated: true });
  const response = await worker.fetch(
    new Request("https://bot.example/api/live/reserve", {
      method: "GET",
      headers: { Authorization: "Bearer not-a-uuid" }
    }),
    env
  );
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "Unauthorized" });
  assert.equal(calls.kvReads, 0);
  assert.equal(calls.authGuardCalls, 0);
  assert.equal(calls.coordinatorBindingReads, 0);
  assert.equal(calls.kvWrites, 0);
  assert.equal(calls.kvDeletes, 0);
});

test("expired browser sessions are rejected before AuthGuard or coordinator access", async () => {
  const { env, calls } = makeEnv({ authenticated: true, expired: true });
  const response = await worker.fetch(
    new Request("https://bot.example/api/live/reserve", {
      method: "GET",
      headers: { Authorization: "Bearer 123e4567-e89b-42d3-a456-426614174000" }
    }),
    env
  );
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "Unauthorized" });
  assert.equal(calls.kvReads, 1);
  assert.equal(calls.authGuardCalls, 0);
  assert.equal(calls.coordinatorBindingReads, 0);
  assert.equal(calls.kvWrites, 0);
  assert.equal(calls.kvDeletes, 0);
});

test("valid browser session cannot expose an unknown live route or access coordinator binding", async () => {
  const { env, calls } = makeEnv({ authenticated: true });
  const response = await worker.fetch(
    new Request("https://bot.example/api/live/reserve", {
      method: "GET",
      headers: { Authorization: "Bearer 123e4567-e89b-42d3-a456-426614174000" }
    }),
    env
  );
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "Not found" });
  assert.equal(calls.authGuardCalls, 1);
  assert.equal(calls.coordinatorBindingReads, 0);
  assert.equal(calls.kvWrites, 0);
  assert.equal(calls.kvDeletes, 0);
});

test("cross-origin live mutations are rejected before session or coordinator access", async () => {
  const { env, calls } = makeEnv({ authenticated: true });
  const response = await worker.fetch(
    new Request("https://bot.example/api/live/reserve", {
      method: "POST",
      headers: {
        Origin: "https://attacker.example",
        "Sec-Fetch-Site": "cross-site",
        Authorization: "Bearer 123e4567-e89b-42d3-a456-426614174000",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ amountLamports: 1 })
    }),
    env
  );
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "Cross-origin API request rejected" });
  assert.equal(calls.authGuardCalls, 0);
  assert.equal(calls.coordinatorBindingReads, 0);
  assert.equal(calls.kvWrites, 0);
  assert.equal(calls.kvDeletes, 0);
});


test("dashboard CI gate requires all four exact-head workflows including frontend validation", () => {
  assert.match(workerSource, /const requiredWorkflowNames = \[\s*"Node tests",\s*"Cloudflare Worker build validation",\s*"Validate frontend",\s*"Devnet signed lifecycle validation"\s*\]/);
});

test("project status describes the finalized holder census without stale slot claims", () => {
  assert.ok(workerSource.includes("census و mint و supply بە یەکسانی داوا دەکات"));
  assert.ok(workerSource.includes("متمانەی سەربەخۆی RPC هێشتا پشتڕاست نەکراوەتەوە"));
  assert.ok(workerSource.includes("Token-2022 پشتیوانی ناکرێت"));
  assert.equal(workerSource.includes("Census ـی تەواو بە تەنها snapshot ـی یەک slot پشتڕاست ناکاتەوە"), false);
  // Dashboard readiness must reflect the real production boundary, not test fixtures.
  assert.match(workerSource, /key: "liveExecution", label: "ڕێگای Live Execution", status: "not-integrated"/);
  assert.match(workerSource, /key: "semanticCpi", label: "پشتڕاستکردنەوەی Semantic CPI", status: "blocked"/);
  assert.match(workerSource, /key: "dexIdentity", label: "ناسنامەی DEX Program", status: "unapproved"/);
  assert.match(workerSource, /key: "nativeCosts", label: "Native Cost Reconciliation", status: "incomplete"/);
  assert.match(workerSource, /key: "signingSubmission", label: "Signing \/ Submission \/ Mainnet", status: "disabled"/);
});

test("same-origin authenticated live POST remains unavailable and never accesses coordinator binding", async () => {
  const { env, calls } = makeEnv({ authenticated: true });
  const response = await worker.fetch(
    new Request("https://bot.example/api/live/reserve", {
      method: "POST",
      headers: {
        Origin: "https://bot.example",
        "Sec-Fetch-Site": "same-origin",
        Authorization: "Bearer 123e4567-e89b-42d3-a456-426614174000",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ amountLamports: 1 })
    }),
    env
  );
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "Not found" });
  assert.equal(calls.authGuardCalls, 1);
  assert.equal(calls.coordinatorBindingReads, 0);
  assert.equal(calls.kvWrites, 0);
  assert.equal(calls.kvDeletes, 0);
});
