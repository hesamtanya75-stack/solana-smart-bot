import test from "node:test";
import assert from "node:assert/strict";
import { comparePaperPrices, MAX_PAPER_PRICE_DEVIATION_PCT } from "../paper-price-agreement.js";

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
