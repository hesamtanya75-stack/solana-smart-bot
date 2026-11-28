import test from "node:test";
import assert from "node:assert/strict";
import { LiveTradeCoordinator } from "../live-trade-coordinator.mjs";

class MemoryStorage {
  constructor() { this.values = new Map(); this.tail = Promise.resolve(); }
  async get(key) { return this.values.get(key); }
  async put(key, value) { this.values.set(key, structuredClone(value)); }
  async transaction(fn) {
    const previous = this.tail;
    let release;
    this.tail = new Promise(resolve => { release = resolve; });
    await previous;
    try { return await fn(); } finally { release(); }
  }
}
function makeCoordinator({ locked = false } = {}) {
  const storage = new MemoryStorage();
  // Unit-test fixture: seed state directly rather than using the protected
  // HTTP re-arm endpoint. Production starts locked by emptyState().
  if (!locked) storage.values.set("coordinator_state", { killSwitch: false, reservations: {} });
  const coordinator = new LiveTradeCoordinator({ storage }, {
    COORDINATOR_INTERNAL_TOKEN: "test-only-internal-token-32-characters"
  });
  return { coordinator, storage };
}
function validReservation(overrides = {}) {
  return {
    idempotencyKey: "order-key-0001",
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    destination: "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy",
    slippageBps: 50,
    quoteId: "coinbase-quote-0001",
    amountLamports: 10_000_000,
    solUsd: 200,
    quoteTimestamp: Date.now(),
    riskPassed: true,
    ...overrides
  };
}
async function post(coordinator, path, body) {
  const response = await coordinator.fetch(new Request("https://coordinator" + path, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer test-only-internal-token-32-characters" }, body: JSON.stringify(body)
  }));
  return { status: response.status, body: await response.json() };
}

test("kill switch starts active and blocks reservations", async () => {
  const { coordinator } = makeCoordinator({ locked: true });
  const result = await post(coordinator, "/reserve", validReservation());
  assert.equal(result.status, 409);
  assert.match(result.body.error, /kill switch/);
});

test("reservation enforces $3 trade cap and fresh SOL/USD quote", async () => {
  const { coordinator } = makeCoordinator();
  const tooLarge = await post(coordinator, "/reserve", validReservation({
    amountLamports: 15_000_001
  }));
  assert.equal(tooLarge.status, 409);
  const stale = await post(coordinator, "/reserve", validReservation({
    idempotencyKey: "order-key-stale", quoteTimestamp: Date.now() - 31_000
  }));
  assert.equal(stale.status, 409);
});

test("daily spend cap is enforced atomically while settlement remains disabled", async () => {
  const { coordinator } = makeCoordinator();
  const first = await post(coordinator, "/reserve", validReservation({
    idempotencyKey: "order-key-0001", amountLamports: 12_500_000, solUsd: 200
  }));
  const second = await post(coordinator, "/reserve", validReservation({
    idempotencyKey: "order-key-0002", amountLamports: 12_500_000, solUsd: 200
  }));
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const third = await post(coordinator, "/reserve", validReservation({
    idempotencyKey: "order-key-0003", amountLamports: 1_000_000, solUsd: 200
  }));
  assert.equal(third.status, 409);
  assert.match(third.body.error, /Daily USD spend limit/);
});

test("idempotency retries succeed after quote expiry and kill switch activation", async () => {
  const { coordinator } = makeCoordinator();
  const first = await post(coordinator, "/reserve", validReservation());
  assert.equal(first.status, 200);
  await post(coordinator, "/kill-switch", { enabled: true });
  const retry = await post(coordinator, "/reserve", validReservation({
    quoteTimestamp: Date.now() - 60_000
  }));
  assert.equal(retry.status, 200);
  assert.equal(retry.body.duplicate, true);
  assert.equal(retry.body.reservation.idempotencyKey, "order-key-0001");
});

test("idempotency key rejects any changed immutable order intent", async () => {
  const { coordinator } = makeCoordinator();
  const first = await post(coordinator, "/reserve", validReservation({ solUsd: 1 }));
  assert.equal(first.status, 200);
  const changed = await post(coordinator, "/reserve", validReservation({
    amountLamports: 10_000_001, solUsd: 1
  }));
  assert.equal(changed.status, 409);
  assert.match(changed.body.error, /Idempotency key/);
});

test("ambiguous pending reservations cannot be failed or release capacity", async () => {
  const { coordinator } = makeCoordinator();
  await post(coordinator, "/reserve", validReservation());
  const rejected = await post(coordinator, "/fail", {
    idempotencyKey: "order-key-0001"
  });
  assert.equal(rejected.status, 409);
  const status = await coordinator.status();
  assert.equal(status.openPositions, 1);
  assert.equal(status.dailySpendUsdCents, 200);
});

test("caller assertions cannot settle or release a pending reservation", async () => {
  const { coordinator } = makeCoordinator();
  await post(coordinator, "/reserve", validReservation());

  for (const path of ["/confirm", "/fail", "/close"]) {
    const result = await post(coordinator, path, {
      idempotencyKey: "order-key-0001",
      definitelyNotSubmitted: true,
      resolutionReason: "Caller claims no transaction submission"
    });
    assert.equal(result.status, 409);
    assert.match(result.body.error, /finalized-chain reconciliation/);
  }

  const status = await coordinator.status();
  assert.equal(status.openPositions, 1);
  assert.equal(status.dailySpendUsdCents, 200);
});

test("missing server-side risk approval fails closed", async () => {
  const { coordinator } = makeCoordinator();
  const result = await post(coordinator, "/reserve", validReservation({ riskPassed: false }));
  assert.equal(result.status, 409);
});

test("ten open reservations block an eleventh", async () => {
  const { coordinator } = makeCoordinator();
  for (let i = 0; i < 10; i++) {
    const result = await post(coordinator, "/reserve", validReservation({
      idempotencyKey: "position-key-" + String(i).padStart(4, "0"),
      amountLamports: 1_000_000,
      solUsd: 200
    }));
    assert.equal(result.status, 200);
  }
  const blocked = await post(coordinator, "/reserve", validReservation({
    idempotencyKey: "position-key-0010",
    amountLamports: 1_000_000,
    solUsd: 200
  }));
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /Maximum open positions/);
});

test("concurrent reservations cannot exceed the $5 daily cap", async () => {
  const { coordinator } = makeCoordinator();
  const requests = [0, 1, 2].map(i => post(coordinator, "/reserve", validReservation({
    idempotencyKey: "parallel-key-" + String(i).padStart(4, "0"),
    amountLamports: 12_500_000,
    solUsd: 200
  })));
  const results = await Promise.all(requests);
  assert.equal(results.filter(result => result.status === 200).length, 2);
  assert.equal(results.filter(result => result.status === 409).length, 1);
});

test("kill switch cannot be re-armed through the internal endpoint", async () => {
  const { coordinator } = makeCoordinator();
  // Start from the active state so this request genuinely attempts to re-arm it.
  await coordinator.ctx.storage.put("coordinator_state", {
    killSwitch: true,
    reservations: {}
  });
  const attempt = await post(coordinator, "/kill-switch", { enabled: false });
  assert.equal(attempt.status, 409);
  assert.match(attempt.body.error, /operator authorization, MFA, and audit logging/);
  const status = await coordinator.status();
  assert.equal(status.killSwitch, true);
});

test("emergency stop activation is always permitted and blocks reservations", async () => {
  const { coordinator } = makeCoordinator();
  const activated = await post(coordinator, "/kill-switch", { enabled: true });
  assert.equal(activated.status, 200);
  assert.equal(activated.body.killSwitch, true);
  const result = await post(coordinator, "/reserve", validReservation());
  assert.equal(result.status, 409);
});


test("coordinator rejects requests without the internal bearer credential", async () => {
  const { coordinator } = makeCoordinator();
  const response = await coordinator.fetch(new Request("https://coordinator/status"));
  assert.equal(response.status, 401);
  assert.match((await response.json()).error, /Unauthorized/);
});

test("idempotency binds mint, destination, slippage and quote identity", async () => {
  const { coordinator } = makeCoordinator();
  const first = await post(coordinator, "/reserve", validReservation());
  assert.equal(first.status, 200);
  const changed = await post(coordinator, "/reserve", validReservation({
    destination: "11111111111111111111111111111111"
  }));
  assert.equal(changed.status, 409);
  assert.match(changed.body.error, /different order intent/);
});


test("coordinator rejects oversized request bodies before parsing", async () => {
  const { coordinator } = makeCoordinator();
  const response = await coordinator.fetch(new Request("https://coordinator/reserve", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer test-only-internal-token-32-characters",
      "Content-Length": "4097"
    },
    body: JSON.stringify({ payload: "x".repeat(4100) })
  }));
  assert.equal(response.status, 413);
  assert.match((await response.json()).error, /exceeds the allowed size/);
});

test("coordinator requires JSON content type for mutations", async () => {
  const { coordinator } = makeCoordinator();
  const response = await coordinator.fetch(new Request("https://coordinator/reserve", {
    method: "POST",
    headers: {
      "Content-Type": "text/plain",
      Authorization: "Bearer test-only-internal-token-32-characters"
    },
    body: JSON.stringify(validReservation())
  }));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /Content-Type/);
});


test("Worker RPC diagnostics sanitize provider-controlled error messages", async () => {
  const { readFile } = await import("node:fs/promises");
  const worker = await readFile(new URL("../worker.js", import.meta.url), "utf8");
  assert.match(worker, /function safeRpcFailure\(endpointLabel, error\)/);
  assert.match(worker, /rpcDiagnostics\.errors\.push\(safeFailure\)/);
  assert.doesNotMatch(worker, /data\.error\.message/);
  assert.doesNotMatch(worker, /item\?\.error\?\.message/);
  assert.doesNotMatch(worker, /errors\.push\(endpoint\.label \+ ": " \+ message\)/);
});
