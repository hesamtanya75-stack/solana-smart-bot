// Paper-only market cross-check. The threshold is explicit and intentionally
// independent of live-order policy or execution authorization.
export const MAX_PAPER_PRICE_DEVIATION_PCT = 1;

export function comparePaperPrices({
  dexPriceUsd,
  jupiterPriceUsd,
  maxDeviationPct = MAX_PAPER_PRICE_DEVIATION_PCT
} = {}) {
  if (!Number.isFinite(dexPriceUsd) || dexPriceUsd <= 0 ||
      !Number.isFinite(jupiterPriceUsd) || jupiterPriceUsd <= 0 ||
      !Number.isFinite(maxDeviationPct) || maxDeviationPct < 0 || maxDeviationPct > 100) {
    return { ok: false, reason: "Invalid price observation or deviation policy" };
  }
  const deviationPct = Math.abs(jupiterPriceUsd - dexPriceUsd) / dexPriceUsd * 100;
  return {
    ok: deviationPct <= maxDeviationPct + Number.EPSILON * Math.max(1, maxDeviationPct) * 8,
    deviationPct,
    maxDeviationPct
  };
}
