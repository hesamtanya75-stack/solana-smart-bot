import test from "node:test";
import assert from "node:assert/strict";
import { LiveOrderBudgetLedger } from "../live-order-budget-ledger.js";

const secret = "budget-ledger-test-secret-with-at-least-32-bytes";
const limits = {
  maxOrderLamports: "200000000",
  maxDailyLamports: "500000000",
  maxOpenPositions: 2
};
function mockStorage() {
  const values = new Map();
  let tail = Promise.resolve();
  return {
    async get(key) { return values.get(key); },
    async transaction(fn) {
      const previous = tail;
      let unlock;
      tail = new Promise(resolve => { unlock = resolve; });
      await previous;
      const writes = new Map();
      try {
        const result = await fn({
          get: async key => writes.has(key) ? writes.get(key) : values.get(key),
          put: async (key, value) => writes.set(key, value)
        });
        for (const [key, value] of writes) values.set(key, value);
        return result;
      } finally { unlock(); }
    },
    values
  };
}
function makeLedger(storage, clock) {
  return new LiveOrderBudgetLedger(storage, {
    integritySecret: secret, now: () => clock.value
  });
}
function request(reservationId, amountLamports = "100000000", feeLamports = "1000000") {
  return { reservationId, amountLamports, feeLamports, ...limits };
}

test("atomic reservations prevent concurrent daily-budget and position-limit oversubscription", async () => {
  const clock = { value: Date.UTC(2026, 11, 8, 12) };
  const ledger = makeLedger(mockStorage(), clock);
  const results = await Promise.all([
    ledger.reserve(request("budget-reservation-race-001")),
    ledger.reserve(request("budget-reservation-race-002")),
    ledger.reserve(request("budget-reservation-race-003"))
  ]);
  assert.equal(results.filter(result => result.ok).length, 2);
  assert.equal(results.filter(result => !result.ok).length, 1);
  const snapshot = await ledger.snapshot();
  assert.equal(snapshot.reservedLamports, "202000000");
  assert.equal(snapshot.reservedPositions, 2);
});

test("identical reservation retries are idempotent and changed amounts conflict", async () => {
  const ledger = makeLedger(mockStorage(), { value: Date.UTC(2026, 11, 8) });
  const first = await ledger.reserve(request("budget-idempotency-key-001"));
  const duplicate = await ledger.reserve(request("budget-idempotency-key-001"));
  const conflict = await ledger.reserve(request("budget-idempotency-key-001", "100000001"));
  assert.equal(first.ok, true);
  assert.equal(duplicate.duplicate, true);
  assert.equal(conflict.conflict, true);
  assert.equal((await ledger.snapshot()).reservedPositions, 1);
});

test("release restores reserved budget and position capacity exactly once", async () => {
  const ledger = makeLedger(mockStorage(), { value: Date.UTC(2026, 11, 8) });
  await ledger.reserve(request("budget-release-key-0001"));
  assert.equal((await ledger.release("budget-release-key-0001")).ok, true);
  assert.equal((await ledger.release("budget-release-key-0001")).duplicate, true);
  const snapshot = await ledger.snapshot();
  assert.equal(snapshot.reservedLamports, "0");
  assert.equal(snapshot.reservedPositions, 0);
  assert.equal(snapshot.openPositions, 0);
});

test("commit moves reservation into daily spend and an open position", async () => {
  const ledger = makeLedger(mockStorage(), { value: Date.UTC(2026, 11, 8) });
  await ledger.reserve(request("budget-commit-key-00001"));
  const committed = await ledger.commit("budget-commit-key-00001");
  assert.equal(committed.ok, true);
  const snapshot = await ledger.snapshot();
  assert.equal(snapshot.reservedLamports, "0");
  assert.equal(snapshot.committedLamports, "101000000");
  assert.equal(snapshot.reservedPositions, 0);
  assert.equal(snapshot.openPositions, 1);
  assert.equal((await ledger.closePosition()).snapshot.openPositions, 0);
});

test("expired reservations cannot be committed and can be released", async () => {
  const clock = { value: Date.UTC(2026, 11, 8) };
  const ledger = makeLedger(mockStorage(), clock);
  await ledger.reserve(request("budget-expiry-key-000001"));
  clock.value += 5 * 60 * 1000;
  assert.match((await ledger.commit("budget-expiry-key-000001")).reason, /expired/i);
  assert.equal((await ledger.release("budget-expiry-key-000001")).ok, true);
});

test("UTC day rollover resets daily spend but preserves open positions", async () => {
  const clock = { value: Date.UTC(2026, 11, 8, 23, 59) };
  const ledger = makeLedger(mockStorage(), clock);
  await ledger.reserve(request("budget-day-rollover-001"));
  await ledger.commit("budget-day-rollover-001");
  clock.value = Date.UTC(2026, 11, 9, 0, 1);
  const snapshot = await ledger.snapshot();
  assert.equal(snapshot.committedLamports, "0");
  assert.equal(snapshot.reservedLamports, "0");
  assert.equal(snapshot.openPositions, 1);
});

test("malformed trusted limits and amounts fail closed", async () => {
  const ledger = makeLedger(mockStorage(), { value: Date.UTC(2026, 11, 8) });
  assert.equal((await ledger.reserve({
    ...request("budget-invalid-key-00001"), maxDailyLamports: "1.5"
  })).ok, false);
  assert.equal((await ledger.reserve({
    ...request("budget-invalid-key-00002"), amountLamports: "-1"
  })).ok, false);
  assert.equal((await ledger.reserve({
    ...request("budget-invalid-key-00003"), maxOpenPositions: 0
  })).ok, false);
});

test("tampered persisted budget state fails closed without overwriting it", async () => {
  const storage = mockStorage();
  const ledger = makeLedger(storage, { value: Date.UTC(2026, 11, 8) });
  await ledger.reserve(request("budget-tamper-seed-00001"));
  const stored = storage.values.get("live-budget:state");
  storage.values.set("live-budget:state", { ...stored, committedLamports: "999999999" });
  await assert.rejects(ledger.reserve(request("budget-tamper-next-00001")), /integrity validation/i);
  assert.equal(storage.values.get("live-budget:state").committedLamports, "999999999");
});
