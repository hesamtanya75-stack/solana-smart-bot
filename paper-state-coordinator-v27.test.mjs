import test from "node:test";
import assert from "node:assert/strict";
import { PaperStateCoordinator } from "./paper-state-coordinator.js";

class MemoryStorage {
  constructor() { this.values = new Map(); this.tail = Promise.resolve(); }
  async transaction(callback) {
    let release; const previous = this.tail; this.tail = new Promise(resolve => { release = resolve; });
    await previous;
    const draft = new Map([...this.values].map(([key, value]) => [key, structuredClone(value)]));
    const txn = { get: async key => structuredClone(draft.get(key)), put: async (key, value) => draft.set(key, structuredClone(value)) };
    try { const result = await callback(txn); this.values = draft; return result; }
    finally { release(); }
  }
}
const initial = {
  balance: 100, trades: [], autoEnabled: false, paused: false,
  scannedMints: [], deferredMints: [], lastRunAt: null, lastMessage: "ready",
  lastScanReport: [], updatedAt: null
};
function setup() {
  const coordinator = new PaperStateCoordinator({ storage: new MemoryStorage() });
  async function call(path, body) {
    const response = await coordinator.fetch(new Request("https://paper-state.test/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    }));
    return { status: response.status, data: await response.json() };
  }
  return { coordinator, call };
}
const identity = { idempotencyKey: "paper-operation-key-0001", requestHash: "a".repeat(64), action: "buy" };

test("Coordinator commits Paper balance, trade and idempotency journal atomically", async () => {
  const h = setup();
  assert.equal((await h.call("import", initial)).status, 200);
  const snapshot = (await h.call("snapshot")).data;
  const trade = { id: "paper-position-1", mint: "So11111111111111111111111111111111111111112", mode: "paper", amount: 5, tokens: 2.5, buyPrice: 2, sold: false };
  const next = { ...snapshot.state, balance: 95, trades: [trade] };
  const committed = await h.call("operation/commit", {
    ...identity, expectedVersion: snapshot.version, state: next, result: { ok: true, action: "buy", trade }
  });
  assert.equal(committed.status, 200);
  assert.equal(committed.data.state.balance, 95);
  const replay = await h.call("operation/read", identity);
  assert.equal(replay.status, 200);
  assert.equal(replay.data.found, true);
  assert.equal(replay.data.state.balance, 95);
});

test("Coordinator replays identical operation and rejects idempotency-key reuse", async () => {
  const h = setup(); await h.call("import", initial);
  const snapshot = (await h.call("snapshot")).data;
  const state = { ...snapshot.state, balance: 95 };
  const input = { ...identity, expectedVersion: snapshot.version, state, result: { ok: true, action: "buy" } };
  const first = await h.call("operation/commit", input);
  const replay = await h.call("operation/commit", input);
  assert.equal(first.status, 200);
  assert.equal(replay.status, 200);
  assert.equal(replay.data.replay, true);
  const conflict = await h.call("operation/read", { ...identity, requestHash: "b".repeat(64) });
  assert.equal(conflict.status, 409);
  assert.equal((await h.call("snapshot")).data.state.balance, 95);
});

test("Coordinator rejects stale version and never partially writes an operation", async () => {
  const h = setup(); await h.call("import", initial);
  const input = { ...identity, expectedVersion: 0, state: { ...initial, balance: 90 }, result: { ok: true } };
  const result = await h.call("operation/commit", input);
  assert.equal(result.status, 409);
  const snapshot = (await h.call("snapshot")).data;
  assert.equal(snapshot.state.balance, 100);
  assert.equal((await h.call("operation/read", identity)).data.found, false);
});

test("Coordinator generic patch cannot alter Balance or Trades", async () => {
  const h = setup(); await h.call("import", initial);
  const result = await h.call("patch", { balance: 1, trades: [] });
  assert.equal(result.status, 400);
  assert.equal((await h.call("snapshot")).data.state.balance, 100);
});

test("Coordinator rejects non-Paper operation state and forbidden wallet material", async () => {
  const h = setup(); await h.call("import", initial);
  const snapshot = (await h.call("snapshot")).data;
  const liveState = { ...snapshot.state, trades: [{ mint: "So11111111111111111111111111111111111111112", mode: "live" }] };
  const live = await h.call("operation/commit", { ...identity, expectedVersion: snapshot.version, state: liveState, result: { ok: true } });
  assert.equal(live.status, 400);
  const secretState = { ...snapshot.state, trades: [{ mint: "So11111111111111111111111111111111111111112", mode: "paper", privateKey: "never" }] };
  const secret = await h.call("operation/commit", { ...identity, idempotencyKey: "paper-operation-key-0002", state: secretState, result: { ok: true } });
  assert.equal(secret.status, 400);
  assert.equal((await h.call("snapshot")).data.state.balance, 100);
});

test("Coordinator one-time migration is idempotent and cannot overwrite initialized state", async () => {
  const h = setup();
  const migration = { idempotencyKey: "paper-migration-key-00001", requestHash: "c".repeat(64), state: initial };
  const first = await h.call("import-once", migration);
  assert.equal(first.status, 200);
  const replay = await h.call("import-once", migration);
  assert.equal(replay.status, 200);
  assert.equal(replay.data.replay, true);
  const overwrite = await h.call("import-once", { ...migration, idempotencyKey: "paper-migration-key-00002", requestHash: "d".repeat(64), state: { ...initial, balance: 1 } });
  assert.equal(overwrite.status, 409);
  assert.equal((await h.call("snapshot")).data.state.balance, 100);
});
