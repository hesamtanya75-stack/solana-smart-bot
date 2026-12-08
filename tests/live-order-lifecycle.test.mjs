const testSignature = (digit = "2") => "1".repeat(63) + digit;
import test from "node:test";
import assert from "node:assert/strict";
import { validateOrderRecord, transitionOrder, mayResubmit } from "../live-order-lifecycle.js";
const base = { orderId: "order-id-1234567890", status: "created", createdAt: 1_800_000_000_000 };
const settlementBinding = {
  owner: "11111111111111111111111111111111",
  inputMint: "So11111111111111111111111111111111111111112",
  outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  inputAmountAtomic: "1000",
  minimumOutputAtomic: "2000",
  maxFeeLamports: "10000"
};
const settlementProof = signature => ({
  ok: true,
  mode: "finalized-swap-settlement-verification",
  evidenceClass: "provider-parsed-finalized-transaction-delta",
  attribution: "transaction metadata balance deltas; provider completeness is not cryptographically proven",
  execution: "not-authorized",
  swapInstructionVerified: false,
  providerCompletenessVerified: false,
  accountOwnershipCryptographicallyVerified: false,
  proofScope: "owner-mint balance deltas only; no swap-program execution or CPI-route verification",
  signature,
  owner: settlementBinding.owner,
  slot: 99,
  inputMint: settlementBinding.inputMint,
  inputDebitAtomic: settlementBinding.inputAmountAtomic,
  outputMint: settlementBinding.outputMint,
  outputCreditAtomic: "2500",
  feeLamports: 5000
});

test("validates created order and allows only preparation transitions", () => {
  assert.equal(validateOrderRecord(base).ok, true);
  assert.equal(mayResubmit(base), true);
  const validated = transitionOrder(base, "validated");
  assert.equal(validated.ok, true);
  assert.equal(transitionOrder(base, "submitted", { signature: testSignature(), settlementBinding }).ok, false);
  assert.equal(transitionOrder(validated.record, "submitted", { signature: testSignature(), settlementBinding }).ok, true);
});

test("submitted or uncertain orders cannot be blindly resent", () => {
  const sent = transitionOrder({ ...base, status: "validated" }, "submitted", { signature: testSignature(), settlementBinding }).record;
  assert.equal(mayResubmit(sent), false);
  const uncertain = transitionOrder(sent, "reconciliation_required").record;
  assert.equal(mayResubmit(uncertain), false);
});

test("uncertain outcomes must reconcile before terminal resolution", () => {
  const sent = transitionOrder({ ...base, status: "validated" }, "submitted", { signature: testSignature(), settlementBinding }).record;
  assert.equal(transitionOrder(sent, "confirmed", { finalizedAt: 1_800_000_000_100 }).ok, false);
  const uncertain = transitionOrder(sent, "reconciliation_required").record;
  assert.equal(transitionOrder(uncertain, "confirmed", { finalizedAt: 1_800_000_000_100, reconciledAt: 1_800_000_000_090, reconciliationResult: "confirmed", settlementProof: settlementProof(testSignature()) }).ok, true);
  assert.equal(transitionOrder(uncertain, "failed", { finalizedAt: 1_800_000_000_100, reconciledAt: 1_800_000_000_090, reconciliationResult: "failed" }).ok, true);
});

test("terminal orders cannot transition or resubmit", () => {
  const rejected = transitionOrder(base, "rejected").record;
  assert.equal(transitionOrder(rejected, "validated").ok, false);
  assert.equal(mayResubmit(rejected), false);
});

test("invalid identifiers, statuses, timestamps, and signatures fail closed", () => {
  assert.equal(validateOrderRecord({ ...base, orderId: "tiny" }).ok, false);
  assert.equal(validateOrderRecord({ ...base, status: "unknown" }).ok, false);
  assert.equal(validateOrderRecord({ ...base, createdAt: NaN }).ok, false);
  assert.equal(validateOrderRecord({ ...base, status: "submitted" }).ok, false);
  assert.equal(transitionOrder(base, "validated", []).ok, false);
});

test("stored records reject signature and outcome fields in incompatible states", () => {
  assert.equal(validateOrderRecord({ ...base, signature: testSignature() }).ok, false);
  assert.equal(validateOrderRecord({ ...base, finalizedAt: 1_800_000_000_100 }).ok, false);
  assert.equal(validateOrderRecord({ ...base, failureReason: "rejected" }).ok, false);
  const failedWithoutSignature = { ...base, status: "failed", finalizedAt: 1_800_000_000_100 };
  assert.equal(validateOrderRecord(failedWithoutSignature).ok, false);
  const failedWithSignature = { ...failedWithoutSignature, signature: testSignature() };
  assert.equal(validateOrderRecord(failedWithSignature).ok, false);
  assert.equal(validateOrderRecord({
    ...failedWithSignature, settlementBinding,
    reconciledAt: 1_800_000_000_090, reconciliationResult: "failed"
  }).ok, true);
});

test("order records reject unexpected fields and malformed finalization metadata", () => {
  assert.equal(validateOrderRecord({ ...base, walletPrivateKey: "never-allow" }).ok, false);
  assert.equal(validateOrderRecord({ ...base, clientOverride: true }).ok, false);
  assert.equal(validateOrderRecord({ ...base, finalizedAt: "later" }).ok, false);
  assert.equal(validateOrderRecord({ ...base, failureReason: "x".repeat(501) }).ok, false);
});

test("transition metadata is accepted only for compatible target statuses", () => {
  assert.equal(transitionOrder(base, "validated", { signature: testSignature(), settlementBinding }).ok, false);
  assert.equal(transitionOrder(base, "validated", { finalizedAt: 1_800_000_000_100 }).ok, false);
  assert.equal(transitionOrder(base, "validated", { failureReason: "no-go" }).ok, false);
  const validated = transitionOrder(base, "validated").record;
  assert.equal(transitionOrder(validated, "submitted", { signature: testSignature(), settlementBinding }).ok, true);
  const submitted = transitionOrder(validated, "submitted", { signature: testSignature(), settlementBinding }).record;
  assert.equal(transitionOrder(submitted, "confirmed", { finalizedAt: 1_800_000_000_100 }).ok, false);
  const reconciled = transitionOrder(submitted, "reconciliation_required").record;
  assert.equal(transitionOrder(reconciled, "confirmed", { finalizedAt: 1_800_000_000_100 }).ok, false);
  assert.equal(transitionOrder(reconciled, "confirmed", { finalizedAt: 1_800_000_000_100, reconciledAt: 1_800_000_000_090, reconciliationResult: "failed" }).ok, false);
  assert.equal(transitionOrder(reconciled, "confirmed", { finalizedAt: 1_800_000_000_100, reconciledAt: 1_800_000_000_090, reconciliationResult: "confirmed", settlementProof: settlementProof(testSignature()) }).ok, true);
});

test("transition metadata cannot overwrite immutable order identity", () => {
  assert.equal(transitionOrder(base, "validated", { orderId: "attacker-overwrite-123" }).ok, false);
  assert.equal(transitionOrder(base, "validated", { createdAt: 9 }).ok, false);
  assert.equal(transitionOrder(base, "validated", { requestHash: "x" }).ok, false);
});


test("all submitted and terminal chain states require a valid settlement binding", () => {
  const signature = testSignature();
  assert.equal(validateOrderRecord({
    ...base, status: "submitted", signature
  }).ok, false);
  assert.equal(validateOrderRecord({
    ...base, status: "reconciliation_required", signature, settlementBinding
  }).ok, true);
  assert.equal(validateOrderRecord({
    ...base, status: "validated",
    settlementBinding: { ...settlementBinding, owner: "0".repeat(32) }
  }).ok, false);
  assert.equal(validateOrderRecord({
    ...base, status: "validated",
    settlementBinding: { ...settlementBinding, inputAmountAtomic: 1000 }
  }).ok, false);
});

test("submitted orders require an immutable positive fee ceiling", () => {
  const missingFeeCeiling = { ...settlementBinding };
  delete missingFeeCeiling.maxFeeLamports;
  const validated = transitionOrder(base, "validated");
  assert.equal(validated.ok, true);
  assert.equal(transitionOrder(validated.record, "submitted", {
    signature: testSignature(),
    settlementBinding: missingFeeCeiling
  }).ok, false);
  assert.equal(validateOrderRecord({
    ...base,
    status: "reconciliation_required",
    signature: testSignature(),
    settlementBinding: missingFeeCeiling
  }).ok, false);
});

test("settlement binding cannot be changed when an order is submitted", () => {
  const prepared = {
    ...base, status: "validated", settlementBinding
  };
  assert.equal(transitionOrder(prepared, "submitted", {
    signature: testSignature(), settlementBinding
  }).ok, true);
  assert.equal(transitionOrder(prepared, "submitted", {
    signature: testSignature(),
    settlementBinding: { ...settlementBinding, minimumOutputAtomic: "2001" }
  }).ok, false);
  assert.equal(transitionOrder(prepared, "submitted", {
    signature: testSignature(),
    settlementBinding: { ...settlementBinding, maxFeeLamports: "6000" }
  }).ok, false);
});


test("settlement proofs reject unexpected fields instead of persisting unvalidated extensions", () => {
  const signature = testSignature();
  const submitted = transitionOrder(
    { ...base, status: "validated" },
    "submitted",
    { signature, settlementBinding }
  ).record;
  const uncertain = transitionOrder(submitted, "reconciliation_required").record;
  const proofWithExtension = {
    ...settlementProof(signature),
    nestedOverride: { status: "failed" }
  };
  const result = transitionOrder(uncertain, "confirmed", {
    finalizedAt: 1_800_000_000_100,
    reconciledAt: 1_800_000_000_100,
    reconciliationResult: "confirmed",
    settlementProof: proofWithExtension
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /settlement proof/i);
});

test("settlement proofs cannot overstate swap, provider, or account-ownership verification", () => {
  const signature = testSignature();
  const submitted = transitionOrder(
    { ...base, status: "validated" },
    "submitted",
    { signature, settlementBinding }
  ).record;
  const uncertain = transitionOrder(submitted, "reconciliation_required").record;
  const unsafeProofs = [
    { ...settlementProof(signature), swapInstructionVerified: true },
    { ...settlementProof(signature), providerCompletenessVerified: true },
    { ...settlementProof(signature), accountOwnershipCryptographicallyVerified: true },
    { ...settlementProof(signature), proofScope: "cryptographic swap proof" }
  ];
  for (const proof of unsafeProofs) {
    const result = transitionOrder(uncertain, "confirmed", {
      finalizedAt: 1_800_000_000_100,
      reconciledAt: 1_800_000_000_100,
      reconciliationResult: "confirmed",
      settlementProof: proof
    });
    assert.equal(result.ok, false);
  }
});


test("order record validator contains hostile Proxy traps and accessor properties", () => {
  const hostileKeys = new Proxy({}, {
    ownKeys() { throw new Error("hostile ownKeys"); }
  });
  const hostileGetter = {};
  Object.defineProperty(hostileGetter, "orderId", {
    enumerable: true,
    get() { throw new Error("hostile getter"); }
  });

  for (const candidate of [hostileKeys, hostileGetter]) {
    const result = validateOrderRecord(candidate);
    assert.equal(result.ok, false);
    assert.match(result.reason, /failed closed|unsupported fields|order id/i);
  }

  const nestedBinding = {
    ...base,
    settlementBinding: new Proxy({}, {
      ownKeys() { throw new Error("hostile nested binding"); }
    })
  };
  const nestedResult = validateOrderRecord(nestedBinding);
  assert.equal(nestedResult.ok, false);
  assert.match(nestedResult.reason, /failed closed/i);
});


test("order transition contains hostile metadata Proxy traps and accessors", () => {
  const validRecord = { ...base, status: "validated" };
  const hostileKeys = new Proxy({}, {
    ownKeys() { throw new Error("hostile metadata ownKeys"); }
  });
  const hostileGetter = {};
  Object.defineProperty(hostileGetter, "signature", {
    enumerable: true,
    get() { throw new Error("hostile metadata getter"); }
  });

  for (const metadata of [hostileKeys, hostileGetter]) {
    const result = transitionOrder(validRecord, "submitted", metadata);
    assert.equal(result.ok, false);
    assert.match(result.reason, /failed closed/i);
  }
});
