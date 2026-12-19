/**
 * Conservatively checks quote-response retrieval freshness using two trusted
 * time intervals and a monotonic elapsed duration. The quote endpoint does
 * not provide an authenticated source timestamp, so this bounds only when
 * our request/response occurred, not the age of any upstream cached market data.
 */
export function evaluateTrustedTimeQuoteWindow({
  startTimestampMs,
  startUncertaintyMs,
  elapsedMs,
  commitTimestampMs,
  commitUncertaintyMs,
  maxAgeMs,
  allowedFutureMs = 30_000
} = {}) {
  if (!Number.isSafeInteger(startTimestampMs) || startTimestampMs <= 0 ||
      !Number.isSafeInteger(startUncertaintyMs) || startUncertaintyMs < 0 || startUncertaintyMs > 10_000 ||
      !Number.isFinite(elapsedMs) || elapsedMs < 0 ||
      !Number.isSafeInteger(commitTimestampMs) || commitTimestampMs <= 0 ||
      !Number.isSafeInteger(commitUncertaintyMs) || commitUncertaintyMs < 0 || commitUncertaintyMs > 10_000 ||
      !Number.isSafeInteger(maxAgeMs) || maxAgeMs <= 0 ||
      !Number.isSafeInteger(allowedFutureMs) || allowedFutureMs < 0) {
    return { ok: false, reason: "Trusted-time quote window inputs are invalid" };
  }

  const quoteLowerBoundMs = startTimestampMs - startUncertaintyMs;
  const quoteUpperBoundMs = startTimestampMs + startUncertaintyMs + Math.ceil(elapsedMs);
  const commitLowerBoundMs = commitTimestampMs - commitUncertaintyMs;
  const commitUpperBoundMs = commitTimestampMs + commitUncertaintyMs;
  const minimumPossibleAgeMs = commitLowerBoundMs - quoteUpperBoundMs;
  const maximumPossibleAgeMs = commitUpperBoundMs - quoteLowerBoundMs;

  if (![quoteLowerBoundMs, quoteUpperBoundMs, commitLowerBoundMs, commitUpperBoundMs,
    minimumPossibleAgeMs, maximumPossibleAgeMs].every(Number.isSafeInteger)) {
    return { ok: false, reason: "Trusted-time quote interval exceeds the safe integer range" };
  }
  if (maximumPossibleAgeMs > maxAgeMs) {
    return { ok: false, reason: "Jupiter quote response may be stale across the trusted-time interval" };
  }
  if (minimumPossibleAgeMs < -allowedFutureMs) {
    return { ok: false, reason: "Jupiter quote response may be in the future across the trusted-time interval" };
  }
  return { ok: true, minimumPossibleAgeMs, maximumPossibleAgeMs };
}
