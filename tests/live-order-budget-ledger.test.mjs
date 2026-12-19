import test from "node:test";
import assert from "node:assert/strict";
import { LiveOrderBudgetLedger } from "../live-order-budget-ledger.js";
import { sealLedgerEntry } from "../live-order-ledger-integrity.js";

const secret = "budget-ledger-test-secret-with-at-least-32-bytes";
const limits = {
  maxOrderLamports: "200000000",
  maxDailyLamports: "500000000",
  maxOpenPositions: 2
};
function mockStorage() {
  const values = new Map();
  let tail = Promise.resolve();
  let transactionCalls = 0;
  return {
    values,
    get transactionCalls() { return transactionCalls; },
    async get(key) { return values.get(key); },
    async transaction(fn) {
      transactionCalls += 1;
      const previous = tail;
      let unlock;
      tail = new Promise(resolve => { unlock = resolve; });
      await previous;
      const writes = new Map();
      try {
        const result = await fn({
          get: async key => writes.has(key) ? writes.get(key) : values.get(key),
          list: async ({ prefix = "", limit = 1000 } = {}) => {
            const merged = new Map(values);
            for (const [key, value] of writes) merged.set(key, value);
            return new Map([...merged.entries()].filter(([key]) => key.startsWith(prefix)).slice(0, limit));
          },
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

test("a reservation cannot be marked expired before its TTL or day boundary", async () => {
  const clock = { value: Date.UTC(2026, 11, 8, 12) };
  const storage = mockStorage();
  const ledger = makeLedger(storage, clock);
  const id = "budget-premature-expiry-000001";
  await ledger.reserve(request(id));
  const premature = await storage.transaction(txn => ledger.transitionInTransaction(txn, id, "expired"));
  assert.equal(premature.ok, false);
  assert.match(premature.reason, /has not expired/i);
  assert.equal(storage.values.get("live-budget:reservation:" + id).status, "reserved");
  assert.equal((await ledger.snapshot()).reservedPositions, 1);
});
test("expiry recovery releases only expired reservations and preserves newer reservations", async () => {
  const clock = { value: Date.UTC(2026, 11, 8, 12) };
  const storage = mockStorage();
  const ledger = makeLedger(storage, clock);
  await ledger.reserve(request("budget-expire-old-reservation-001"));
  clock.value += 4 * 60 * 1000;
  await ledger.reserve(request("budget-expire-new-reservation-002"));
  clock.value += 60 * 1000;
  const recovered = await ledger.expireReservations({
    onExpire: (txn, reservation) => ledger.transitionInTransaction(txn, reservation.id, "expired")
  });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.expired, 1);
  const snapshot = await ledger.snapshot();
  assert.equal(snapshot.reservedPositions, 1);
  assert.equal(snapshot.reservedLamports, "101000000");
  assert.equal(storage.values.get("live-budget:reservation:budget-expire-old-reservation-001").status, "expired");
  assert.equal(storage.values.get("live-budget:reservation:budget-expire-new-reservation-002").status, "reserved");
});

test("new reservations recover expired capacity before checking limits and preserve expired idempotency", async () => {
  const clock = { value: Date.UTC(2026, 11, 8, 12) };
  const ledger = makeLedger(mockStorage(), clock);
  await ledger.reserve(request("budget-expire-capacity-old-0001"));
  clock.value += 5 * 60 * 1000;
  const recovered = await ledger.expireReservations({
    onExpire: (txn, reservation) => ledger.transitionInTransaction(txn, reservation.id, "expired")
  });
  assert.equal(recovered.ok, true);
  const replacement = await ledger.reserve(request("budget-expire-capacity-new-0002"));
  assert.equal(replacement.ok, true);
  assert.equal((await ledger.snapshot()).reservedPositions, 1);
  const retry = await ledger.reserve(request("budget-expire-capacity-old-0001"));
  assert.equal(retry.ok, true);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.status, "expired");
  assert.equal((await ledger.snapshot()).reservedPositions, 1);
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


test("wallet-bound budget reservations require a live proof for the same authenticated session", async () => {
  const clock = { value: Date.UTC(2026, 11, 8, 12) };
  const storage = mockStorage();
  const ledger = makeLedger(storage, clock);
  const owner = "11111111111111111111111111111111";
  const sessionBinding = "d".repeat(64);
  const reservationId = "wallet-budget-binding-0001";
  const walletArgs = {
    ...request(reservationId),
    owner, sessionBinding
  };
  const missing = await ledger.reserve(walletArgs);
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /proof is unavailable/i);

  const proof = {
    owner, sessionBinding,
    challengeId: "123e4567-e89b-42d3-a456-426614174000",
    verifiedAt: new Date(clock.value - 1000).toISOString(),
    expiresAt: new Date(clock.value + 60_000).toISOString(),
    evidenceClass: "ed25519-wallet-ownership-challenge",
    transactionAuthorization: false
  };
  await storage.transaction(async txn => txn.put(
    "wallet-ownership-proof:v1:" + owner,
    await sealLedgerEntry(proof, secret)
  ));
  const wrongSession = await ledger.reserve({ ...walletArgs, sessionBinding: "e".repeat(64) });
  assert.equal(wrongSession.ok, false);
  assert.match(wrongSession.reason, /another session/i);

  const reserved = await ledger.reserve(walletArgs);
  assert.equal(reserved.ok, true);
  assert.equal(reserved.reservation.owner, owner);
  assert.equal(reserved.reservation.sessionBinding, sessionBinding);

  const wrongRelease = await ledger.releaseForWallet(reservationId, owner, "e".repeat(64));
  assert.equal(wrongRelease.ok, false);
  const released = await ledger.releaseForWallet(reservationId, owner, sessionBinding);
  assert.equal(released.ok, true);
  assert.equal(released.reservation.status, "released");
});

test("wallet-bound budget reservation rejects expired or tampered ownership proof", async () => {
  const clock = { value: Date.UTC(2026, 11, 8, 12) };
  const storage = mockStorage();
  const ledger = makeLedger(storage, clock);
  const owner = "11111111111111111111111111111111";
  const sessionBinding = "f".repeat(64);
  const proof = {
    owner, sessionBinding,
    challengeId: "123e4567-e89b-42d3-a456-426614174000",
    verifiedAt: new Date(clock.value - 60_000).toISOString(),
    expiresAt: new Date(clock.value - 1).toISOString(),
    evidenceClass: "ed25519-wallet-ownership-challenge",
    transactionAuthorization: false
  };
  await storage.transaction(async txn => txn.put(
    "wallet-ownership-proof:v1:" + owner,
    await sealLedgerEntry(proof, secret)
  ));
  const expired = await ledger.reserve({
    ...request("wallet-budget-expired-proof-001"), owner, sessionBinding
  });
  assert.equal(expired.ok, false);
  assert.match(expired.reason, /expired or bound/i);

  const futureProof = {
    ...proof,
    verifiedAt: new Date(clock.value + 1000).toISOString(),
    expiresAt: new Date(clock.value + 10 * 60 * 1000).toISOString()
  };
  await storage.transaction(async txn => txn.put(
    "wallet-ownership-proof:v1:" + owner,
    await sealLedgerEntry(futureProof, secret)
  ));
  const future = await ledger.reserve({
    ...request("wallet-budget-future-proof-001"), owner, sessionBinding
  });
  assert.equal(future.ok, false);
  assert.match(future.reason, /expired or bound/i);

  const key = "wallet-ownership-proof:v1:" + owner;
  const stored = await storage.get(key);
  await storage.transaction(txn => txn.put(key, { ...stored, owner: "tampered-owner" }));
  const tampered = await ledger.reserve({
    ...request("wallet-budget-tampered-proof-01"), owner, sessionBinding
  });
  assert.equal(tampered.ok, false);
  assert.match(tampered.reason, /unavailable/i);
});


test("reserveInTransaction reuses the caller transaction without opening a nested transaction", async () => {
  const storage = mockStorage();
  const ledger = makeLedger(storage, { value: Date.UTC(2026, 11, 8, 12) });
  const result = await storage.transaction(txn =>
    ledger.reserveInTransaction(txn, request("budget-shared-transaction-001"))
  );
  assert.equal(result.ok, true);
  assert.equal(result.duplicate, false);
  assert.equal(storage.transactionCalls, 1);
  assert.equal((await ledger.snapshot()).reservedPositions, 1);
});


test("transitionInTransaction commits reservation accounting without opening a nested transaction", async () => {
  const storage = mockStorage();
  const ledger = makeLedger(storage, { value: Date.UTC(2026, 11, 8, 12) });
  const id = "budget-transaction-commit-0001";
  await ledger.reserve(request(id));
  const before = storage.transactionCalls;
  const committed = await storage.transaction(txn =>
    ledger.transitionInTransaction(txn, id, "committed")
  );
  assert.equal(committed.ok, true);
  assert.equal(storage.transactionCalls, before + 1);
  assert.equal((await ledger.snapshot()).reservedPositions, 0);
  assert.equal((await ledger.snapshot()).openPositions, 1);
  assert.equal((await ledger.snapshot()).committedLamports, "101000000");
});

test("transitionInTransaction releases a failed order exactly once and rolls back with its caller", async () => {
  const storage = mockStorage();
  const ledger = makeLedger(storage, { value: Date.UTC(2026, 11, 8, 12) });
  const id = "budget-transaction-release-0001";
  await ledger.reserve(request(id));
  const before = await ledger.snapshot();
  await assert.rejects(storage.transaction(async txn => {
    const result = await ledger.transitionInTransaction(txn, id, "released");
    assert.equal(result.ok, true);
    throw new Error("simulated order-ledger write failure");
  }), /simulated order-ledger write failure/);
  assert.equal((await ledger.snapshot()).reservedPositions, before.reservedPositions);
  assert.equal((await ledger.snapshot()).reservedLamports, before.reservedLamports);
  const released = await storage.transaction(txn =>
    ledger.transitionInTransaction(txn, id, "released")
  );
  assert.equal(released.ok, true);
  assert.equal(released.reservation.status, "released");
  const duplicate = await storage.transaction(txn =>
    ledger.transitionInTransaction(txn, id, "released")
  );
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.duplicate, true);
  assert.equal((await ledger.snapshot()).reservedPositions, 0);
});

test("transitionInTransaction rejects a reservation bound to another wallet", async () => {
  const storage = mockStorage();
  const ledger = makeLedger(storage, { value: Date.UTC(2026, 11, 8, 12) });
  const owner = "11111111111111111111111111111111";
  const sessionBinding = "a".repeat(64);
  const id = "budget-transaction-wallet-0001";
  const proof = {
    owner, sessionBinding,
    challengeId: "123e4567-e89b-42d3-a456-426614174000",
    verifiedAt: new Date(Date.UTC(2026, 11, 8, 11, 59)).toISOString(),
    expiresAt: new Date(Date.UTC(2026, 11, 8, 12, 8)).toISOString(),
    evidenceClass: "ed25519-wallet-ownership-challenge",
    transactionAuthorization: false
  };
  await storage.transaction(async txn => txn.put(
    "wallet-ownership-proof:v1:" + owner,
    await sealLedgerEntry(proof, secret)
  ));
  await ledger.reserve({ ...request(id), owner, sessionBinding });
  const result = await storage.transaction(txn =>
    ledger.transitionInTransaction(txn, id, "released", {
      owner: "11111111111111111111111111111112", maxFeeLamports: "1000000"
    })
  );
  assert.equal(result.ok, false);
  assert.match(result.reason, /another wallet/i);
  assert.equal((await ledger.snapshot()).reservedPositions, 1);
});


test("terminal budget commit enforces both the immutable fee ceiling and finalized fee", async () => {
  const clock = { value: Date.UTC(2026, 11, 8, 12) };
  const storage = mockStorage();
  const ledger = makeLedger(storage, clock);
  const owner = "11111111111111111111111111111111";
  const sessionBinding = "b".repeat(64);
  const proof = {
    owner, sessionBinding,
    challengeId: "123e4567-e89b-42d3-a456-426614174000",
    verifiedAt: new Date(clock.value - 1000).toISOString(),
    expiresAt: new Date(clock.value + 60_000).toISOString(),
    evidenceClass: "ed25519-wallet-ownership-challenge",
    transactionAuthorization: false
  };
  await storage.transaction(async txn => txn.put(
    "wallet-ownership-proof:v1:" + owner,
    await sealLedgerEntry(proof, secret)
  ));
  const ids = [
    "budget-fee-ceiling-reject-001",
    "budget-fee-actual-reject-001",
    "budget-fee-valid-commit-001"
  ];
  for (const id of ids) {
    const reserved = await ledger.reserve({
      ...request(id, "100000000", "5000"), maxOpenPositions: 4, owner, sessionBinding
    });
    assert.equal(reserved.ok, true);
  }
  const ceilingRejected = await storage.transaction(txn =>
    ledger.transitionInTransaction(txn, ids[0], "committed", {
      owner, maxFeeLamports: "4000", actualFeeLamports: 3500
    })
  );
  assert.equal(ceilingRejected.ok, false);
  assert.match(ceilingRejected.reason, /fee ceiling/i);

  const actualRejected = await storage.transaction(txn =>
    ledger.transitionInTransaction(txn, ids[1], "committed", {
      owner, maxFeeLamports: "6000", actualFeeLamports: 5001
    })
  );
  assert.equal(actualRejected.ok, false);
  assert.match(actualRejected.reason, /exceeds the reserved fee/i);

  const committed = await storage.transaction(txn =>
    ledger.transitionInTransaction(txn, ids[2], "committed", {
      owner, maxFeeLamports: "6000", actualFeeLamports: 4500
    })
  );
  assert.equal(committed.ok, true);
  assert.equal(committed.reservation.status, "committed");
  assert.equal((await ledger.snapshot()).openPositions, 1);
});
