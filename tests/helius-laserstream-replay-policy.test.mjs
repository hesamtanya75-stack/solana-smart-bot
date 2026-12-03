import test from "node:test";
import assert from "node:assert/strict";
import { assessLaserstreamReplayStart } from "../helius-laserstream-replay-policy.mjs";

const checkpoint = Object.freeze({
  streamEpoch: "helius-devnet-epoch-1",
  lastFinalizedSlot: 500
});

test("accepts a replay lower bound at or before the durable checkpoint", () => {
  for (const firstAvailable of ["0", "499", "500"]) {
    const result = assessLaserstreamReplayStart({ checkpoint, firstAvailable });
    assert.equal(result.accepted, true);
    assert.equal(result.status, "replay-range-available");
    assert.equal(result.fromSlot, 500);
    assert.equal(result.firstAvailableSlot, Number(firstAvailable));
    assert.equal(result.replayDuplicatesExpected, true);
    assert.equal(result.verified, false);
  }
});

test("quarantines a checkpoint older than the provider retention lower bound without clamping", () => {
  const result = assessLaserstreamReplayStart({
    checkpoint,
    firstAvailable: "501"
  });
  assert.equal(result.accepted, false);
  assert.equal(result.status, "retention-gap");
  assert.equal(result.missingFromSlot, 500);
  assert.equal(result.missingThroughSlot, 500);
  assert.equal(result.fromSlot, undefined);
  assert.equal(result.verified, false);
});

test("quarantines missing replay metadata instead of assuming replay is available", () => {
  for (const firstAvailable of [undefined, null]) {
    const result = assessLaserstreamReplayStart({ checkpoint, firstAvailable });
    assert.equal(result.status, "replay-unavailable");
    assert.equal(result.accepted, false);
  }
});

test("rejects excessively long decimal replay bounds before integer parsing", () => {
  const result = assessLaserstreamReplayStart({
    checkpoint,
    firstAvailable: "9".repeat(100_000)
  });
  assert.equal(result.accepted, false);
  assert.equal(result.status, "invalid-provider-bound");
});

test("rejects malformed or unsafe provider lower bounds", () => {
  for (const firstAvailable of ["", "01", "-1", "1.5", 500, "9007199254740992", "18446744073709551616"]) {
    const result = assessLaserstreamReplayStart({ checkpoint, firstAvailable });
    assert.equal(result.accepted, false);
    assert.equal(result.status, "invalid-provider-bound");
  }
});

test("rejects malformed durable checkpoints", () => {
  for (const invalid of [
    null,
    {},
    { streamEpoch: "", lastFinalizedSlot: 1 },
    { streamEpoch: "epoch", lastFinalizedSlot: -1 },
    { streamEpoch: "epoch", lastFinalizedSlot: 1.5 },
    { streamEpoch: "epoch", lastFinalizedSlot: Number.MAX_SAFE_INTEGER + 1 }
  ]) {
    const result = assessLaserstreamReplayStart({ checkpoint: invalid, firstAvailable: "0" });
    assert.equal(result.accepted, false);
    assert.equal(result.status, "invalid-checkpoint");
  }
});
