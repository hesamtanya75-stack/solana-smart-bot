const MAX_U64 = (1n << 64n) - 1n;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function rejected(status, reason, details = {}) {
  return Object.freeze({
    schema: "helius-laserstream-replay-policy/v1",
    status,
    accepted: false,
    reason,
    ...details,
    providerEventCompletenessVerified: false,
    historicalAccountStateVerified: false,
    verified: false
  });
}

/**
 * Decide whether a durable finalized checkpoint is still inside the replay
 * window reported by LaserStream subscribeReplayInfo().
 *
 * This is a local policy function only: callers must obtain firstAvailable
 * from the authenticated endpoint immediately before subscribing. It never
 * clamps an out-of-retention checkpoint forward because doing so would hide a
 * data gap. The requested fromSlot equals the checkpoint slot so replayed
 * events at that slot can be deduplicated by their source identities.
 */
export function assessLaserstreamReplayStart({ checkpoint, firstAvailable }) {
  if (!checkpoint || typeof checkpoint !== "object" ||
      typeof checkpoint.streamEpoch !== "string" ||
      checkpoint.streamEpoch.length < 1 || checkpoint.streamEpoch.length > 128 ||
      !Number.isSafeInteger(checkpoint.lastFinalizedSlot) ||
      checkpoint.lastFinalizedSlot < 0) {
    return rejected("invalid-checkpoint", "durable-checkpoint-is-invalid");
  }

  if (firstAvailable === undefined || firstAvailable === null) {
    return rejected(
      "replay-unavailable",
      "provider-did-not-report-a-replay-lower-bound",
      { checkpointSlot: checkpoint.lastFinalizedSlot }
    );
  }
  if (typeof firstAvailable !== "string" || !/^(0|[1-9][0-9]*)$/.test(firstAvailable)) {
    return rejected("invalid-provider-bound", "firstAvailable-is-not-a-canonical-decimal-string");
  }

  // The supported slot range is at most 16 decimal digits. Bound input size
  // before BigInt parsing so an untrusted provider string cannot trigger
  // avoidable large-integer work.
  if (firstAvailable.length > String(Number.MAX_SAFE_INTEGER).length) {
    return rejected("invalid-provider-bound", "firstAvailable-exceeds-supported-slot-range");
  }

  const lowerBound = BigInt(firstAvailable);
  if (lowerBound > MAX_U64 || lowerBound > MAX_SAFE) {
    return rejected("invalid-provider-bound", "firstAvailable-exceeds-supported-slot-range");
  }
  const firstAvailableSlot = Number(lowerBound);
  const checkpointSlot = checkpoint.lastFinalizedSlot;

  if (firstAvailableSlot > checkpointSlot) {
    return rejected(
      "retention-gap",
      "durable-checkpoint-is-older-than-provider-replay-retention",
      {
        checkpointSlot,
        firstAvailableSlot,
        missingFromSlot: checkpointSlot,
        missingThroughSlot: firstAvailableSlot - 1
      }
    );
  }

  return Object.freeze({
    schema: "helius-laserstream-replay-policy/v1",
    status: "replay-range-available",
    accepted: true,
    streamEpoch: checkpoint.streamEpoch,
    checkpointSlot,
    firstAvailableSlot,
    fromSlot: checkpointSlot,
    replayDuplicatesExpected: true,
    providerEventCompletenessVerified: false,
    historicalAccountStateVerified: false,
    verified: false
  });
}
