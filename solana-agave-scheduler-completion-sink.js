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

  function recordCommittedTransaction({ slot, taskId, transactionIndex, signature, committedTransaction } = {}) {
    if (state !== "accepting") return reject(failure || "Scheduler completion sink is not accepting tasks");
    if (!committedTransaction || typeof committedTransaction !== "object" ||
        Array.isArray(committedTransaction)) {
      failure = "CommittedTransaction payload is missing";
      state = "failed";
      return reject(failure);
    }
    if (typeof signature !== "string" || signature.length < 1 || signature.length > 256) {
      failure = "Canonical transaction signature is missing or malformed";
      state = "failed";
      return reject(failure);
    }
    if (!Number.isSafeInteger(transactionIndex) || transactionIndex < 0) {
      failure = "Canonical transaction ordinal is missing or malformed";
      state = "failed";
      return reject(failure);
    }

    const status = committedTransaction.status;
    let completion;
    if (status?.ok === true) {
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
      completion = {
        outcome: "succeeded",
        failureReason: null,
        trace,
        captureError: null
      };
    } else if (status?.ok === false) {
      const failureReason = status.error;
      if (typeof failureReason !== "string" || failureReason.length < 1 || failureReason.length > 512 ||
          (committedTransaction.runtime_instruction_trace !== undefined &&
           committedTransaction.runtime_instruction_trace !== null &&
           (!Array.isArray(committedTransaction.runtime_instruction_trace) ||
            committedTransaction.runtime_instruction_trace.length !== 0)) ||
          committedTransaction.runtime_instruction_trace_capture_error != null) {
        failure = "Failed CommittedTransaction outcome is malformed or ambiguous";
        state = "failed";
        return reject(failure);
      }
      completion = {
        outcome: "failed",
        failureReason,
        trace: [],
        captureError: null
      };
    } else {
      failure = "CommittedTransaction status is missing or ambiguous";
      state = "failed";
      return reject(failure);
    }

    const recorded = collector.record({
      ...(slot === undefined ? {} : { slot }),
      taskId,
      transactionIndex,
      transactionIdentity: signature,
      ...completion
    });
    if (!recorded?.ok) {
      failure = recorded?.reason || "Bounded replay collector rejected the completion";
      state = "failed";
      return reject(failure);
    }
    return Object.freeze({ ok: true, taskId: recorded.taskId, outcome: recorded.outcome });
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
