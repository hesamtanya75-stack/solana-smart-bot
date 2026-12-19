import test from "node:test";
import assert from "node:assert/strict";
import { evaluateTrustedTimeQuorum } from "../trusted-time-quorum-policy.js";

const sourceA = Object.freeze({
  verified: true,
  operatorId: "roughtime.cloudflare.com",
  timestampMs: 1_800_000_000_000,
  uncertaintyMs: 5_000
});
const sourceB = Object.freeze({
  verified: true,
  operatorId: "roughtime.int08h.com",
  timestampMs: 1_800_000_004_000,
  uncertaintyMs: 5_000
});
const sourceC = Object.freeze({
  verified: true,
  operatorId: "roughtime.se",
  timestampMs: 1_800_000_002_000,
  uncertaintyMs: 5_000
});

test("trusted-time quorum returns the midpoint of overlapping verified intervals", () => {
  const result = evaluateTrustedTimeQuorum([sourceA, sourceB, sourceC]);
  assert.deepEqual(result, {
    ok: true,
    timestampMs: 1_800_000_002_000,
    uncertaintyMs: 3_000,
    sourceCount: 3,
    operatorIds: ["roughtime.cloudflare.com", "roughtime.int08h.com", "roughtime.se"]
  });
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.operatorIds), true);
});

test("trusted-time quorum rejects missing, extra, or malformed source samples", () => {
  for (const samples of [
    null,
    [],
    [sourceA],
    [sourceA, sourceB, sourceC, sourceA],
    [sourceA, sourceB, null],
    [{ ...sourceA, timestampMs: Number.MAX_SAFE_INTEGER + 1 }, sourceB, sourceC],
    [{ ...sourceA, uncertaintyMs: -1 }, sourceB, sourceC],
    [{ ...sourceA, uncertaintyMs: 10_001 }, sourceB, sourceC],
    [{ ...sourceA, operatorId: "x" }, sourceB, sourceC]
  ]) {
    assert.equal(evaluateTrustedTimeQuorum(samples).ok, false);
  }
});

test("trusted-time quorum rejects samples not marked as cryptographically verified", () => {
  assert.equal(evaluateTrustedTimeQuorum([
    { ...sourceA, verified: false },
    sourceB,
    sourceC
  ]).ok, false);
});

test("trusted-time quorum rejects duplicate operator identities even with different timestamps", () => {
  assert.equal(evaluateTrustedTimeQuorum([
    sourceA,
    { ...sourceB, operatorId: sourceA.operatorId },
    sourceC
  ]).ok, false);
});

test("trusted-time quorum rejects non-overlapping source intervals", () => {
  assert.equal(evaluateTrustedTimeQuorum([
    sourceA,
    { ...sourceB, timestampMs: sourceA.timestampMs + 20_001 },
    sourceC
  ]).ok, false);
});

test("trusted-time quorum preserves a zero-width exact intersection", () => {
  const result = evaluateTrustedTimeQuorum([
    { ...sourceA, timestampMs: 100_000, uncertaintyMs: 1_000 },
    { ...sourceB, timestampMs: 102_000, uncertaintyMs: 1_000 },
    { ...sourceC, timestampMs: 101_000, uncertaintyMs: 1_000 }
  ]);
  assert.deepEqual(result, {
    ok: true,
    timestampMs: 101_000,
    uncertaintyMs: 0,
    sourceCount: 3,
    operatorIds: ["roughtime.cloudflare.com", "roughtime.int08h.com", "roughtime.se"]
  });
});
