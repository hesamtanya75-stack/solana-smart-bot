// Gateway-internal quorum policy for independently verified Roughtime samples.
//
// SECURITY BOUNDARY: this function does NOT verify Roughtime packets, roots,
// delegations, or signatures. Its caller must pass samples only after a
// cryptographic Roughtime verifier has authenticated each response against a
// separately pinned operator root. Never expose this as a public trust API.
// The V29 CI workflow runs dedicated interval-policy regression tests.
const MAX_SOURCES = 2;
const MAX_UNCERTAINTY_MS = 10_000;

function validSample(sample) {
  return sample !== null &&
    typeof sample === "object" &&
    !Array.isArray(sample) &&
    sample.verified === true &&
    typeof sample.operatorId === "string" &&
    /^[a-z0-9][a-z0-9.-]{2,127}$/.test(sample.operatorId) &&
    Number.isSafeInteger(sample.timestampMs) &&
    sample.timestampMs > 0 &&
    Number.isSafeInteger(sample.uncertaintyMs) &&
    sample.uncertaintyMs >= 0 &&
    sample.uncertaintyMs <= MAX_UNCERTAINTY_MS;
}

/**
 * Require exactly two cryptographically verified, distinct operator samples.
 * Returns the midpoint and uncertainty of their intersecting time intervals.
 * No local wall-clock value is used to create or widen the trusted interval.
 */
export function evaluateTrustedTimeQuorum(samples) {
  if (!Array.isArray(samples) || samples.length !== MAX_SOURCES ||
      !samples.every(validSample)) {
    return { ok: false, reason: "two verified trusted-time sources are required" };
  }

  const [first, second] = samples;
  if (first.operatorId === second.operatorId) {
    return { ok: false, reason: "trusted-time sources are not independent operators" };
  }

  const lowerBound = Math.max(
    first.timestampMs - first.uncertaintyMs,
    second.timestampMs - second.uncertaintyMs
  );
  const upperBound = Math.min(
    first.timestampMs + first.uncertaintyMs,
    second.timestampMs + second.uncertaintyMs
  );
  if (lowerBound > upperBound) {
    return { ok: false, reason: "trusted-time source intervals do not overlap" };
  }

  const timestampMs = Math.floor((lowerBound + upperBound) / 2);
  const uncertaintyMs = Math.ceil((upperBound - lowerBound) / 2);
  return Object.freeze({
    ok: true,
    timestampMs,
    uncertaintyMs,
    sourceCount: 2,
    operatorIds: Object.freeze([first.operatorId, second.operatorId])
  });
}
