import test from "node:test";
import assert from "node:assert/strict";
import {
  validateLiveSellOrderSpec,
  WRAPPED_SOL_MINT
} from "../live-sell-order-spec.js";

const now = 1_800_000_000_000;
const order = {
  side: "sell",
  owner: "11111111111111111111111111111111",
  tokenMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  tokenDecimals: 6,
  tokenAmountAtomic: "1250000",
  outputMint: WRAPPED_SOL_MINT,
  minimumOutputLamports: "9000000",
  maxFeeLamports: "50000",
  estimatedFeeLamports: "12000",
  idempotencyKey: "sell-order-key-123456789",
  quote: {
    provider: "jupiter-swap-v2",
    evidenceClass: "provider-response-unverified",
    inputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    outputMint: WRAPPED_SOL_MINT,
    inputAmountAtomic: "1250000",
    outputAmountLamports: "9500000",
    fetchedAt: now - 1000
  }
};

test("valid sell specification remains explicitly non-authorizing", () => {
  const result = validateLiveSellOrderSpec(order, now);
  assert.equal(result.ok, true);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.authorization, false);
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
  assert.equal(result.transactionBuilt, false);
  assert.equal(result.quoteAuthenticityVerified, false);
});

test("rejects wrong side, invalid owner, and invalid token mint", () => {
  assert.equal(validateLiveSellOrderSpec({ ...order, side: "buy" }, now).ok, false);
  assert.equal(validateLiveSellOrderSpec({ ...order, owner: "not-a-wallet" }, now).ok, false);
  assert.equal(validateLiveSellOrderSpec({ ...order, tokenMint: WRAPPED_SOL_MINT }, now).ok, false);
  assert.equal(validateLiveSellOrderSpec({ ...order, tokenMint: "0".repeat(32) }, now).ok, false);
});

test("rejects malformed token precision and atomic amounts", () => {
  for (const tokenAmountAtomic of [0, 1, "", "0", "-1", "+1", "1e6", "01"]) {
    assert.equal(validateLiveSellOrderSpec({ ...order, tokenAmountAtomic }, now).ok, false);
  }
  for (const tokenDecimals of [-1, 256, 1.5, NaN]) {
    assert.equal(validateLiveSellOrderSpec({ ...order, tokenDecimals }, now).ok, false);
  }
});

test("rejects non-SOL output, insufficient proceeds, and fee ceiling breaches", () => {
  assert.equal(validateLiveSellOrderSpec({ ...order, outputMint: order.tokenMint }, now).ok, false);
  assert.equal(validateLiveSellOrderSpec({
    ...order, quote: { ...order.quote, outputAmountLamports: "8999999" }
  }, now).ok, false);
  assert.equal(validateLiveSellOrderSpec({ ...order, estimatedFeeLamports: "50001" }, now).ok, false);
});

test("rejects stale, future, mismatched, or untrusted-provenance quotes", () => {
  assert.equal(validateLiveSellOrderSpec({
    ...order, quote: { ...order.quote, fetchedAt: now - 15001 }
  }, now).ok, false);
  assert.equal(validateLiveSellOrderSpec({
    ...order, quote: { ...order.quote, fetchedAt: now + 1 }
  }, now).ok, false);
  assert.equal(validateLiveSellOrderSpec({
    ...order, quote: { ...order.quote, inputAmountAtomic: "1250001" }
  }, now).ok, false);
  assert.equal(validateLiveSellOrderSpec({
    ...order, quote: { ...order.quote, evidenceClass: "provider-response-authenticated" }
  }, now).ok, false);
});

test("requires a bounded idempotency key and exact supported object fields", () => {
  assert.equal(validateLiveSellOrderSpec({ ...order, idempotencyKey: "bad key" }, now).ok, false);
  assert.equal(validateLiveSellOrderSpec({ ...order, unexpected: "extra" }, now).ok, false);
  assert.equal(validateLiveSellOrderSpec({
    ...order, quote: { ...order.quote, unexpected: "extra" }
  }, now).ok, false);
});

test("rejects malformed clock, arrays, and hostile property access fail-closed", () => {
  assert.equal(validateLiveSellOrderSpec(order, NaN).ok, false);
  assert.equal(validateLiveSellOrderSpec([], now).ok, false);
  const hostile = new Proxy(order, { ownKeys() { throw new Error("hostile"); } });
  assert.equal(validateLiveSellOrderSpec(hostile, now).ok, false);
});
