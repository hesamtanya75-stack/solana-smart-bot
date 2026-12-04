import { recomputeHistoricalCaptureEventRange } from "./historical-token-account-event-range.mjs";
import { validateAuthenticatedHistoricalTokenAccountStateEvidence } from "./authenticated-historical-token-account-state-evidence.mjs";
import { correlateHistoricalAccountWriteEvents } from "./historical-account-write-event-correlation.mjs";

function snapshotJson(value, budget = { nodes: 0, stringBytes: 0 }) {
  function visit(input, depth) {
    budget.nodes += 1;
    if (budget.nodes > 100000 || depth > 16) throw new Error("composite evidence exceeds bounded JSON limits");
    if (input === null || typeof input === "boolean") return input;
    if (typeof input === "string") {
      budget.stringBytes += Buffer.byteLength(input, "utf8");
      if (budget.stringBytes > 4 * 1024 * 1024) throw new Error("composite evidence exceeds string limit");
      return input;
    }
    if (typeof input === "number") {
      if (!Number.isSafeInteger(input)) throw new Error("composite evidence numbers must be safe integers");
      return input;
    }
    if (!input || typeof input !== "object") throw new Error("composite evidence contains a non-JSON value");
    if (Array.isArray(input)) {
      if (Object.getPrototypeOf(input) !== Array.prototype) throw new Error("composite evidence array is not plain");
      const length = Object.getOwnPropertyDescriptor(input, "length")?.value;
      if (!Number.isSafeInteger(length) || length < 0 || length > 65536) {
        throw new Error("composite evidence array length is invalid");
      }
      const keys = Reflect.ownKeys(input);
      if (keys.length !== length + 1 || !keys.includes("length")) {
        throw new Error("composite evidence array is sparse or decorated");
      }
      const result = [];
      for (let index = 0; index < length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
        if (!descriptor || !("value" in descriptor) || descriptor.enumerable !== true) {
          throw new Error("composite evidence array contains an accessor or hole");
        }
        result.push(visit(descriptor.value, depth + 1));
      }
      return result;
    }
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error("composite evidence record is not plain");
    }
    const keys = Reflect.ownKeys(input);
    if (keys.length > 256 || keys.some(key => typeof key !== "string")) {
      throw new Error("composite evidence record has unsupported keys");
    }
    const result = Object.create(null);
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor || !("value" in descriptor) || descriptor.enumerable !== true) {
        throw new Error("composite evidence record contains an accessor or hidden field");
      }
      result[key] = visit(descriptor.value, depth + 1);
    }
    return result;
  }
  return visit(value, 0);
}

function reject(reason, eventRange = null, accountEvidence = null) {
  return Object.freeze({
    schema: "solana-authenticated-historical-composite-evidence/v1",
    status: "rejected",
    eventRangeDigestRecomputed: eventRange?.eventRangeDigestRecomputed === true,
    operatorAttestationAuthenticated: accountEvidence?.operatorAttestationAuthenticated === true,
    rootedSlotContinuityVerified: accountEvidence?.rootedSlotContinuityVerified === true,
    structuralValidation: accountEvidence?.structuralValidation === true,
    providerEventCompletenessVerified: false,
    historicalAccountStateVerified: false,
    verified: false,
    reason,
    ...(eventRange ? { eventRange } : {}),
    ...(accountEvidence ? { accountEvidence } : {})
  });
}

/**
 * Binds the retained ordered event bytes to the same signed manifest and
 * historical account-state bundle. This proves local digest consistency plus
 * signed operator attestation/structural consistency only; it does not prove
 * provider delivery completeness, canonical root provenance, or ledger state.
 */
export function validateAuthenticatedHistoricalCompositeEvidence(
  events, evidence, manifest, manifestTrust, eventTrust, expected = {}
) {
  try {
    const safeEvents = snapshotJson(events);
    const safeEvidence = snapshotJson(evidence);
    const safeManifest = snapshotJson(manifest);
    const safeManifestTrust = snapshotJson(manifestTrust);
    const safeEventTrust = snapshotJson(eventTrust);
    const safeExpected = snapshotJson(expected);

    const accountEvidence = validateAuthenticatedHistoricalTokenAccountStateEvidence(
      safeEvidence, safeManifest, safeManifestTrust, safeExpected
    );
    if (accountEvidence.operatorAttestationAuthenticated !== true ||
        accountEvidence.rootedSlotContinuityVerified !== true ||
        accountEvidence.structuralValidation !== true ||
        accountEvidence.verified !== false) {
      return reject("authenticated-account-evidence-rejected", null, accountEvidence);
    }

    // Recompute the local digest using the provider identity actually present
    // in the retained event bytes, then compare it with the independently
    // supplied trust pin below. This keeps byte-level recomputation separate
    // from provider authorization and preserves a precise mismatch result.
    const eventRangeTrust = {
      ...safeEventTrust,
      providerId: safeEvents[0]?.providerId ?? safeEventTrust.providerId
    };
    const eventRange = recomputeHistoricalCaptureEventRange(
      safeEvents, safeManifest.payload, eventRangeTrust
    );
    if (eventRange.eventRangeDigestRecomputed !== true ||
        eventRange.targetTransactionObserved !== true ||
        eventRange.verified !== false) {
      return reject("historical-event-range-recomputation-failed", eventRange, accountEvidence);
    }

    if (eventRange.streamId !== accountEvidence.streamId ||
        eventRange.providerId !== safeEventTrust.providerId ||
        eventRange.providerId !== safeEvidence.capture.providerId ||
        safeEvidence.capture.streamId !== accountEvidence.streamId ||
        eventRange.eventRangeDigest !== safeManifest.payload.eventRangeDigest) {
      return reject("event-range-provider-stream-or-manifest-binding-mismatch", eventRange, accountEvidence);
    }

    const accountWriteCorrelation = correlateHistoricalAccountWriteEvents(safeEvents, safeEvidence);
    if (accountWriteCorrelation.accountWriteEventsCorrelated !== true ||
        accountWriteCorrelation.verified !== false) {
      return reject("historical-account-write-event-correlation-failed", eventRange, accountEvidence);
    }

    return Object.freeze({
      schema: "solana-authenticated-historical-composite-evidence/v1",
      status: "operator-attested-event-range-and-structural-account-evidence",
      eventRangeDigestRecomputed: true,
      eventRangeDigest: eventRange.eventRangeDigest,
      eventCount: eventRange.eventCount,
      sequenceStart: eventRange.sequenceStart,
      sequenceEnd: eventRange.sequenceEnd,
      providerId: eventRange.providerId,
      streamId: eventRange.streamId,
      streamEpoch: eventRange.streamEpoch,
      targetTransactionObserved: true,
      accountWriteEventsCorrelated: true,
      correlatedWriteCount: accountWriteCorrelation.correlatedWriteCount,
      operatorAttestationAuthenticated: true,
      rootedSlotContinuityVerified: true,
      structuralValidation: true,
      transactionSignature: accountEvidence.transactionSignature,
      transactionSlot: accountEvidence.transactionSlot,
      transactionIndex: accountEvidence.transactionIndex,
      transactionBlockhash: accountEvidence.transactionBlockhash,
      manifestSha256: accountEvidence.manifestSha256,
      providerEventCompletenessVerified: false,
      historicalAccountStateVerified: false,
      rootAnchorCanonicalityVerified: false,
      verified: false,
      limitations: Object.freeze([
        "event-range-digest-is-recomputed-over-caller-supplied-retained-records",
        "signed-operator-attestation-does-not-prove-provider-delivery-completeness",
        "provider-identity-and-cluster-pins-require-independent-provisioning",
        "root-anchor-canonicality-and-historical-ledger-provenance-are-external",
        "account-write-event-bytes-are-correlated-to-retained-write-rows-but-pre-state-provenance-remains-unverified",
        "event-write-correlation-does-not-prove-provider-delivery-completeness-or-ledger-provenance"
      ])
    });
  } catch {
    return reject("composite-evidence-input-inspection-failed");
  }
}
