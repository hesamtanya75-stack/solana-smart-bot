const testSignature = (digit = "2") => "1".repeat(63) + digit;
import test from "node:test";
import assert from "node:assert/strict";
import { LiveOrderLedger } from "../live-order-ledger.js";
import { sealLedgerEntry, verifyLedgerEntry } from "../live-order-ledger-integrity.js";
import { reconcileFinalizedSwapSettlement } from "../solana-swap-settlement.js";
import { createLiveSellLifecycleRecord } from "../live-sell-lifecycle.js";
import { WRAPPED_SOL_MINT } from "../live-sell-order-spec.js";

const TEST_INTEGRITY_SECRET = "unit-test-ledger-integrity-secret-at-least-32-bytes";
function makeLedger(storage, options = {}) {
  return new LiveOrderLedger(storage, { integritySecret: TEST_INTEGRITY_SECRET, ...options });
}

test("ledger integrity HMAC is canonical, secret-bound, and rejects tampering", async () => {
  const entry = {
    requestHash: "a".repeat(64),
    record: { orderId: "integrity-canonical-order-0001", status: "created", createdAt: 1_800_000_000_000 },
    version: 1
  };
  const sealed = await sealLedgerEntry(entry, TEST_INTEGRITY_SECRET);
  assert.equal(await verifyLedgerEntry(sealed, TEST_INTEGRITY_SECRET), true);

  const reordered = {
    version: 1,
    record: { createdAt: 1_800_000_000_000, status: "created", orderId: "integrity-canonical-order-0001" },
    requestHash: "a".repeat(64),
    integrity: sealed.integrity
  };
  assert.equal(await verifyLedgerEntry(reordered, TEST_INTEGRITY_SECRET), true);
  assert.equal(await verifyLedgerEntry(sealed, TEST_INTEGRITY_SECRET + "-wrong"), false);

  const tampered = structuredClone(sealed);
  tampered.record.createdAt += 1;
  assert.equal(await verifyLedgerEntry(tampered, TEST_INTEGRITY_SECRET), false);

  const malformedEnvelope = {
    ...sealed,
    integrity: { ...sealed.integrity, algorithm: "HMAC-SHA256" }
  };
  assert.equal(await verifyLedgerEntry(malformedEnvelope, TEST_INTEGRITY_SECRET), false);
  assert.equal(await verifyLedgerEntry(sealed, "short-secret"), false);
});

test("ledger HMAC rejects tampered reconciliation cooldown metadata before another RPC call", async () => {
  let now = 1_800_000_000_100;
  let rpcCalls = 0;
  const storage = fakeStorage();
  const ledger = makeLedger(storage, {
    now: () => now,
    reconcileSignature: async signature => {
      rpcCalls += 1;
      return { signature, outcome: "pending", observedAt: now };
    }
  });
  await makeUncertain(ledger);
  const first = await ledger.reconcile(order.orderId, 4);
  assert.equal(first.ok, true);
  assert.equal(first.pending, true);
  assert.equal(rpcCalls, 1);

  const key = "live-order:" + order.orderId;
  const persisted = storage.data.get(key);
  assert.ok(Number.isSafeInteger(persisted.lastReconciliationAttemptAt));
  assert.equal(persisted.reconciliationAttemptCount, 1);

  // These fields control retry eligibility. Even a structurally valid edit
  // must fail HMAC verification before it can authorize another provider call.
  storage.data.set(key, {
    ...persisted,
    lastReconciliationAttemptAt: persisted.lastReconciliationAttemptAt - 1,
    reconciliationAttemptCount: 2
  });
  await assert.rejects(
    ledger.reconcile(order.orderId, 4),
    /integrity validation/i
  );
  assert.equal(rpcCalls, 1);
  assert.equal(storage.data.get(key).record.status, "reconciliation_required");
});

test("ledger creation fails closed without an integrity secret and writes nothing", async () => {
  const storage = fakeStorage();
  const ledger = new LiveOrderLedger(storage);
  await assert.rejects(ledger.create(order, hash), /integrity authentication is not configured/i);
  assert.equal(storage.data.size, 0);
});

function fakeStorage() {
  const data = new Map();
  let tail = Promise.resolve();
  let transactionCalls = 0;
  return {
    data,
    get transactionCalls() { return transactionCalls; },
    async get(key) { return data.get(key); },
    async transaction(fn) {
      transactionCalls += 1;
      // Serialized transaction mock: useful for race tests, not Cloudflare runtime proof.
      const previous = tail;
      let release;
      tail = new Promise(resolve => { release = resolve; });
      await previous;
      const staged = new Map();
      try {
        const result = await fn({
          get: async key => staged.has(key) ? staged.get(key) : data.get(key),
          list: async ({ prefix = "" } = {}) => new Map(
            [...data.entries(), ...staged.entries()].filter(([key]) => key.startsWith(prefix))
          ),
          put: async (key, value) => staged.set(key, value)
        });
        for (const [key, value] of staged) data.set(key, value);
        return result;
      } finally {
        release();
      }
    }
  };
}
const order = { orderId: "ledger-order-123456", status: "created", createdAt: 1_800_000_000_000 };
const hash = "a".repeat(64);
const settlementBinding = {
  owner: "11111111111111111111111111111111",
  inputMint: "So11111111111111111111111111111111111111112",
  outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  inputAmountAtomic: "1000",
  minimumOutputAtomic: "2000",
  maxFeeLamports: "10000"
};
function finalizedTransaction(signature = "z".repeat(87), overrides = {}) {
  const owner = settlementBinding.owner;
  const inputMint = settlementBinding.inputMint;
  const outputMint = settlementBinding.outputMint;
  const row = (accountIndex, mint, amount, decimals) => ({
    accountIndex, mint, owner, uiTokenAmount: { amount, decimals }
  });
  return {
    slot: 99,
    transaction: {
      signatures: [signature],
      message: { accountKeys: [
        { pubkey: owner, signer: true },
        { pubkey: inputMint, signer: false },
        { pubkey: outputMint, signer: false }
      ] }
    },
    meta: {
      err: null, fee: 5000,
      preTokenBalances: [row(1, inputMint, "5000", 9), row(2, outputMint, "100", 6)],
      postTokenBalances: [row(1, inputMint, "4000", 9), row(2, outputMint, "2600", 6)]
    },
    ...overrides
  };
}

test("mock transaction discards staged writes when callback throws", async () => {
  const storage = fakeStorage();
  await assert.rejects(storage.transaction(async txn => {
    await txn.put("temporary", { value: 1 });
    throw new Error("simulated transaction failure");
  }), /simulated transaction failure/);
  assert.equal(await storage.get("temporary"), undefined);
});

test("returned ledger records are defensive copies", async () => {
  const ledger = makeLedger(fakeStorage());
  const created = await ledger.create(order, hash);
  created.record.status = "confirmed";
  const fetched = await ledger.get(order.orderId);
  fetched.record.status = "failed";
  const again = await ledger.get(order.orderId);
  assert.equal(again.record.status, "created");
  assert.equal(again.version, 1);
});

test("idempotency fingerprint comparison is case-insensitive hex", async () => {
  const ledger = makeLedger(fakeStorage());
  await ledger.create(order, hash.toUpperCase());
  const result = await ledger.create(order, hash.toLowerCase());
  assert.equal(result.ok, true);
  assert.equal(result.duplicate, true);
});

test("create is idempotent for same key and request fingerprint", async () => {
  const ledger = makeLedger(fakeStorage());
  assert.equal((await ledger.create(order, hash)).duplicate, false);
  assert.equal((await ledger.create(order, hash)).duplicate, true);
});

test("rejects reuse of an idempotency key for a different request", async () => {
  const ledger = makeLedger(fakeStorage());
  await ledger.create(order, hash);
  const result = await ledger.create(order, "b".repeat(64));
  assert.equal(result.conflict, true);
});


test("ledger rechecks evidence expiry after HMAC sealing and before durable write", async () => {
  const storage = fakeStorage();
  const preparedAt = 1_800_000_000_000;
  const expiresAt = preparedAt + 15_000;
  const evidenceOrder = {
    ...order,
    createdAt: preparedAt,
    evidenceDigest: "b".repeat(64),
    evidencePreparedAt: preparedAt,
    evidenceExpiresAt: expiresAt
  };
  const ledger = makeLedger(storage, { now: () => expiresAt });
  const result = await ledger.create(evidenceOrder, hash);
  assert.equal(result.ok, false);
  assert.match(result.reason, /expired|clock changed/i);
  assert.equal(await storage.get("live-order:" + order.orderId), undefined);
});

test("evidence reservation rejects a duplicate key with a changed evidence digest", async () => {
  const ledger = makeLedger(fakeStorage(), { now: () => 1_800_000_000_001 });
  const evidenceOrder = { ...order, evidenceDigest: "c".repeat(64), evidencePreparedAt: 1_800_000_000_000, evidenceExpiresAt: 1_800_000_015_000 };
  assert.equal((await ledger.create(evidenceOrder, hash)).duplicate, false);
  const changedEvidence = { ...evidenceOrder, evidenceDigest: "d".repeat(64) };
  const result = await ledger.create(changedEvidence, hash);
  assert.equal(result.ok, false);
  assert.equal(result.conflict, true);
  assert.match(result.reason, /different evidence/);
  assert.equal((await ledger.get(order.orderId)).record.evidenceDigest, "c".repeat(64));
});

test("idempotency cannot collide between evidence and non-evidence reservations", async () => {
  const evidence = { ...order, evidenceDigest: "e".repeat(64), evidencePreparedAt: 1_800_000_000_000, evidenceExpiresAt: 1_800_000_015_000 };
  const evidenceFirst = makeLedger(fakeStorage(), { now: () => 1_800_000_000_001 });
  await evidenceFirst.create(evidence, hash);
  const missingEvidence = await evidenceFirst.create(order, hash);
  assert.equal(missingEvidence.ok, false);
  assert.equal(missingEvidence.conflict, true);
  assert.match(missingEvidence.reason, /different evidence/);

  const plainFirst = makeLedger(fakeStorage(), { now: () => 1_800_000_000_001 });
  await plainFirst.create(order, hash);
  const addedEvidence = await plainFirst.create(evidence, hash);
  assert.equal(addedEvidence.ok, false);
  assert.equal(addedEvidence.conflict, true);
  assert.match(addedEvidence.reason, /different evidence/);
});
test("idempotency cannot replace an existing settlement binding", async () => {
  const ledger = makeLedger(fakeStorage());
  const first = await ledger.create({ ...order, settlementBinding }, hash);
  assert.equal(first.ok, true);
  const changed = await ledger.create({
    ...order,
    settlementBinding: { ...settlementBinding, minimumOutputAtomic: "2001" }
  }, hash);
  assert.equal(changed.ok, false);
  assert.equal(changed.conflict, true);
  assert.match(changed.reason, /different settlement binding/);
  assert.equal((await ledger.get(order.orderId)).record.settlementBinding.minimumOutputAtomic, "2000");
});

test("serial transaction mock permits only one concurrent create for a key", async () => {
  const ledger = makeLedger(fakeStorage());
  const results = await Promise.all([
    ledger.create(order, hash),
    ledger.create(order, hash),
    ledger.create(order, hash)
  ]);
  assert.equal(results.filter(result => !result.duplicate).length, 1);
  assert.equal(results.filter(result => result.duplicate).length, 2);
  assert.equal((await ledger.get(order.orderId)).version, 1);
});

test("uses version checks for state changes and rejects stale versions", async () => {
  const ledger = makeLedger(fakeStorage());
  await ledger.create(order, hash);
  const validated = await ledger.transition(order.orderId, 1, "validated");
  assert.equal(validated.ok, true);
  assert.equal(validated.version, 2);
  const stale = await ledger.transition(order.orderId, 1, "rejected");
  assert.equal(stale.conflict, true);
});

test("documents that a previously authenticated ledger snapshot can be replayed without a monotonic anchor", async () => {
  const storage = fakeStorage();
  const ledger = makeLedger(storage);
  await ledger.create(order, hash);
  const key = "live-order:" + order.orderId;
  const authenticatedVersionOne = structuredClone(storage.data.get(key));

  const validated = await ledger.transition(order.orderId, 1, "validated");
  assert.equal(validated.ok, true);
  assert.equal(validated.version, 2);
  assert.equal((await ledger.get(order.orderId)).record.status, "validated");

  // Simulate restoration of an older, correctly authenticated storage snapshot.
  // HMAC authenticates content but cannot establish freshness by itself.
  storage.data.set(key, authenticatedVersionOne);
  const replayed = await ledger.get(order.orderId);
  assert.equal(replayed.version, 1);
  assert.equal(replayed.record.status, "created");
  assert.equal(await verifyLedgerEntry(replayed, TEST_INTEGRITY_SECRET), true);
});

test("concurrent compare-and-swap transitions cannot both consume one version", async () => {
  const ledger = makeLedger(fakeStorage());
  await ledger.create(order, hash);
  const results = await Promise.all([
    ledger.transition(order.orderId, 1, "validated"),
    ledger.transition(order.orderId, 1, "rejected")
  ]);
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(results.filter(result => result.conflict).length, 1);
  assert.equal((await ledger.get(order.orderId)).version, 2);
});

async function createValidatedOrder(ledger, orderId) {
  await ledger.create({ ...order, orderId }, hash);
  const validated = await ledger.transition(orderId, 1, "validated");
  assert.equal(validated.ok, true);
  return validated;
}

test("signature reservation fails closed when the bounded global ledger scan reaches its limit", async () => {
  const storage = fakeStorage();
  const ledger = makeLedger(storage);
  const orderId = "ledger-global-scan-limit-order-001";
  const signature = testSignature("5");
  await createValidatedOrder(ledger, orderId);

  // The current order plus 999 other prefixed keys reaches the 1,000-row
  // safety bound. The scan must not treat a truncated view as proof of uniqueness.
  for (let index = 0; index < 999; index += 1) {
    storage.data.set(
      "live-order:ledger-scan-padding-" + String(index).padStart(4, "0"),
      { deliberately: "untrusted" }
    );
  }

  const result = await ledger.transition(orderId, 2, "submitted", {
    signature, settlementBinding
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /scan limit exceeded/i);
  assert.equal(storage.data.has("live-order-signature:" + signature), false);
  const unchanged = await ledger.get(orderId);
  assert.equal(unchanged.record.status, "validated");
  assert.equal(unchanged.record.signature, undefined);
  assert.equal(unchanged.version, 2);
});

test("transaction signatures are globally unique across sequential order submissions", async () => {
  const storage = fakeStorage();
  const ledger = makeLedger(storage);
  const signature = testSignature("2");
  await createValidatedOrder(ledger, "ledger-global-signature-order-001");
  await createValidatedOrder(ledger, "ledger-global-signature-order-002");

  const first = await ledger.transition("ledger-global-signature-order-001", 2, "submitted", {
    signature, settlementBinding
  });
  const second = await ledger.transition("ledger-global-signature-order-002", 2, "submitted", {
    signature, settlementBinding
  });

  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
  assert.equal(second.conflict, true);
  assert.match(second.reason, /already reserved/i);
  const claim = storage.data.get("live-order-signature:" + signature);
  assert.equal(claim.orderId, "ledger-global-signature-order-001");
  assert.equal(await verifyLedgerEntry(claim, TEST_INTEGRITY_SECRET), true);
});

test("same order and signature submission retry is idempotent without changing its version", async () => {
  const ledger = makeLedger(fakeStorage());
  const orderId = "ledger-global-signature-retry-001";
  const signature = testSignature("3");
  await createValidatedOrder(ledger, orderId);
  const first = await ledger.transition(orderId, 2, "submitted", { signature, settlementBinding });
  const retry = await ledger.transition(orderId, 2, "submitted", { signature, settlementBinding });

  assert.equal(first.ok, true);
  assert.equal(first.version, 3);
  assert.equal(retry.ok, true);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.version, 3);
  const changedRetry = await ledger.transition(orderId, 2, "submitted", {
    signature,
    settlementBinding: { ...settlementBinding, minimumOutputAtomic: "2001" }
  });
  assert.equal(changedRetry.ok, false);
  assert.equal(changedRetry.conflict, true);
  assert.match(changedRetry.reason, /changed its settlement binding/i);
  assert.equal((await ledger.get(orderId)).record.settlementBinding.minimumOutputAtomic, "2000");
});

test("idempotent submission retry fails closed when its global signature reservation is missing or tampered", async () => {
  for (const tamper of ["delete", "modify"]) {
    const storage = fakeStorage();
    const ledger = makeLedger(storage);
    const orderId = "ledger-global-retry-claim-" + tamper;
    const signature = tamper === "delete" ? testSignature("9") : testSignature("A");
    await createValidatedOrder(ledger, orderId);
    const submitted = await ledger.transition(orderId, 2, "submitted", {
      signature, settlementBinding
    });
    assert.equal(submitted.ok, true);

    const claimKey = "live-order-signature:" + signature;
    if (tamper === "delete") {
      storage.data.delete(claimKey);
    } else {
      const claim = storage.data.get(claimKey);
      storage.data.set(claimKey, { ...claim, orderId: "ledger-global-other-owner-001" });
    }

    const retry = await ledger.transition(orderId, 2, "submitted", {
      signature, settlementBinding
    });
    assert.equal(retry.ok, false);
    assert.match(retry.reason, /reservation is missing or invalid/i);
    const stored = await ledger.get(orderId);
    assert.equal(stored.record.status, "submitted");
    assert.equal(stored.version, 3);
  }
});

test("signature reservation and submitted ledger entry roll back atomically when the second write fails", async () => {
  const storage = fakeStorage();
  const transaction = storage.transaction.bind(storage);
  let failOrderWrite = false;
  storage.transaction = callback => transaction(txn => {
    let writes = 0;
    return callback({
      get: txn.get,
      list: txn.list,
      put: async (key, value) => {
        writes += 1;
        if (failOrderWrite && writes === 2) {
          throw new Error("injected order-entry write failure");
        }
        return txn.put(key, value);
      }
    });
  });

  const ledger = makeLedger(storage);
  const orderId = "ledger-atomic-submit-order-001";
  const signature = testSignature("6");
  await createValidatedOrder(ledger, orderId);

  failOrderWrite = true;
  await assert.rejects(
    ledger.transition(orderId, 2, "submitted", { signature, settlementBinding }),
    /injected order-entry write failure/
  );
  failOrderWrite = false;

  assert.equal(await storage.get("live-order-signature:" + signature), undefined);
  const unchanged = await ledger.get(orderId);
  assert.equal(unchanged.record.status, "validated");
  assert.equal(unchanged.record.signature, undefined);
  assert.equal(unchanged.version, 2);
});

test("concurrent competing orders cannot reserve the same transaction signature", async () => {
  const ledger = makeLedger(fakeStorage());
  const signature = testSignature("4");
  await createValidatedOrder(ledger, "ledger-global-race-order-001");
  await createValidatedOrder(ledger, "ledger-global-race-order-002");

  const results = await Promise.all([
    ledger.transition("ledger-global-race-order-001", 2, "submitted", { signature, settlementBinding }),
    ledger.transition("ledger-global-race-order-002", 2, "submitted", { signature, settlementBinding })
  ]);

  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(results.filter(result => result.conflict).length, 1);
  assert.equal((await ledger.get("ledger-global-race-order-001")).record.status === "submitted" ||
    (await ledger.get("ledger-global-race-order-002")).record.status === "submitted", true);
});

test("new submissions reject signatures already present on legacy unindexed orders", async () => {
  const storage = fakeStorage();
  const ledger = makeLedger(storage);
  const signature = testSignature("7");
  const legacyOrderId = "ledger-global-legacy-owner-001";
  const newOrderId = "ledger-global-legacy-new-001";
  await createValidatedOrder(ledger, legacyOrderId);
  const legacySubmitted = await ledger.transition(legacyOrderId, 2, "submitted", {
    signature, settlementBinding
  });
  assert.equal(legacySubmitted.ok, true);
  storage.data.delete("live-order-signature:" + signature);

  await createValidatedOrder(ledger, newOrderId);
  const duplicate = await ledger.transition(newOrderId, 2, "submitted", {
    signature, settlementBinding
  });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.conflict, true);
  assert.match(duplicate.reason, /already present/i);
  assert.equal((await ledger.get(newOrderId)).record.status, "validated");
});

test("legacy submitted orders without a global signature claim cannot reconcile", async () => {
  const storage = fakeStorage();
  let reconciliationCalls = 0;
  const ledger = makeLedger(storage, {
    reconciliationCooldownMs: 0,
    reconcileSignature: async signature => {
      reconciliationCalls += 1;
      return { signature, outcome: "pending", observedAt: 1_800_000_000_100 };
    }
  });
  const orderId = "ledger-global-legacy-order-001";
  const signature = testSignature("8");
  await createValidatedOrder(ledger, orderId);
  await ledger.transition(orderId, 2, "submitted", { signature, settlementBinding });
  await ledger.transition(orderId, 3, "reconciliation_required");
  storage.data.delete("live-order-signature:" + signature);

  const result = await ledger.reconcile(orderId, 4);
  assert.equal(result.ok, false);
  assert.match(result.reason, /reservation is missing/i);
  assert.equal(reconciliationCalls, 0);
  assert.equal((await ledger.get(orderId)).record.status, "reconciliation_required");
});

test("tampered global signature reservation fails closed and cannot be reassigned", async () => {
  const storage = fakeStorage();
  const ledger = makeLedger(storage);
  const signature = testSignature("5");
  await createValidatedOrder(ledger, "ledger-global-tamper-order-001");
  await createValidatedOrder(ledger, "ledger-global-tamper-order-002");
  const first = await ledger.transition("ledger-global-tamper-order-001", 2, "submitted", {
    signature, settlementBinding
  });
  assert.equal(first.ok, true);

  const key = "live-order-signature:" + signature;
  storage.data.set(key, { ...storage.data.get(key), orderId: "ledger-global-tamper-order-002" });
  const second = await ledger.transition("ledger-global-tamper-order-002", 2, "submitted", {
    signature, settlementBinding
  });

  assert.equal(second.ok, false);
  assert.match(second.reason, /invalid/i);
  assert.equal((await ledger.get("ledger-global-tamper-order-001")).record.status, "submitted");
  assert.equal((await ledger.get("ledger-global-tamper-order-002")).record.status, "validated");
});

test("does not permit uncertain orders to be blindly resubmitted", async () => {
  const ledger = makeLedger(fakeStorage());
  await ledger.create(order, hash);
  await ledger.transition(order.orderId, 1, "validated");
  const sent = await ledger.transition(order.orderId, 2, "submitted", { signature: "z".repeat(87), settlementBinding });
  assert.equal(sent.ok, true);
  assert.equal((await ledger.get(order.orderId)).record.status, "submitted");
});


async function makeUncertain(ledger, id = order.orderId, binding = settlementBinding) {
  await ledger.create({ ...order, orderId: id }, hash);
  await ledger.transition(id, 1, "validated");
  await ledger.transition(id, 2, "submitted", { signature: "z".repeat(87), settlementBinding: binding });
  return ledger.transition(id, 3, "reconciliation_required");
}

test("ledger rejects caller-supplied terminal reconciliation metadata", async () => {
  const ledger = makeLedger(fakeStorage());
  await makeUncertain(ledger);
  const forged = await ledger.transition(order.orderId, 4, "confirmed", {
    finalizedAt: 1_800_000_000_100,
    reconciledAt: 1_800_000_000_100,
    reconciliationResult: "confirmed"
  });
  assert.equal(forged.ok, false);
  assert.match(forged.reason, /server-side signature reconciliation/);
});

test("server reconciler binds finalized evidence to stored signature before terminal commit", async () => {
  let observedSignature;
  const ledger = makeLedger(fakeStorage(), {
    reconcileSignature: async signature => {
      observedSignature = signature;
      return { signature, outcome: "confirmed", observedAt: 1_800_000_000_100, slot: 99, transaction: finalizedTransaction(signature) };
    }
  });
  await makeUncertain(ledger);
  const reconciled = await ledger.reconcile(order.orderId, 4);
  assert.equal(observedSignature, "z".repeat(87));
  assert.equal(reconciled.ok, true);
  assert.equal(reconciled.record.status, "confirmed");
  assert.equal(reconciled.record.signature, observedSignature);
  assert.equal(reconciled.record.reconciliationResult, "confirmed");
  assert.equal(reconciled.record.reconciledAt, 1_800_000_000_100);
  assert.equal(reconciled.version, 5);
});

test("confirmed settlement proof survives ledger re-instantiation and remains immutable", async () => {
  const storage = fakeStorage();
  const firstLedger = makeLedger(storage, {
    reconcileSignature: async signature => ({
      signature,
      outcome: "confirmed",
      observedAt: 1_800_000_000_100,
      slot: 99,
      transaction: finalizedTransaction(signature)
    })
  });
  await makeUncertain(firstLedger);
  const confirmed = await firstLedger.reconcile(order.orderId, 4);
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.record.status, "confirmed");
  assert.equal(confirmed.record.settlementProof?.signature, "z".repeat(87));

  // A new ledger adapter instance represents a Durable Object reconstruction
  // over the same persistent storage after an isolate/object restart.
  const recoveredLedger = makeLedger(storage);
  const recovered = await recoveredLedger.get(order.orderId);
  assert.equal(recovered.record.status, "confirmed");
  assert.equal(recovered.record.settlementProof?.slot, 99);
  assert.equal(recovered.record.settlementProof?.inputDebitAtomic, settlementBinding.inputAmountAtomic);
  assert.equal(recovered.record.settlementProof?.outputCreditAtomic, "2500");

  recovered.record.settlementProof.outputCreditAtomic = "1";
  const recoveredAgain = await makeLedger(storage).get(order.orderId);
  assert.equal(recoveredAgain.record.settlementProof.outputCreditAtomic, "2500");
  assert.equal(recoveredAgain.version, 5);
});

test("confirmed reconciliation refuses missing, altered, or mismatched settlement deltas", async () => {
  const wrongDebit = finalizedTransaction("z".repeat(87), {
    meta: {
      err: null, fee: 5000,
      preTokenBalances: [
        { accountIndex: 1, mint: settlementBinding.inputMint, owner: settlementBinding.owner, uiTokenAmount: { amount: "5000", decimals: 9 } },
        { accountIndex: 2, mint: settlementBinding.outputMint, owner: settlementBinding.owner, uiTokenAmount: { amount: "100", decimals: 6 } }
      ],
      postTokenBalances: [
        { accountIndex: 1, mint: settlementBinding.inputMint, owner: settlementBinding.owner, uiTokenAmount: { amount: "3999", decimals: 9 } },
        { accountIndex: 2, mint: settlementBinding.outputMint, owner: settlementBinding.owner, uiTokenAmount: { amount: "2600", decimals: 6 } }
      ]
    }
  });
  for (const transaction of [undefined, wrongDebit]) {
    const ledger = makeLedger(fakeStorage(), {
      reconcileSignature: async signature => ({
        signature, outcome: "confirmed", observedAt: 1_800_000_000_100, slot: 99, transaction
      })
    });
    await makeUncertain(ledger);
    const result = await ledger.reconcile(order.orderId, 4);
    assert.equal(result.ok, false);
    assert.equal((await ledger.get(order.orderId)).record.status, "reconciliation_required");
  }
});

test("pending reconciliation is throttled per order until the cooldown expires", async () => {
  let now = 1_800_000_000_100;
  let rpcCalls = 0;
  const ledger = makeLedger(fakeStorage(), {
    now: () => now,
    reconcileSignature: async signature => {
      rpcCalls += 1;
      return { signature, outcome: "pending", observedAt: now };
    }
  });
  await makeUncertain(ledger);
  const first = await ledger.reconcile(order.orderId, 4);
  assert.equal(first.ok, true);
  assert.equal(first.pending, true);
  const throttled = await ledger.reconcile(order.orderId, 4);
  assert.equal(throttled.ok, false);
  assert.equal(throttled.rateLimited, true);
  assert.ok(throttled.retryAfterMs > 0);
  assert.equal(rpcCalls, 1);
  assert.equal((await ledger.get(order.orderId)).record.status, "reconciliation_required");

  now += 10_001;
  const retried = await ledger.reconcile(order.orderId, 4);
  assert.equal(retried.ok, true);
  assert.equal(retried.pending, true);
  assert.equal(rpcCalls, 2);
});

test("reconciliation fails closed when the trusted clock moves backwards", async () => {
  let now = 1_800_000_000_100;
  let rpcCalls = 0;
  const ledger = makeLedger(fakeStorage(), {
    now: () => now,
    reconcileSignature: async signature => {
      rpcCalls += 1;
      return { signature, outcome: "pending", observedAt: now };
    }
  });
  await makeUncertain(ledger);

  const first = await ledger.reconcile(order.orderId, 4);
  assert.equal(first.ok, true);
  const beforeRollback = await ledger.get(order.orderId);
  assert.equal(beforeRollback.reconciliationAttemptCount, 1);
  const reservedAt = beforeRollback.lastReconciliationAttemptAt;

  now -= 60_000;
  const rolledBack = await ledger.reconcile(order.orderId, 4);
  assert.equal(rolledBack.ok, false);
  assert.equal(rolledBack.rateLimited, true);
  assert.match(rolledBack.reason, /clock moved backwards/i);
  assert.equal(rolledBack.retryAfterMs, 10_000);

  const afterRollback = await ledger.get(order.orderId);
  assert.equal(afterRollback.reconciliationAttemptCount, 1);
  assert.equal(afterRollback.lastReconciliationAttemptAt, reservedAt);
  assert.equal(rpcCalls, 1);

  now = reservedAt + 10_001;
  const recovered = await ledger.reconcile(order.orderId, 4);
  assert.equal(recovered.ok, true);
  assert.equal(recovered.pending, true);
  assert.equal(rpcCalls, 2);
});

test("pending reconciliation applies durable exponential backoff after each retry", async () => {
  let now = 1_800_000_000_100;
  let rpcCalls = 0;
  const storage = fakeStorage();
  const ledger = makeLedger(storage, {
    now: () => now,
    reconcileSignature: async signature => {
      rpcCalls += 1;
      return { signature, outcome: "pending", observedAt: now };
    }
  });
  await makeUncertain(ledger);

  const first = await ledger.reconcile(order.orderId, 4);
  assert.equal(first.ok, true);
  assert.equal(first.pending, true);
  let persisted = await ledger.get(order.orderId);
  assert.equal(persisted.reconciliationAttemptCount, 1);
  assert.equal(persisted.lastReconciliationAttemptAt, now);

  const firstThrottle = await ledger.reconcile(order.orderId, 4);
  assert.equal(firstThrottle.rateLimited, true);
  assert.equal(firstThrottle.retryAfterMs, 10_000);
  assert.equal(rpcCalls, 1);

  now += 10_001;
  const second = await ledger.reconcile(order.orderId, 4);
  assert.equal(second.ok, true);
  assert.equal(second.pending, true);
  persisted = await ledger.get(order.orderId);
  assert.equal(persisted.reconciliationAttemptCount, 2);
  assert.equal(persisted.lastReconciliationAttemptAt, now);

  const secondThrottle = await ledger.reconcile(order.orderId, 4);
  assert.equal(secondThrottle.rateLimited, true);
  assert.equal(secondThrottle.retryAfterMs, 20_000);
  assert.equal(rpcCalls, 2);

  now += 20_001;
  const third = await ledger.reconcile(order.orderId, 4);
  assert.equal(third.ok, true);
  assert.equal(third.pending, true);
  persisted = await ledger.get(order.orderId);
  assert.equal(persisted.reconciliationAttemptCount, 3);
  assert.equal(rpcCalls, 3);
});

test("reconciliation exponential backoff is capped at five minutes", async () => {
  let now = 1_800_000_000_100;
  let rpcCalls = 0;
  const ledger = makeLedger(fakeStorage(), {
    now: () => now,
    reconcileSignature: async signature => {
      rpcCalls += 1;
      return { signature, outcome: "pending", observedAt: now };
    }
  });
  await makeUncertain(ledger);

  const expectedWaits = [10_000, 20_000, 40_000, 80_000, 160_000];
  for (const waitMs of expectedWaits) {
    const result = await ledger.reconcile(order.orderId, 4);
    assert.equal(result.ok, true);
    assert.equal(result.pending, true);
    now += waitMs + 1;
  }

  const sixth = await ledger.reconcile(order.orderId, 4);
  assert.equal(sixth.ok, true);
  assert.equal(sixth.pending, true);
  assert.equal(rpcCalls, 6);

  const capped = await ledger.reconcile(order.orderId, 4);
  assert.equal(capped.ok, false);
  assert.equal(capped.rateLimited, true);
  assert.equal(capped.retryAfterMs, 300_000);
  assert.equal(rpcCalls, 6);
});

test("mismatched or malformed server evidence cannot finalize an order", async () => {
  for (const evidence of [
    { signature: testSignature("9"), outcome: "confirmed", observedAt: 1_800_000_000_100, slot: 9 },
    { signature: "z".repeat(87), outcome: "confirmed", observedAt: 1_800_000_000_100 },
    { signature: "z".repeat(87), outcome: "confirmed", observedAt: 1_800_000_000_100, slot: 0, transaction: finalizedTransaction() },
    { signature: "z".repeat(87), outcome: "confirmed", observedAt: 1_800_000_000_100, slot: 99 },
    { signature: "z".repeat(87), outcome: "failed", observedAt: 1_800_000_000_100, slot: 99 },
    { signature: "z".repeat(87), outcome: "failed", observedAt: 1_800_000_000_100, slot: 99, chainError: [] },
    { signature: "z".repeat(87), outcome: "failed", observedAt: 1_800_000_000_100, slot: 99, chainError: {} }
  ]) {
    const ledger = makeLedger(fakeStorage(), { reconcileSignature: async () => evidence });
    await makeUncertain(ledger);
    assert.equal((await ledger.reconcile(order.orderId, 4)).ok, false);
    assert.equal((await ledger.get(order.orderId)).record.status, "reconciliation_required");
  }
});

test("RPC reconciliation failure and stale version fail closed", async () => {
  const ledger = makeLedger(fakeStorage(), {
    reconcileSignature: async () => { throw new Error("private RPC error"); }
  });
  await makeUncertain(ledger);
  assert.equal((await ledger.reconcile(order.orderId, 3)).conflict, true);
  assert.equal((await ledger.reconcile(order.orderId, 4)).ok, false);
  assert.equal((await ledger.get(order.orderId)).record.status, "reconciliation_required");
});


test("finalized failed signature records failure without fabricating settlement proof", async () => {
  const ledger = makeLedger(fakeStorage(), {
    reconcileSignature: async signature => ({
      signature,
      outcome: "failed",
      observedAt: 1_800_000_000_200,
      slot: 100,
      chainError: { InstructionError: [0, "Custom"] }
    })
  });
  await makeUncertain(ledger);
  const result = await ledger.reconcile(order.orderId, 4);
  assert.equal(result.ok, true);
  assert.equal(result.record.status, "failed");
  assert.equal(result.record.reconciliationResult, "failed");
  assert.equal(result.record.reconciledAt, 1_800_000_000_200);
  assert.equal(result.record.failureReason, 'Finalized Solana transaction failed: {"InstructionError":[0,"Custom"]}');
  assert.equal(result.record.settlementProof, undefined);
  assert.equal((await ledger.get(order.orderId)).record.failureReason, result.record.failureReason);
  assert.equal(result.version, 5);
});

test("finalized chain failure details are bounded before authenticated ledger persistence", async () => {
  const ledger = makeLedger(fakeStorage(), {
    reconcileSignature: async signature => ({
      signature,
      outcome: "failed",
      observedAt: 1_800_000_000_200,
      slot: 100,
      chainError: "E".repeat(2000)
    })
  });
  await makeUncertain(ledger);
  const result = await ledger.reconcile(order.orderId, 4);
  assert.equal(result.ok, true);
  assert.equal(result.record.failureReason.length, 500);
  assert.ok(result.record.failureReason.startsWith("Finalized Solana transaction failed: "));
  assert.equal((await ledger.get(order.orderId)).record.failureReason, result.record.failureReason);
});

test("failed signature evidence cannot be relabeled confirmed", async () => {
  const ledger = makeLedger(fakeStorage(), {
    reconcileSignature: async signature => ({
      signature, outcome: "failed", observedAt: 1_800_000_000_200,
      slot: 100, chainError: "InstructionError"
    })
  });
  await makeUncertain(ledger);
  const result = await ledger.reconcile(order.orderId, 4);
  assert.equal(result.record.status, "failed");
  assert.equal((await ledger.get(order.orderId)).record.status, "failed");
  assert.equal((await ledger.get(order.orderId)).record.settlementProof, undefined);
});


test("reconciliation recovers after a transaction abort without losing the uncertain order", async () => {
  const base = fakeStorage();
  let failNextCommit = false;
  const storage = {
    get: key => base.get(key),
    transaction: fn => base.transaction(async txn => {
      const result = await fn(txn);
      if (failNextCommit) {
        failNextCommit = false;
        throw new Error("simulated crash before transaction commit");
      }
      return result;
    })
  };
  let rpcCalls = 0;
  let now = 1_800_000_000_000;
  const ledger = makeLedger(storage, {
    now: () => now,
    reconcileSignature: async signature => {
      rpcCalls += 1;
      if (rpcCalls === 1) failNextCommit = true;
      return {
        signature,
        outcome: "confirmed",
        observedAt: 1_800_000_000_350,
        slot: 99,
        transaction: finalizedTransaction(signature)
      };
    }
  });
  await makeUncertain(ledger);

  await assert.rejects(
    ledger.reconcile(order.orderId, 4),
    /simulated crash before transaction commit/
  );
  const afterAbort = await ledger.get(order.orderId);
  assert.equal(afterAbort.record.status, "reconciliation_required");
  assert.equal(afterAbort.version, 4);

  now += 10_001;
  const recovered = await ledger.reconcile(order.orderId, 4);
  assert.equal(recovered.ok, true);
  assert.equal(recovered.record.status, "confirmed");
  assert.equal(recovered.version, 5);
  assert.equal(rpcCalls, 2);
});

test("concurrent reconciliation requests share one per-order RPC cooldown", async () => {
  let arrivals = 0;
  const ledger = makeLedger(fakeStorage(), {
    now: () => 1_800_000_000_300,
    reconcileSignature: async signature => {
      arrivals += 1;
      return {
        signature,
        outcome: "confirmed",
        observedAt: 1_800_000_000_300,
        slot: 99,
        transaction: finalizedTransaction(signature)
      };
    }
  });
  await makeUncertain(ledger);

  const results = await Promise.all([
    ledger.reconcile(order.orderId, 4),
    ledger.reconcile(order.orderId, 4)
  ]);

  assert.equal(arrivals, 1);
  assert.equal(results.filter(result => result.ok).length, 1);
  const stored = await ledger.get(order.orderId);
  assert.equal(stored.record.status, "confirmed");
  assert.equal(stored.version, 5);
});


test("slow pending reconciliation cannot mask a later finalized terminal commit", async () => {
  let now = 1_800_000_000_300;
  let calls = 0;
  let markFirstStarted;
  const firstStarted = new Promise(resolve => { markFirstStarted = resolve; });
  let releaseFirst;
  const firstEvidence = new Promise(resolve => { releaseFirst = resolve; });
  const signature = "z".repeat(87);
  const ledger = makeLedger(fakeStorage(), {
    now: () => now,
    reconcileSignature: async observedSignature => {
      calls += 1;
      if (calls === 1) {
        markFirstStarted();
        return firstEvidence;
      }
      return {
        signature: observedSignature,
        outcome: "confirmed",
        observedAt: now,
        slot: 99,
        transaction: finalizedTransaction(observedSignature)
      };
    }
  });
  await makeUncertain(ledger);

  const slowPending = ledger.reconcile(order.orderId, 4);
  await firstStarted;

  // Model an RPC call that outlives the cooldown. A later retry can now
  // complete and commit the finalized result before the first call returns.
  now += 10_001;
  const finalized = await ledger.reconcile(order.orderId, 4);
  assert.equal(finalized.ok, true);
  assert.equal(finalized.record.status, "confirmed");
  assert.equal(finalized.version, 5);

  releaseFirst({
    signature,
    outcome: "pending",
    observedAt: now,
    slot: null
  });
  const stale = await slowPending;
  assert.equal(stale.ok, false);
  assert.equal(stale.conflict, true);
  assert.match(stale.reason, /changed during pending reconciliation|version conflict/i);

  const stored = await ledger.get(order.orderId);
  assert.equal(stored.record.status, "confirmed");
  assert.equal(stored.version, 5);
});

test("end-to-end finalized RPC evidence is verified before the ledger commits confirmed", async () => {
  const rpcCalls = [];
  const ledger = makeLedger(fakeStorage(), {
    reconcileSignature: async signature => reconcileFinalizedSwapSettlement({
      signature,
      rpcUrl: "https://rpc.example.invalid",
      now: () => 1_800_000_000_400,
      fetchImpl: async (_url, init) => {
        const request = JSON.parse(init.body);
        rpcCalls.push(request.method);
        if (request.method === "getSignatureStatuses") {
          return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            text: async () => JSON.stringify({
              jsonrpc: "2.0",
              id: "signature-reconcile",
              result: { value: [{ slot: 99, confirmationStatus: "finalized", err: null }] }
            })
          };
        }
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          text: async () => JSON.stringify({
            jsonrpc: "2.0",
            id: "finalized-swap-settlement",
            result: finalizedTransaction(signature)
          })
        };
      }
    })
  });

  await makeUncertain(ledger);
  const result = await ledger.reconcile(order.orderId, 4);
  assert.deepEqual(rpcCalls, ["getSignatureStatuses", "getTransaction"]);
  assert.equal(result.ok, true);
  assert.equal(result.record.status, "confirmed");
  assert.equal(result.record.settlementProof.signature, "z".repeat(87));
  assert.equal(result.record.settlementProof.inputDebitAtomic, settlementBinding.inputAmountAtomic);
  assert.equal(result.record.settlementProof.outputCreditAtomic, "2500");
  assert.equal(result.record.settlementProof.execution, "not-authorized");
  assert.equal(result.version, 5);
});


test("end-to-end SELL settlement reverses token direction and commits only finalized balance deltas", async () => {
  const sellBinding = {
    ...settlementBinding,
    inputMint: settlementBinding.outputMint,
    outputMint: settlementBinding.inputMint,
    inputAmountAtomic: "2500",
    minimumOutputAtomic: "900"
  };
  const sellOrder = { ...order, orderId: "ledger-sell-order-123456" };
  const sellTransaction = signature => ({
    slot: 99,
    transaction: {
      signatures: [signature],
      message: { accountKeys: [
        { pubkey: sellBinding.owner, signer: true },
        { pubkey: sellBinding.inputMint, signer: false },
        { pubkey: sellBinding.outputMint, signer: false }
      ] }
    },
    meta: {
      err: null,
      fee: 5000,
      preTokenBalances: [
        { accountIndex: 1, mint: sellBinding.inputMint, owner: sellBinding.owner, uiTokenAmount: { amount: "5000", decimals: 6 } },
        { accountIndex: 2, mint: sellBinding.outputMint, owner: sellBinding.owner, uiTokenAmount: { amount: "100", decimals: 9 } }
      ],
      postTokenBalances: [
        { accountIndex: 1, mint: sellBinding.inputMint, owner: sellBinding.owner, uiTokenAmount: { amount: "2500", decimals: 6 } },
        { accountIndex: 2, mint: sellBinding.outputMint, owner: sellBinding.owner, uiTokenAmount: { amount: "1100", decimals: 9 } }
      ]
    }
  });
  const rpcCalls = [];
  const ledger = makeLedger(fakeStorage(), {
    reconcileSignature: async signature => reconcileFinalizedSwapSettlement({
      signature,
      rpcUrl: "https://rpc.example.invalid",
      now: () => 1_800_000_000_400,
      fetchImpl: async (_url, init) => {
        const request = JSON.parse(init.body);
        rpcCalls.push(request.method);
        const result = request.method === "getSignatureStatuses"
          ? { value: [{ slot: 99, confirmationStatus: "finalized", err: null }] }
          : sellTransaction(signature);
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          text: async () => JSON.stringify({
            jsonrpc: "2.0",
            id: request.method === "getSignatureStatuses" ? "signature-reconcile" : "finalized-swap-settlement",
            result
          })
        };
      }
    })
  });
  await makeUncertain(ledger, sellOrder.orderId, sellBinding);
  const result = await ledger.reconcile(sellOrder.orderId, 4);
  assert.deepEqual(rpcCalls, ["getSignatureStatuses", "getTransaction"]);
  assert.equal(result.ok, true);
  assert.equal(result.record.status, "confirmed");
  assert.equal(result.record.settlementProof.inputMint, sellBinding.inputMint);
  assert.equal(result.record.settlementProof.outputMint, sellBinding.outputMint);
  assert.equal(result.record.settlementProof.inputDebitAtomic, "2500");
  assert.equal(result.record.settlementProof.outputCreditAtomic, "1000");
  assert.equal(result.record.settlementProof.execution, "not-authorized");
  assert.equal(result.version, 5);
});


test("stored ledger corruption fails closed on reads and idempotent duplicate creation", async () => {
  const storage = fakeStorage();
  const ledger = makeLedger(storage);
  await ledger.create(order, hash);
  const key = "live-order:" + order.orderId;
  const corrupted = storage.data.get(key);
  corrupted.record.untrustedNestedOverride = { status: "confirmed" };
  storage.data.set(key, corrupted);

  await assert.rejects(ledger.get(order.orderId), /integrity validation/);
  const duplicate = await ledger.create(order, hash);
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.reason, /Stored ledger record is invalid/);
});


test("fails closed when a persisted ledger entry contains unsupported top-level fields", async () => {
  const storage = fakeStorage();
  const ledger = makeLedger(storage);
  await ledger.create(order, hash);
  const key = `live-order:${order.orderId}`;
  const original = storage.data.get(key);
  const corrupted = { ...original, unexpectedExecutionFlag: true };
  storage.data.set(key, corrupted);

  await assert.rejects(ledger.get(order.orderId), /integrity validation/);
  const transition = await ledger.transition(order.orderId, 1, "validated");
  assert.equal(transition.ok, false);
  assert.match(transition.reason, /invalid/i);
  assert.deepEqual(storage.data.get(key), corrupted);
});

test("persisted order ID must match its Durable Object storage key", async () => {
  const storage = fakeStorage();
  const ledger = makeLedger(storage);
  await ledger.create(order, hash);
  const key = "live-order:" + order.orderId;
  const original = storage.data.get(key);
  const corrupted = {
    ...original,
    record: { ...original.record, orderId: "different-ledger-order-123" }
  };
  storage.data.set(key, corrupted);

  await assert.rejects(ledger.get(order.orderId), /integrity validation/);
  const duplicate = await ledger.create(order, hash);
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.reason, /Stored ledger record is invalid/);
  const transition = await ledger.transition(order.orderId, 1, "validated");
  assert.equal(transition.ok, false);
  assert.match(transition.reason, /Stored ledger record is invalid/);
  assert.deepEqual(storage.data.get(key), corrupted);
});

test("persisted settlement proof scope tampering fails closed on ledger reads", async () => {
  const storage = fakeStorage();
  const ledger = makeLedger(storage, {
    reconcileSignature: async signature => ({
      signature,
      outcome: "confirmed",
      observedAt: 1_800_000_000_100,
      slot: 99,
      transaction: finalizedTransaction(signature)
    })
  });
  await makeUncertain(ledger);
  const confirmed = await ledger.reconcile(order.orderId, 4);
  assert.equal(confirmed.ok, true);

  const key = "live-order:" + order.orderId;
  // Persistence is immutable to callers; clone the stored value to model
  // corruption below the ledger API at the storage boundary.
  const persisted = structuredClone(storage.data.get(key));
  persisted.record.settlementProof.swapInstructionVerified = true;
  storage.data.set(key, persisted);

  await assert.rejects(ledger.get(order.orderId), /integrity validation/);
  const duplicate = await ledger.create(order, hash);
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.reason, /Stored ledger record is invalid/);
});


test("HMAC detects semantically valid settlement proof and ledger metadata tampering", async () => {
  const storage = fakeStorage();
  const ledger = makeLedger(storage, {
    reconcileSignature: async signature => ({
      signature, outcome: "confirmed", observedAt: 1_800_000_000_100,
      slot: 99, transaction: finalizedTransaction(signature)
    })
  });
  await makeUncertain(ledger);
  assert.equal((await ledger.reconcile(order.orderId, 4)).ok, true);
  const key = "live-order:" + order.orderId;
  const original = structuredClone(storage.data.get(key));

  for (const mutate of [
    entry => { entry.record.settlementProof.outputCreditAtomic = "2501"; },
    entry => { entry.record.settlementProof.slot = 100; },
    entry => { entry.record.settlementProof.feeLamports = 1; },
    entry => { entry.lastReconciliationAttemptAt = 1_800_000_000_999; },
    entry => { entry.reconciliationAttemptCount = 99; },
    entry => { delete entry.reconciliationAttemptCount; }
  ]) {
    const corrupted = structuredClone(original);
    mutate(corrupted);
    storage.data.set(key, corrupted);
    await assert.rejects(ledger.get(order.orderId), /integrity validation/);
    const duplicate = await ledger.create(order, hash);
    assert.equal(duplicate.ok, false);
    assert.match(duplicate.reason, /Stored ledger record is invalid/);
  }
});


test("authenticated reconciliation metadata must satisfy strict shape invariants", async () => {
  const storage = fakeStorage();
  const ledger = makeLedger(storage);
  await ledger.create(order, hash);
  const key = "live-order:" + order.orderId;
  const original = structuredClone(storage.data.get(key));

  const malformedEntries = [
    { ...original, lastReconciliationAttemptAt: 1_800_000_000_100, reconciliationAttemptCount: 0 },
    { ...original, lastReconciliationAttemptAt: 1_800_000_000_100, reconciliationAttemptCount: -1 },
    { ...original, lastReconciliationAttemptAt: 1_800_000_000_100, reconciliationAttemptCount: 1.5 },
    { ...original, reconciliationAttemptCount: 1 },
    { ...original, lastReconciliationAttemptAt: 0, reconciliationAttemptCount: 1 },
    { ...original, lastReconciliationAttemptAt: 1_800_000_000_100, reconciliationAttemptCount: 1, extra: true }
  ];

  for (const malformed of malformedEntries) {
    const { integrity: _integrity, ...payload } = malformed;
    const authenticatedMalformed = await sealLedgerEntry(payload, TEST_INTEGRITY_SECRET);
    storage.data.set(key, authenticatedMalformed);
    await assert.rejects(ledger.get(order.orderId), /integrity validation/);
  }

  storage.data.set(key, original);
  assert.equal((await ledger.get(order.orderId)).record.status, "created");
});

test("legacy persisted entries without an integrity MAC fail closed without migration", async () => {
  const storage = fakeStorage();
  const ledger = makeLedger(storage);
  await ledger.create(order, hash);
  const key = "live-order:" + order.orderId;
  const legacy = structuredClone(storage.data.get(key));
  delete legacy.integrity;
  storage.data.set(key, legacy);
  await assert.rejects(ledger.get(order.orderId), /integrity validation/);
  const duplicate = await ledger.create(order, hash);
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.reason, /Stored ledger record is invalid/);
  assert.deepEqual(storage.data.get(key), legacy);
});


test("sell lifecycle record persists and reconciles through the durable ledger with its exact settlement and fee binding", async () => {
  const now = 1_800_000_000_100;
  const owner = "11111111111111111111111111111111";
  const tokenMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const signature = "1".repeat(64);
  const sellSpec = {
    side: "sell",
    owner,
    tokenMint,
    tokenDecimals: 6,
    tokenAmountAtomic: "1250000",
    outputMint: WRAPPED_SOL_MINT,
    minimumOutputLamports: "9000000",
    maxFeeLamports: "50000",
    estimatedFeeLamports: "12000",
    idempotencyKey: "sell-ledger-order-123456",
    quote: {
      provider: "jupiter-swap-v2",
      evidenceClass: "provider-response-unverified",
      inputMint: tokenMint,
      outputMint: WRAPPED_SOL_MINT,
      inputAmountAtomic: "1250000",
      outputAmountLamports: "9500000",
      fetchedAt: now - 1000
    }
  };
  const created = createLiveSellLifecycleRecord(sellSpec, now);
  assert.equal(created.ok, true);

  const transaction = {
    slot: 123,
    transaction: {
      signatures: [signature],
      message: { accountKeys: [
        { pubkey: owner, signer: true },
        "SysvarRent111111111111111111111111111111111",
        "SysvarC1ock11111111111111111111111111111111"
      ] }
    },
    meta: {
      err: null,
      fee: 5000,
      preTokenBalances: [
        { accountIndex: 1, mint: tokenMint, owner, uiTokenAmount: { amount: "1250000", decimals: 6 } },
        { accountIndex: 2, mint: WRAPPED_SOL_MINT, owner, uiTokenAmount: { amount: "0", decimals: 9 } }
      ],
      postTokenBalances: [
        { accountIndex: 1, mint: tokenMint, owner, uiTokenAmount: { amount: "0", decimals: 6 } },
        { accountIndex: 2, mint: WRAPPED_SOL_MINT, owner, uiTokenAmount: { amount: "9500000", decimals: 9 } }
      ]
    }
  };
  const storage = fakeStorage();
  const ledger = makeLedger(storage, {
    now: () => now,
    reconcileSignature: async observedSignature => ({
      signature: observedSignature,
      outcome: "confirmed",
      observedAt: now,
      slot: 123,
      transaction
    })
  });

  const persisted = await ledger.create(created.record, "f".repeat(64));
  assert.equal(persisted.ok, true);
  assert.equal(persisted.record.settlementBinding.maxFeeLamports, "50000");

  const validated = await ledger.transition(created.record.orderId, persisted.version, "validated");
  assert.equal(validated.ok, true);
  const submitted = await ledger.transition(created.record.orderId, validated.version, "submitted", {
    signature,
    settlementBinding: created.record.settlementBinding
  });
  assert.equal(submitted.ok, true);
  const uncertain = await ledger.transition(created.record.orderId, submitted.version, "reconciliation_required");
  assert.equal(uncertain.ok, true);

  const reconciled = await ledger.reconcile(created.record.orderId, uncertain.version);
  assert.equal(reconciled.ok, true);
  assert.equal(reconciled.pending, false);
  assert.equal(reconciled.record.status, "confirmed");
  assert.equal(reconciled.record.settlementProof.inputDebitAtomic, "1250000");
  assert.equal(reconciled.record.settlementProof.outputCreditAtomic, "9500000");
  assert.equal(reconciled.record.settlementProof.feeLamports, 5000);
  assert.equal(reconciled.record.settlementBinding.maxFeeLamports, "50000");
  assert.equal(reconciled.record.settlementProof.execution, "not-authorized");
  assert.equal((await ledger.get(created.record.orderId)).record.status, "confirmed");
});


test("durable sell ledger keeps an uncertain order when finalized fee exceeds its immutable ceiling", async () => {
  const now = 1_800_000_000_100;
  const owner = "11111111111111111111111111111111";
  const tokenMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const signature = testSignature("C");
  const sellSpec = {
    side: "sell", owner, tokenMint, tokenDecimals: 6,
    tokenAmountAtomic: "1250000", outputMint: WRAPPED_SOL_MINT,
    minimumOutputLamports: "9000000", maxFeeLamports: "50000",
    estimatedFeeLamports: "12000", idempotencyKey: "sell-fee-ceiling-order-12345",
    quote: {
      provider: "jupiter-swap-v2", evidenceClass: "provider-response-unverified",
      inputMint: tokenMint, outputMint: WRAPPED_SOL_MINT,
      inputAmountAtomic: "1250000", outputAmountLamports: "9500000",
      fetchedAt: now - 1000
    }
  };
  const created = createLiveSellLifecycleRecord(sellSpec, now);
  assert.equal(created.ok, true);
  const transaction = {
    slot: 124,
    transaction: {
      signatures: [signature],
      message: { accountKeys: [
        { pubkey: owner, signer: true },
        "SysvarRent111111111111111111111111111111111",
        "SysvarC1ock11111111111111111111111111111111"
      ] }
    },
    meta: {
      err: null, fee: 50001,
      preTokenBalances: [
        { accountIndex: 1, mint: tokenMint, owner, uiTokenAmount: { amount: "1250000", decimals: 6 } },
        { accountIndex: 2, mint: WRAPPED_SOL_MINT, owner, uiTokenAmount: { amount: "0", decimals: 9 } }
      ],
      postTokenBalances: [
        { accountIndex: 1, mint: tokenMint, owner, uiTokenAmount: { amount: "0", decimals: 6 } },
        { accountIndex: 2, mint: WRAPPED_SOL_MINT, owner, uiTokenAmount: { amount: "9500000", decimals: 9 } }
      ]
    }
  };
  const storage = fakeStorage();
  const ledger = makeLedger(storage, {
    now: () => now,
    reconcileSignature: async observedSignature => ({
      signature: observedSignature, outcome: "confirmed",
      observedAt: now, slot: 124, transaction
    })
  });
  const persisted = await ledger.create(created.record, "e".repeat(64));
  const validated = await ledger.transition(created.record.orderId, persisted.version, "validated");
  const submitted = await ledger.transition(created.record.orderId, validated.version, "submitted", {
    signature, settlementBinding: created.record.settlementBinding
  });
  const uncertain = await ledger.transition(created.record.orderId, submitted.version, "reconciliation_required");
  assert.equal(uncertain.ok, true);

  const reconciled = await ledger.reconcile(created.record.orderId, uncertain.version);
  assert.equal(reconciled.ok, false);
  assert.match(reconciled.reason, /settlement proof/i);
  const stored = await ledger.get(created.record.orderId);
  assert.equal(stored.record.status, "reconciliation_required");
  assert.equal(stored.record.settlementBinding.maxFeeLamports, "50000");
  assert.equal(stored.record.settlementProof, undefined);
});


test("createInTransaction reuses the caller transaction without opening a nested transaction", async () => {
  const storage = fakeStorage();
  const ledger = makeLedger(storage);
  const result = await storage.transaction(txn =>
    ledger.createInTransaction(txn, order, hash)
  );
  assert.equal(result.ok, true);
  assert.equal(result.duplicate, false);
  assert.equal(storage.transactionCalls, 1);
  assert.equal((await ledger.get(order.orderId)).version, 1);
});
