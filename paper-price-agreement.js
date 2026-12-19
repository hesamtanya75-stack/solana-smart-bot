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

/**
 * Convert an atomic-unit ratio without first rounding either large integer
 * through Number. Only the final JavaScript Number is rounded.
 */
export function atomicUnitRatioToNumber({
  numeratorAtomic,
  numeratorDecimals,
  denominatorAtomic,
  denominatorDecimals
} = {}) {
  const integerPattern = /^[1-9][0-9]{0,39}$/;
  if (typeof numeratorAtomic !== "string" || !integerPattern.test(numeratorAtomic) ||
      typeof denominatorAtomic !== "string" || !integerPattern.test(denominatorAtomic) ||
      !Number.isInteger(numeratorDecimals) || numeratorDecimals < 0 || numeratorDecimals > 18 ||
      !Number.isInteger(denominatorDecimals) || denominatorDecimals < 0 || denominatorDecimals > 18) {
    throw new TypeError("Invalid atomic-unit ratio");
  }
  const significantDigits = 17;
  const numeratorPrefix = numeratorAtomic.slice(0, significantDigits);
  const denominatorPrefix = denominatorAtomic.slice(0, significantDigits);
  const numeratorMantissa = Number(numeratorPrefix) / (10 ** (numeratorPrefix.length - 1));
  const denominatorMantissa = Number(denominatorPrefix) / (10 ** (denominatorPrefix.length - 1));
  const mantissa = numeratorMantissa / denominatorMantissa;
  const exponent = numeratorAtomic.length - denominatorAtomic.length +
    denominatorDecimals - numeratorDecimals;
  const result = Number(String(mantissa) + "e" + String(exponent));
  if (!Number.isFinite(result) || result <= 0) {
    throw new RangeError("Atomic-unit ratio is outside the supported numeric range");
  }
  return result;
}
