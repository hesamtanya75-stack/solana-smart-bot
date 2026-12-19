// Gateway-internal quorum policy for independently verified Roughtime samples.
//
// SECURITY BOUNDARY: this function does NOT verify Roughtime packets, roots,
// delegations, or signatures. Its caller must pass samples only after a
// cryptographic Roughtime verifier has authenticated each response against a
// separately pinned operator root. Never expose this as a public trust API.
// The V29 CI workflow runs dedicated interval-policy regression tests.
const MAX_SOURCES = 3;
const MAX_UNCERTAINTY_MS = 10_000;

function validSample(sample) {
  if (sample === null || typeof sample !== "object" || Array.isArray(sample) ||
      sample.verified !== true ||
      typeof sample.operatorId !== "string" ||
      !/^[a-z0-9][a-z0-9.-]{2,127}$/.test(sample.operatorId) ||
      !Number.isSafeInteger(sample.timestampMs) || sample.timestampMs <= 0 ||
      !Number.isSafeInteger(sample.uncertaintyMs) ||
      sample.uncertaintyMs < 0 || sample.uncertaintyMs > MAX_UNCERTAINTY_MS) {
    return false;
  }

  // Reject intervals whose endpoints cannot be represented exactly as safe
  // integers. A safe center timestamp alone does not make its bounds safe.
  return Number.isSafeInteger(sample.timestampMs - sample.uncertaintyMs) &&
    Number.isSafeInteger(sample.timestampMs + sample.uncertaintyMs);
}

/**
 * Require exactly three cryptographically verified, distinct operator samples.
 * Returns the midpoint and uncertainty of their intersecting time intervals.
 * No local wall-clock value is used to create or widen the trusted interval.
 */
export function evaluateTrustedTimeQuorum(samples) {
  if (!Array.isArray(samples) || samples.length !== MAX_SOURCES ||
      !samples.every(validSample)) {
    return { ok: false, reason: "three verified trusted-time sources are required" };
  }

  const operatorIds = samples.map(sample => sample.operatorId);
  if (new Set(operatorIds).size !== MAX_SOURCES) {
    return { ok: false, reason: "trusted-time sources are not independent operators" };
  }

  const lowerBound = Math.max(...samples.map(
    sample => sample.timestampMs - sample.uncertaintyMs
  ));
  const upperBound = Math.min(...samples.map(
    sample => sample.timestampMs + sample.uncertaintyMs
  ));
  if (lowerBound > upperBound) {
    return { ok: false, reason: "trusted-time source intervals do not overlap" };
  }

  // The intersecting interval is at most 2 * MAX_UNCERTAINTY_MS wide, so
  // subtracting its endpoints is safe; avoid adding two large epoch values.
  const timestampMs = lowerBound + Math.floor((upperBound - lowerBound) / 2);
  const uncertaintyMs = Math.ceil((upperBound - lowerBound) / 2);
  if (!Number.isSafeInteger(timestampMs) || !Number.isSafeInteger(uncertaintyMs)) {
    return { ok: false, reason: "trusted-time quorum interval is outside safe integer bounds" };
  }

  return Object.freeze({
    ok: true,
    timestampMs,
    uncertaintyMs,
    sourceCount: MAX_SOURCES,
    operatorIds: Object.freeze(operatorIds)
  });
}
