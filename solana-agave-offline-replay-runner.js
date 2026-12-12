import { createAgaveReplayCaptureCollector } from "./solana-agave-replay-capture-collector.js";
import { validateAgaveHistoricalReplayArtifact } from "./solana-agave-historical-replay-evidence.js";
import { isValidSolanaPublicKey } from "./solana-wallet-reconciliation.js";

export const PINNED_AGAVE_OFFLINE_REPLAY_COMMIT =
  "1e809a7adad6b413f70c3e2171ab7a89b4fa9e87";

const SHA256 = /^[a-f0-9]{64}$/;
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function isValidTransactionSignature(value) {
  if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value)) return false;
  let decoded = 0n;
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit < 0) return false;
    decoded = decoded * 58n + BigInt(digit);
  }
  let byteLength = 0;
  for (let remaining = decoded; remaining > 0n; remaining >>= 8n) byteLength += 1;
  for (const character of value) {
    if (character !== "1") break;
    byteLength += 1;
  }
  return byteLength === 64;
}
const MAX_TASKS = 10_000;
const MAX_COLLECTOR_LIMITS = Object.freeze({
  maxTasks: 10_000,
  maxFramesPerTask: 320,
  maxTotalFrames: 100_000,
  maxFrameBytes: 256 * 1024,
  maxTotalBytes: 16 * 1024 * 1024
});

function copyProgramVersions(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 128 ||
      Object.getPrototypeOf(value) !== Array.prototype) return null;
  const arrayKeys = Reflect.ownKeys(value);
  if (arrayKeys.length !== value.length + 1 || !arrayKeys.includes("length")) return null;
  const copied = [];
  for (let index = 0; index < value.length; index += 1) {
    const itemDescriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!itemDescriptor || !itemDescriptor.enumerable ||
        !Object.prototype.hasOwnProperty.call(itemDescriptor, "value")) return null;
    const item = itemDescriptor.value;
    if (!isRecord(item)) return null;
    const allowed = ["programId", "deploymentSlot", "executableSha256", "programDataSha256"];
    const keys = Reflect.ownKeys(item);
    if (keys.some(key => typeof key !== "string" || !allowed.includes(key))) return null;
    const copy = {};
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      if (!descriptor || !descriptor.enumerable ||
          !Object.prototype.hasOwnProperty.call(descriptor, "value")) return null;
      copy[key] = descriptor.value;
    }
    if (!["programId", "deploymentSlot", "executableSha256"].every(key =>
      Object.prototype.hasOwnProperty.call(copy, key))) return null;
    copied.push(Object.freeze(copy));
  }
  return Object.freeze(copied);
}

function failure(reason) {
  return Object.freeze({
    ok: false,
    status: "offline-replay-unavailable",
    reason,
    producerAuthenticityVerified: false,
    historicalReplayVerified: false,
    execution: "not-authorized"
  });
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeTaskIds(values) {
  if (!Array.isArray(values) || values.length < 1 || values.length > MAX_TASKS) {
    return null;
  }
  const refs = [];
  try {
    for (const value of values) {
      const slotScoped = value !== null && typeof value === "object" && !Array.isArray(value);
      const rawId = slotScoped ? value.taskId : value;
      const id = typeof rawId === "bigint" ? rawId.toString(10) : rawId;
      if (typeof id !== "string" || !/^(0|[1-9][0-9]{0,38})$/.test(id)) return null;
      const parsed = BigInt(id);
      if (parsed < 0n || parsed > (1n << 128n) - 1n) return null;
      if (slotScoped) {
        if (!Number.isSafeInteger(value.slot) || value.slot < 0) return null;
        refs.push(Object.freeze({ slot: value.slot, taskId: parsed.toString(10) }));
      } else {
        refs.push(parsed.toString(10));
      }
    }
  } catch {
    return null;
  }
  const slotScoped = typeof refs[0] === "object";
  if (refs.some(ref => (typeof ref === "object") !== slotScoped)) return null;
  for (let i = 1; i < refs.length; i += 1) {
    const previous = refs[i - 1];
    const current = refs[i];
    const outOfOrder = slotScoped
      ? current.slot < previous.slot ||
        (current.slot === previous.slot && BigInt(current.taskId) <= BigInt(previous.taskId))
      : BigInt(previous) >= BigInt(current);
    if (outOfOrder) return null;
  }
  return refs;
}

function normalizeCollectorLimits(value, taskCount) {
  if (!isRecord(value)) return null;
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== "string" || !Object.prototype.hasOwnProperty.call(MAX_COLLECTOR_LIMITS, key))) return null;
  const limits = {};
  for (const key of Object.keys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !Object.prototype.hasOwnProperty.call(descriptor, "value")) return null;
    const limit = descriptor.value;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_COLLECTOR_LIMITS[key]) return null;
    limits[key] = limit;
  }
  const maxTasks = limits.maxTasks ?? MAX_COLLECTOR_LIMITS.maxTasks;
  if (taskCount > maxTasks) return null;
  return limits;
}

/**
 * Orchestrate a strictly offline, pinned-Agave historical replay capture.
 *
 * The adapter is the boundary to an Agave build that actually exposes the
 * replay-only scheduler completion sink. This module does not emulate Agave,
 * fetch RPC data, sign, submit, or authenticate the producer. It refuses
 * adapters that do not explicitly declare offline mode and the pinned source.
 *
 * Adapter contract:
 *   mode: "offline"
 *   getRuntimeIdentity() -> { commit, binarySha256, featureSetDigest }
 *   verifySnapshot({ rootSlot, genesisHash }) ->
 *     { rootSlot, bankHash, provenanceDigest, genesisHash }
 *   replayRange({ startSlot, endSlot, expectedTaskIds, onTaskCompletion }) ->
 *     { manifestDigest, targetBankHash, schedulerDrained,
 *       slotReplayVerified, bankHashVerified }
 *
 * replayRange must invoke onTaskCompletion once for each scheduled task, with
 * { slot?, taskId, transactionIndex, transactionIdentity, outcome,
 *   failureReason?, trace?, captureError? }. transactionIndex is the canonical
 * ledger ordinal and must equal the scheduler task ID for this pinned adapter.
 * Failed transactions must use outcome:"failed", a bounded failureReason, and no trace;
 * successful transactions must use outcome:"succeeded" and a complete non-empty trace.
 * The adapter must await all handler completions before returning. expectedTaskIds may be plain u128 IDs for a
 * single scheduler stream or { slot, taskId } references for fork-aware replay;
 * fork-aware adapters must include slot on every completion. The collector checks
 * duplicates, omissions, ordinal binding, canonical ordering, identity uniqueness,
 * and memory limits.
 */
async function runAgaveOfflineHistoricalReplayInternal({
  adapter,
  request,
  collectorLimits = {}
} = {}) {
  if (!isRecord(adapter) || adapter.mode !== "offline" ||
      typeof adapter.getRuntimeIdentity !== "function" ||
      typeof adapter.verifySnapshot !== "function" ||
      typeof adapter.replayRange !== "function") {
    return failure("A complete adapter explicitly restricted to offline replay is required");
  }
  if (!isRecord(request) ||
      request.agaveCommit !== PINNED_AGAVE_OFFLINE_REPLAY_COMMIT ||
      !Number.isSafeInteger(request.rootSlot) || request.rootSlot < 0 ||
      !Number.isSafeInteger(request.targetSlot) || request.targetSlot <= request.rootSlot ||
      !isValidSolanaPublicKey(request.genesisHash) ||
      !isValidTransactionSignature(request.targetSignature) ||
      !Number.isSafeInteger(request.expectedTransactionIndex) || request.expectedTransactionIndex < 0 ||
      !isValidSolanaPublicKey(request.expectedTargetBlockId) ||
      !isValidSolanaPublicKey(request.expectedRecentBlockhash) ||
      !SHA256.test(request.expectedTargetBankHash || "")) {
    return failure("Pinned Agave commit, cluster, exact target transaction, replay range, or bank identity is invalid");
  }

  const expectedTaskIds = normalizeTaskIds(request.expectedTaskIds);
  if (!expectedTaskIds) {
    return failure("Canonical ordered task IDs are missing, duplicated, or outside u128 bounds");
  }

  let runtime;
  let snapshot;
  try {
    runtime = await adapter.getRuntimeIdentity();
    if (!isRecord(runtime) ||
        runtime.commit !== PINNED_AGAVE_OFFLINE_REPLAY_COMMIT ||
        !SHA256.test(runtime.binarySha256 || "") ||
        !SHA256.test(runtime.featureSetDigest || "")) {
      return failure("Runtime binary/source/feature-set identity is not pinned and complete");
    }

    snapshot = await adapter.verifySnapshot({
      rootSlot: request.rootSlot,
      genesisHash: request.genesisHash
    });
  } catch {
    return failure("Runtime identity or historical snapshot verification failed");
  }

  if (!isRecord(snapshot) ||
      snapshot.rootSlot !== request.rootSlot ||
      snapshot.genesisHash !== request.genesisHash ||
      !SHA256.test(snapshot.bankHash || "") ||
      !SHA256.test(snapshot.provenanceDigest || "")) {
    return failure("Historical snapshot root, cluster, bank hash, or provenance is invalid");
  }

  const safeCollectorLimits = normalizeCollectorLimits(collectorLimits, expectedTaskIds.length);
  if (!safeCollectorLimits) {
    return failure("Collector limits are malformed, exceed hard caps, or cannot contain the canonical task set");
  }

  let collector;
  try {
    collector = createAgaveReplayCaptureCollector({
      ...safeCollectorLimits,
      expectedTaskIds
    });
  } catch {
    return failure("Bounded replay capture collector could not be initialized");
  }
  let callbackFailure = null;
  const onTaskCompletion = completion => {
    if (callbackFailure) return callbackFailure;
    const recorded = collector.record(completion);
    if (!recorded.ok) callbackFailure = recorded.reason;
    return recorded;
  };

  let replay;
  try {
    replay = await adapter.replayRange({
      startSlot: request.rootSlot + 1,
      endSlot: request.targetSlot,
      expectedTaskIds: [...expectedTaskIds],
      onTaskCompletion
    });
  } catch {
    return failure("Canonical Agave ledger replay or scheduler completion failed");
  }

  if (callbackFailure) return failure(callbackFailure);
  if (!isRecord(replay) ||
      replay.schedulerDrained !== true ||
      replay.slotReplayVerified !== true ||
      replay.bankHashVerified !== true ||
      replay.targetBankHash !== request.expectedTargetBankHash ||
      !SHA256.test(replay.manifestDigest || "") ||
      !isRecord(replay.canonicalLedger) ||
      replay.canonicalLedger.readOnly !== true ||
      replay.canonicalLedger.rpcFallbackUsed !== false ||
      replay.canonicalLedger.allAncestorSlotsComplete !== true ||
      replay.canonicalLedger.interSlotChecksPassed !== true ||
      replay.canonicalLedger.targetSlotComplete !== true ||
      !isRecord(replay.canonicalLedger.targetTransaction) ||
      !Array.isArray(replay.programVersions) || replay.programVersions.length < 1 ||
      replay.canonicalLedger.targetTransaction.slot !== request.targetSlot ||
      replay.canonicalLedger.targetTransaction.signature !== request.targetSignature ||
      replay.canonicalLedger.targetTransaction.transactionIndex !== request.expectedTransactionIndex ||
      replay.canonicalLedger.targetTransaction.blockId !== request.expectedTargetBlockId ||
      replay.canonicalLedger.targetTransaction.recentBlockhash !== request.expectedRecentBlockhash) {
    return failure("Read-only canonical ledger replay, exact target transaction, complete ancestor slots, manifest, or bank-hash verification failed");
  }

  const programVersions = copyProgramVersions(replay.programVersions);
  if (!programVersions) return failure("Canonical historical program-version capture is missing or malformed");

  const capture = collector.finalize({
    schedulerDrained: replay.schedulerDrained,
    slotReplayVerified: replay.slotReplayVerified,
    bankHashVerified: replay.bankHashVerified
  });
  if (!capture.ok) return failure(capture.reason);

  return Object.freeze({
    ok: true,
    status: "offline-replay-capture-collected-untrusted",
    runtime: Object.freeze({
      name: "agave",
      commit: runtime.commit,
      binarySha256: runtime.binarySha256,
      featureSetDigest: runtime.featureSetDigest
    }),
    cluster: Object.freeze({ genesisHash: request.genesisHash }),
    replay: Object.freeze({
      ancestorStartSlot: request.rootSlot + 1,
      ancestorEndSlot: request.targetSlot,
      snapshot: Object.freeze({
        rootSlot: snapshot.rootSlot,
        bankHash: snapshot.bankHash,
        provenanceDigest: snapshot.provenanceDigest
      }),
      manifestDigest: replay.manifestDigest,
      targetBankHash: replay.targetBankHash,
      targetTransaction: Object.freeze({
        slot: replay.canonicalLedger.targetTransaction.slot,
        signature: replay.canonicalLedger.targetTransaction.signature,
        transactionIndex: replay.canonicalLedger.targetTransaction.transactionIndex,
        blockId: replay.canonicalLedger.targetTransaction.blockId,
        recentBlockhash: replay.canonicalLedger.targetTransaction.recentBlockhash
      }),
      canonicalLedger: Object.freeze({
        readOnly: true,
        rpcFallbackUsed: false,
        allAncestorSlotsComplete: true,
        interSlotChecksPassed: true,
        targetSlotComplete: true
      })
    }),
    records: capture.records,
    programVersions,
    producerAuthenticityVerified: false,
    historicalReplayVerified: false,
    execution: "not-authorized"
  });
}


/**
 * Public hostile-input boundary. Destructuring and adapter/request inspection
 * happen inside the guarded internal call so throwing Proxy traps and getters
 * fail closed instead of escaping as rejected promises.
 */
export async function runAgaveOfflineHistoricalReplay(input = {}) {
  try {
    return await runAgaveOfflineHistoricalReplayInternal(input);
  } catch {
    return failure("Offline replay input inspection failed on an unsupported or hostile object");
  }
}


/**
 * Assemble the target transaction's schema-v2 artifact from the exact runtime
 * completion captured by the offline replay runner. The expected binding must
 * come from the independently decoded canonical transaction; this helper does
 * not authenticate that source or the Agave producer.
 */
export function buildAgaveHistoricalReplayArtifactFromCapture({
  captureResult,
  expected,
  programVersions
} = {}) {
  try {
    if (!isRecord(captureResult) || captureResult.ok !== true ||
        captureResult.status !== "offline-replay-capture-collected-untrusted" ||
        !isRecord(captureResult.runtime) || !isRecord(captureResult.cluster) ||
        !isRecord(captureResult.replay) || !Array.isArray(captureResult.records)) {
      return failure("A successful bounded offline replay capture is required");
    }
    const versions = copyProgramVersions(programVersions ?? captureResult.programVersions);
    if (!versions) return failure("Canonical historical program-version evidence is missing or malformed");
    if (!isRecord(expected) || !Number.isSafeInteger(expected.slot) ||
        !Number.isSafeInteger(expected.transactionIndex) ||
        typeof expected.signature !== "string") {
      return failure("Expected canonical SDK transaction binding is missing or malformed");
    }
    const replay = captureResult.replay;
    const replayTarget = replay.targetTransaction;
    if (captureResult.cluster.genesisHash !== expected.genesisHash ||
        !isRecord(replayTarget) ||
        replayTarget.slot !== expected.slot ||
        replayTarget.signature !== expected.signature ||
        replayTarget.transactionIndex !== expected.transactionIndex) {
      return failure("Offline replay target identity does not match the expected SDK transaction binding");
    }
    const matches = captureResult.records.filter(record =>
      record && record.slot === expected.slot &&
      record.transactionIndex === expected.transactionIndex &&
      record.transactionIdentity === expected.signature
    );
    if (matches.length !== 1) {
      return failure("Exactly one slot-scoped runtime completion must match the expected target transaction");
    }
    const target = matches[0];
    if (target.outcome !== "succeeded" || !Array.isArray(target.trace) || target.trace.length < 1) {
      return failure("The exact target transaction did not succeed with a complete runtime trace; no positive artifact may be assembled");
    }
    const artifact = Object.freeze({
      schemaVersion: 2,
      evidenceClass: "agave-historical-replay-trace-untrusted",
      cluster: Object.freeze({ genesisHash: captureResult.cluster.genesisHash }),
      slot: Object.freeze({
        number: expected.slot,
        blockId: replay.targetTransaction?.blockId
      }),
      transaction: Object.freeze({
        signature: expected.signature,
        slot: expected.slot,
        recentBlockhash: replay.targetTransaction?.recentBlockhash,
        transactionIndex: expected.transactionIndex
      }),
      runtime: Object.freeze({
        name: "agave",
        commit: captureResult.runtime.commit,
        binarySha256: captureResult.runtime.binarySha256,
        featureSetDigest: captureResult.runtime.featureSetDigest
      }),
      replay: Object.freeze({
        complete: true,
        manifestDigest: replay.manifestDigest,
        snapshot: replay.snapshot,
        ancestorStartSlot: replay.ancestorStartSlot,
        ancestorEndSlot: replay.ancestorEndSlot,
        targetBankHash: replay.targetBankHash
      }),
      programVersions: versions,
      capture: Object.freeze({
        complete: true,
        frames: target.trace
      })
    });
    const validation = validateAgaveHistoricalReplayArtifact({ artifact, expected });
    if (!validation.ok) {
      return failure("Assembled schema-v2 replay artifact failed structural binding: " + validation.reason);
    }
    return Object.freeze({
      ok: true,
      status: "historical-replay-artifact-assembled-untrusted",
      artifact,
      validation,
      producerAuthenticityVerified: false,
      historicalReplayVerified: false,
      signerPrivilegesVerified: false,
      writablePrivilegesVerified: false,
      execution: "not-authorized"
    });
  } catch {
    return failure("Historical replay artifact assembly failed on malformed or hostile input");
  }
}
