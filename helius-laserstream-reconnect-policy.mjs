import { assessLaserstreamReplayStart } from "./helius-laserstream-replay-policy.mjs";

/**
 * Prepare one bounded reconnect attempt without changing durable state.
 *
 * The caller must freshly obtain firstAvailable from the authenticated
 * endpoint before calling this function. A reconnect is allowed only when
 * the durable stream epoch is unchanged and the requested replay range still
 * covers the checkpoint. This helper never sleeps, subscribes, advances a
 * checkpoint, or marks provider data complete.
 */
export function prepareHeliusLaserstreamReconnect({
  checkpoint,
  previousStreamEpoch,
  nextStreamEpoch,
  firstAvailable,
  attempt,
  maxAttempts = 3
}) {
  const rejected = (status, reason, details = {}) => Object.freeze({
    schema: "helius-laserstream-reconnect/v1",
    status,
    accepted: false,
    reason,
    ...details,
    providerEventCompletenessVerified: false,
    historicalAccountStateVerified: false,
    verified: false
  });

  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10 ||
      !Number.isSafeInteger(attempt) || attempt < 1) {
    return rejected("invalid-attempt", "attempt-or-retry-limit-is-invalid");
  }
  if (attempt > maxAttempts) {
    return rejected("retry-exhausted", "bounded-reconnect-attempt-limit-reached", {
      attempt,
      maxAttempts
    });
  }
  if (!checkpoint || typeof checkpoint !== "object" ||
      typeof checkpoint.streamEpoch !== "string" ||
      typeof previousStreamEpoch !== "string" ||
      typeof nextStreamEpoch !== "string") {
    return rejected("invalid-epoch", "checkpoint-or-stream-epoch-is-invalid");
  }
  if (previousStreamEpoch !== checkpoint.streamEpoch ||
      nextStreamEpoch !== checkpoint.streamEpoch) {
    return rejected("stream-epoch-mismatch", "reconnect-stream-epoch-changed", {
      checkpointStreamEpoch: checkpoint.streamEpoch,
      previousStreamEpoch,
      nextStreamEpoch
    });
  }

  const replay = assessLaserstreamReplayStart({ checkpoint, firstAvailable });
  if (!replay.accepted) {
    return rejected("replay-rejected", replay.reason, {
      replayStatus: replay.status,
      checkpointSlot: checkpoint.lastFinalizedSlot,
      firstAvailableSlot: replay.firstAvailableSlot,
      missingFromSlot: replay.missingFromSlot,
      missingThroughSlot: replay.missingThroughSlot
    });
  }

  return Object.freeze({
    schema: "helius-laserstream-reconnect/v1",
    status: "reconnect-permitted",
    accepted: true,
    attempt,
    maxAttempts,
    streamEpoch: checkpoint.streamEpoch,
    fromSlot: replay.fromSlot,
    firstAvailableSlot: replay.firstAvailableSlot,
    replayDuplicatesExpected: true,
    checkpointMutation: false,
    providerEventCompletenessVerified: false,
    historicalAccountStateVerified: false,
    verified: false
  });
}
