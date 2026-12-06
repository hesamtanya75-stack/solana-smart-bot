import test from "node:test";
import assert from "node:assert/strict";
import { createAgaveReplayCaptureCollector } from "../solana-agave-replay-capture-collector.js";
import { createAgaveSchedulerCompletionSink } from "../solana-agave-scheduler-completion-sink.js";

function fixture() {
  const collector = createAgaveReplayCaptureCollector({ expectedTaskIds: ["7", "8"] });
  const sink = createAgaveSchedulerCompletionSink({ collector });
  const committed = signature => ({
    status: { ok: true },
    runtime_instruction_trace: [{ traceIndex: 0, stackHeight: 1, programId: "program" }],
    runtime_instruction_trace_capture_error: null
  });
  return { sink, committed };
}

test("scheduler sink accepts only committed transactions and finalizes after replay verification", () => {
  const { sink, committed } = fixture();
  assert.equal(sink.recordCommittedTransaction({ taskId: "8", signature: "sig-8", committedTransaction: committed() }).ok, true);
  assert.equal(sink.recordCommittedTransaction({ taskId: "7", signature: "sig-7", committedTransaction: committed() }).ok, true);
  const result = sink.finalize({ schedulerDrained: true, slotReplayVerified: true, bankHashVerified: true });
  assert.equal(result.ok, true);
  assert.deepEqual(result.records.map(item => item.taskId), ["7", "8"]);
  assert.equal(result.execution, "not-authorized");
});

test("scheduler sink rejects an unsuccessful or ambiguous committed transaction", () => {
  const { sink, committed } = fixture();
  const failed = committed();
  failed.status = { ok: false, error: "InstructionError" };
  assert.equal(sink.recordCommittedTransaction({ taskId: "7", signature: "sig-7", committedTransaction: failed }).ok, false);
  assert.equal(sink.recordCommittedTransaction({ taskId: "8", signature: "sig-8", committedTransaction: committed() }).ok, false);
});

test("scheduler sink rejects missing trace and capture errors", () => {
  for (const mutate of [
    value => { value.runtime_instruction_trace = null; },
    value => { value.runtime_instruction_trace_capture_error = "InstructionError"; }
  ]) {
    const { sink, committed } = fixture();
    const value = committed();
    mutate(value);
    assert.equal(sink.recordCommittedTransaction({ taskId: "7", signature: "sig-7", committedTransaction: value }).ok, false);
  }
});

test("scheduler sink refuses finalization before drain and rejects duplicate finalization", () => {
  const { sink, committed } = fixture();
  sink.recordCommittedTransaction({ taskId: "7", signature: "sig-7", committedTransaction: committed() });
  assert.equal(sink.finalize({ schedulerDrained: false, slotReplayVerified: true, bankHashVerified: true }).ok, false);
  assert.equal(sink.finalize({ schedulerDrained: true, slotReplayVerified: true, bankHashVerified: true }).ok, false);
});


test("scheduler sink forwards slot-qualified task identity for fork replay", () => {
  const collector = createAgaveReplayCaptureCollector({
    expectedTaskIds: [{ slot: 12, taskId: "7" }, { slot: 13, taskId: "7" }]
  });
  const sink = createAgaveSchedulerCompletionSink({ collector });
  const committed = {
    status: { ok: true },
    runtime_instruction_trace: [{ traceIndex: 0, stackHeight: 1, programId: "program" }],
    runtime_instruction_trace_capture_error: null
  };
  assert.equal(sink.recordCommittedTransaction({
    slot: 13, taskId: "7", signature: "same-signature", committedTransaction: committed
  }).ok, true);
  assert.equal(sink.recordCommittedTransaction({
    slot: 12, taskId: "7", signature: "same-signature", committedTransaction: committed
  }).ok, true);
  const result = sink.finalize({ schedulerDrained: true, slotReplayVerified: true, bankHashVerified: true });
  assert.equal(result.ok, true);
  assert.deepEqual(result.records.map(record => [record.slot, record.taskId]), [[12, "7"], [13, "7"]]);
});
