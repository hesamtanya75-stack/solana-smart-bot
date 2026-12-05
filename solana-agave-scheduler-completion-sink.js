/**
 * Fail-closed adapter for Agave scheduler task completions.
 *
 * The Rust producer must call recordCommittedTransaction only after the task's
 * CommittedTransaction has been produced. This module deliberately does not
 * infer commit success from ExecutedTransaction, RPC metadata, or inner-instruction
 * logs. It remains an offline diagnostic boundary and never authorizes trading.
 */
const FAILURE = "scheduler-completion-capture-unavailable";

function reject(reason) {
  return Object.freeze({
    ok: false,
    status: FAILURE,
    reason,
    producerAuthenticityVerified: false,
    historicalReplayVerified: false,
    execution: "not-authorized"
  });
}

export function createAgaveSchedulerCompletionSink({ collector } = {}) {
  if (!collector || typeof collector.record !== "function" ||
      typeof collector.finalize !== "function") {
    throw new TypeError("A bounded replay capture collector is required");
  }

  let state = "accepting";
  let failure = null;

  function recordCommittedTransaction({ slot, taskId, signature, committedTransaction } = {}) {
    if (state !== "accepting") return reject(failure || "Scheduler completion sink is not accepting tasks");
    if (!committedTransaction || typeof committedTransaction !== "object" ||
        Array.isArray(committedTransaction)) {
      failure = "CommittedTransaction payload is missing";
      state = "failed";
      return reject(failure);
    }

    // The bridge must map Rust's Result<(), TransactionError> to this explicit
    // discriminant. Unknown or absent status is never treated as success.
    if (committedTransaction.status?.ok !== true) {
      failure = "CommittedTransaction did not report successful execution";
      state = "failed";
      return reject(failure);
    }
    if (committedTransaction.runtime_instruction_trace_capture_error != null) {
      failure = "Agave runtime trace capture reported an error";
      state = "failed";
      return reject(failure);
    }
    const trace = committedTransaction.runtime_instruction_trace;
    if (!Array.isArray(trace) || trace.length === 0) {
      failure = "CommittedTransaction runtime instruction trace is missing or empty";
      state = "failed";
      return reject(failure);
    }
    if (typeof signature !== "string" || signature.length < 1 || signature.length > 256) {
      failure = "Canonical transaction signature is missing or malformed";
      state = "failed";
      return reject(failure);
    }

    const recorded = collector.record({
      ...(slot === undefined ? {} : { slot }),
      taskId,
      transactionIdentity: signature,
      trace,
      captureError: null
    });
    if (!recorded?.ok) {
      failure = recorded?.reason || "Bounded replay collector rejected the completion";
      state = "failed";
      return reject(failure);
    }
    return Object.freeze({ ok: true, taskId: recorded.taskId });
  }

  function finalize({ schedulerDrained = false, slotReplayVerified = false, bankHashVerified = false } = {}) {
    if (state === "finalized") return reject("Scheduler completion sink was already finalized");
    if (state === "failed") return reject(failure);
    if (schedulerDrained !== true) return reject("Scheduler must be fully drained before completion finalization");
    state = "finalized";
    const result = collector.finalize({ schedulerDrained, slotReplayVerified, bankHashVerified });
    if (!result?.ok) return reject(result?.reason || "Replay collector refused finalization");
    return result;
  }

  return Object.freeze({ recordCommittedTransaction, finalize });
}
