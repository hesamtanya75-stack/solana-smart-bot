import test from "node:test";
import assert from "node:assert/strict";
import { createAgaveReplayCaptureCollector } from "../solana-agave-replay-capture-collector.js";

const completion = (taskId, transactionIdentity = `sig-${taskId}`) => ({
  taskId,
  transactionIndex: Number(taskId),
  transactionIdentity,
  outcome: "succeeded",
  trace: [{ traceIndex: 0, programId: "program" }]
});
const verified = {
  schedulerDrained: true,
  slotReplayVerified: true,
  bankHashVerified: true
};

test("out-of-order scheduler completions are emitted in canonical task order", () => {
  const collector = createAgaveReplayCaptureCollector({ expectedTaskIds: ["7", "8", "9"] });
  assert.equal(collector.record(completion("9")).ok, true);
  assert.equal(collector.record(completion("7")).ok, true);
  assert.equal(collector.record(completion("8")).ok, true);
  const result = collector.finalize(verified);
  assert.equal(result.ok, true);
  assert.deepEqual(result.records.map(item => item.taskId), ["7", "8", "9"]);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("unrelated failed transactions remain explicit while successful target trace is retained", () => {
  const collector = createAgaveReplayCaptureCollector({ expectedTaskIds: ["6", "7"] });
  assert.equal(collector.record({
    taskId: "6", transactionIndex: 6,
    transactionIdentity: "unrelated-failed",
    outcome: "failed",
    failureReason: "InstructionError",
    trace: []
  }).ok, true);
  assert.equal(collector.record({
    taskId: "7", transactionIndex: 7,
    transactionIdentity: "target-success",
    outcome: "succeeded",
    trace: [{ traceIndex: 0 }]
  }).ok, true);
  const result = collector.finalize(verified);
  assert.equal(result.ok, true);
  assert.equal(result.records[0].outcome, "failed");
  assert.deepEqual(result.records[0].trace, []);
  assert.equal(result.records[1].outcome, "succeeded");
  assert.equal(result.records[1].trace.length, 1);
});

test("failed outcomes without a bounded reason or with trace data fail closed", () => {
  for (const completion of [
    { taskId: "1", transactionIndex: 1, transactionIdentity: "failed-1", outcome: "failed", failureReason: "", trace: [] },
    { taskId: "1", transactionIndex: 1, transactionIdentity: "failed-2", outcome: "failed", failureReason: "failed", trace: [{ traceIndex: 0 }] },
    { taskId: "1", transactionIndex: 1, transactionIdentity: "failed-3", outcome: "failed", failureReason: "failed", captureError: "capture error" }
  ]) {
    const collector = createAgaveReplayCaptureCollector({ expectedTaskIds: ["1"] });
    assert.equal(collector.record(completion).ok, false);
    assert.equal(collector.finalize(verified).ok, false);
  }
});

test("completion without an explicit success or failure outcome fails closed", () => {
  const collector = createAgaveReplayCaptureCollector({ expectedTaskIds: ["1"] });
  assert.equal(collector.record({
    taskId: "1", transactionIndex: 1, transactionIdentity: "missing-outcome", trace: [{ traceIndex: 0 }]
  }).ok, false);
});

test("collector rejects a task ID detached from its transaction ordinal", () => {
  const collector = createAgaveReplayCaptureCollector({ expectedTaskIds: ["1"] });
  assert.equal(collector.record({
    taskId: "1",
    transactionIndex: 2,
    transactionIdentity: "detached-ordinal",
    outcome: "succeeded",
    trace: [{ traceIndex: 0 }]
  }).ok, false);
  assert.match(collector.finalize(verified).reason, /canonical transaction ordinal/i);
});

test("collector rejects duplicate transaction ordinals even with different task identities", () => {
  const collector = createAgaveReplayCaptureCollector({ expectedTaskIds: ["1", "2"] });
  assert.equal(collector.record({
    taskId: "1", transactionIndex: 1, transactionIdentity: "sig-1",
    outcome: "succeeded", trace: [{ traceIndex: 0 }]
  }).ok, true);
  assert.equal(collector.record({
    taskId: "2", transactionIndex: 1, transactionIdentity: "sig-2",
    outcome: "succeeded", trace: [{ traceIndex: 0 }]
  }).ok, false);
  assert.match(collector.finalize(verified).reason, /Duplicate transaction identity or ordinal/i);
});

test("duplicate task completions fail closed", () => {
  const collector = createAgaveReplayCaptureCollector({ expectedTaskIds: ["1", "2"] });
  collector.record(completion("1"));
  assert.equal(collector.record(completion("1")).ok, false);
  assert.match(collector.finalize(verified).reason, /Duplicate/);
});

test("missing task completions fail closed after scheduler drain", () => {
  const collector = createAgaveReplayCaptureCollector({ expectedTaskIds: ["1", "2"] });
  collector.record(completion("1"));
  assert.match(collector.finalize(verified).reason, /missing/i);
});

test("capture errors and empty traces fail closed", () => {
  const errored = createAgaveReplayCaptureCollector({ expectedTaskIds: ["1"] });
  assert.equal(errored.record({ ...completion("1"), captureError: "trace accessor failed" }).ok, false);
  assert.match(errored.finalize(verified).reason, /capture reported an error/);

  const empty = createAgaveReplayCaptureCollector({ expectedTaskIds: ["1"] });
  assert.equal(empty.record({ ...completion("1"), trace: [] }).ok, false);
  assert.match(empty.finalize(verified).reason, /missing, empty, or oversized/);
});

test("no result is emitted before all canonical replay checks pass", () => {
  const collector = createAgaveReplayCaptureCollector({ expectedTaskIds: ["1"] });
  collector.record(completion("1"));
  const result = collector.finalize({ schedulerDrained: true, slotReplayVerified: true });
  assert.equal(result.ok, false);
  assert.match(result.reason, /bank-hash verification/);
});

test("task IDs are unique, increasing, and bounded u128 values", () => {
  assert.throws(() => createAgaveReplayCaptureCollector({ expectedTaskIds: ["1", "1"] }), /unique/);
  assert.throws(() => createAgaveReplayCaptureCollector({ expectedTaskIds: ["2", "1"] }), /increasing/);
  assert.throws(() => createAgaveReplayCaptureCollector({ expectedTaskIds: ["340282366920938463463374607431768211456"] }), /u128/);
  assert.throws(() => createAgaveReplayCaptureCollector({ expectedTaskIds: [] }), /bounded/);
});

test("aggregate trace frame memory is bounded across all tasks", () => {
  const collector = createAgaveReplayCaptureCollector({
    expectedTaskIds: ["1", "2"],
    maxFramesPerTask: 3,
    maxTotalFrames: 3
  });
  assert.equal(collector.record({
    taskId: "1", transactionIndex: 1,
    transactionIdentity: "sig-1",
    outcome: "succeeded",
    trace: [{ traceIndex: 0 }, { traceIndex: 1 }]
  }).ok, true);
  assert.equal(collector.record({
    taskId: "2", transactionIndex: 2,
    transactionIdentity: "sig-2",
    outcome: "succeeded",
    trace: [{ traceIndex: 0 }, { traceIndex: 1 }]
  }).ok, false);
  assert.match(collector.finalize(verified).reason, /Aggregate.*limit/);
});

test("malformed trace frames fail closed", () => {
  const collector = createAgaveReplayCaptureCollector({ expectedTaskIds: ["1"] });
  assert.equal(collector.record({
    taskId: "1", transactionIndex: 1,
    transactionIdentity: "sig-1",
    outcome: "succeeded",
    trace: [null]
  }).ok, false);
  assert.match(collector.finalize(verified).reason, /malformed frame/);
});

test("serialized frame and aggregate artifact byte budgets fail closed", () => {
  const perFrame = createAgaveReplayCaptureCollector({
    expectedTaskIds: ["1"],
    maxFrameBytes: 12
  });
  assert.equal(perFrame.record({
    taskId: "1", transactionIndex: 1,
    transactionIdentity: "sig-1",
    outcome: "succeeded",
    trace: [{ payload: "this frame is too large" }]
  }).ok, false);
  assert.match(perFrame.finalize(verified).reason, /frame byte limit/);

  const aggregate = createAgaveReplayCaptureCollector({
    expectedTaskIds: ["1", "2"],
    maxFrameBytes: 128,
    maxTotalBytes: 55
  });
  const frame = { payload: "12345678901234567890" };
  assert.equal(aggregate.record({ taskId: "1", transactionIndex: 1, transactionIdentity: "sig-1", outcome: "succeeded", trace: [frame] }).ok, true);
  assert.equal(aggregate.record({ taskId: "2", transactionIndex: 2, transactionIdentity: "sig-2", outcome: "succeeded", trace: [frame] }).ok, false);
  assert.match(aggregate.finalize(verified).reason, /Aggregate.*byte limit/);
});

test("captured trace frames are detached from caller mutation", () => {
  const collector = createAgaveReplayCaptureCollector({ expectedTaskIds: ["1"] });
  const source = { traceIndex: 0, accounts: [{ pubkey: "before" }] };
  assert.equal(collector.record({
    taskId: "1", transactionIndex: 1,
    transactionIdentity: "sig-1",
    outcome: "succeeded",
    trace: [source]
  }).ok, true);
  source.accounts[0].pubkey = "after";
  const result = collector.finalize(verified);
  assert.equal(result.ok, true);
  assert.equal(result.records[0].trace[0].accounts[0].pubkey, "before");
});

test("duplicate transaction identities across distinct task IDs fail closed", () => {
  const collector = createAgaveReplayCaptureCollector({ expectedTaskIds: ["1", "2"] });
  assert.equal(collector.record({
    taskId: "1", transactionIndex: 1, transactionIdentity: "same-signature", outcome: "succeeded", trace: [{ traceIndex: 0 }]
  }).ok, true);
  assert.equal(collector.record({
    taskId: "2", transactionIndex: 2, transactionIdentity: "same-signature", outcome: "succeeded", trace: [{ traceIndex: 1 }]
  }).ok, false);
  assert.match(collector.finalize(verified).reason, /Duplicate transaction identity/);
});

test("finalized replay frames are deeply immutable", () => {
  const collector = createAgaveReplayCaptureCollector({ expectedTaskIds: ["1"] });
  assert.equal(collector.record({
    taskId: "1", transactionIndex: 1,
    transactionIdentity: "sig-1",
    outcome: "succeeded",
    trace: [{ traceIndex: 0, accounts: [{ pubkey: "stable" }] }]
  }).ok, true);
  const result = collector.finalize(verified);
  assert.equal(result.ok, true);
  assert.equal(Object.isFrozen(result.records[0].trace[0].accounts), true);
  assert.equal(Object.isFrozen(result.records[0].trace[0].accounts[0]), true);
  assert.throws(() => {
    result.records[0].trace[0].accounts[0].pubkey = "tampered";
  }, TypeError);
  assert.equal(result.records[0].trace[0].accounts[0].pubkey, "stable");
});

test("non-JSON trace frames fail closed without retaining partial task data", () => {
  const collector = createAgaveReplayCaptureCollector({ expectedTaskIds: ["1"] });
  assert.equal(collector.record({
    taskId: "1", transactionIndex: 1,
    transactionIdentity: "sig-bigint",
    outcome: "succeeded",
    trace: [{ value: 1n }]
  }).ok, false);
  assert.match(collector.finalize(verified).reason, /not safely JSON serializable/);

  const circular = {};
  circular.self = circular;
  const second = createAgaveReplayCaptureCollector({ expectedTaskIds: ["1"] });
  assert.equal(second.record({
    taskId: "1", transactionIndex: 1,
    transactionIdentity: "sig-circular",
    outcome: "succeeded",
    trace: [circular]
  }).ok, false);
  assert.match(second.finalize(verified).reason, /not safely JSON serializable/);
});

test("serialized frame byte limit accepts the exact configured boundary", () => {
  const frame = { x: 1 };
  const frameBytes = new TextEncoder().encode(JSON.stringify(frame)).byteLength;
  const exactBytes = frameBytes + new TextEncoder().encode("sig-boundary").byteLength;
  const collector = createAgaveReplayCaptureCollector({
    expectedTaskIds: ["1"],
    maxFrameBytes: frameBytes,
    maxTotalBytes: exactBytes
  });
  assert.equal(collector.record({
    taskId: "1", transactionIndex: 1,
    transactionIdentity: "sig-boundary",
    outcome: "succeeded",
    trace: [frame]
  }).ok, true);
  assert.equal(collector.finalize(verified).ok, true);
});


test("slot-scoped task IDs and transaction signatures remain distinct across competing forks", () => {
  const collector = createAgaveReplayCaptureCollector({
    expectedTaskIds: [{ slot: 12, taskId: "1" }, { slot: 13, taskId: "1" }]
  });
  assert.equal(collector.record({
    slot: 13, taskId: "1", transactionIndex: 1, transactionIdentity: "same-signature",
    outcome: "succeeded",
    trace: [{ traceIndex: 0, slot: 13 }]
  }).ok, true);
  assert.equal(collector.record({
    slot: 12, taskId: "1", transactionIndex: 1, transactionIdentity: "same-signature",
    outcome: "succeeded",
    trace: [{ traceIndex: 0, slot: 12 }]
  }).ok, true);
  const result = collector.finalize(verified);
  assert.equal(result.ok, true);
  assert.deepEqual(result.records.map(record => [record.slot, record.taskId]), [[12, "1"], [13, "1"]]);
});

test("slot-scoped collector still rejects duplicate completion within the same fork slot", () => {
  const collector = createAgaveReplayCaptureCollector({
    expectedTaskIds: [{ slot: 12, taskId: "1" }, { slot: 12, taskId: "2" }]
  });
  assert.equal(collector.record({
    slot: 12, taskId: "1", transactionIndex: 1, transactionIdentity: "sig-1", outcome: "succeeded", trace: [{ traceIndex: 0 }]
  }).ok, true);
  assert.equal(collector.record({
    slot: 12, taskId: "1", transactionIndex: 1, transactionIdentity: "sig-2", outcome: "succeeded", trace: [{ traceIndex: 1 }]
  }).ok, false);
  assert.match(collector.finalize(verified).reason, /Duplicate scheduler task/);
});
