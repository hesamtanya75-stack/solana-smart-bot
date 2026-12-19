import test from "node:test";
import assert from "node:assert/strict";
import worker, { PaperStateCoordinator } from "./worker.js";

class MemoryKV {
  constructor(entries = []) { this.values = new Map(entries); }
  async get(key, type) {
    const value = this.values.get(key);
    if (value === undefined) return null;
    if (type === "json" && typeof value === "string") return JSON.parse(value);
    return value;
  }
  async put(key, value) { this.values.set(key, value); }
  async delete(key) { this.values.delete(key); }
}
class MemoryStorage {
  constructor() { this.values = new Map(); this.tail = Promise.resolve(); }
  async get(key) { return structuredClone(this.values.get(key)); }
  async transaction(callback) {
    let release;
    const prior = this.tail;
    this.tail = new Promise(resolve => { release = resolve; });
    await prior;
    const draft = new Map([...this.values].map(([key, value]) => [key, structuredClone(value)]));
    const txn = {
      get: async key => structuredClone(draft.get(key)),
      put: async (key, value) => draft.set(key, structuredClone(value))
    };
    try {
      const result = await callback(txn);
      this.values = draft;
      return result;
    } finally { release(); }
  }
}
function makeEnv({ mfa = false } = {}) {
  const token = "12345678-1234-1234-1234-123456789abc";
  const now = Date.now();
  const kv = new MemoryKV([
    ["session:" + token, JSON.stringify({
      expiresAt: now + 60_000, authVersion: 3,
      ...(mfa ? { mfaVerified: true, mfaVerifiedAt: now } : {})
    })],
    ["admin_profile", JSON.stringify({ authVersion: 3, totpEnabled: true })]
  ]);
  const coordinator = new PaperStateCoordinator({ storage: new MemoryStorage() });
  const binding = {
    idFromName(name) { assert.equal(name, "paper-state"); return "paper-state-id"; },
    get(id) {
      assert.equal(id, "paper-state-id");
      return { fetch: (input, init) => coordinator.fetch(input instanceof Request ? input : new Request(input, init)) };
    }
  };
  return { token, env: { BOT_STATE: kv, PAPER_STATE_COORDINATOR: binding } };
}
async function call(env, token, path, { method = "GET", body, headers = {} } = {}) {
  const request = new Request("https://bot.example" + path, {
    method,
    headers: { Authorization: "Bearer " + token, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const response = await worker.fetch(request, env);
  return { status: response.status, data: await response.json() };
}
const mint = "So11111111111111111111111111111111111111112";
const legacyState = {
  balance: 95,
  trades: [{ mint, amount: 5, tokens: 2.5, buyPrice: 2, sold: false }],
  autoEnabled: false, paused: false, scannedMints: [], deferredMints: [],
  lastRunAt: null, lastMessage: "legacy", lastScanReport: [], updatedAt: null
};

test("Worker rejects PUT /api/state instead of accepting balance or trade replacement", async () => {
  const h = makeEnv();
  const result = await call(h.env, h.token, "/api/state", {
    method: "PUT", body: { balance: 999999, trades: [] }
  });
  assert.equal(result.status, 405);
  assert.match(result.data.error, /State replacement disabled/);
});

test("Worker rejects Paper Buy without a valid idempotency key before external market access", async () => {
  const h = makeEnv();
  const result = await call(h.env, h.token, "/api/paper-buy", { method: "POST", body: { mint } });
  assert.equal(result.status, 400);
  assert.match(result.data.error, /Idempotency-Key/);
});

test("Worker rejects malformed Paper Sell payload before reading or mutating the ledger", async () => {
  const h = makeEnv();
  const result = await call(h.env, h.token, "/api/paper-sell", {
    method: "POST", body: { mint, positionId: "position-1", amount: "not-a-number" },
    headers: { "Idempotency-Key": "paper-operation-key-0001" }
  });
  assert.equal(result.status, 400);
});

test("Worker blocks legacy Paper migration without a fresh TOTP session", async () => {
  const h = makeEnv({ mfa: false });
  const result = await call(h.env, h.token, "/api/state/import", {
    method: "POST", body: legacyState,
    headers: {
      "Idempotency-Key": "paper-migration-key-00001",
      "X-Paper-Migration-Confirm": "IMPORT-LEGACY-PAPER-STATE-V1"
    }
  });
  assert.equal(result.status, 403);
  assert.match(result.data.error, /Fresh MFA/);
});

test("Worker migration requires confirmation and atomically initializes the Paper ledger once", async () => {
  const h = makeEnv({ mfa: true });
  const headers = {
    "Idempotency-Key": "paper-migration-key-00002",
    "X-Paper-Migration-Confirm": "IMPORT-LEGACY-PAPER-STATE-V1"
  };
  const first = await call(h.env, h.token, "/api/state/import", { method: "POST", body: legacyState, headers });
  assert.equal(first.status, 200);
  assert.equal(first.data.ok, true);
  assert.equal(first.data.state.mode, "paper");
  assert.equal(first.data.state.trades[0].mode, "paper");
  assert.equal(first.data.state.trades[0].id, "legacy-0-11111112");
  assert.equal(first.data.state.trades[0].boughtAt, "1970-01-01T00:00:00.000Z");
  const replay = await call(h.env, h.token, "/api/state/import", { method: "POST", body: legacyState, headers });
  assert.equal(replay.status, 200);
  assert.equal(replay.data.replay, true);
  const conflict = await call(h.env, h.token, "/api/state/import", {
    method: "POST", body: { ...legacyState, balance: 1 },
    headers: { ...headers, "Idempotency-Key": "paper-migration-key-00003" }
  });
  assert.equal(conflict.status, 409);
});
