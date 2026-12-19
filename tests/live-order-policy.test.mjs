import test from "node:test";
import assert from "node:assert/strict";
import { validateLiveOrderPolicy } from "../live-order-policy.js";

const now = 1_800_000_000_000;
const policy = {
  liveEnabled: true, emergencyPause: false, maxOrderSol: 0.1,
  maxDailySol: 0.5, maxOpenPositions: 4, maxSlippageBps: 500, maxEstimatedFeeSol: 0.002
};
const order = {
  amountSol: 0.05, dailySpendSol: 0.1, estimatedFeeSol: 0.001, openPositions: 1,
  inputMint: "So11111111111111111111111111111111111111112",
  outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  idempotencyKey: "order-key-123456789",
  riskEvidence: {
    passed: true,
    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    riskSource: "worker-inspectMint",
    riskSummary: { rugScore: 120, largestHolderPct: 12, topTenHolderPct: 35 },
    checkedAt: now - 1000
  },
  quote: {
    trusted: true, evidenceClass: "provider-response-authenticated", checkedAt: now - 1000,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmount: 0.05, minimumOutput: 100, slippageBps: 250
  }
};

test("execution policy remains blocked until quote authenticity is cryptographically verified", () => {
  const result = validateLiveOrderPolicy(order, policy, now);
  assert.equal(result.ok, false);
  assert.ok(result.errors.includes("Quote authenticity has no cryptographic verifier at the execution boundary"));
});

test("caller-controlled trusted flags and provenance strings cannot authorize a quote", () => {
  for (const quote of [
    order.quote,
    { ...order.quote, trusted: false },
    { ...order.quote, evidenceClass: "provider-response-unverified" },
    { ...order.quote, evidenceClass: undefined },
    { ...order.quote, authenticityVerified: true, attestation: { signature: "forged" } }
  ]) {
    const result = validateLiveOrderPolicy({ ...order, quote }, policy, now);
    assert.equal(result.ok, false);
    assert.ok(result.errors.includes("Quote authenticity has no cryptographic verifier at the execution boundary"));
  }
});

test("live mode and emergency pause fail closed", () => {
  assert.equal(validateLiveOrderPolicy(order, { ...policy, liveEnabled: false }, now).ok, false);
  assert.equal(validateLiveOrderPolicy(order, { ...policy, emergencyPause: true }, now).ok, false);
});

test("caller-supplied daily spend and position counts are never treated as authoritative", () => {
  for (const forged of [
    { dailySpendSol: 0, openPositions: 0 },
    { dailySpendSol: 0.499, openPositions: 0 },
    { dailySpendSol: 0, openPositions: 999999 },
    { dailySpendSol: Number.MAX_VALUE, openPositions: -1 },
    { dailySpendSol: undefined, openPositions: undefined }
  ]) {
    const result = validateLiveOrderPolicy({ ...order, ...forged }, policy, now);
    assert.equal(result.ok, false);
    assert.ok(result.errors.includes(
      "Atomic budget and open-position reservation ledger is not integrated"
    ));
  }
});

test("order and daily spend limits are enforced", () => {
  assert.equal(validateLiveOrderPolicy({ ...order, amountSol: 0.2 }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, dailySpendSol: 0.49 }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, openPositions: 4 }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, estimatedFeeSol: 0.01 }, policy, now).ok, false);
  assert.ok(!validateLiveOrderPolicy({ ...order, dailySpendSol: 0.449 }, policy, now).ok);
  assert.equal(validateLiveOrderPolicy({ ...order, dailySpendSol: 0.4491 }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, dailySpendSol: Number.MAX_VALUE }, policy, now).ok, false);
});

test("missing, stale, future, or mismatched quote and risk evidence fail closed", () => {
  assert.equal(validateLiveOrderPolicy({ ...order, quote: null }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, riskEvidence: { ...order.riskEvidence, checkedAt: now - 40000 } }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({
    ...order, riskEvidence: { ...order.riskEvidence, mint: order.inputMint }
  }, policy, now).ok, false, "risk evidence must bind to the exact output mint");
  assert.equal(validateLiveOrderPolicy({
    ...order, riskEvidence: { ...order.riskEvidence, riskSummary: { ...order.riskEvidence.riskSummary, largestHolderPct: 30.01 } }
  }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({
    ...order, riskEvidence: { ...order.riskEvidence, riskSummary: { ...order.riskEvidence.riskSummary, rugScore: 2501 } }
  }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, quote: { ...order.quote, checkedAt: now + 1 } }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, quote: { ...order.quote, outputMint: "wrong" } }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, quote: { ...order.quote, inputAmount: 0.04 } }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, quote: { ...order.quote, slippageBps: 501 } }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, quote: { ...order.quote, slippageBps: NaN } }, policy, now).ok, false);
  const { slippageBps: _missingSlippage, ...quoteWithoutSlippage } = order.quote;
  assert.equal(validateLiveOrderPolicy({ ...order, quote: quoteWithoutSlippage }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, estimatedFeeSol: undefined }, policy, now).ok, false);
});

test("idempotency key rejects whitespace and unsafe characters", () => {
  assert.equal(validateLiveOrderPolicy({ ...order, idempotencyKey: "key with spaces 123" }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, idempotencyKey: "key/unsafe-123456" }, policy, now).ok, false);
  const validKeyResult = validateLiveOrderPolicy({ ...order, idempotencyKey: "valid-key_123456789" }, policy, now);
  assert.ok(!validKeyResult.errors.some(error => error.includes("idempotency key")));
});

test("invalid values, clock, and absent idempotency key are rejected", () => {
  assert.equal(validateLiveOrderPolicy(order, policy, NaN).ok, false);
  assert.equal(validateLiveOrderPolicy(order, policy, Infinity).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, amountSol: Infinity }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, idempotencyKey: "" }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, idempotencyKey: "                " }, policy, now).ok, false);
});

test("quote and risk evidence expire immediately beyond their exact freshness windows", () => {
  const boundaryOrder = {
    ...order,
    quote: { ...order.quote, checkedAt: now - 15000 },
    riskEvidence: { ...order.riskEvidence, checkedAt: now - 30000 }
  };
  assert.equal(validateLiveOrderPolicy(boundaryOrder, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({
    ...boundaryOrder,
    quote: { ...boundaryOrder.quote, checkedAt: now - 15001 }
  }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({
    ...boundaryOrder,
    riskEvidence: { ...boundaryOrder.riskEvidence, checkedAt: now - 30001 }
  }, policy, now).ok, false);
});

test("mint addresses must have plausible Solana Base58 syntax", () => {
  assert.equal(validateLiveOrderPolicy({ ...order, inputMint: "bad-mint" }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, outputMint: "0".repeat(32) }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, outputMint: "O".repeat(32) }, policy, now).ok, false);
});

test("array and malformed evidence payloads fail closed", () => {
  assert.equal(validateLiveOrderPolicy([], policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({
    ...order, quote: []
  }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({
    ...order, riskEvidence: []
  }, policy, now).ok, false);
});

test("missing or identical input/output mints fail closed", () => {
  assert.equal(validateLiveOrderPolicy({ ...order, inputMint: undefined }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, outputMint: "" }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({ ...order, inputMint: order.outputMint }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({
    ...order, quote: { ...order.quote, inputMint: undefined }
  }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({
    ...order, quote: { ...order.quote, inputMint: order.quote.outputMint }
  }, policy, now).ok, false);
});

test("non-finite quote and risk timestamps are rejected", () => {
  assert.equal(validateLiveOrderPolicy({
    ...order, quote: { ...order.quote, checkedAt: NaN }
  }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({
    ...order, quote: { ...order.quote, checkedAt: Infinity }
  }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({
    ...order, riskEvidence: { ...order.riskEvidence, checkedAt: NaN }
  }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({
    ...order, riskEvidence: { ...order.riskEvidence, checkedAt: Infinity }
  }, policy, now).ok, false);
});

test("malformed policy and invalid minimum output fail closed", () => {
  assert.equal(validateLiveOrderPolicy(order, null, now).ok, false);
  assert.equal(validateLiveOrderPolicy(order, [], now).ok, false);
  assert.equal(validateLiveOrderPolicy(order, { ...policy, maxDailySol: NaN }, now).ok, false);
  assert.equal(validateLiveOrderPolicy({
    ...order, quote: { ...order.quote, minimumOutput: 0 }
  }, policy, now).ok, false);
  assert.equal(validateLiveOrderPolicy({
    ...order, quote: { ...order.quote, minimumOutput: Infinity }
  }, policy, now).ok, false);
});
