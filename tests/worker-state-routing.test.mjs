import test from "node:test";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import worker, { PaperStateCoordinator, MfaRateLimiter } from "../worker.js";
import { LiveOrderLedgerObject } from "../live-order-ledger-object.js";
import { createOrderEvidenceAttestation } from "../live-order-evidence-attestation.js";

class MemoryStorage {
  values = new Map();
  tail = Promise.resolve();
  alarmAt = null;
  async transaction(callback) {
    let release;
    const previous = this.tail;
    this.tail = new Promise(resolve => { release = resolve; });
    await previous;
    const tx = {
      get: async key => this.values.get(key),
      put: async (key, value) => { this.values.set(key, structuredClone(value)); },
      delete: async key => this.values.delete(key),
      list: async ({ prefix = "" } = {}) => new Map([...this.values].filter(([key]) => key.startsWith(prefix)))
    };
    try { return await callback(tx); }
    finally { release(); }
  }
  async get(key) { return this.values.get(key); }
  async list({ prefix = "" } = {}) {
    return new Map([...this.values].filter(([key]) => key.startsWith(prefix)));
  }
  async delete(key) { return this.values.delete(key); }
  async getAlarm() { return this.alarmAt; }
  async setAlarm(timestamp) { this.alarmAt = timestamp; }
}
function environment() {
  const storage = new MemoryStorage();
  const coordinator = new PaperStateCoordinator({ storage });
  const stub = { fetch: (input, init) => coordinator.fetch(new Request(input, init)) };
  const authStorage = new MemoryStorage();
  const authLimiter = new MfaRateLimiter({ storage: authStorage });
  const authStub = { fetch: (input, init) => authLimiter.fetch(new Request(input, init)) };
  const touchedKvKeys = [];
  const env = {
    BOT_STATE: {
      get: async (key) => {
        touchedKvKeys.push(["get", key]);
        if (key.startsWith("session:")) return { expiresAt: Date.now() + 60_000 };
        return null;
      },
      put: async (key) => { touchedKvKeys.push(["put", key]); },
      delete: async (key) => { touchedKvKeys.push(["delete", key]); }
    },
    PAPER_STATE_COORDINATOR: {
      idFromName: name => name,
      get: () => stub
    },
    AUTH_RATE_LIMITER: {
      idFromName: name => name,
      get: () => authStub
    }
  };
  return { env, coordinator, touchedKvKeys, authStorage, authLimiter };
}
function request(path, method = "GET", body) {
  return new Request("https://worker.test" + path, {
    method,
    headers: {
      Authorization: "Bearer test-session",
      ...(body === undefined ? {} : { "Content-Type": "application/json" })
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}
async function totpCodeForTest(secret, time = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0;
  const bytes = [];
  for (const char of secret) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) throw new Error("Invalid test TOTP secret");
    value = (value << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const key = await webcrypto.subtle.importKey("raw", new Uint8Array(bytes), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  let counter = Math.floor(time / 30000);
  const message = new Uint8Array(8);
  for (let i = 7; i >= 0; i--) {
    message[i] = counter & 255;
    counter = Math.floor(counter / 256);
  }
  const mac = new Uint8Array(await webcrypto.subtle.sign("HMAC", key, message));
  const offset = mac[mac.length - 1] & 15;
  const binary = ((mac[offset] & 127) << 24) | ((mac[offset + 1] & 255) << 16) |
    ((mac[offset + 2] & 255) << 8) | (mac[offset + 3] & 255);
  return String(binary % 1000000).padStart(6, "0");
}

test("Worker state API initializes and reads paper state only through the Durable Object", async () => {
  const { env, coordinator, touchedKvKeys } = environment();
  const put = await worker.fetch(request("/api/state", "PUT", { balance: 88 }), env);
  assert.equal(put.status, 200);
  const get = await worker.fetch(request("/api/state"), env);
  assert.equal(get.status, 200);
  assert.equal((await get.json()).balance, 88);
  assert.equal((await coordinator.snapshot()).state.balance, 88);
  assert.ok(!touchedKvKeys.some(([, key]) => key === "bot_state"));
});

test("automation settings use atomic Durable Object patches", async () => {
  const { env, coordinator, touchedKvKeys } = environment();
  await coordinator.importOnce({
    balance: 100, trades: [], autoEnabled: false, paused: false,
    scannedMints: [], deferredMints: [], lastRunAt: null,
    lastMessage: "ready", lastScanReport: [], updatedAt: null
  });
  const response = await worker.fetch(request("/api/automation", "POST", { enabled: true, paused: true }), env);
  assert.equal(response.status, 200);
  const state = (await coordinator.snapshot()).state;
  assert.equal(state.autoEnabled, true);
  assert.equal(state.paused, true);
  assert.ok(!touchedKvKeys.some(([, key]) => key === "bot_state"));
});

test("concurrent first-time automation patches preserve both settings", async () => {
  const storage = new MemoryStorage();
  const coordinator = new PaperStateCoordinator({ storage });
  let snapshots = 0;
  let releaseSnapshots;
  const bothSnapshots = new Promise(resolve => { releaseSnapshots = resolve; });
  const stub = {
    fetch: async (input, init) => {
      const response = await coordinator.fetch(new Request(input, init));
      if (new URL(input).pathname === "/snapshot") {
        snapshots += 1;
        if (snapshots === 2) releaseSnapshots();
        await bothSnapshots;
      }
      return response;
    }
  };
  const env = {
    BOT_STATE: {
      get: async () => ({ expiresAt: Date.now() + 60_000 }),
      put: async () => {},
      delete: async () => {}
    },
    PAPER_STATE_COORDINATOR: { idFromName: name => name, get: () => stub }
  };
  const responses = await Promise.all([
    worker.fetch(request("/api/automation", "POST", { enabled: true }), env),
    worker.fetch(request("/api/automation", "POST", { paused: true }), env)
  ]);
  assert.deepEqual(responses.map(response => response.status), [200, 200]);
  const snapshot = await coordinator.snapshot();
  assert.equal(snapshot.state.autoEnabled, true);
  assert.equal(snapshot.state.paused, true);
  assert.equal(snapshot.version, 2);
});

test("Cron skips uninitialized state and commits initialized state with version protection", async () => {
  const { env, coordinator } = environment();
  let pending;
  await worker.scheduled({}, env, { waitUntil: promise => { pending = promise; } });
  await pending;
  assert.equal((await coordinator.snapshot()).initialized, false);

  await coordinator.importOnce({
    balance: 100, trades: [], autoEnabled: false, paused: false,
    scannedMints: [], deferredMints: [], lastRunAt: null,
    lastMessage: "ready", lastScanReport: [], updatedAt: null
  });
  await worker.scheduled({}, env, { waitUntil: promise => { pending = promise; } });
  await pending;
  const snapshot = await coordinator.snapshot();
  assert.equal(snapshot.version, 2);
  assert.ok(snapshot.state.lastRunAt);
});

test("concurrent state API PUTs cannot overwrite a newer paper-state version", async () => {
  const storage = new MemoryStorage();
  const coordinator = new PaperStateCoordinator({ storage });
  let arrivals = 0;
  let release;
  const bothCommits = new Promise(resolve => { release = resolve; });
  const stub = {
    fetch: async (input, init) => {
      const url = new URL(input);
      if (url.pathname === "/commit") {
        arrivals += 1;
        if (arrivals === 2) release();
        await bothCommits;
      }
      return coordinator.fetch(new Request(input, init));
    }
  };
  const env = {
    BOT_STATE: {
      get: async () => ({ expiresAt: Date.now() + 60_000 }),
      put: async () => {},
      delete: async () => {}
    },
    PAPER_STATE_COORDINATOR: { idFromName: name => name, get: () => stub }
  };
  await coordinator.importOnce({
    balance: 100, trades: [], autoEnabled: false, paused: false,
    scannedMints: [], deferredMints: [], lastRunAt: null,
    lastMessage: "ready", lastScanReport: [], updatedAt: null
  });
  const responses = await Promise.all([
    worker.fetch(request("/api/state", "PUT", { balance: 91 }), env),
    worker.fetch(request("/api/state", "PUT", { balance: 82 }), env)
  ]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  const snapshot = await coordinator.snapshot();
  assert.equal(snapshot.version, 2);
  assert.ok([91, 82].includes(snapshot.state.balance));
});

test("state API rejects oversized arrays instead of silently truncating them", async () => {
  const { env, coordinator } = environment();
  const response = await worker.fetch(request("/api/state", "PUT", { balance: 90, trades: Array.from({ length: 501 }, (_, i) => ({ id: i })) }), env);
  assert.equal(response.status, 400);
  assert.equal((await coordinator.snapshot()).initialized, false);
});

test("state API rejects coercible balances before persistence", async () => {
  const { env, coordinator } = environment();
  const response = await worker.fetch(request("/api/state", "PUT", { balance: "88" }), env);
  assert.equal(response.status, 400);
  assert.equal((await coordinator.snapshot()).initialized, false);
});

test("state API rejects malformed automation flags before persistence", async () => {
  const { env, coordinator } = environment();
  const response = await worker.fetch(request("/api/state", "PUT", { balance: 88, autoEnabled: "true" }), env);
  assert.equal(response.status, 400);
  assert.equal((await coordinator.snapshot()).initialized, false);
});

test("Cron discards a stale result when dashboard state changes mid-cycle", async () => {
  const storage = new MemoryStorage();
  const coordinator = new PaperStateCoordinator({ storage });
  let raced = false;
  const stub = {
    fetch: async (input, init) => {
      const url = new URL(input);
      if (url.pathname === "/commit" && !raced) {
        raced = true;
        await coordinator.patch({ paused: true });
      }
      return coordinator.fetch(new Request(input, init));
    }
  };
  const env = {
    BOT_STATE: { get: async () => null, put: async () => {}, delete: async () => {} },
    PAPER_STATE_COORDINATOR: { idFromName: name => name, get: () => stub }
  };
  await coordinator.importOnce({
    balance: 100, trades: [], autoEnabled: false, paused: false,
    scannedMints: [], deferredMints: [], lastRunAt: null,
    lastMessage: "ready", lastScanReport: [], updatedAt: null
  });
  let pending;
  await worker.scheduled({}, env, { waitUntil: promise => { pending = promise; } });
  await pending;
  const snapshot = await coordinator.snapshot();
  assert.equal(snapshot.version, 2);
  assert.equal(snapshot.state.paused, true);
  assert.equal(snapshot.state.lastRunAt, null);
});

test("state API rejects unknown fields instead of silently dropping them", async () => {
  const { env, coordinator } = environment();
  const response = await worker.fetch(request("/api/state", "PUT", {
    balance: 88, walletPrivateKey: "must-not-be-stored"
  }), env);
  assert.equal(response.status, 400);
  assert.equal((await coordinator.snapshot()).initialized, false);
});

test("state API rejects malformed metadata before persistence", async () => {
  const { env, coordinator } = environment();
  const response = await worker.fetch(request("/api/state", "PUT", {
    balance: 88, lastRunAt: 123
  }), env);
  assert.equal(response.status, 400);
  assert.equal((await coordinator.snapshot()).initialized, false);
});


test("unauthenticated requests cannot read or initialize paper state", async () => {
  const { env, coordinator } = environment();
  env.BOT_STATE.get = async () => null;
  const read = await worker.fetch(new Request("https://worker.test/api/state"), env);
  const write = await worker.fetch(new Request("https://worker.test/api/state", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ balance: 1 })
  }), env);
  assert.equal(read.status, 401);
  assert.equal(write.status, 401);
  assert.equal((await coordinator.snapshot()).initialized, false);
});


test("health and version routes expose the bound Cloudflare runtime version", async () => {
  const env = { CF_VERSION_METADATA: { id: "preview-version-test-123" } };
  const health = await worker.fetch(new Request("https://worker.test/health"), env);
  const version = await worker.fetch(new Request("https://worker.test/version"), env);
  assert.equal(health.status, 200);
  assert.equal(version.status, 200);
  assert.equal((await health.json()).build, "preview-version-test-123");
  assert.equal((await version.json()).build, "preview-version-test-123");
});

test("health and version routes use a safe local fallback without version metadata", async () => {
  const health = await worker.fetch(new Request("https://worker.test/health"), {});
  const version = await worker.fetch(new Request("https://worker.test/version"), {});
  assert.equal((await health.json()).build, "local-unversioned");
  assert.equal((await version.json()).build, "local-unversioned");
});


test("authenticated API JSON bodies are bounded before profile, paper-state, or Durable Object writes", async () => {
  const { env, touchedKvKeys } = environment();
  let coordinatorCalls = 0;
  env.PAPER_STATE_COORDINATOR.get = () => {
    coordinatorCalls += 1;
    throw new Error("coordinator must not be reached for oversized requests");
  };
  const cases = [
    ["/api/profile", "PUT", "1025"],
    ["/api/state/import", "POST", String(1024 * 1024 + 1)],
    ["/api/state", "PUT", String(1024 * 1024 + 1)],
    ["/api/automation", "POST", "1025"]
  ];
  for (const [path, method, contentLength] of cases) {
    const response = await worker.fetch(new Request("https://worker.test" + path, {
      method,
      headers: {
        Authorization: "Bearer test-session",
        "Content-Type": "application/json",
        "Content-Length": contentLength
      },
      body: "{}"
    }), env);
    assert.equal(response.status, 413, path + " must reject oversized declared bodies");
  }
  assert.equal(coordinatorCalls, 0, "oversized requests must not reach paper-state coordination");
  assert.ok(!touchedKvKeys.some(([operation]) => operation === "put"),
    "oversized requests must not write profile or session state");
});


test("profile and automation endpoints reject unexpected JSON fields", async () => {
  const { env } = environment();
  let profileWrites = 0;
  let coordinatorCalls = 0;
  env.BOT_STATE.put = async () => { profileWrites += 1; };
  env.PAPER_STATE_COORDINATOR.get = () => {
    coordinatorCalls += 1;
    throw new Error("unexpected coordinator access");
  };

  const profile = await worker.fetch(new Request("https://worker.test/api/profile", {
    method: "PUT",
    headers: { Authorization: "Bearer test-session", "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin@example.com", totpEnabled: false })
  }), env);
  const automation = await worker.fetch(new Request("https://worker.test/api/automation", {
    method: "POST",
    headers: { Authorization: "Bearer test-session", "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: true, authVersion: 0 })
  }), env);

  assert.equal(profile.status, 400);
  assert.equal(automation.status, 400);
  assert.equal(profileWrites, 0);
  assert.equal(coordinatorCalls, 0);
});


test("unauthenticated automation and profile API requests are rejected before state access", async () => {
  const { env, coordinator, touchedKvKeys } = environment();
  env.BOT_STATE.get = async key => {
    touchedKvKeys.push(["get", key]);
    return null;
  };
  const automation = await worker.fetch(new Request("https://worker.test/api/automation", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: true })
  }), env);
  const profile = await worker.fetch(new Request("https://worker.test/api/profile"), env);
  assert.equal(automation.status, 401);
  assert.equal(profile.status, 401);
  assert.equal((await coordinator.snapshot()).initialized, false);
  assert.ok(!touchedKvKeys.some(([, key]) => key === "bot_state"));
});


test("password login throttles after five failures through the atomic auth Durable Object", async () => {
  const { env, authStorage } = environment();
  const values = new Map();
  env.BOT_LOGIN_PASSWORD = "preview-test-password";
  env.BOT_STATE.get = async (key, type) => {
    const value = values.get(key);
    return type === "json" && typeof value === "string" ? JSON.parse(value) : value ?? null;
  };
  env.BOT_STATE.put = async (key, value) => { values.set(key, value); };
  env.BOT_STATE.delete = async key => { values.delete(key); };
  for (let i = 0; i < 5; i++) {
    const response = await worker.fetch(new Request("https://worker.test/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.10" },
      body: JSON.stringify({ password: "wrong-password" })
    }), env);
    assert.equal(response.status, 401);
  }
  const blocked = await worker.fetch(new Request("https://worker.test/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.10" },
    body: JSON.stringify({ password: "preview-test-password" })
  }), env);
  assert.equal(blocked.status, 429);
  const counter = [...authStorage.values.entries()].find(([key]) => key.startsWith("auth:login:"));
  assert.equal(counter?.[1]?.count, 5);
});

test("MFA challenge is deleted after five invalid codes", async () => {
  const { env, authStorage } = environment();
  const values = new Map([
    ["admin_profile", JSON.stringify({ totpEnabled: true, totpSecret: "JBSWY3DPEHPK3PXP", backupHash: null })],
    ["mfa_challenge:test-challenge", JSON.stringify({ createdAt: Date.now(), attempts: 0 })]
  ]);
  env.BOT_STATE.get = async (key, type) => {
    const value = values.get(key);
    return type === "json" && typeof value === "string" ? JSON.parse(value) : value ?? null;
  };
  env.BOT_STATE.put = async (key, value) => { values.set(key, value); };
  env.BOT_STATE.delete = async key => { values.delete(key); };
  for (let i = 0; i < 5; i++) {
    const response = await worker.fetch(new Request("https://worker.test/api/login/totp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.20" },
      body: JSON.stringify({ challengeId: "test-challenge", code: "000000" })
    }), env);
    assert.equal(response.status, 401);
  }
  const blocked = await worker.fetch(new Request("https://worker.test/api/login/totp", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.20" },
    body: JSON.stringify({ challengeId: "test-challenge", code: "000000" })
  }), env);
  assert.equal(blocked.status, 429);
  assert.equal(values.has("mfa_challenge:test-challenge"), false);
  const ipCounter = [...authStorage.values.entries()].find(([key]) => key.startsWith("auth:mfa-ip:"));
  const challengeCounter = authStorage.values.get("auth:mfa-challenge:test-challenge");
  assert.equal(ipCounter?.[1]?.count, 5);
  assert.equal(challengeCounter?.count, 5);
});

test("auth limiter alarm removes expired counters and preserves active windows", async () => {
  const { authLimiter, authStorage } = environment();
  const now = Date.now();
  authStorage.values.set("auth:login:expired", { count: 5, expiresAt: now - 1 });
  authStorage.values.set("auth:login:active", { count: 2, expiresAt: now + 60_000 });
  authStorage.values.set("unrelated:key", { count: 99, expiresAt: now - 1 });
  await authLimiter.alarm();
  assert.equal(authStorage.values.has("auth:login:expired"), false);
  assert.equal(authStorage.values.get("auth:login:active")?.count, 2);
  assert.equal(authStorage.values.has("unrelated:key"), true);
  assert.equal(authStorage.alarmAt, now + 60_000);
});

test("MFA attempt reservations are atomic under concurrent requests", async () => {
  const { authLimiter } = environment();
  const ipHash = "a".repeat(64);
  const results = await Promise.all(
    Array.from({ length: 12 }, () => authLimiter.reserveMfa(ipHash, "parallel-challenge"))
  );
  assert.equal(results.filter(result => result.allowed).length, 5);
  assert.equal(results.filter(result => result.reason === "challenge").length, 7);
});


test("diagnostic screen route is hidden unless explicitly enabled", async () => {
  const { env } = environment();
  env.ASSETS = { fetch: async () => new Response("Not found", { status: 404 }) };
  const hidden = await worker.fetch(new Request("https://worker.test/screen-test"), env);
  assert.equal(hidden.status, 404);
  env.ENABLE_DIAGNOSTIC_ROUTES = "true";
  const enabled = await worker.fetch(new Request("https://worker.test/screen-test"), env);
  assert.equal(enabled.status, 200);
  assert.match(await enabled.text(), /SCREEN TEST OK/);
});

test("backup-code credential claims are atomic under concurrent login attempts", async () => {
  const { authLimiter, authStorage } = environment();
  const backupCode = "ABCD1234EFGH5678";
  const backupHash = createHash("sha256").update(backupCode).digest("hex");
  const credentialHash = createHash("sha256").update("backup:" + backupHash).digest("hex");
  const claims = await Promise.all(
    Array.from({ length: 12 }, () => authLimiter.claimMfaCredential(credentialHash))
  );
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(authStorage.values.has("auth:mfa-credential:" + credentialHash), true);
});

test("auth limiter alarm cleans expired MFA claims and retains active claims", async () => {
  const { authLimiter, authStorage } = environment();
  const now = Date.now();
  authStorage.values.set("auth:mfa-challenge-claim:expired", { expiresAt: now - 1 });
  authStorage.values.set("auth:mfa-credential:expired", { expiresAt: now - 1 });
  authStorage.values.set("auth:totp-setup-claim:expired", { expiresAt: now - 1 });
  authStorage.values.set("auth:mfa-challenge-claim:active", { expiresAt: now + 120_000 });
  await authLimiter.alarm();
  assert.equal(authStorage.values.has("auth:mfa-challenge-claim:expired"), false);
  assert.equal(authStorage.values.has("auth:mfa-credential:expired"), false);
  assert.equal(authStorage.values.has("auth:totp-setup-claim:expired"), false);
  assert.equal(authStorage.values.get("auth:mfa-challenge-claim:active")?.expiresAt, now + 120_000);
  assert.equal(authStorage.alarmAt, now + 120_000);
});

test("MFA login challenge claims are atomic and single-use", async () => {
  const { authLimiter, authStorage } = environment();
  const challengeId = "challenge-atomic-123";
  const claims = await Promise.all(
    Array.from({ length: 12 }, () => authLimiter.claimMfaChallenge(challengeId))
  );
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(authStorage.values.has("auth:mfa-challenge-claim:" + challengeId), true);
  await authLimiter.releaseMfaChallenge(challengeId);
  assert.equal(authStorage.values.has("auth:mfa-challenge-claim:" + challengeId), false);
});

test("MFA credential claims are atomic and prevent concurrent replay", async () => {
  const { authLimiter, authStorage } = environment();
  const credentialHash = "f".repeat(64);
  const claims = await Promise.all(
    Array.from({ length: 12 }, () => authLimiter.claimMfaCredential(credentialHash))
  );
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(authStorage.values.has("auth:mfa-credential:" + credentialHash), true);
  await authLimiter.releaseMfaCredential(credentialHash);
  assert.equal(authStorage.values.has("auth:mfa-credential:" + credentialHash), false);
});

test("TOTP setup confirmation is throttled atomically per IP", async () => {
  const { authLimiter, authStorage } = environment();
  const ipHash = "b".repeat(64);
  const results = await Promise.all(
    Array.from({ length: 12 }, () => authLimiter.reserveTotpSetup(ipHash))
  );
  assert.equal(results.filter(result => result.allowed).length, 5);
  assert.equal(results.filter(result => result.reason === "ip").length, 7);
  assert.equal(authStorage.values.get("auth:totp-setup:" + ipHash)?.count, 5);
  await authLimiter.clearTotpSetup(ipHash);
  assert.equal(authStorage.values.has("auth:totp-setup:" + ipHash), false);
});

test("auth limiter rejects malformed claim identifiers and hashes as bad requests", async () => {
  const { authLimiter } = environment();
  const invalidRequests = [
    ["/mfa-challenge-claim", { challengeId: "../bad" }],
    ["/mfa-credential-claim", { credentialHash: "not-a-hash" }]
  ];
  for (const [path, body] of invalidRequests) {
    const response = await authLimiter.fetch(new Request("https://auth-rate-limit.internal" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }));
    assert.equal(response.status, 400, path + " must reject malformed input");
  }
});

test("auth limiter storage failures return service unavailable", async () => {
  const { authLimiter, authStorage } = environment();
  authStorage.transaction = async () => { throw new Error("storage unavailable"); };
  const response = await authLimiter.fetch(new Request("https://auth-rate-limit.internal/totp-setup-attempt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ipHash: "c".repeat(64) })
  }));
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /storage unavailable/);
});

test("concurrent TOTP setup confirmations can claim a pending secret only once", async () => {
  const { authLimiter, authStorage } = environment();
  const secretHash = "d".repeat(64);
  const claims = await Promise.all(
    Array.from({ length: 10 }, () => authLimiter.claimTotpSetup(secretHash))
  );
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(authStorage.values.has("auth:totp-setup-claim:" + secretHash), true);
  await authLimiter.releaseTotpSetup(secretHash);
  assert.equal(authStorage.values.has("auth:totp-setup-claim:" + secretHash), false);
});

test("TOTP setup claim expires and can be acquired again", async () => {
  const { authLimiter, authStorage } = environment();
  const secretHash = "e".repeat(64);
  assert.equal(await authLimiter.claimTotpSetup(secretHash), true);
  authStorage.values.set("auth:totp-setup-claim:" + secretHash, { expiresAt: Date.now() - 1 });
  assert.equal(await authLimiter.claimTotpSetup(secretHash), true);
});

test("TOTP setup and confirmation routes require an authenticated admin session", async () => {
  const { env } = environment();
  for (const [path, method, body] of [
    ["/api/totp/setup", "POST", {}],
    ["/api/totp/confirm", "POST", { code: "123456" }]
  ]) {
    const response = await worker.fetch(new Request("https://worker.test" + path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }), env);
    assert.equal(response.status, 401, path + " must reject unauthenticated access");
  }
});


test("enabling MFA invalidates sessions issued before MFA activation", async () => {
  const { env } = environment();
  const values = new Map([
    ["session:old-session", { expiresAt: Date.now() + 60000, authVersion: 0 }],
    ["admin_profile", { totpEnabled: true, authVersion: 1 }]
  ]);
  env.BOT_STATE.get = async (key, type) => {
    const value = values.get(key);
    if (value == null) return null;
    return type === "json" ? value : JSON.stringify(value);
  };
  const response = await worker.fetch(new Request("https://worker.test/api/state", {
    headers: { Authorization: "Bearer old-session" }
  }), env);
  assert.equal(response.status, 401);
});

test("current session generation remains authorized after MFA activation", async () => {
  const { env, coordinator } = environment();
  await coordinator.importOnce({
    balance: 100, trades: [], autoEnabled: false, paused: false,
    scannedMints: [], deferredMints: [], lastRunAt: null,
    lastMessage: "ready", lastScanReport: [], updatedAt: null
  });
  env.BOT_STATE.get = async (key, type) => {
    if (key === "session:current-session") {
      const session = { expiresAt: Date.now() + 60000, authVersion: 3 };
      return type === "json" ? session : JSON.stringify(session);
    }
    if (key === "admin_profile") {
      const profile = { totpEnabled: true, totpSecret: "JBSWY3DPEHPK3PXP", authVersion: 3 };
      return type === "json" ? profile : JSON.stringify(profile);
    }
    return null;
  };
  const response = await worker.fetch(new Request("https://worker.test/api/state", {
    headers: { Authorization: "Bearer current-session" }
  }), env);
  assert.equal(response.status, 200);
});

test("expired and missing admin sessions cannot read paper state", async () => {
  const { env, coordinator } = environment();
  await coordinator.importOnce({
    balance: 100, trades: [], autoEnabled: false, paused: false,
    scannedMints: [], deferredMints: [], lastRunAt: null,
    lastMessage: "ready", lastScanReport: [], updatedAt: null
  });
  const sessions = new Map([
    ["session:expired-session", { expiresAt: Date.now() - 1, authVersion: 0 }]
  ]);
  env.BOT_STATE.get = async (key, type) => {
    const value = sessions.get(key);
    if (value == null) return null;
    return type === "json" ? value : JSON.stringify(value);
  };
  for (const token of ["expired-session", "missing-session"]) {
    const response = await worker.fetch(new Request("https://worker.test/api/state", {
      headers: { Authorization: "Bearer " + token }
    }), env);
    assert.equal(response.status, 401, token + " must not access paper state");
  }
});

test("session with a stale auth generation cannot mutate paper state", async () => {
  const { env, coordinator } = environment();
  await coordinator.importOnce({
    balance: 100, trades: [], autoEnabled: false, paused: false,
    scannedMints: [], deferredMints: [], lastRunAt: null,
    lastMessage: "ready", lastScanReport: [], updatedAt: null
  });
  const values = new Map([
    ["session:stale-generation", { expiresAt: Date.now() + 60000, authVersion: 4 }],
    ["admin_profile", { authVersion: 5, totpEnabled: true, totpSecret: "JBSWY3DPEHPK3PXP" }]
  ]);
  env.BOT_STATE.get = async (key, type) => {
    const value = values.get(key);
    if (value == null) return null;
    return type === "json" ? value : JSON.stringify(value);
  };
  const response = await worker.fetch(new Request("https://worker.test/api/state", {
    method: "PUT",
    headers: { Authorization: "Bearer stale-generation", "Content-Type": "application/json" },
    body: JSON.stringify({ balance: 1 })
  }), env);
  assert.equal(response.status, 401);
  assert.equal((await coordinator.snapshot()).state.balance, 100);
});

test("logout revokes the server session and the same token cannot authenticate again", async () => {
  const { env } = environment();
  const values = new Map([
    ["session:revoked-session", { expiresAt: Date.now() + 60_000, authVersion: 2 }],
    ["admin_profile", { authVersion: 2, totpEnabled: true, totpSecret: "JBSWY3DPEHPK3PXP" }]
  ]);
  env.BOT_STATE.get = async (key, type) => {
    const value = values.get(key);
    if (value == null) return null;
    return type === "json" ? value : JSON.stringify(value);
  };
  env.BOT_STATE.delete = async key => { values.delete(key); };

  const logout = await worker.fetch(new Request("https://worker.test/api/logout", {
    method: "POST",
    headers: { Authorization: "Bearer revoked-session" }
  }), env);
  assert.equal(logout.status, 200);
  assert.deepEqual(await logout.json(), { ok: true });
  assert.equal(values.has("session:revoked-session"), false);

  const replay = await worker.fetch(new Request("https://worker.test/api/profile", {
    headers: { Authorization: "Bearer revoked-session" }
  }), env);
  assert.equal(replay.status, 401);
});

test("state status reports authoritative Durable Object initialization metadata", async () => {
  const { env, coordinator } = environment();
  const empty = await worker.fetch(request("/api/state/status"), env);
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { initialized: false, version: 0, imported: false });

  await coordinator.importOnce({
    balance: 100, trades: [], autoEnabled: false, paused: false,
    scannedMints: [], deferredMints: [], lastRunAt: null,
    lastMessage: "ready", lastScanReport: [], updatedAt: null
  });
  const initialized = await worker.fetch(request("/api/state/status"), env);
  assert.deepEqual(await initialized.json(), { initialized: true, version: 1, imported: true });
});

test("migration import endpoint is atomic and cannot overwrite an initialized default-looking state", async () => {
  const { env, coordinator } = environment();
  const initial = {
    balance: 100, trades: [], autoEnabled: false, paused: false,
    scannedMints: [], deferredMints: [], lastRunAt: null,
    lastMessage: "ready", lastScanReport: [], updatedAt: null
  };
  await coordinator.importOnce(initial);
  const before = await worker.fetch(request("/api/state"), env);
  assert.equal((await before.json()).updatedAt, null);

  const overwrite = await worker.fetch(request("/api/state/import", "POST", {
    ...initial, lastMessage: "replacement"
  }), env);
  assert.equal(overwrite.status, 409);
  assert.equal((await coordinator.snapshot()).state.lastMessage, "ready");
});

test("migration import endpoint initializes only once on a proven empty coordinator", async () => {
  const { env, coordinator } = environment();
  const initial = {
    balance: 77, trades: [{ mint: "legacy-token", amount: 2 }],
    autoEnabled: false, paused: false, scannedMints: [], deferredMints: [],
    lastRunAt: null, lastMessage: "legacy import", lastScanReport: [], updatedAt: null
  };
  const response = await worker.fetch(request("/api/state/import", "POST", initial), env);
  assert.equal(response.status, 200);
  assert.equal((await coordinator.snapshot()).state.balance, 77);
  const repeated = await worker.fetch(request("/api/state/import", "POST", initial), env);
  assert.equal(repeated.status, 409);
  assert.equal((await coordinator.snapshot()).state.balance, 77);
});


test("migration status and import endpoints reject requests without an admin session", async () => {
  const { env, coordinator } = environment();
  const status = await worker.fetch(new Request("https://worker.test/api/state/status"), env);
  assert.equal(status.status, 401);
  const imported = await worker.fetch(new Request("https://worker.test/api/state/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      balance: 50, trades: [], autoEnabled: false, paused: false,
      scannedMints: [], deferredMints: [], lastRunAt: null,
      lastMessage: "unauthorized", lastScanReport: [], updatedAt: null
    })
  }), env);
  assert.equal(imported.status, 401);
  assert.equal((await coordinator.snapshot()).initialized, false);
});

test("enabled MFA with missing secret fails closed instead of granting a password-only session", async () => {
  const { env } = environment();
  env.BOT_LOGIN_PASSWORD = "preview-test-password";
  const stored = new Map([["admin_profile", JSON.stringify({ totpEnabled: true, totpSecret: null })]]);
  env.BOT_STATE.get = async (key) => {
    if (key === "admin_profile") return JSON.parse(stored.get(key));
    return null;
  };
  env.BOT_STATE.put = async (key, value) => { stored.set(key, value); };
  env.BOT_STATE.delete = async key => { stored.delete(key); };
  const response = await worker.fetch(new Request("https://worker.test/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "preview-test-password" })
  }), env);
  assert.equal(response.status, 503);
  assert.equal([...stored.keys()].some(key => key.startsWith("session:")), false);
});


test("backup code cannot authenticate after MFA is disabled or loses its secret", async () => {
  const { env } = environment();
  const backupCode = "ABCD1234EFGH5678";
  const backupHash = createHash("sha256").update(backupCode).digest("hex");
  const values = new Map([
    ["mfa_challenge:pending", JSON.stringify({ createdAt: Date.now(), attempts: 0 })]
  ]);
  env.BOT_STATE.get = async (key, type) => {
    const value = values.get(key);
    return type === "json" && typeof value === "string" ? JSON.parse(value) : value ?? null;
  };
  env.BOT_STATE.put = async (key, value) => { values.set(key, value); };
  env.BOT_STATE.delete = async key => { values.delete(key); };
  for (const profile of [
    { totpEnabled: false, totpSecret: "JBSWY3DPEHPK3PXP", backupHash },
    { totpEnabled: true, totpSecret: null, backupHash }
  ]) {
    values.set("admin_profile", JSON.stringify(profile));
    const response = await worker.fetch(new Request("https://worker.test/api/login/totp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.67" },
      body: JSON.stringify({ challengeId: "pending", code: backupCode })
    }), env);
    assert.equal(response.status, 401);
    assert.equal([...values.keys()].some(key => key.startsWith("session:")), false);
  }
});

test("backup-code login keeps the session usable when limiter cleanup is unavailable", async () => {
  const { env, authLimiter } = environment();
  const backupCode = "ABCD1234EFGH5678";
  const backupHash = createHash("sha256").update(backupCode).digest("hex");
  const values = new Map([
    ["admin_profile", JSON.stringify({
      totpEnabled: true, totpSecret: "JBSWY3DPEHPK3PXP", backupHash, authVersion: 7
    })],
    ["mfa_challenge:cleanup-outage", JSON.stringify({ createdAt: Date.now(), attempts: 0 })]
  ]);
  env.BOT_STATE.get = async (key, type) => {
    const value = values.get(key);
    return type === "json" && typeof value === "string" ? JSON.parse(value) : value ?? null;
  };
  env.BOT_STATE.put = async (key, value) => { values.set(key, value); };
  env.BOT_STATE.delete = async key => { values.delete(key); };
  env.AUTH_RATE_LIMITER.get = () => ({
    fetch: async (input, init) => {
      if (new URL(input).pathname === "/mfa-clear") {
        return new Response(JSON.stringify({ error: "simulated cleanup outage" }), {
          status: 503, headers: { "Content-Type": "application/json" }
        });
      }
      return authLimiter.fetch(new Request(input, init));
    }
  });

  const login = () => worker.fetch(new Request("https://worker.test/api/login/totp", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.81" },
    body: JSON.stringify({ challengeId: "cleanup-outage", code: backupCode })
  }), env);
  const response = await login();
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(typeof result.token, "string");
  assert.equal(JSON.parse(values.get("admin_profile")).backupHash, null);
  assert.equal(values.has("session:" + result.token), true);

  values.set("mfa_challenge:backup-replay", JSON.stringify({ createdAt: Date.now(), attempts: 0 }));
  const replay = await worker.fetch(new Request("https://worker.test/api/login/totp", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.81" },
    body: JSON.stringify({ challengeId: "backup-replay", code: backupCode })
  }), env);
  assert.equal(replay.status, 401);
});

test("backup code is not consumed when the authenticated session cannot be persisted", async () => {
  const { env } = environment();
  const backupCode = "ABCD1234EFGH5678";
  const backupHash = createHash("sha256").update(backupCode).digest("hex");
  const values = new Map([
    ["admin_profile", JSON.stringify({
      totpEnabled: true, totpSecret: "JBSWY3DPEHPK3PXP", backupHash
    })],
    ["mfa_challenge:session-write-failure", JSON.stringify({ createdAt: Date.now(), attempts: 0 })]
  ]);
  env.BOT_STATE.get = async (key, type) => {
    const value = values.get(key);
    return type === "json" && typeof value === "string" ? JSON.parse(value) : value ?? null;
  };
  env.BOT_STATE.put = async (key, value) => {
    if (key.startsWith("session:")) throw new Error("simulated session KV write failure");
    values.set(key, value);
  };
  env.BOT_STATE.delete = async key => { values.delete(key); };

  const response = await worker.fetch(new Request("https://worker.test/api/login/totp", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.82" },
    body: JSON.stringify({ challengeId: "session-write-failure", code: backupCode })
  }), env);
  assert.notEqual(response.status, 200);
  assert.equal(JSON.parse(values.get("admin_profile")).backupHash, backupHash);
  assert.equal([...values.keys()].some(key => key.startsWith("session:")), false);
});

test("blank MFA secret is rejected before issuing a challenge", async () => {
  const { env } = environment();
  env.BOT_LOGIN_PASSWORD = "preview-test-password";
  const values = new Map([["admin_profile", JSON.stringify({ totpEnabled: true, totpSecret: "  " })]]);
  env.BOT_STATE.get = async key => key === "admin_profile" ? JSON.parse(values.get(key)) : null;
  env.BOT_STATE.put = async (key, value) => { values.set(key, value); };
  env.BOT_STATE.delete = async key => { values.delete(key); };
  const response = await worker.fetch(new Request("https://worker.test/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "preview-test-password" })
  }), env);
  assert.equal(response.status, 503);
  assert.equal([...values.keys()].some(key => key.startsWith("session:") || key.startsWith("mfa_challenge:")), false);
});

test("wallet reconciliation rejects invalid public addresses without touching paper state", async () => {
  const { env, coordinator, touchedKvKeys } = environment();
  const before = await coordinator.snapshot();
  const response = await worker.fetch(request("/api/wallet/reconcile", "POST", { owner: "invalid-address" }), env);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /Invalid Solana public address/);
  const after = await coordinator.snapshot();
  assert.deepEqual(after, before);
  assert.ok(!touchedKvKeys.some(([, key]) => key === "bot_state"));
});

test("wallet reconciliation rejects secret-like extra fields before RPC access", async () => {
  const { env, coordinator } = environment();
  const response = await worker.fetch(request("/api/wallet/reconcile", "POST", {
    owner: "11111111111111111111111111111111",
    privateKey: "must-never-be-accepted"
  }), env);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /Only a public wallet owner address is accepted/);
  assert.equal((await coordinator.snapshot()).initialized, false);
});

test("wallet reconciliation is protected by the existing authenticated session", async () => {
  const { env, coordinator } = environment();
  const response = await worker.fetch(new Request("https://worker.test/api/wallet/reconcile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ owner: "11111111111111111111111111111111" })
  }), env);
  assert.equal(response.status, 401);
  assert.equal((await coordinator.snapshot()).initialized, false);
});

test("cross-origin browser requests cannot preflight or submit authenticated API actions", async () => {
  const { env } = environment();
  const preflight = await worker.fetch(new Request("https://worker.test/api/state", {
    method: "OPTIONS",
    headers: {
      Origin: "https://attacker.example",
      "Access-Control-Request-Method": "PUT",
      "Access-Control-Request-Headers": "authorization,content-type"
    }
  }), env);
  assert.equal(preflight.status, 401, "preflight must not bypass the authenticated API boundary");
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), null);

  const formPost = await worker.fetch(new Request("https://worker.test/api/wallet/reconcile", {
    method: "POST",
    headers: {
      Origin: "https://attacker.example",
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "owner=11111111111111111111111111111111"
  }), env);
  assert.equal(formPost.status, 401, "cross-site simple form posts must not reach the authenticated route");
  assert.equal(formPost.headers.get("Access-Control-Allow-Origin"), null);
});

test("wallet reconciliation rate limiter atomically allows ten requests and rejects the eleventh", async () => {
  const { authLimiter, authStorage } = environment();
  const ipHash = createHash("sha256").update("192.0.2.45").digest("hex");
  const results = await Promise.all(Array.from({ length: 12 }, () => authLimiter.reserveWalletReconcile(ipHash)));
  assert.equal(results.filter(result => result.allowed).length, 10);
  assert.equal(results.filter(result => !result.allowed).length, 2);
  assert.equal(authStorage.values.get("auth:wallet-reconcile:" + ipHash)?.count, 10);
});

test("live evidence preparation limiter atomically allows ten requests and rejects the eleventh", async () => {
  const { authLimiter, authStorage } = environment();
  const ipHash = createHash("sha256").update("192.0.2.48").digest("hex");
  const results = await Promise.all(Array.from({ length: 12 }, () => authLimiter.reserveLiveOrderEvidence(ipHash)));
  assert.equal(results.filter(result => result.allowed).length, 10);
  assert.equal(results.filter(result => !result.allowed).length, 2);
  assert.equal(authStorage.values.get("auth:live-order-evidence:" + ipHash)?.count, 10);
});

test("live-order reconciliation limiter atomically allows ten requests and rejects the eleventh", async () => {
  const { authLimiter, authStorage } = environment();
  const ipHash = createHash("sha256").update("192.0.2.46").digest("hex");
  const results = await Promise.all(Array.from({ length: 12 }, () => authLimiter.reserveLiveOrderReconcile(ipHash)));
  assert.equal(results.filter(result => result.allowed).length, 10);
  assert.equal(results.filter(result => !result.allowed).length, 2);
  assert.equal(authStorage.values.get("auth:live-order-reconcile:" + ipHash)?.count, 10);
});

test("wallet reconciliation rate limiting fails closed before any RPC request", async () => {
  const { env, coordinator } = environment();
  let limiterCalls = 0;
  env.AUTH_RATE_LIMITER = {
    idFromName: name => name,
    get: () => ({
      fetch: async (_url, init) => {
        limiterCalls += 1;
        assert.deepEqual(JSON.parse(init.body), {
          ipHash: createHash("sha256").update("192.0.2.44").digest("hex")
        });
        return new Response(JSON.stringify({ allowed: false }), {
          status: 200, headers: { "Content-Type": "application/json" }
        });
      }
    })
  };
  const originalFetch = globalThis.fetch;
  let rpcCalls = 0;
  globalThis.fetch = async () => {
    rpcCalls += 1;
    throw new Error("RPC must not be reached after rate limiting");
  };
  try {
    const response = await worker.fetch(new Request("https://worker.test/api/wallet/reconcile", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-session",
        "Content-Type": "application/json",
        "CF-Connecting-IP": "192.0.2.44"
      },
      body: JSON.stringify({ owner: "11111111111111111111111111111111" })
    }), env);
    assert.equal(response.status, 429);
    assert.equal(limiterCalls, 1);
    assert.equal(rpcCalls, 0);
    assert.equal((await coordinator.snapshot()).initialized, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("wallet reconciliation fails closed when its rate limiter is unavailable", async () => {
  const { env, coordinator } = environment();
  delete env.AUTH_RATE_LIMITER;
  const originalFetch = globalThis.fetch;
  let rpcCalls = 0;
  globalThis.fetch = async () => { rpcCalls += 1; throw new Error("RPC must not be reached"); };
  try {
    const response = await worker.fetch(new Request("https://worker.test/api/wallet/reconcile", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-session",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ owner: "11111111111111111111111111111111" })
    }), env);
    assert.equal(response.status, 503);
    assert.equal(rpcCalls, 0);
    assert.equal((await coordinator.snapshot()).initialized, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("authenticated wallet reconciliation returns mocked finalized snapshot without paper mutation", async () => {
  const { env, coordinator } = environment();
  env.SOLANA_RPC_URL = "https://rpc.mock.example";
  const before = await coordinator.snapshot();
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const payload = JSON.parse(init.body);
    calls.push(payload);
    if (payload.method === "getBalance") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: payload.id, result: {
        context: { slot: 987 }, value: 2_500_000_000
      }}), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (payload.method === "getTokenAccountsByOwner") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: payload.id, result: {
        context: { slot: 988 }, value: []
      }}), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error("Unexpected RPC method: " + payload.method);
  };
  try {
    const response = await worker.fetch(request("/api/wallet/reconcile", "POST", {
      owner: "11111111111111111111111111111111"
    }), env);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.wallet.native.amount, "2.500000000");
    assert.equal(data.wallet.commitment, "finalized");
    assert.equal(data.wallet.execution, "not-authorized");
    assert.equal(calls.length, 3);
    assert.ok(calls.every(call => ["getBalance", "getTokenAccountsByOwner"].includes(call.method)));
    assert.ok(calls.every(call => call.params.at(-1).commitment === "finalized"));
    assert.deepEqual(await coordinator.snapshot(), before);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("wallet reconciliation rejects mismatched JSON-RPC response IDs and fails closed", async () => {
  const { env, coordinator } = environment();
  const before = await coordinator.snapshot();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (_url, init) => {
    calls++;
    const payload = JSON.parse(init.body);
    return new Response(JSON.stringify({
      jsonrpc: "2.0",
      id: payload.id + 99,
      result: payload.method === "getBalance"
        ? { context: { slot: 44 }, value: 999999999 }
        : { context: { slot: 44 }, value: [] }
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const response = await worker.fetch(request("/api/wallet/reconcile", "POST", {
      owner: "11111111111111111111111111111111"
    }), env);
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /RPC reconciliation unavailable/);
    assert.equal(calls, 9); // balance and both token-program reads each exhaust three providers
    assert.deepEqual(await coordinator.snapshot(), before);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("live evidence endpoint requires authenticated session before provider or storage access", async () => {
  const { env, coordinator } = environment();
  env.LIVE_ORDER_EVIDENCE_HMAC_SECRET = "preview-only-test-secret-at-least-32-characters";
  let providerCalled = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { providerCalled = true; throw new Error("provider must not be reached"); };
  try {
    const unauthenticated = new Request("https://worker.test/api/live-order/evidence", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        idempotencyKey: "evidence-test-key-1234",
        inputMint: "So11111111111111111111111111111111111111112",
        outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
        amountAtomic: "1000000"
      })
    });
    const response = await worker.fetch(unauthenticated, env);
    assert.equal(response.status, 401);
    assert.match((await response.json()).error, /unauthorized|authentication required/i);
    assert.equal(providerCalled, false);
    assert.equal((await coordinator.snapshot()).initialized, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("live evidence endpoint fails closed when server HMAC secret is absent", async () => {
  const { env, coordinator } = environment();
  const response = await worker.fetch(request("/api/live-order/evidence", "POST", {
    idempotencyKey: "evidence-test-key-1234",
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountAtomic: "1000000"
  }), env);
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /attestation is not configured/i);
  assert.equal((await coordinator.snapshot()).initialized, false);
});

test("live evidence endpoint rate limits before calling remote providers or ledger", async () => {
  const { env } = environment();
  env.LIVE_ORDER_EVIDENCE_HMAC_SECRET = "preview-only-test-secret-at-least-32-characters";
  env.LIVE_ORDER_MAX_SLIPPAGE_BPS = "50";
  env.LIVE_ORDER_MAX_FEE_LAMPORTS = "2000000";
  const expectedIpHash = createHash("sha256").update("unknown").digest("hex");
  let limiterCalls = 0;
  let providerCalls = 0;
  let ledgerCalls = 0;
  env.AUTH_RATE_LIMITER = {
    idFromName: name => name,
    get: () => ({
      fetch: async (url, init) => {
        limiterCalls += 1;
        assert.equal(new URL(url).pathname, "/live-order-evidence-attempt");
        assert.deepEqual(JSON.parse(init.body), { ipHash: expectedIpHash });
        return new Response(JSON.stringify({ allowed: false }), {
          status: 200, headers: { "Content-Type": "application/json" }
        });
      }
    })
  };
  env.LIVE_ORDER_LEDGER = {
    idFromName: name => name,
    get: () => ({ fetch: async () => { ledgerCalls += 1; throw new Error("must not call"); } })
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { providerCalls += 1; throw new Error("providers must not be called"); };
  try {
    const response = await worker.fetch(request("/api/live-order/evidence", "POST", {
      idempotencyKey: "evidence-test-key-1234",
      inputMint: "So11111111111111111111111111111111111111112",
      outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      amountAtomic: "1000000"
    }), env);
    assert.equal(response.status, 429);
    assert.equal(limiterCalls, 1);
    assert.equal(providerCalls, 0);
    assert.equal(ledgerCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("live evidence endpoint fails closed when its global rate limiter is unavailable", async () => {
  const { env } = environment();
  env.LIVE_ORDER_EVIDENCE_HMAC_SECRET = "preview-only-test-secret-at-least-32-characters";
  env.LIVE_ORDER_MAX_SLIPPAGE_BPS = "50";
  env.LIVE_ORDER_MAX_FEE_LAMPORTS = "2000000";
  env.LIVE_ORDER_LEDGER = { idFromName: name => name, get: () => ({ fetch: async () => { throw new Error("ledger must not be reached"); } }) };
  delete env.AUTH_RATE_LIMITER;
  let providerCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { providerCalls += 1; throw new Error("providers must not be called"); };
  try {
    const response = await worker.fetch(request("/api/live-order/evidence", "POST", {
      idempotencyKey: "evidence-test-key-1234",
      inputMint: "So11111111111111111111111111111111111111112",
      outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      amountAtomic: "1000000"
    }), env);
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /rate limiter unavailable/i);
    assert.equal(providerCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("live evidence endpoint rejects unexpected client evidence fields before provider access", async () => {
  const { env, coordinator } = environment();
  env.LIVE_ORDER_EVIDENCE_HMAC_SECRET = "preview-only-test-secret-at-least-32-characters";
  env.LIVE_ORDER_MAX_SLIPPAGE_BPS = "50";
  env.LIVE_ORDER_MAX_FEE_LAMPORTS = "2000000";
  env.LIVE_ORDER_LEDGER = { idFromName: name => name, get: () => ({ fetch: async () => { throw new Error("ledger must not be reached"); } }) };
  let providerCalled = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    providerCalled = true;
    throw new Error("Provider must not be called for malformed client input");
  };
  try {
    const response = await worker.fetch(request("/api/live-order/evidence", "POST", {
      idempotencyKey: "evidence-test-key-1234",
      inputMint: "So11111111111111111111111111111111111111112",
      outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      amountAtomic: "1000000",
      riskEvidence: { passed: true },
      quote: { trusted: true }
    }), env);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Invalid evidence request fields/);
    assert.equal(providerCalled, false);
    assert.equal((await coordinator.snapshot()).initialized, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});



test("live evidence endpoint requires explicit wallet owner before provider or ledger access", async () => {
  const { env } = environment();
  env.LIVE_ORDER_EVIDENCE_HMAC_SECRET = "preview-only-test-secret-at-least-32-characters";
  env.LIVE_ORDER_MAX_SLIPPAGE_BPS = "50";
  env.LIVE_ORDER_MAX_FEE_LAMPORTS = "2000000";
  let providerCalls = 0;
  let ledgerCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { providerCalls++; throw new Error("providers must not be reached"); };
  env.LIVE_ORDER_LEDGER = {
    idFromName: name => name,
    get: () => ({ fetch: async () => { ledgerCalls++; throw new Error("ledger must not be reached"); } })
  };
  try {
    const response = await worker.fetch(request("/api/live-order/evidence", "POST", {
      idempotencyKey: "evidence-owner-required-001",
      inputMint: "So11111111111111111111111111111111111111112",
      outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      amountAtomic: "1000000"
    }), env);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Invalid evidence request fields/);
    assert.equal(providerCalls, 0);
    assert.equal(ledgerCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("live evidence endpoint checks current wallet/session proof before provider access", async () => {
  const { env } = environment();
  env.LIVE_ORDER_EVIDENCE_HMAC_SECRET = "preview-only-test-secret-at-least-32-characters";
  env.LIVE_ORDER_MAX_SLIPPAGE_BPS = "50";
  env.LIVE_ORDER_MAX_FEE_LAMPORTS = "2000000";
  let providerCalls = 0;
  let forwarded;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { providerCalls++; throw new Error("providers must not be reached"); };
  env.LIVE_ORDER_LEDGER = {
    idFromName: name => name,
    get: () => ({
      fetch: async (input, init) => {
        forwarded = { path: new URL(input).pathname, body: JSON.parse(init.body) };
        return new Response(JSON.stringify({ ok: true, verified: false }), {
          status: 200, headers: { "Content-Type": "application/json" }
        });
      }
    })
  };
  try {
    const response = await worker.fetch(request("/api/live-order/evidence", "POST", {
      idempotencyKey: "evidence-proof-required-001",
      owner: "11111111111111111111111111111111",
      inputMint: "So11111111111111111111111111111111111111112",
      outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      amountAtomic: "1000000"
    }), env);
    assert.equal(response.status, 403);
    assert.match((await response.json()).error, /wallet ownership proof/i);
    assert.equal(forwarded.path, "/wallet-ownership-status");
    assert.equal(forwarded.body.owner, "11111111111111111111111111111111");
    assert.equal(forwarded.body.sessionBinding, createHash("sha256").update("test-session").digest("hex"));
    assert.equal(providerCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("live-order reconciliation requires an authenticated session and forwards only bounded identifiers", async () => {
  const { env } = environment();
  let forwarded;
  env.LIVE_ORDER_LEDGER = {
    idFromName: name => name,
    get: () => ({
      fetch: async (url, init) => {
        forwarded = { url, init, body: JSON.parse(init.body) };
        return new Response(JSON.stringify({
          ok: true, reconciliation: { ok: true, pending: true, version: 4 }
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
    })
  };
  const body = { orderId: "reconcile-order-1234", expectedVersion: 4 };
  const unauthenticated = await worker.fetch(new Request(
    "https://worker.test/api/live-order/reconcile",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
  ), env);
  assert.equal(unauthenticated.status, 401);
  assert.equal(forwarded, undefined);

  const response = await worker.fetch(request("/api/live-order/reconcile", "POST", body), env);
  assert.equal(response.status, 200);
  assert.equal(forwarded.url, "https://live-order-ledger.internal/reconcile");
  assert.deepEqual(forwarded.body, body);
  assert.equal(forwarded.init.method, "POST");
});

test("live-order reconciliation is throttled by IP before Durable Object access", async () => {
  const { env } = environment();
  let ledgerCalls = 0;
  let limiterCalls = 0;
  const expectedIpHash = createHash("sha256").update("192.0.2.47").digest("hex");
  env.AUTH_RATE_LIMITER = {
    idFromName: name => name,
    get: () => ({
      fetch: async (url, init) => {
        limiterCalls += 1;
        assert.equal(new URL(url).pathname, "/live-order-reconcile-attempt");
        assert.deepEqual(JSON.parse(init.body), { ipHash: expectedIpHash });
        return new Response(JSON.stringify({ allowed: false }), {
          status: 200, headers: { "Content-Type": "application/json" }
        });
      }
    })
  };
  env.LIVE_ORDER_LEDGER = {
    idFromName: name => name,
    get: () => ({ fetch: async () => { ledgerCalls += 1; throw new Error("must not call"); } })
  };
  const response = await worker.fetch(new Request(
    "https://worker.test/api/live-order/reconcile",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer test-session",
        "Content-Type": "application/json",
        "CF-Connecting-IP": "192.0.2.47"
      },
      body: JSON.stringify({ orderId: "reconcile-order-1234", expectedVersion: 4 })
    }
  ), env);
  assert.equal(response.status, 429);
  assert.equal(limiterCalls, 1);
  assert.equal(ledgerCalls, 0);
});

test("live-order reconciliation fails closed when its global rate limiter is unavailable", async () => {
  const { env } = environment();
  delete env.AUTH_RATE_LIMITER;
  let ledgerCalls = 0;
  env.LIVE_ORDER_LEDGER = {
    idFromName: name => name,
    get: () => ({ fetch: async () => { ledgerCalls += 1; throw new Error("must not call"); } })
  };
  const response = await worker.fetch(request("/api/live-order/reconcile", "POST", {
    orderId: "reconcile-order-1234", expectedVersion: 4
  }), env);
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /rate limiter unavailable/i);
  assert.equal(ledgerCalls, 0);
});

test("live-order reconciliation rejects extra fields before Durable Object access", async () => {
  const { env } = environment();
  let called = false;
  env.LIVE_ORDER_LEDGER = {
    idFromName: name => name,
    get: () => ({ fetch: async () => { called = true; throw new Error("must not call"); } })
  };
  const response = await worker.fetch(request("/api/live-order/reconcile", "POST", {
    orderId: "reconcile-order-1234", expectedVersion: 1, signature: "client-controlled"
  }), env);
  assert.equal(response.status, 400);
  assert.equal(called, false);
});


test("live-order reconciliation fails closed for unavailable ledger binding and malformed request envelope", async () => {
  const { env } = environment();
  const body = { orderId: "reconcile-order-1234", expectedVersion: 4 };

  const missingBinding = await worker.fetch(request("/api/live-order/reconcile", "POST", body), env);
  assert.equal(missingBinding.status, 503);
  assert.match((await missingBinding.json()).error, /ledger binding is unavailable/i);

  let ledgerCalls = 0;
  env.LIVE_ORDER_LEDGER = {
    idFromName: name => name,
    get: () => ({ fetch: async () => {
      ledgerCalls += 1;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    } })
  };

  const wrongContentType = await worker.fetch(new Request(
    "https://worker.test/api/live-order/reconcile",
    { method: "POST", headers: { Authorization: "Bearer test-session", "Content-Type": "text/plain" }, body: "{}" }
  ), env);
  assert.equal(wrongContentType.status, 415);

  const extraFields = await worker.fetch(request("/api/live-order/reconcile", "POST", {
    ...body, signature: "client-controlled"
  }), env);
  assert.equal(extraFields.status, 400);

  assert.equal(ledgerCalls, 0);
});

test("live-order reconciliation rejects oversized and malformed declared request lengths before ledger access", async () => {
  const { env } = environment();
  let ledgerCalls = 0;
  env.LIVE_ORDER_LEDGER = {
    idFromName: name => name,
    get: () => ({ fetch: async () => {
      ledgerCalls += 1;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    } })
  };

  for (const contentLength of ["not-a-number", "1025"]) {
    const response = await worker.fetch(new Request(
      "https://worker.test/api/live-order/reconcile",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer test-session",
          "Content-Type": "application/json",
          "Content-Length": contentLength
        },
        body: JSON.stringify({ orderId: "reconcile-order-1234", expectedVersion: 1 })
      }
    ), env);
    assert.equal(response.status, 413);
  }
  assert.equal(ledgerCalls, 0);
});


test("live-order reconciliation denies access when the session store is unavailable", async () => {
  const { env } = environment();
  delete env.BOT_STATE;
  let ledgerCalls = 0;
  env.LIVE_ORDER_LEDGER = {
    idFromName: name => name,
    get: () => ({ fetch: async () => {
      ledgerCalls += 1;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    } })
  };

  const response = await worker.fetch(request("/api/live-order/reconcile", "POST", {
    orderId: "reconcile-order-1234",
    expectedVersion: 4
  }), env);
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /authentication service unavailable/i);
  assert.equal(ledgerCalls, 0);
});


test("live-order reconciliation rejects expired sessions before Durable Object access", async () => {
  const { env } = environment();
  env.BOT_STATE.get = async key => {
    if (key.startsWith("session:")) return { expiresAt: Date.now() - 1 };
    return null;
  };
  let ledgerCalls = 0;
  env.LIVE_ORDER_LEDGER = {
    idFromName: name => name,
    get: () => ({ fetch: async () => {
      ledgerCalls += 1;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    } })
  };

  const response = await worker.fetch(request("/api/live-order/reconcile", "POST", {
    orderId: "reconcile-order-1234",
    expectedVersion: 4
  }), env);
  assert.equal(response.status, 401);
  assert.equal(ledgerCalls, 0);
});


test("live-order reconciliation rejects stale authentication generations before Ledger access", async () => {
  const { env } = environment();
  const values = new Map([
    ["session:stale-reconciliation-session", { expiresAt: Date.now() + 60_000, authVersion: 4 }],
    ["admin_profile", { authVersion: 5 }]
  ]);
  env.BOT_STATE.get = async (key, type) => {
    const value = values.get(key);
    if (value == null) return null;
    return type === "json" ? value : JSON.stringify(value);
  };
  let ledgerCalls = 0;
  env.LIVE_ORDER_LEDGER = {
    idFromName: name => name,
    get: () => ({ fetch: async () => {
      ledgerCalls += 1;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    } })
  };

  const response = await worker.fetch(new Request(
    "https://worker.test/api/live-order/reconcile",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer stale-reconciliation-session",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ orderId: "reconcile-order-1234", expectedVersion: 4 })
    }
  ), env);
  assert.equal(response.status, 401);
  assert.equal(ledgerCalls, 0);
});


test("TOTP activation preserves retry limits and releases its claim after profile persistence failure", async () => {
  const { env, authStorage } = environment();
  const secret = "JBSWY3DPEHPK3PXP";
  const profile = {
    authVersion: 0,
    totpEnabled: false,
    pendingTotpSecret: secret,
    pendingTotpAt: Date.now()
  };
  const ip = "192.0.2.99";
  const ipHash = createHash("sha256").update(ip).digest("hex");
  let failProfileWrite = true;
  let storedProfile = structuredClone(profile);
  env.BOT_STATE.get = async key => {
    if (key === "session:test-session") {
      return { expiresAt: Date.now() + 60_000, authVersion: 0 };
    }
    if (key === "admin_profile") return structuredClone(storedProfile);
    return null;
  };
  env.BOT_STATE.put = async (key, value) => {
    if (key === "admin_profile") {
      if (failProfileWrite) throw new Error("simulated profile KV write failure");
      storedProfile = JSON.parse(value);
    }
  };

  const code = await totpCodeForTest(secret);
  const confirm = () => worker.fetch(new Request("https://worker.test/api/totp/confirm", {
    method: "POST",
    headers: {
      Authorization: "Bearer test-session",
      "Content-Type": "application/json",
      "CF-Connecting-IP": ip
    },
    body: JSON.stringify({ code })
  }), env);

  const failed = await confirm();
  assert.equal(failed.status, 503);
  assert.equal(storedProfile.totpEnabled, false);
  assert.equal(storedProfile.pendingTotpSecret, secret);
  assert.equal(storedProfile.backupHash, undefined);
  assert.equal(authStorage.values.get("auth:totp-setup:" + ipHash)?.count, 1,
    "failed persistence must not clear the setup attempt counter");
  const secretHash = createHash("sha256").update(secret).digest("hex");
  assert.equal(authStorage.values.has("auth:totp-setup-claim:" + secretHash), false,
    "failed persistence must release the one-time setup claim");

  failProfileWrite = false;
  const recovered = await confirm();
  assert.equal(recovered.status, 200);
  const result = await recovered.json();
  assert.equal(typeof result.backupCode, "string");
  assert.equal(storedProfile.totpEnabled, true);
  assert.equal(storedProfile.totpSecret, secret);
  assert.equal(storedProfile.pendingTotpSecret, undefined);
  assert.equal(storedProfile.authVersion, 1);
  assert.equal(authStorage.values.has("auth:totp-setup:" + ipHash), false,
    "setup attempts are cleared only after the durable profile commit");
  assert.equal(authStorage.values.has("auth:totp-setup-claim:" + secretHash), true);
});


test("TOTP setup confirmation returns 503 when the authenticated profile store fails", async () => {
  const { env, authStorage } = environment();
  let profileReads = 0;
  env.BOT_STATE.get = async key => {
    if (key === "session:test-session") {
      return { expiresAt: Date.now() + 60_000, authVersion: 0 };
    }
    if (key === "admin_profile") {
      profileReads += 1;
      if (profileReads === 1) return { authVersion: 0, totpEnabled: false };
      throw new Error("simulated profile KV outage");
    }
    return null;
  };
  let profileWrites = 0;
  env.BOT_STATE.put = async () => { profileWrites += 1; };

  const response = await worker.fetch(new Request("https://worker.test/api/totp/confirm", {
    method: "POST",
    headers: { Authorization: "Bearer test-session", "Content-Type": "application/json" },
    body: JSON.stringify({ code: "123456" })
  }), env);

  assert.equal(response.status, 503);
  assert.equal(typeof (await response.json()).error, "string");
  assert.equal(profileReads, 2, "the outage occurs on the confirmation route's profile read");
  assert.equal(profileWrites, 0, "confirmation must not persist MFA state after a profile read failure");
  assert.equal(authStorage.values.size, 0, "confirmation must not consume setup attempts or claims");
});


test("TOTP setup confirmation bounds JSON and validates the exact code schema before MFA storage access", async () => {
  const { env, authStorage } = environment();
  let profileReads = 0;
  env.BOT_STATE.get = async (key, type) => {
    if (key === "session:test-session") {
      const session = { expiresAt: Date.now() + 60_000, authVersion: 0 };
      return type === "json" ? session : JSON.stringify(session);
    }
    if (key === "admin_profile") {
      profileReads += 1;
      const profile = { authVersion: 0, totpEnabled: false };
      return type === "json" ? profile : JSON.stringify(profile);
    }
    return null;
  };

  const oversized = await worker.fetch(new Request("https://worker.test/api/totp/confirm", {
    method: "POST",
    headers: { Authorization: "Bearer test-session", "Content-Type": "application/json" },
    body: JSON.stringify({ code: "123456", padding: "x".repeat(1100) })
  }), env);
  assert.equal(oversized.status, 413);
  assert.equal(profileReads, 1, "oversized body must be rejected before reading MFA profile");
  assert.equal(authStorage.values.size, 0, "oversized body must not consume MFA attempts");

  const wrongType = await worker.fetch(new Request("https://worker.test/api/totp/confirm", {
    method: "POST",
    headers: { Authorization: "Bearer test-session", "Content-Type": "text/plain" },
    body: JSON.stringify({ code: "123456" })
  }), env);
  assert.equal(wrongType.status, 415);
  assert.equal(profileReads, 2, "wrong content type must be rejected before reading MFA profile");
  assert.equal(authStorage.values.size, 0);

  const extraField = await worker.fetch(new Request("https://worker.test/api/totp/confirm", {
    method: "POST",
    headers: { Authorization: "Bearer test-session", "Content-Type": "application/json" },
    body: JSON.stringify({ code: "123456", enabled: true })
  }), env);
  assert.equal(extraField.status, 400);
  assert.equal(profileReads, 3, "unexpected fields must be rejected before reading MFA profile");
  assert.equal(authStorage.values.size, 0);
});

test("login and MFA endpoints reject oversized or malformed request envelopes before storage access", async () => {
  for (const path of ["/api/login", "/api/login/totp"]) {
    const { env, authStorage } = environment();
    let stateReads = 0;
    const originalGet = env.BOT_STATE.get;
    env.BOT_STATE.get = async (...args) => {
      stateReads += 1;
      return originalGet(...args);
    };
    const oversizedBody = path === "/api/login"
      ? { password: "x".repeat(1100) }
      : { challengeId: "test-challenge", code: "123456", padding: "x".repeat(1100) };
    const oversized = await worker.fetch(new Request("https://worker.test" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(oversizedBody)
    }), env);
    assert.equal(oversized.status, 413, path + " must reject oversized JSON");

    const malformedLength = await worker.fetch(new Request("https://worker.test" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": "not-a-number" },
      body: "{}"
    }), env);
    assert.equal(malformedLength.status, 413, path + " must reject malformed Content-Length");

    const wrongContentType = await worker.fetch(new Request("https://worker.test" + path, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "{}"
    }), env);
    assert.equal(wrongContentType.status, 415, path + " must require JSON");
    assert.equal(stateReads, 0, path + " must validate the envelope before KV access");
    assert.equal(authStorage.values.size, 0, path + " must not consume rate-limit attempts");
  }
});


test("Worker keeps live-order sell, sign, execute, and submit routes unavailable without accessing signer or ledger", async () => {
  const { env, coordinator, touchedKvKeys } = environment();
  let ledgerCalls = 0;
  let signerAccesses = 0;
  env.LIVE_ORDER_LEDGER = {
    idFromName: name => name,
    get: () => ({ fetch: async () => { ledgerCalls++; throw new Error("live execution route must not reach ledger"); } })
  };
  Object.defineProperty(env, "SOLANA_SIGNER", {
    configurable: true,
    get() {
      signerAccesses++;
      throw new Error("Unavailable live-order routes must never access signing capability");
    }
  });
  for (const path of [
    "/api/live-order/sell",
    "/api/live-order/sign",
    "/api/live-order/execute",
    "/api/live-order/submit"
  ]) {
    const response = await worker.fetch(request(path, "POST", {
      orderId: "route-denial-test-0001",
      amountAtomic: "1000",
      signature: "client-controlled"
    }), env);
    assert.equal(response.status, 404, path + " must remain unavailable");
    assert.deepEqual(await response.json(), { error: "Not found" });
  }
  assert.equal(signerAccesses, 0, "unavailable execution routes must never inspect the signer binding");
  assert.equal(ledgerCalls, 0, "unavailable execution routes must never reach the ledger");
  assert.equal((await coordinator.snapshot()).initialized, false, "route probes must not mutate paper state");
  assert.deepEqual(touchedKvKeys, Array.from({ length: 4 }, () => [["get", "session:test-session"], ["get", "admin_profile"]]).flat(), "each authenticated route probe may read only the session and auth profile");
});

test("dashboard HTML responses include baseline browser security headers", async () => {
  const env = {
    ASSETS: {
      fetch: async () => new Response("<!doctype html><html><body><script>window.dashboardProbe = true;</script><script data-probe=\"second\">window.secondProbe = true;</script><script src=\"/dashboard.js\"></script>dashboard</body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html" }
      })
    },
    BUILD_ID: "security-header-test"
  };
  const response = await worker.fetch(new Request("https://worker.test/"), env);
  assert.equal(response.status, 200);
  const csp = response.headers.get("Content-Security-Policy") || "";
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self' 'nonce-([a-f0-9]{32})'/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline|unsafe-eval/);
  assert.match(response.headers.get("Content-Security-Policy") || "", /object-src 'none'/);
  assert.match(csp, /connect-src 'self' https:\/\/solana\.drpc\.org https:\/\/api\.mainnet-beta\.solana\.com https:\/\/solana-rpc\.publicnode\.com https:\/\/api\.dexscreener\.com https:\/\/api\.rugcheck\.xyz/);
  assert.doesNotMatch(csp, /connect-src[^;]*https:\s*;/, "browser API connections must not allow every HTTPS origin");
  const html = await response.text();
  const nonce = csp.match(/nonce-([a-f0-9]{32})/)[1];
  const scriptTags = [...html.matchAll(/<script\b([^>]*)>/gi)].map(match => match[1]);
  assert.equal(scriptTags.length, 3);
  const inlineScripts = scriptTags.filter(attributes => !/\bsrc\s*=/i.test(attributes));
  assert.equal(inlineScripts.length, 2);
  for (const attributes of inlineScripts) {
    assert.ok(attributes.includes('nonce="' + nonce + '"'), "every inline script must receive the CSP nonce");
  }
  assert.ok(html.includes('<script nonce="' + nonce + '">window.dashboardProbe = true;</script>'));
  assert.ok(html.includes('<script data-probe="second" nonce="' + nonce + '">window.secondProbe = true;</script>'));
  assert.match(html, /<script src="\/dashboard\.js"><\/script>/);
  const secondResponse = await worker.fetch(new Request("https://worker.test/"), env);
  const secondCsp = secondResponse.headers.get("Content-Security-Policy") || "";
  const secondNonce = secondCsp.match(/nonce-([a-f0-9]{32})/)[1];
  assert.notEqual(secondNonce, nonce, "each dashboard response must receive a fresh nonce");
  assert.equal(response.headers.get("Cache-Control"), "no-store, no-cache, must-revalidate, max-age=0");
  assert.equal(response.headers.get("X-Frame-Options"), "DENY");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(response.headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");
  assert.equal(response.headers.get("Permissions-Policy"), "camera=(), microphone=(), geolocation=()");
});


test("wallet reconciliation rejects oversized request streams before buffering or RPC access", async () => {
  const { env, touchedKvKeys } = environment();
  const response = await worker.fetch(
    request("/api/wallet/reconcile", "POST", { owner: "A".repeat(200) }),
    env
  );
  assert.equal(response.status, 413);
  assert.match((await response.json()).error, /too large/i);
  assert.ok(touchedKvKeys.some(([operation, key]) => operation === "get" && key === "session:test-session"));
});

test("live-order execute endpoint remains absent and cannot touch signing or submission bindings", async () => {
  const { env } = environment();
  let ledgerAccesses = 0;
  let outboundFetches = 0;
  Object.defineProperty(env, "LIVE_ORDER_LEDGER", {
    configurable: true,
    get() {
      ledgerAccesses++;
      return {
        idFromName: () => "unexpected",
        get: () => ({
          fetch: async () => {
            outboundFetches++;
            return new Response(JSON.stringify({ ok: true }));
          }
        })
      };
    }
  });
  Object.defineProperty(env, "SOLANA_SIGNER", {
    configurable: true,
    get() {
      throw new Error("Signing binding must never be accessed by an absent execute route");
    }
  });
  const response = await worker.fetch(
    request("/api/live-order/execute", "POST", {
      orderId: "live-execute-route-must-not-exist-0001",
      transactionBase64: "AQ=="
    }),
    env
  );
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "Not found" });
  assert.equal(ledgerAccesses, 0);
  assert.equal(outboundFetches, 0);
});


test("wallet ownership challenge API requires an authenticated session and a durable ledger", async () => {
  const unauthEnv = environment().env;
  const unauth = await worker.fetch(new Request("https://worker.test/api/wallet/ownership/challenge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ owner: "11111111111111111111111111111111" })
  }), unauthEnv);
  assert.equal(unauth.status, 401);

  const { env } = environment();
  const secret = "wallet-ownership-worker-route-secret-at-least-32-bytes";
  const ledgerStorage = new MemoryStorage();
  const ledger = new LiveOrderLedgerObject({ storage: ledgerStorage }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret,
    WALLET_OWNERSHIP_DOMAIN: "bot.example.com"
  });
  env.LIVE_ORDER_LEDGER = {
    idFromName: name => name,
    get: () => ({ fetch: (input, init) => ledger.fetch(new Request(input, init)) })
  };
  const response = await worker.fetch(request(
    "/api/wallet/ownership/challenge", "POST",
    { owner: "11111111111111111111111111111111" }
  ), env);
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.ok, true);
  assert.equal(result.challenge.status, "pending");
  const persistedChallenge = [...ledgerStorage.values.entries()]
    .find(([key]) => key.startsWith("wallet-ownership-challenge:v1:"))?.[1];
  assert.equal(
    persistedChallenge.sessionBinding,
    createHash("sha256").update("test-session").digest("hex")
  );
  assert.notEqual(persistedChallenge.sessionBinding, "test-session");
  assert.match(result.message, /does not authorize transactions/);
  const status = await worker.fetch(request(
    "/api/wallet/ownership/status", "POST",
    { owner: "11111111111111111111111111111111" }
  ), env);
  assert.equal(status.status, 200);
  assert.equal((await status.json()).verified, false);
});

test("wallet ownership API rejects secret-like fields before Durable Object access", async () => {
  const { env } = environment();
  let touched = false;
  env.LIVE_ORDER_LEDGER = {
    idFromName: () => "ledger",
    get: () => ({ fetch: async () => { touched = true; return new Response("{}"); } })
  };
  const response = await worker.fetch(request(
    "/api/wallet/ownership/challenge", "POST",
    { owner: "11111111111111111111111111111111", privateKey: "never-accept" }
  ), env);
  assert.equal(response.status, 400);
  assert.equal(touched, false);
});


test("wallet-bound budget API derives session binding from the authenticated bearer token", async () => {
  const { env } = environment();
  const calls = [];
  env.LIVE_ORDER_LEDGER = {
    idFromName: name => name,
    get: () => ({
      fetch: async (input, init) => {
        calls.push({ path: new URL(input).pathname, body: JSON.parse(init.body) });
        return new Response(JSON.stringify({
          ok: true, budget: { ok: true }, execution: "not-authorized"
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
    })
  };
  const owner = "11111111111111111111111111111111";
  const reservationId = "worker-wallet-budget-0001";
  const reserve = await worker.fetch(request(
    "/api/live-order/budget/reserve", "POST",
    { owner, reservationId, amountLamports: "100000000", feeLamports: "1000000" }
  ), env);
  assert.equal(reserve.status, 200);
  assert.equal((await reserve.json()).execution, "not-authorized");
  assert.equal(calls[0].path, "/reserve-budget");
  assert.equal(calls[0].body.owner, owner);
  assert.equal(calls[0].body.sessionBinding,
    createHash("sha256").update("test-session").digest("hex"));
  assert.equal(calls[0].body.sessionBinding.includes("test-session"), false);

  const release = await worker.fetch(request(
    "/api/live-order/budget/release", "POST",
    { owner, reservationId }
  ), env);
  assert.equal(release.status, 200);
  assert.equal(calls[1].path, "/release-budget");
  assert.equal(calls[1].body.sessionBinding, calls[0].body.sessionBinding);
});

test("wallet-bound budget API rejects unauthenticated and client-forged session bindings", async () => {
  const { env } = environment();
  let ledgerCalls = 0;
  env.LIVE_ORDER_LEDGER = {
    idFromName: () => "ledger",
    get: () => ({ fetch: async () => {
      ledgerCalls += 1;
      return new Response(JSON.stringify({ ok: true }));
    } })
  };
  const unauthenticated = await worker.fetch(new Request(
    "https://worker.test/api/live-order/budget/reserve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        owner: "11111111111111111111111111111111",
        reservationId: "worker-wallet-budget-0002",
        amountLamports: "100000000", feeLamports: "1000000"
      })
    }
  ), env);
  assert.equal(unauthenticated.status, 401);

  const forged = await worker.fetch(request(
    "/api/live-order/budget/reserve", "POST", {
      owner: "11111111111111111111111111111111",
      reservationId: "worker-wallet-budget-0003",
      amountLamports: "100000000", feeLamports: "1000000",
      sessionBinding: "a".repeat(64)
    }
  ), env);
  assert.equal(forged.status, 400);
  assert.equal(ledgerCalls, 0);
});


test("wallet budget rate limiter enforces its bounded request window", async () => {
  const storage = new MemoryStorage();
  const limiter = new MfaRateLimiter({ storage });
  const ipHash = createHash("sha256").update("budget-test-ip").digest("hex");
  for (let i = 0; i < 10; i++) {
    const response = await limiter.fetch(new Request("https://auth-rate-limit.internal/live-order-budget-attempt", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ipHash })
    }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).allowed, true);
  }
  const blocked = await limiter.fetch(new Request("https://auth-rate-limit.internal/live-order-budget-attempt", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ipHash })
  }));
  assert.equal(blocked.status, 200);
  assert.equal((await blocked.json()).allowed, false);
});


test("coordinator route derives minimum output from server-attested quote and authenticated session", async () => {
  const { env } = environment();
  const secret = "coordinator-route-test-secret-at-least-32-bytes";
  env.LIVE_ORDER_EVIDENCE_HMAC_SECRET = secret;
  env.LIVE_ORDER_MAX_SLIPPAGE_BPS = "50";
  env.LIVE_ORDER_MAX_FEE_LAMPORTS = "2000000";
  let forwarded;
  env.LIVE_ORDER_LEDGER = {
    idFromName: name => name,
    get: () => ({
      fetch: async (input, init) => {
        forwarded = { path: new URL(input).pathname, body: JSON.parse(init.body) };
        return new Response(JSON.stringify({
          ok: true, reservation: { duplicate: false }, execution: "not-authorized"
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
    })
  };
  const now = Date.now();
  const binding = {
    idempotencyKey: "coordinator-route-order-0001",
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountAtomic: "100000000",
    owner: "11111111111111111111111111111111"
  };
  const attestation = await createOrderEvidenceAttestation({
    binding,
    quote: {
      provider: "jupiter-swap-v2",
      inputMint: binding.inputMint,
      outputMint: binding.outputMint,
      inputAmountAtomic: binding.amountAtomic,
      outputAmountAtomic: "1000000000",
      fetchedAt: now,
      evidenceClass: "provider-response-unverified"
    },
    risk: {
      passed: true,
      mint: binding.outputMint,
      checkedAt: now,
      riskSource: "worker-inspectMint",
      riskSummary: { rugScore: 10, largestHolderPct: 5, topTenHolderPct: 20 }
    },
    secret,
    now
  });
  const response = await worker.fetch(request(
    "/api/live-order/coordinator/reserve", "POST",
    { ...binding, attestation }
  ), env);
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(forwarded.path, "/reserve-coordinated-order");
  assert.equal(forwarded.body.record.settlementBinding.minimumOutputAtomic, "995000000");
  assert.equal(forwarded.body.record.settlementBinding.maxFeeLamports, "2000000");
  assert.equal(forwarded.body.budget.owner, "11111111111111111111111111111111");
  assert.equal(forwarded.body.record.settlementBinding.owner, binding.owner);
  assert.equal(forwarded.body.budget.sessionBinding,
    createHash("sha256").update("test-session").digest("hex"));
  assert.equal(result.policy.maxSlippageBps, 50);
  assert.equal(result.execution, "not-authorized");
});

test("coordinator route fails closed when the server slippage policy is missing", async () => {
  const { env } = environment();
  env.LIVE_ORDER_EVIDENCE_HMAC_SECRET = "coordinator-route-test-secret-at-least-32-bytes";
  env.LIVE_ORDER_LEDGER = { idFromName: name => name, get: () => ({ fetch: async () => {
    throw new Error("ledger must not be reached");
  } }) };
  const response = await worker.fetch(request(
    "/api/live-order/coordinator/reserve", "POST", {
      idempotencyKey: "coordinator-route-order-0002",
      inputMint: "So11111111111111111111111111111111111111112",
      outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      amountAtomic: "100000000",
      owner: "11111111111111111111111111111111",
      attestation: {}
    }
  ), env);
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /slippage or fee policy/i);
});


test("authenticated Worker reconciliation route reaches the production ledger Durable Object and fails closed for an unknown order", async () => {
  const { env } = environment();
  const ledgerStorage = new MemoryStorage();
  const ledger = new LiveOrderLedgerObject(
    { storage: ledgerStorage },
    { LIVE_ORDER_EVIDENCE_HMAC_SECRET: "worker-do-integration-test-secret-at-least-32-characters" }
  );
  // This integration test targets the Worker-to-ledger boundary. Keep the
  // independent rate-limiter behavior covered by its dedicated tests.
  env.AUTH_RATE_LIMITER = {
    idFromName: name => name,
    get: () => ({
      fetch: async (input, init) => {
        assert.equal(new URL(input).pathname, "/live-order-reconcile-attempt");
        assert.match(JSON.parse(init.body).ipHash, /^[a-f0-9]{64}$/);
        return new Response(JSON.stringify({ allowed: true }), {
          status: 200, headers: { "Content-Type": "application/json" }
        });
      }
    })
  };
  let forwarded = 0;
  env.LIVE_ORDER_LEDGER = {
    idFromName: name => name,
    get: () => ({
      fetch: (input, init) => {
        forwarded += 1;
        return ledger.fetch(new Request(input, init));
      }
    })
  };

  const unauthenticated = await worker.fetch(new Request("https://worker.test/api/live-order/reconcile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ orderId: "integration-route-order-0001", expectedVersion: 1 })
  }), env);
  assert.equal(unauthenticated.status, 401);
  assert.equal(forwarded, 0);
  assert.equal(await ledgerStorage.get("live-order:integration-route-order-0001"), undefined);

  const authenticated = await worker.fetch(request("/api/live-order/reconcile", "POST", {
    orderId: "integration-route-order-0001",
    expectedVersion: 1
  }), env);
  assert.equal(authenticated.status, 400);
  assert.match((await authenticated.json()).reason, /order not found/i);
  assert.equal(forwarded, 1);
  assert.equal(await ledgerStorage.get("live-order:integration-route-order-0001"), undefined);
});
