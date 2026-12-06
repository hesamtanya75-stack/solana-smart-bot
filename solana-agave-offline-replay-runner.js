import { createAgaveReplayCaptureCollector } from "./solana-agave-replay-capture-collector.js";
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
 * { slot?, taskId, transactionIdentity, trace, captureError? }, and must await all
 * handler completions before returning. expectedTaskIds may be plain u128 IDs for a
 * single scheduler stream or { slot, taskId } references for fork-aware replay;
 * fork-aware adapters must include slot on every completion. The collector checks
 * duplicates, omissions, canonical ordering, identity uniqueness, and memory limits.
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
      replay.canonicalLedger.targetTransaction.slot !== request.targetSlot ||
      replay.canonicalLedger.targetTransaction.signature !== request.targetSignature ||
      replay.canonicalLedger.targetTransaction.transactionIndex !== request.expectedTransactionIndex ||
      replay.canonicalLedger.targetTransaction.blockId !== request.expectedTargetBlockId ||
      replay.canonicalLedger.targetTransaction.recentBlockhash !== request.expectedRecentBlockhash) {
    return failure("Read-only canonical ledger replay, exact target transaction, complete ancestor slots, manifest, or bank-hash verification failed");
  }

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
