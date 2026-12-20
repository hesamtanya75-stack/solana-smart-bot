import test from "node:test";
import assert from "node:assert/strict";
import { comparePaperPrices, MAX_PAPER_PRICE_DEVIATION_PCT } from "../paper-price-agreement.js";
import { evaluateTrustedTimeQuoteWindow } from "../trusted-time-quote-window.js";

test("Paper price agreement accepts matching prices within the 1% limit", () => {
  assert.equal(MAX_PAPER_PRICE_DEVIATION_PCT, 1);
  const result = comparePaperPrices({ dexPriceUsd: 1, jupiterPriceUsd: 1.009 });
  assert.equal(result.ok, true);
  assert.ok(result.deviationPct < 1);
});

test("Paper price agreement accepts exactly the configured 1% boundary", () => {
  const result = comparePaperPrices({ dexPriceUsd: 1, jupiterPriceUsd: 1.01 });
  assert.equal(result.ok, true);
  assert.ok(Math.abs(result.deviationPct - 1) < 1e-12);
});

test("Paper price agreement rejects deviations above 1%", () => {
  const result = comparePaperPrices({ dexPriceUsd: 1, jupiterPriceUsd: 1.0101 });
  assert.equal(result.ok, false);
  assert.ok(result.deviationPct > 1);
});

test("Paper price agreement fails closed for invalid observations", () => {
  for (const input of [
    { dexPriceUsd: 0, jupiterPriceUsd: 1 },
    { dexPriceUsd: 1, jupiterPriceUsd: 0 },
    { dexPriceUsd: Number.NaN, jupiterPriceUsd: 1 },
    { dexPriceUsd: 1, jupiterPriceUsd: Number.POSITIVE_INFINITY }
  ]) assert.equal(comparePaperPrices(input).ok, false);
});

test("atomic-unit price ratio preserves large integer magnitudes", async () => {
  const { atomicUnitRatioToNumber } = await import("../paper-price-agreement.js");
  const price = atomicUnitRatioToNumber({
    numeratorAtomic: "5000000",
    numeratorDecimals: 6,
    denominatorAtomic: "1234567890123456789012345678901234567890",
    denominatorDecimals: 18
  });
  assert.ok(Number.isFinite(price) && price > 0);
  assert.ok(Math.abs(price / 4.0500000364500003e-21 - 1) < 1e-14);
});

test("atomic-unit price ratio handles ordinary values and rejects invalid inputs", async () => {
  const { atomicUnitRatioToNumber } = await import("../paper-price-agreement.js");
  assert.equal(atomicUnitRatioToNumber({
    numeratorAtomic: "5000000", numeratorDecimals: 6,
    denominatorAtomic: "2500000", denominatorDecimals: 6
  }), 2);
  assert.throws(() => atomicUnitRatioToNumber({
    numeratorAtomic: "0", numeratorDecimals: 6,
    denominatorAtomic: "1", denominatorDecimals: 6
  }), /Invalid atomic-unit ratio/);
  assert.throws(() => atomicUnitRatioToNumber({
    numeratorAtomic: "1", numeratorDecimals: 19,
    denominatorAtomic: "1", denominatorDecimals: 6
  }), /Invalid atomic-unit ratio/);
});


test("trusted-time quote freshness uses the full start and commit uncertainty intervals", () => {
  const accepted = evaluateTrustedTimeQuoteWindow({
    startTimestampMs: 1_800_000_000_000,
    startUncertaintyMs: 100,
    elapsedMs: 500,
    commitTimestampMs: 1_800_000_010_000,
    commitUncertaintyMs: 100,
    maxAgeMs: 15_000
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.minimumPossibleAgeMs, 9_300);
  assert.equal(accepted.maximumPossibleAgeMs, 10_200);

  const staleAtUpperBound = evaluateTrustedTimeQuoteWindow({
    startTimestampMs: 1_800_000_000_000,
    startUncertaintyMs: 1_000,
    elapsedMs: 100,
    commitTimestampMs: 1_800_000_014_500,
    commitUncertaintyMs: 1_000,
    maxAgeMs: 15_000
  });
  assert.equal(staleAtUpperBound.ok, false);
  assert.match(staleAtUpperBound.reason, /may be stale/);
});

test("trusted-time quote freshness rejects a possible future quote and invalid intervals", () => {
  const future = evaluateTrustedTimeQuoteWindow({
    startTimestampMs: 1_800_000_030_000,
    startUncertaintyMs: 10_000,
    elapsedMs: 1,
    commitTimestampMs: 1_800_000_000_000,
    commitUncertaintyMs: 0,
    maxAgeMs: 15_000,
    allowedFutureMs: 30_000
  });
  assert.equal(future.ok, false);
  assert.match(future.reason, /may be in the future/);

  const invalid = evaluateTrustedTimeQuoteWindow({
    startTimestampMs: 1_800_000_000_000,
    startUncertaintyMs: -1,
    elapsedMs: 10,
    commitTimestampMs: 1_800_000_001_000,
    commitUncertaintyMs: 10,
    maxAgeMs: 15_000
  });
  assert.equal(invalid.ok, false);
  assert.match(invalid.reason, /inputs are invalid/);
});
