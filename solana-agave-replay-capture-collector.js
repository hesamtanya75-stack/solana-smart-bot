/**
 * Bounded, fail-closed collector for opt-in Agave replay task completions.
 *
 * This is the offline consumer boundary only. It does not create a scheduler
 * callback, prove that Agave replay ran, authenticate a producer, or authorize
 * execution. The caller must supply the exact ordered task IDs from the
 * canonical ledger replay range and finalize only after replay verification.
 */

const DEFAULT_MAX_TASKS = 10_000;
const DEFAULT_MAX_FRAMES_PER_TASK = 320;
const DEFAULT_MAX_TOTAL_FRAMES = 100_000;
const DEFAULT_MAX_FRAME_BYTES = 256 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 16 * 1024 * 1024;

function normalizeTaskId(value) {
  if (typeof value === "bigint") {
    if (value < 0n || value > (1n << 128n) - 1n) return null;
    return value.toString(10);
  }
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,38})$/.test(value)) return null;
  try {
    const parsed = BigInt(value);
    return parsed <= (1n << 128n) - 1n ? parsed.toString(10) : null;
  } catch {
    return null;
  }
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function failed(reason) {
  return Object.freeze({
    ok: false,
    status: "replay-capture-unavailable",
    reason,
    producerAuthenticityVerified: false,
    historicalReplayVerified: false,
    execution: "not-authorized"
  });
}

/**
 * Create a collector whose expectedTaskIds are in canonical ledger order.
 * Completion callbacks may arrive in any order; finalize emits canonical order.
 */
export function createAgaveReplayCaptureCollector({
  expectedTaskIds,
  maxTasks = DEFAULT_MAX_TASKS,
  maxFramesPerTask = DEFAULT_MAX_FRAMES_PER_TASK,
  maxTotalFrames = DEFAULT_MAX_TOTAL_FRAMES,
  maxFrameBytes = DEFAULT_MAX_FRAME_BYTES,
  maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES
} = {}) {
  if (!Array.isArray(expectedTaskIds) ||
      !Number.isSafeInteger(maxTasks) || maxTasks < 1 ||
      !Number.isSafeInteger(maxFramesPerTask) || maxFramesPerTask < 1 ||
      !Number.isSafeInteger(maxTotalFrames) || maxTotalFrames < 1 ||
      !Number.isSafeInteger(maxFrameBytes) || maxFrameBytes < 1 ||
      !Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 1 ||
      expectedTaskIds.length < 1 || expectedTaskIds.length > maxTasks) {
    throw new TypeError("A bounded, non-empty canonical task ID list is required");
  }

  const orderedRefs = expectedTaskIds.map(value => {
    if (typeof value === "string" || typeof value === "bigint") {
      const taskId = normalizeTaskId(value);
      return taskId === null ? null : { slot: null, taskId, key: taskId };
    }
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        !Number.isSafeInteger(value.slot) || value.slot < 0) return null;
    const taskId = normalizeTaskId(value.taskId);
    return taskId === null ? null : {
      slot: value.slot,
      taskId,
      key: `${value.slot}:${taskId}`
    };
  });
  if (orderedRefs.some(ref => ref === null)) {
    throw new TypeError("Expected task references must contain canonical u128 IDs and, when fork-scoped, a safe slot");
  }
  const slotScoped = orderedRefs[0].slot !== null;
  if (orderedRefs.some(ref => (ref.slot !== null) !== slotScoped)) {
    throw new TypeError("Expected task references cannot mix global and slot-scoped identities");
  }
  const expected = new Set(orderedRefs.map(ref => ref.key));
  if (expected.size !== orderedRefs.length) {
    throw new TypeError("Expected task references must be unique");
  }
  for (let i = 1; i < orderedRefs.length; i += 1) {
    const previous = orderedRefs[i - 1];
    const current = orderedRefs[i];
    const outOfOrder = slotScoped
      ? current.slot < previous.slot ||
        (current.slot === previous.slot && BigInt(current.taskId) <= BigInt(previous.taskId))
      : BigInt(current.taskId) <= BigInt(previous.taskId);
    if (outOfOrder) {
      throw new TypeError("Expected task references must be in strictly increasing canonical ledger order");
    }
  }

  const completed = new Map();
  const transactionIdentities = new Set();
  const transactionOrdinals = new Set();
  let fatalReason = null;
  let totalFrames = 0;
  let totalBytes = 0;
  let finalized = false;

  function record(completion) {
    if (finalized) return failed("Capture collector is already finalized");
    if (fatalReason) return failed(fatalReason);
    if (!completion || typeof completion !== "object" || Array.isArray(completion)) {
      fatalReason = "Malformed scheduler completion";
      return failed(fatalReason);
    }

    const taskId = normalizeTaskId(completion.taskId);
    const slot = slotScoped ? completion.slot : null;
    if (taskId === null || (slotScoped && (!Number.isSafeInteger(slot) || slot < 0))) {
      fatalReason = "Unexpected or malformed scheduler task reference";
      return failed(fatalReason);
    }
    const key = slotScoped ? `${slot}:${taskId}` : taskId;
    if (!expected.has(key)) {
      fatalReason = "Unexpected or malformed scheduler task reference";
      return failed(fatalReason);
    }
    if (completed.has(key)) {
      fatalReason = "Duplicate scheduler task completion";
      return failed(fatalReason);
    }
    if (typeof completion.transactionIdentity !== "string" ||
        completion.transactionIdentity.length < 1 ||
        completion.transactionIdentity.length > 256) {
      fatalReason = "Missing or malformed transaction identity";
      return failed(fatalReason);
    }
    if (!Number.isSafeInteger(completion.transactionIndex) || completion.transactionIndex < 0 ||
        BigInt(taskId) !== BigInt(completion.transactionIndex)) {
      fatalReason = "Scheduler task identity is not bound to the canonical transaction ordinal";
      return failed(fatalReason);
    }
    const identityBytes = new TextEncoder().encode(completion.transactionIdentity).byteLength;
    const identityKey = slotScoped ? `${slot}:${completion.transactionIdentity}` : completion.transactionIdentity;
    const ordinalKey = slotScoped ? `${slot}:${completion.transactionIndex}` : String(completion.transactionIndex);
    if (transactionIdentities.has(identityKey) || transactionOrdinals.has(ordinalKey)) {
      fatalReason = "Duplicate transaction identity or ordinal within a scheduler slot";
      return failed(fatalReason);
    }
    if (completion.outcome !== "succeeded" && completion.outcome !== "failed") {
      fatalReason = "Scheduler completion has no explicit transaction outcome";
      return failed(fatalReason);
    }
    if (completion.outcome === "failed") {
      if (typeof completion.failureReason !== "string" ||
          completion.failureReason.length < 1 || completion.failureReason.length > 512 ||
          (completion.trace !== undefined && completion.trace !== null &&
           (!Array.isArray(completion.trace) || completion.trace.length !== 0)) ||
          (completion.captureError !== undefined && completion.captureError !== null)) {
        fatalReason = "Failed transaction outcome is malformed or carries ambiguous trace data";
        return failed(fatalReason);
      }
      const failureBytes = new TextEncoder().encode(completion.failureReason).byteLength;
      if (totalBytes + identityBytes + failureBytes > maxTotalBytes) {
        fatalReason = "Aggregate failed-outcome byte limit exceeded";
        return failed(fatalReason);
      }
      totalBytes += identityBytes + failureBytes;
      transactionIdentities.add(identityKey);
      transactionOrdinals.add(ordinalKey);
      completed.set(key, Object.freeze({
        ...(slotScoped ? { slot } : {}),
        taskId,
        transactionIndex: completion.transactionIndex,
        transactionIdentity: completion.transactionIdentity,
        outcome: "failed",
        failureReason: completion.failureReason,
        trace: Object.freeze([])
      }));
      return Object.freeze({ ok: true, taskId, outcome: "failed" });
    }
    if (completion.captureError !== undefined && completion.captureError !== null) {
      fatalReason = "Agave runtime trace capture reported an error";
      return failed(fatalReason);
    }
    if (!Array.isArray(completion.trace) ||
        completion.trace.length < 1 ||
        completion.trace.length > maxFramesPerTask) {
      fatalReason = "Runtime trace is missing, empty, or oversized";
      return failed(fatalReason);
    }
    if (completion.trace.some(frame => !frame || typeof frame !== "object" || Array.isArray(frame))) {
      fatalReason = "Runtime trace contains a malformed frame";
      return failed(fatalReason);
    }
    if (totalFrames + completion.trace.length > maxTotalFrames) {
      fatalReason = "Aggregate runtime trace frame limit exceeded";
      return failed(fatalReason);
    }

    let serializedFrames;
    let serializedBytes = 0;
    try {
      serializedFrames = completion.trace.map(frame => {
        const encoded = JSON.stringify(frame);
        if (typeof encoded !== "string") throw new TypeError("Trace frame is not JSON serializable");
        const byteLength = new TextEncoder().encode(encoded).byteLength;
        if (byteLength > maxFrameBytes) throw new RangeError("Trace frame byte limit exceeded");
        serializedBytes += byteLength;
        return JSON.parse(encoded);
      });
    } catch (error) {
      fatalReason = error instanceof RangeError
        ? "Runtime trace frame byte limit exceeded"
        : "Runtime trace frame is not safely JSON serializable";
      return failed(fatalReason);
    }
    if (totalBytes + identityBytes + serializedBytes > maxTotalBytes) {
      fatalReason = "Aggregate runtime trace byte limit exceeded";
      return failed(fatalReason);
    }

    totalFrames += completion.trace.length;
    totalBytes += identityBytes + serializedBytes;
    transactionIdentities.add(identityKey);
    transactionOrdinals.add(ordinalKey);
    completed.set(key, Object.freeze({
      ...(slotScoped ? { slot } : {}),
      taskId,
      transactionIndex: completion.transactionIndex,
      transactionIdentity: completion.transactionIdentity,
      outcome: "succeeded",
      failureReason: null,
      trace: Object.freeze(serializedFrames.map(frame => deepFreeze(frame)))
    }));
    return Object.freeze({ ok: true, taskId });
  }

  function finalize({
    schedulerDrained = false,
    slotReplayVerified = false,
    bankHashVerified = false
  } = {}) {
    if (finalized) return failed("Capture collector was already finalized");
    finalized = true;
    if (fatalReason) return failed(fatalReason);
    if (schedulerDrained !== true || slotReplayVerified !== true || bankHashVerified !== true) {
      return failed("Scheduler drain, slot replay, and bank-hash verification are all required");
    }
    if (completed.size !== orderedRefs.length) {
      return failed("One or more expected scheduler task completions are missing");
    }

    const records = orderedRefs.map(ref => completed.get(ref.key));
    if (records.some(record => !record)) {
      return failed("Canonical scheduler completion ordering could not be established");
    }
    return Object.freeze({
      ok: true,
      status: "ordered-replay-capture-collected-untrusted",
      records: Object.freeze(records),
      producerAuthenticityVerified: false,
      historicalReplayVerified: false,
      execution: "not-authorized"
    });
  }

  return Object.freeze({ record, finalize });
}
