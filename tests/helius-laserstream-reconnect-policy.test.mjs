import test from "node:test";
import assert from "node:assert/strict";
import { prepareHeliusLaserstreamReconnect } from "../helius-laserstream-reconnect-policy.mjs";

const checkpoint = Object.freeze({
  streamEpoch: "helius-devnet-epoch-a",
  lastFinalizedSlot: 900
});

function prepare(overrides = {}) {
  return prepareHeliusLaserstreamReconnect({
    checkpoint,
    previousStreamEpoch: checkpoint.streamEpoch,
    nextStreamEpoch: checkpoint.streamEpoch,
    firstAvailable: "850",
    attempt: 1,
    maxAttempts: 3,
    ...overrides
  });
}

test("permits bounded reconnect from durable checkpoint when replay covers it", () => {
  const result = prepare();
  assert.equal(result.accepted, true);
  assert.equal(result.status, "reconnect-permitted");
  assert.equal(result.fromSlot, 900);
  assert.equal(result.replayDuplicatesExpected, true);
  assert.equal(result.checkpointMutation, false);
  assert.equal(result.verified, false);
});

test("rejects reconnect when provider retention has advanced past checkpoint", () => {
  const result = prepare({ firstAvailable: "901" });
  assert.equal(result.accepted, false);
  assert.equal(result.status, "replay-rejected");
  assert.equal(result.missingFromSlot, 900);
  assert.equal(result.missingThroughSlot, 900);
});

test("rejects missing replay lower bound", () => {
  const result = prepare({ firstAvailable: undefined });
  assert.equal(result.accepted, false);
  assert.equal(result.replayStatus, "replay-unavailable");
});

test("rejects malformed replay lower bound", () => {
  const result = prepare({ firstAvailable: "09" });
  assert.equal(result.accepted, false);
  assert.equal(result.replayStatus, "invalid-provider-bound");
});

test("rejects a changed stream epoch even if replay is available", () => {
  const result = prepare({ nextStreamEpoch: "helius-devnet-epoch-b" });
  assert.equal(result.accepted, false);
  assert.equal(result.status, "stream-epoch-mismatch");
});

test("rejects when the previous stream epoch does not match the checkpoint", () => {
  const result = prepare({ previousStreamEpoch: "unknown-epoch" });
  assert.equal(result.accepted, false);
  assert.equal(result.status, "stream-epoch-mismatch");
});

test("permits attempts only up to the configured bounded limit", () => {
  assert.equal(prepare({ attempt: 3 }).accepted, true);
  const result = prepare({ attempt: 4 });
  assert.equal(result.accepted, false);
  assert.equal(result.status, "retry-exhausted");
});

test("rejects invalid retry bounds", () => {
  assert.equal(prepare({ attempt: 0 }).status, "invalid-attempt");
  assert.equal(prepare({ maxAttempts: 0 }).status, "invalid-attempt");
  assert.equal(prepare({ maxAttempts: 11 }).status, "invalid-attempt");
});

test("never marks reconnect outcome as complete or verified", () => {
  const accepted = prepare();
  const rejected = prepare({ firstAvailable: "901" });
  for (const result of [accepted, rejected]) {
    assert.equal(result.providerEventCompletenessVerified, false);
    assert.equal(result.historicalAccountStateVerified, false);
    assert.equal(result.verified, false);
  }
});

test("does not mutate the durable checkpoint", () => {
  const before = structuredClone(checkpoint);
  prepare();
  assert.deepEqual(checkpoint, before);
});
