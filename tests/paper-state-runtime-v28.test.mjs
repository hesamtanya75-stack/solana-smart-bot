import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import { trustedTimeSigningPayload } from "../trusted-time-attestation.js";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, "..");
const runtimeName = "solana-smart-bot-paper-runtime-v28";
const authToken = "paper-runtime-auth-token-v28";

function collectRuntimeModules(directory = repoRoot, modules = {}) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if ([".git", ".wrangler", "node_modules", ".github"].includes(entry.name)) continue;
      collectRuntimeModules(path.join(directory, entry.name), modules);
      continue;
    }
    if (!entry.isFile() || !/\.(?:js|mjs)$/.test(entry.name)) continue;
    const absolutePath = path.join(directory, entry.name);
    const moduleName = path.relative(repoRoot, absolutePath).split(path.sep).join("/");
    modules[moduleName] = {
      type: "esm",
      contents: fs.readFileSync(absolutePath, "utf8")
    };
  }
  return modules;
}

function createRuntime(name = runtimeName, resourcePersistencePath, trustedTimePublicKey) {
  const modules = Object.fromEntries(
    Object.entries(collectRuntimeModules()).map(([key, value]) => [
      key,
      { type: "esm", contents: value.contents }
    ])
  );
  const config = {
    name,
    compatibilityDate: "2026-12-01",
    manifest: {
      mainModule: "worker.js",
      modulesRoot: repoRoot,
      modules
    },
    env: {
      BOT_STATE: { type: "kv", id: "paper-runtime-bot-state" },
      // Test-only key for the isolated local SQLite Durable Object runtime.
      LIVE_ORDER_EVIDENCE_HMAC_SECRET: {
        type: "text",
        value: "v28-local-test-only-ledger-secret-never-deploy"
      },
      ...(trustedTimePublicKey ? {
        TRUSTED_TIME_PUBLIC_KEY: { type: "text", value: trustedTimePublicKey }
      } : {}),
      PAPER_STATE_COORDINATOR: {
        type: "durable-object",
        worker: name,
        exportName: "PaperStateCoordinator"
      },
      LIVE_ORDER_LEDGER: {
        type: "durable-object",
        worker: name,
        exportName: "LiveOrderLedgerObject"
      },
      AUTH_RATE_LIMITER: {
        type: "durable-object",
        worker: name,
        exportName: "MfaRateLimiter"
      }
    },
    exports: {
      PaperStateCoordinator: { type: "durable-object", storage: "sqlite" },
      LiveOrderLedgerObject: { type: "durable-object", storage: "sqlite" },
      MfaRateLimiter: { type: "durable-object", storage: "sqlite" }
    }
  };
  return new Miniflare({
    workers: [{ config }],
    ...(resourcePersistencePath ? { resourcePersistencePath } : {})
  });
}

async function seedSession(mf) {
  const kv = await mf.getKVNamespace("BOT_STATE");
  await kv.put("admin_profile", JSON.stringify({ authVersion: 7, totpEnabled: false }));
  await kv.put("session:" + authToken, JSON.stringify({
    expiresAt: Date.now() + 60_000,
    authVersion: 7
  }));
}

function validState(overrides = {}) {
  return {
    balance: 100,
    trades: [],
    autoEnabled: false,
    paused: false,
    scannedMints: [],
    deferredMints: [],
    lastRunAt: null,
    lastMessage: "V28 runtime test",
    lastScanReport: [],
    updatedAt: null,
    ...overrides
  };
}

function postJson(url, body) {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  };
}

async function coordinatorStub(mf) {
  const namespace = await mf.getDurableObjectNamespace("PAPER_STATE_COORDINATOR");
  return namespace.get(namespace.idFromName("paper-state"));
}

async function liveOrderStub(mf) {
  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  return namespace.get(namespace.idFromName("live-order-ledger-restart-test"));
}

test("Miniflare runs the production Worker and PaperStateCoordinator with real SQLite Durable Object storage", async t => {
  const mf = createRuntime();
  t.after(async () => mf.dispose());

  const unauthenticated = await mf.dispatchFetch("https://paper-runtime.test/api/state");
  assert.equal(unauthenticated.status, 401);

  await seedSession(mf);
  const response = await mf.dispatchFetch("https://paper-runtime.test/api/state", {
    headers: { Authorization: "Bearer " + authToken }
  });
  assert.equal(response.status, 200);
  const state = await response.json();
  assert.equal(state.mode, "paper");
  assert.equal(state.balance, 100);
  assert.deepEqual(state.trades, []);
});

test("Worker reads state written through the production Durable Object binding", async t => {
  const mf = createRuntime();
  t.after(async () => mf.dispose());
  await seedSession(mf);

  const stub = await coordinatorStub(mf);
  const initial = validState({ balance: 73.25, lastMessage: "written through SQLite DO" });
  const imported = await stub.fetch(
    "https://paper-state.internal/import",
    postJson("https://paper-state.internal/import", initial)
  );
  assert.equal(imported.status, 200);
  assert.equal((await imported.json()).version, 1);

  const response = await mf.dispatchFetch("https://paper-runtime.test/api/state", {
    headers: { Authorization: "Bearer " + authToken }
  });
  assert.equal(response.status, 200);
  const state = await response.json();
  assert.equal(state.balance, 73.25);
  assert.equal(state.lastMessage, "written through SQLite DO");
  assert.equal(state.mode, "paper");
});

test("SQLite Durable Object compare-and-swap serializes concurrent Paper commits", async t => {
  const mf = createRuntime();
  t.after(async () => mf.dispose());
  const stub = await coordinatorStub(mf);
  const imported = await stub.fetch(
    "https://paper-state.internal/import",
    postJson("https://paper-state.internal/import", validState())
  );
  assert.equal(imported.status, 200);

  const candidates = [
    validState({ balance: 91, lastMessage: "concurrent writer A" }),
    validState({ balance: 82, lastMessage: "concurrent writer B" })
  ];
  const responses = await Promise.all(candidates.map(state => stub.fetch(
    "https://paper-state.internal/commit",
    postJson("https://paper-state.internal/commit", { expectedVersion: 1, state })
  )));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);

  const snapshotResponse = await stub.fetch("https://paper-state.internal/snapshot");
  assert.equal(snapshotResponse.status, 200);
  const snapshot = await snapshotResponse.json();
  assert.equal(snapshot.version, 2);
  assert.ok(["concurrent writer A", "concurrent writer B"].includes(snapshot.state.lastMessage));
});

test("SQLite Paper state survives Miniflare runtime restart", async t => {
  const persistencePath = fs.mkdtempSync(path.join(os.tmpdir(), "paper-state-runtime-v28-"));
  let first;
  let restarted;
  t.after(async () => {
    if (first) await first.dispose();
    if (restarted) await restarted.dispose();
    fs.rmSync(persistencePath, { recursive: true, force: true });
  });

  try {
    first = createRuntime(runtimeName, persistencePath);
    const stub = await coordinatorStub(first);
    const initial = validState({ balance: 64.5, lastMessage: "persisted before restart" });
    const imported = await stub.fetch(
      "https://paper-state.internal/import",
      postJson("https://paper-state.internal/import", initial)
    );
    assert.equal(imported.status, 200);
    await first.dispose();
    first = undefined;

    restarted = createRuntime(runtimeName, persistencePath);
    await seedSession(restarted);
    const response = await restarted.dispatchFetch("https://paper-runtime.test/api/state", {
      headers: { Authorization: "Bearer " + authToken }
    });
    assert.equal(response.status, 200);
    const state = await response.json();
    assert.equal(state.balance, 64.5);
    assert.equal(state.lastMessage, "persisted before restart");
  } finally {
    if (first) {
      await first.dispose();
      first = undefined;
    }
  }
});


test("production Worker rejects legacy state replacement and malformed Paper Buy/Sell requests in Miniflare", async t => {
  const mf = createRuntime();
  t.after(async () => mf.dispose());
  await seedSession(mf);
  const headers = { Authorization: "Bearer " + authToken };

  const replacement = await mf.dispatchFetch("https://paper-runtime.test/api/state", {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(validState({ balance: 999999 }))
  });
  assert.equal(replacement.status, 405);

  const invalidBuy = await mf.dispatchFetch("https://paper-runtime.test/api/paper-buy", {
    ...postJson("https://paper-runtime.test/api/paper-buy", { mint: "not-a-valid-mint", injected: true }),
    headers: { ...headers, "Content-Type": "application/json" }
  });
  assert.equal(invalidBuy.status, 400);

  const invalidSell = await mf.dispatchFetch("https://paper-runtime.test/api/paper-sell", {
    ...postJson("https://paper-runtime.test/api/paper-sell", {
      mint: "not-a-valid-mint", positionId: "position", amount: "1", injected: true
    }),
    headers: { ...headers, "Content-Type": "application/json" }
  });
  assert.equal(invalidSell.status, 400);
});


test("Paper Buy fails closed with an explicit reason while no trusted-time provider is configured", async t => {
  const mf = createRuntime();
  t.after(async () => mf.dispose());
  await seedSession(mf);

  const stub = await coordinatorStub(mf);
  const imported = await stub.fetch(
    "https://paper-state.internal/import",
    postJson("", validState())
  );
  assert.equal(imported.status, 200);

  const url = "https://paper-runtime.test/api/paper-buy";
  const response = await mf.dispatchFetch(url, {
    ...postJson(url, { mint: "11111111111111111111111111111111" }),
    headers: {
      Authorization: "Bearer " + authToken,
      "Content-Type": "application/json",
      "Idempotency-Key": "v28-trusted-time-block-001"
    }
  });
  assert.equal(response.status, 503);
  const result = await response.json();
  assert.match(result.error, /Trusted time provider is not configured/);

  const snapshotResponse = await stub.fetch("https://paper-state.internal/snapshot");
  const snapshot = await snapshotResponse.json();
  assert.equal(snapshot.version, 1);
  assert.equal(snapshot.state.balance, 100);
  assert.deepEqual(snapshot.state.trades, []);
});

test("SQLite Durable Object atomically replays the same operation identity without double-committing", async t => {
  const mf = createRuntime();
  t.after(async () => mf.dispose());
  const stub = await coordinatorStub(mf);
  const imported = await stub.fetch(
    "https://paper-state.internal/import",
    postJson("https://paper-state.internal/import", validState())
  );
  assert.equal(imported.status, 200);

  const operation = {
    idempotencyKey: "v28-runtime-operation-identity-001",
    requestHash: "a".repeat(64),
    action: "buy",
    expectedVersion: 1,
    state: validState({ balance: 95, lastMessage: "single committed Paper operation" }),
    result: { ok: true, action: "buy", operationId: "paper-operation-001" }
  };
  const responses = await Promise.all([
    stub.fetch("https://paper-state.internal/operation/commit", postJson("", operation)),
    stub.fetch("https://paper-state.internal/operation/commit", postJson("", operation))
  ]);
  assert.deepEqual(responses.map(response => response.status), [200, 200]);
  const results = await Promise.all(responses.map(response => response.json()));
  assert.deepEqual(results.map(result => result.replay).sort(), [false, true]);
  assert.ok(results.every(result => result.version === 2));
  assert.ok(results.every(result => result.result.operationId === "paper-operation-001"));

  const snapshotResponse = await stub.fetch("https://paper-state.internal/snapshot");
  const snapshot = await snapshotResponse.json();
  assert.equal(snapshot.version, 2);
  assert.equal(snapshot.state.balance, 95);

  const replayLookup = await stub.fetch(
    "https://paper-state.internal/operation/read",
    postJson("", { idempotencyKey: operation.idempotencyKey, requestHash: operation.requestHash, action: "buy" })
  );
  assert.equal(replayLookup.status, 200);
  assert.equal((await replayLookup.json()).found, true);
});

test("SQLite Durable Object rejects reuse of an operation key for a different request", async t => {
  const mf = createRuntime();
  t.after(async () => mf.dispose());
  const stub = await coordinatorStub(mf);
  const imported = await stub.fetch(
    "https://paper-state.internal/import",
    postJson("", validState())
  );
  assert.equal(imported.status, 200);

  const operation = {
    idempotencyKey: "v28-runtime-operation-conflict-001",
    requestHash: "b".repeat(64),
    action: "sell",
    expectedVersion: 1,
    state: validState({ balance: 110 }),
    result: { ok: true, action: "sell", operationId: "paper-sell-001" }
  };
  const first = await stub.fetch("https://paper-state.internal/operation/commit", postJson("", operation));
  assert.equal(first.status, 200);

  const conflicting = await stub.fetch("https://paper-state.internal/operation/commit", postJson("", {
    ...operation,
    requestHash: "c".repeat(64),
    state: validState({ balance: 120 })
  }));
  assert.equal(conflicting.status, 409);

  const snapshotResponse = await stub.fetch("https://paper-state.internal/snapshot");
  const snapshot = await snapshotResponse.json();
  assert.equal(snapshot.version, 2);
  assert.equal(snapshot.state.balance, 110);
});

test("Worker requires fresh MFA for legacy Paper import and atomically replays only the identical migration", async t => {
  const mf = createRuntime();
  t.after(async () => mf.dispose());
  await seedSession(mf);
  const kv = await mf.getKVNamespace("BOT_STATE");
  const migrationUrl = "https://paper-runtime.test/api/state/import";
  const idempotencyKey = "v28-runtime-migration-identity-001";
  const makeRequest = state => ({
    ...postJson(migrationUrl, state),
    headers: {
      Authorization: "Bearer " + authToken,
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
      "X-Paper-Migration-Confirm": "IMPORT-LEGACY-PAPER-STATE-V1"
    }
  });

  const blockedWithoutMfa = await mf.dispatchFetch(migrationUrl, makeRequest(validState()));
  assert.equal(blockedWithoutMfa.status, 403);
  let status = await (await coordinatorStub(mf)).fetch("https://paper-state.internal/status");
  assert.equal((await status.json()).initialized, false);

  await kv.put("admin_profile", JSON.stringify({ authVersion: 7, totpEnabled: true }));
  const staleToken = "paper-runtime-stale-mfa-token-v28";
  await kv.put("session:" + staleToken, JSON.stringify({
    expiresAt: Date.now() + 60_000,
    authVersion: 7,
    mfaVerified: true,
    mfaVerifiedAt: Date.now() - 6 * 60 * 1000
  }));
  const staleRequest = makeRequest(validState());
  staleRequest.headers.Authorization = "Bearer " + staleToken;
  const blockedStaleMfa = await mf.dispatchFetch(migrationUrl, staleRequest);
  assert.equal(blockedStaleMfa.status, 403);

  await kv.put("session:" + authToken, JSON.stringify({
    expiresAt: Date.now() + 60_000,
    authVersion: 7,
    mfaVerified: true,
    mfaVerifiedAt: Date.now()
  }));
  const initialState = validState({ balance: 87.5, lastMessage: "MFA-approved one-time import" });
  const first = await mf.dispatchFetch(migrationUrl, makeRequest(initialState));
  assert.equal(first.status, 200);
  const firstResult = await first.json();
  assert.equal(firstResult.replay, false);
  assert.equal(firstResult.state.balance, 87.5);

  const replay = await mf.dispatchFetch(migrationUrl, makeRequest(initialState));
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).replay, true);

  const conflicting = await mf.dispatchFetch(migrationUrl, makeRequest(validState({ balance: 99 })));
  assert.equal(conflicting.status, 409);

  status = await (await coordinatorStub(mf)).fetch("https://paper-state.internal/status");
  const finalStatus = await status.json();
  assert.equal(finalStatus.initialized, true);
  assert.equal(finalStatus.version, 1);
});

test("Worker Paper Sell commits once and replays the identical request without crediting balance twice", async t => {
  const mf = createRuntime();
  t.after(async () => mf.dispose());
  await seedSession(mf);

  const mint = "11111111111111111111111111111111";
  const positionId = "paper-position-v28-sell-001";
  const initialState = validState({
    balance: 50,
    trades: [{
      id: positionId,
      mint,
      amount: 5,
      tokens: 10,
      buyPrice: 0.5,
      currentPrice: 1,
      lastPriceAt: new Date().toISOString(),
      boughtAt: new Date().toISOString(),
      sold: false,
      mode: "paper"
    }]
  });
  const stub = await coordinatorStub(mf);
  const imported = await stub.fetch(
    "https://paper-state.internal/import",
    postJson("", initialState)
  );
  assert.equal(imported.status, 200);

  const url = "https://paper-runtime.test/api/paper-sell";
  const idempotencyKey = "v28-worker-paper-sell-identity-001";
  const makeRequest = amount => ({
    ...postJson(url, { mint, positionId, amount }),
    headers: {
      Authorization: "Bearer " + authToken,
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey
    }
  });

  const first = await mf.dispatchFetch(url, makeRequest("10"));
  assert.equal(first.status, 200);
  const firstResult = await first.json();
  assert.equal(firstResult.ok, true);
  assert.equal(firstResult.action, "sell");
  assert.equal(firstResult.replay, false);
  assert.equal(firstResult.trade.sold, true);
  assert.ok(firstResult.state.balance > 50);

  const replay = await mf.dispatchFetch(url, makeRequest("10"));
  assert.equal(replay.status, 200);
  const replayResult = await replay.json();
  assert.equal(replayResult.replay, true);
  assert.equal(replayResult.state.balance, firstResult.state.balance);

  const conflict = await mf.dispatchFetch(url, makeRequest("9.9"));
  assert.equal(conflict.status, 409);

  const snapshotResponse = await stub.fetch("https://paper-state.internal/snapshot");
  const snapshot = await snapshotResponse.json();
  assert.equal(snapshot.version, 2);
  assert.equal(snapshot.state.balance, firstResult.state.balance);
  assert.equal(snapshot.state.trades[0].sold, true);
});

test("Worker Paper Buy replays an existing atomic operation without a second debit", async t => {
  const mf = createRuntime();
  t.after(async () => mf.dispose());
  await seedSession(mf);

  const mint = "11111111111111111111111111111111";
  const idempotencyKey = "v28-worker-paper-buy-replay-001";
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(["buy", mint, "5.00", "manual"].join("\\n"))
  );
  const requestHash = [...new Uint8Array(digest)]
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
  const trade = {
    id: "paper-position-v28-buy-001",
    mint,
    amount: 5,
    buyPrice: 1,
    currentPrice: 1,
    tokens: 5,
    sold: false,
    boughtAt: "2026-12-19T00:00:00.000Z",
    mode: "paper"
  };
  const stub = await coordinatorStub(mf);
  const imported = await stub.fetch(
    "https://paper-state.internal/import",
    postJson("", validState())
  );
  assert.equal(imported.status, 200);

  const committed = await stub.fetch(
    "https://paper-state.internal/operation/commit",
    postJson("", {
      idempotencyKey,
      requestHash,
      action: "buy",
      expectedVersion: 1,
      state: validState({ balance: 95, trades: [trade] }),
      result: { ok: true, action: "buy", trade }
    })
  );
  assert.equal(committed.status, 200);
  assert.equal((await committed.json()).replay, false);

  const url = "https://paper-runtime.test/api/paper-buy";
  const makeRequest = requestMint => ({
    ...postJson(url, { mint: requestMint }),
    headers: {
      Authorization: "Bearer " + authToken,
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey
    }
  });

  const replay = await mf.dispatchFetch(url, makeRequest(mint));
  assert.equal(replay.status, 200);
  const replayResult = await replay.json();
  assert.equal(replayResult.ok, true);
  assert.equal(replayResult.action, "buy");
  assert.equal(replayResult.replay, true);
  assert.equal(replayResult.trade.id, trade.id);
  assert.equal(replayResult.state.balance, 95);
  assert.equal(replayResult.state.trades.length, 1);

  const conflict = await mf.dispatchFetch(url, makeRequest("11111111111111111111111111111112"));
  assert.equal(conflict.status, 409);

  const snapshotResponse = await stub.fetch("https://paper-state.internal/snapshot");
  const snapshot = await snapshotResponse.json();
  assert.equal(snapshot.version, 2);
  assert.equal(snapshot.state.balance, 95);
  assert.equal(snapshot.state.trades.length, 1);
  assert.equal(snapshot.state.trades[0].id, trade.id);
});

test("Worker Paper Sell serializes concurrent requests with distinct idempotency keys for one position", async t => {
  const mf = createRuntime();
  t.after(async () => mf.dispose());
  await seedSession(mf);

  const mint = "11111111111111111111111111111111";
  const positionId = "paper-position-v28-sell-race-001";
  const boughtAt = new Date().toISOString();
  const initialState = validState({
    balance: 50,
    trades: [{
      id: positionId,
      mint,
      amount: 5,
      tokens: 10,
      buyPrice: 0.5,
      currentPrice: 1,
      lastPriceAt: boughtAt,
      boughtAt,
      sold: false,
      mode: "paper"
    }]
  });
  const stub = await coordinatorStub(mf);
  const imported = await stub.fetch(
    "https://paper-state.internal/import",
    postJson("", initialState)
  );
  assert.equal(imported.status, 200);

  const url = "https://paper-runtime.test/api/paper-sell";
  const makeRequest = idempotencyKey => ({
    ...postJson(url, { mint, positionId, amount: "10" }),
    headers: {
      Authorization: "Bearer " + authToken,
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey
    }
  });
  const responses = await Promise.all([
    mf.dispatchFetch(url, makeRequest("v28-worker-paper-sell-race-a-001")),
    mf.dispatchFetch(url, makeRequest("v28-worker-paper-sell-race-b-001"))
  ]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);

  const bodies = await Promise.all(responses.map(response => response.json()));
  const success = bodies.find(body => body.ok === true);
  assert.ok(success);
  assert.equal(success.action, "sell");
  assert.equal(success.replay, false);
  assert.equal(success.trade.sold, true);

  const snapshotResponse = await stub.fetch("https://paper-state.internal/snapshot");
  const snapshot = await snapshotResponse.json();
  assert.equal(snapshot.version, 2);
  assert.equal(snapshot.state.trades.length, 1);
  assert.equal(snapshot.state.trades[0].sold, true);
  assert.equal(snapshot.state.balance, success.state.balance);
  assert.equal(snapshot.state.balance, 59.9);
});


test("SQLite live-order ledger survives runtime restart and blocks duplicate resubmission", async t => {
  const persistencePath = fs.mkdtempSync(path.join(os.tmpdir(), "live-order-ledger-runtime-v28-"));
  let first;
  let restarted;
  t.after(async () => {
    if (first) await first.dispose();
    if (restarted) await restarted.dispose();
    fs.rmSync(persistencePath, { recursive: true, force: true });
  });

  const order = {
    orderId: "runtime-live-order-recovery-0001",
    status: "created",
    createdAt: 1_800_000_000_000,
    settlement: {
      owner: "11111111111111111111111111111111",
      inputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      outputMint: "So11111111111111111111111111111111111111112",
      inputAmountAtomic: "1000",
      minOutputAmountAtomic: "750"
    }
  };
  const requestHash = "a".repeat(64);

  try {
    first = createRuntime(runtimeName, persistencePath);
    const stub = await liveOrderStub(first);
    const created = await stub.fetch(
      "https://live-order-ledger.internal/create-order",
      postJson("https://live-order-ledger.internal/create-order", { record: order, requestHash })
    );
    assert.equal(created.status, 200);
    assert.equal((await created.json()).duplicate, false);

    const transition = (expectedVersion, nextStatus, metadata = {}) => stub.fetch(
      "https://live-order-ledger.internal/transition-order",
      postJson("https://live-order-ledger.internal/transition-order", {
        orderId: order.orderId, expectedVersion, nextStatus, metadata
      })
    );
    assert.equal((await transition(1, "validated")).status, 200);
    assert.equal((await transition(2, "submitted", { signature: "S".repeat(64) })).status, 200);
    assert.equal((await transition(3, "reconciliation_required")).status, 200);

    await first.dispose();
    first = undefined;

    restarted = createRuntime(runtimeName, persistencePath);
    const recoveredStub = await liveOrderStub(restarted);
    const duplicate = await recoveredStub.fetch(
      "https://live-order-ledger.internal/create-order",
      postJson("https://live-order-ledger.internal/create-order", { record: order, requestHash })
    );
    assert.equal(duplicate.status, 200);
    const recovered = await duplicate.json();
    assert.equal(recovered.duplicate, true);
    assert.equal(recovered.record.status, "reconciliation_required");
    assert.equal(recovered.version, 4);
    assert.equal(recovered.record.signature, "S".repeat(64));

    const changedRequest = await recoveredStub.fetch(
      "https://live-order-ledger.internal/create-order",
      postJson("https://live-order-ledger.internal/create-order", {
        record: order, requestHash: "b".repeat(64)
      })
    );
    assert.equal(changedRequest.status, 409);

    const blindResubmit = await recoveredStub.fetch(
      "https://live-order-ledger.internal/transition-order",
      postJson("https://live-order-ledger.internal/transition-order", {
        orderId: order.orderId, expectedVersion: 4,
        nextStatus: "submitted", metadata: { signature: "T".repeat(64) }
      })
    );
    assert.equal(blindResubmit.status, 400);
  } finally {
    if (first) {
      await first.dispose();
      first = undefined;
    }
  }
});

test("trusted-time anti-rollback watermark survives a real SQLite Durable Object restart", async t => {
  const persistencePath = fs.mkdtempSync(path.join(os.tmpdir(), "v28-trusted-time-restart-"));
  const keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = btoa(String.fromCharCode(...new Uint8Array(
    await crypto.subtle.exportKey("raw", keyPair.publicKey)
  )));
  const makeProof = async (timestampMs, nonce) => {
    const signature = await crypto.subtle.sign(
      { name: "Ed25519" }, keyPair.privateKey,
      new TextEncoder().encode(trustedTimeSigningPayload(nonce, timestampMs))
    );
    return {
      nonce,
      timestampMs,
      signature: btoa(String.fromCharCode(...new Uint8Array(signature)))
    };
  };
  let first;
  let restarted;
  t.after(async () => {
    if (first) await first.dispose();
    if (restarted) await restarted.dispose();
    fs.rmSync(persistencePath, { recursive: true, force: true });
  });

  try {
    first = createRuntime(runtimeName, persistencePath, publicKey);
    const stub = await coordinatorStub(first);
    const timestampMs = 1_800_000_000_000;
    const accepted = await stub.fetch(
      "https://paper-state.internal/trusted-time/advance",
      postJson("", await makeProof(timestampMs, "a".repeat(64)))
    );
    assert.equal(accepted.status, 200);

    await first.dispose();
    first = undefined;
    restarted = createRuntime(runtimeName, persistencePath, publicKey);
    const recoveredStub = await coordinatorStub(restarted);

    const replay = await recoveredStub.fetch(
      "https://paper-state.internal/trusted-time/advance",
      postJson("", await makeProof(timestampMs, "b".repeat(64)))
    );
    assert.equal(replay.status, 409);

    const rollback = await recoveredStub.fetch(
      "https://paper-state.internal/trusted-time/advance",
      postJson("", await makeProof(timestampMs - 1, "c".repeat(64)))
    );
    assert.equal(rollback.status, 409);

    const forward = await recoveredStub.fetch(
      "https://paper-state.internal/trusted-time/advance",
      postJson("", await makeProof(timestampMs + 1, "d".repeat(64)))
    );
    assert.equal(forward.status, 200);
  } finally {
    if (first) {
      await first.dispose();
      first = undefined;
    }
  }
});
