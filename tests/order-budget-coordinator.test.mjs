import test from "node:test";
import assert from "node:assert/strict";
import { LiveOrderLedger } from "../live-order-ledger.js";
import { LiveOrderBudgetLedger } from "../live-order-budget-ledger.js";
import { OrderBudgetCoordinator } from "../order-budget-coordinator.js";
import { sealLedgerEntry } from "../live-order-ledger-integrity.js";

const secret = "coordinator-test-secret-at-least-32-bytes-long";
const owner = "11111111111111111111111111111111";
const sessionBinding = "b".repeat(64);
const order = {
  orderId: "coordinated-order-000001",
  status: "created",
  createdAt: 1_800_000_000_000,
  settlementBinding: {
    owner,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmountAtomic: "100000000",
    minimumOutputAtomic: "500000",
    maxFeeLamports: "2000000"
  }
};
const hash = "a".repeat(64);
const budgetRequest = {
  reservationId: order.orderId,
  amountLamports: "100000000",
  feeLamports: "1000000",
  maxOrderLamports: "200000000",
  maxDailyLamports: "500000000",
  maxOpenPositions: 2,
  owner,
  sessionBinding
};

function storageMock() {
  const values = new Map();
  let tail = Promise.resolve();
  let calls = 0;
  return {
    values,
    get transactionCalls() { return calls; },
    async get(key) { return values.get(key); },
    async transaction(fn) {
      calls += 1;
      const previous = tail;
      let unlock;
      tail = new Promise(resolve => { unlock = resolve; });
      await previous;
      const writes = new Map();
      try {
        const result = await fn({
          get: async key => writes.has(key) ? writes.get(key) : values.get(key),
          list: async ({ prefix = "" } = {}) => new Map(
            [...values.entries(), ...writes.entries()].filter(([key]) => key.startsWith(prefix))
          ),
          put: async (key, value) => writes.set(key, value)
        });
        for (const [key, value] of writes) values.set(key, value);
        return result;
      } finally {
        unlock();
      }
    }
  };
}

async function setup() {
  const storage = storageMock();
  const ownershipProof = await sealLedgerEntry({
    owner,
    sessionBinding,
    challengeId: "123e4567-e89b-42d3-a456-426614174000",
    verifiedAt: new Date(order.createdAt).toISOString(),
    expiresAt: new Date(order.createdAt + 10 * 60 * 1000).toISOString(),
    evidenceClass: "ed25519-wallet-ownership-challenge",
    transactionAuthorization: false
  }, secret);
  storage.values.set("wallet-ownership-proof:v1:" + owner, ownershipProof);
  const clock = { value: order.createdAt };
  const orderLedger = new LiveOrderLedger(storage, { integritySecret: secret });
  const budgetLedger = new LiveOrderBudgetLedger(storage, {
    integritySecret: secret, now: () => clock.value
  });
  return {
    storage, orderLedger, budgetLedger, clock,
    coordinator: new OrderBudgetCoordinator(storage, { orderLedger, budgetLedger })
  };
}

test("coordinator writes order and budget reservation in exactly one shared transaction", async () => {
  const { storage, orderLedger, budgetLedger, coordinator } = await setup();
  const result = await coordinator.reserveOrder({ record: order, requestHash: hash, budget: budgetRequest });
  assert.equal(result.ok, true);
  assert.equal(result.execution, "not-authorized");
  assert.equal(storage.transactionCalls, 1);
  assert.equal((await orderLedger.get(order.orderId)).record.status, "created");
  assert.equal((await budgetLedger.snapshot()).reservedPositions, 1);
});

test("coordinator rolls back budget reservation when order creation fails", async () => {
  const { storage, budgetLedger, coordinator } = await setup();
  const invalidOrder = { ...order, status: "submitted" };
  await assert.rejects(
    coordinator.reserveOrder({ record: invalidOrder, requestHash: hash, budget: budgetRequest }),
    /Only a valid created order/
  );
  assert.equal(storage.values.has("live-budget:reservation:" + order.orderId), false);
  assert.equal(storage.values.has("live-budget:state"), false);
});

test("coordinator rejects a wallet mismatch or fee above the immutable order ceiling before opening a transaction", async () => {
  const { storage, coordinator } = await setup();
  const wrongWallet = await coordinator.reserveOrder({
    record: order, requestHash: hash,
    budget: { ...budgetRequest, owner: "11111111111111111111111111111112" }
  });
  assert.equal(wrongWallet.ok, false);
  assert.match(wrongWallet.reason, /wallet.*fee ceiling/i);
  assert.equal(storage.transactionCalls, 0);

  const excessiveFee = await coordinator.reserveOrder({
    record: order, requestHash: hash,
    budget: { ...budgetRequest, feeLamports: "2000001" }
  });
  assert.equal(excessiveFee.ok, false);
  assert.match(excessiveFee.reason, /wallet.*fee ceiling/i);
  assert.equal(storage.transactionCalls, 0);
});

test("coordinator rejects missing settlement binding before opening a transaction", async () => {
  const { storage, coordinator } = await setup();
  const result = await coordinator.reserveOrder({
    record: { orderId: order.orderId, status: "created", createdAt: order.createdAt },
    requestHash: hash,
    budget: budgetRequest
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /wallet.*fee ceiling/i);
  assert.equal(storage.transactionCalls, 0);
});

test("coordinator rejects mismatched IDs before opening a transaction", async () => {
  const { storage, coordinator } = await setup();
  const result = await coordinator.reserveOrder({
    record: order, requestHash: hash,
    budget: { ...budgetRequest, reservationId: "different-budget-reservation-0001" }
  });
  assert.equal(result.ok, false);
  assert.equal(storage.transactionCalls, 0);
});

test("expiry recovery atomically rejects only an expired unsubmitted order and releases its capacity", async () => {
  const { clock, orderLedger, budgetLedger, coordinator } = await setup();
  const reserved = await coordinator.reserveOrder({ record: order, requestHash: hash, budget: budgetRequest });
  assert.equal(reserved.ok, true);
  clock.value += 5 * 60 * 1000;
  const recovered = await coordinator.recoverExpiredReservations();
  assert.equal(recovered.ok, true);
  assert.equal(recovered.expired, 1);
  const storedOrder = await orderLedger.get(order.orderId);
  assert.equal(storedOrder.record.status, "rejected");
  assert.match(storedOrder.record.failureReason, /expired/i);
  const storedReservation = await budgetLedger.storage.get("live-budget:reservation:" + order.orderId);
  assert.equal(storedReservation.status, "expired");
  const snapshot = await budgetLedger.snapshot();
  assert.equal(snapshot.reservedPositions, 0);
  assert.equal(snapshot.reservedLamports, "0");
});

test("explicit cancellation rejects a created order and releases its budget atomically", async () => {
  const { orderLedger, budgetLedger, coordinator } = await setup();
  await coordinator.reserveOrder({ record: order, requestHash: hash, budget: budgetRequest });
  const cancelled = await coordinator.cancelOrder({ orderId: order.orderId, expectedVersion: 1 });
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.record.status, "rejected");
  assert.equal((await budgetLedger.storage.get("live-budget:reservation:" + order.orderId)).status, "released");
  assert.equal((await budgetLedger.snapshot()).reservedPositions, 0);
});

test("expiry recovery never releases capacity for a submitted or uncertain order", async () => {
  const { clock, orderLedger, budgetLedger, coordinator } = await setup();
  await coordinator.reserveOrder({ record: order, requestHash: hash, budget: budgetRequest });
  const validated = await orderLedger.transition(order.orderId, 1, "validated");
  assert.equal(validated.ok, true);
  const signature = "1".repeat(63) + "2";
  const submitted = await orderLedger.transition(order.orderId, validated.version, "submitted", {
    signature, settlementBinding: order.settlementBinding
  });
  assert.equal(submitted.ok, true);
  clock.value += 5 * 60 * 1000;
  const recovered = await coordinator.recoverExpiredReservations();
  assert.equal(recovered.ok, true);
  assert.equal(recovered.expired, 0);
  assert.equal(recovered.skipped, 1);
  assert.equal((await orderLedger.get(order.orderId)).record.status, "submitted");
  assert.equal((await budgetLedger.storage.get("live-budget:reservation:" + order.orderId)).status, "reserved");
  assert.equal((await budgetLedger.snapshot()).reservedPositions, 1);
});

test("coordinator rejects partially duplicated order/budget state and rolls back", async () => {
  const { storage, budgetLedger, coordinator } = await setup();
  await budgetLedger.reserve(budgetRequest);
  const result = await coordinator.reserveOrder({ record: order, requestHash: hash, budget: budgetRequest });
  assert.equal(result.ok, false);
  assert.match(result.reason, /idempotency states do not match/i);
  assert.equal(storage.values.has("live-order:" + order.orderId), false);
});
