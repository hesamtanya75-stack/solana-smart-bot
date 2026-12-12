import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  validateTrustProviderPolicySnapshot,
  parseTrustProviderPolicySnapshotBytes
} from "../solana-independent-trust-provider-contract.js";
import { canonicalizeAgaveReplayPayload } from "../solana-agave-replay-attestation.js";

const expected = Object.freeze({
  providerId: "independent-trust-provider",
  approvedSigningPurpose: "agave-historical-replay-producer",
  environment: "isolated-preview",
  clusterGenesisHash: "11111111111111111111111111111111",
  minimumPolicyVersion: 3,
  minimumRegistryVersion: 7,
  minimumAntiRollbackSequence: 12,
  nowUnixSeconds: 1_800_000_000
});

function makeSnapshot(overrides = {}) {
  const unsigned = {
    schemaVersion: 1,
    providerId: "independent-trust-provider",
    providerKeyId: "provider-key-2026-01",
    providerKeyFingerprint: "a".repeat(64),
    policyVersion: 3,
    rootKeyId: "agave-root-01",
    rootPublicKeyFingerprint: "b".repeat(64),
    approvedSigningPurpose: "agave-historical-replay-producer",
    registryVersionFloor: 7,
    antiRollbackSequence: 12,
    activatedAt: expected.nowUnixSeconds - 100,
    expiresAt: expected.nowUnixSeconds + 100,
    revoked: false,
    emergencyDeny: false,
    environment: "isolated-preview",
    clusterGenesisHash: expected.clusterGenesisHash,
    quorumApprovalPolicyVersion: "quorum-v2",
    approvalRecordIds: ["approval-2026-001", "approval-2026-002"],
    ...overrides
  };
  const responseDigest = createHash("sha256")
    .update(canonicalizeAgaveReplayPayload(unsigned), "utf8")
    .digest("hex");
  return { ...unsigned, responseDigest };
}

test("caller-controlled nowUnixSeconds can never establish trusted time or authorize execution", () => {
  const snapshot = makeSnapshot();
  const forgedTimes = [
    snapshot.activatedAt - 1,
    snapshot.activatedAt + 1,
    snapshot.expiresAt + 1
  ];

  for (const nowUnixSeconds of forgedTimes) {
    const result = validateTrustProviderPolicySnapshot({
      snapshot,
      expected: { ...expected, nowUnixSeconds }
    });
    assert.equal(result.trustedTimeVerified, false);
    assert.equal(result.antiRollbackStateVerified, false);
    assert.equal(result.providerIdentityAuthenticated, false);
    assert.equal(result.policyAuthenticityVerified, false);
    assert.equal(result.execution, "not-authorized");
  }
});

test("valid snapshot is only structurally valid and remains explicitly untrusted", () => {
  const result = validateTrustProviderPolicySnapshot({
    snapshot: makeSnapshot(),
    expected
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, "policy-snapshot-structurally-valid-untrusted");
  assert.equal(result.policySnapshotStructurallyValid, true);
  assert.equal(result.providerIdentityAuthenticated, false);
  assert.equal(result.policyAuthenticityVerified, false);
  assert.equal(result.trustedTimeVerified, false);
  assert.equal(result.antiRollbackStateVerified, false);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("returned snapshot is a frozen copy and approval identifiers are immutable", () => {
  const input = makeSnapshot();
  const result = validateTrustProviderPolicySnapshot({ snapshot: input, expected });
  assert.equal(result.ok, true);
  assert.notEqual(result.snapshot, input);
  assert.equal(Object.isFrozen(result.snapshot), true);
  assert.equal(Object.isFrozen(result.snapshot.approvalRecordIds), true);
  assert.throws(() => result.snapshot.approvalRecordIds.push("late-approval"));
  assert.equal(input.approvalRecordIds.length, 2);
});

test("provider, purpose, environment, and cluster substitution fail closed", () => {
  for (const patch of [
    { providerId: "attacker-provider" },
    { approvedSigningPurpose: "dashboard-session" },
    { environment: "production" },
    { clusterGenesisHash: "SysvarRent111111111111111111111111111111111" }
  ]) {
    const result = validateTrustProviderPolicySnapshot({
      snapshot: makeSnapshot(patch),
      expected
    });
    assert.equal(result.ok, false);
    assert.equal(result.providerIdentityAuthenticated, false);
    assert.equal(result.execution, "not-authorized");
  }
});

test("policy, registry, and anti-rollback floors cannot move backwards", () => {
  for (const patch of [
    { policyVersion: 2 },
    { registryVersionFloor: 6 },
    { antiRollbackSequence: 11 }
  ]) {
    const result = validateTrustProviderPolicySnapshot({
      snapshot: makeSnapshot(patch),
      expected
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /below the requested floor/);
  }
});

test("revocation and emergency deny always fail closed", () => {
  for (const patch of [{ revoked: true }, { emergencyDeny: true }]) {
    const result = validateTrustProviderPolicySnapshot({
      snapshot: makeSnapshot(patch),
      expected
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /revoked or emergency-denied/);
  }
});

test("expired and not-yet-active policy snapshots fail closed", () => {
  for (const patch of [
    { activatedAt: expected.nowUnixSeconds + 1 },
    { expiresAt: expected.nowUnixSeconds }
  ]) {
    const result = validateTrustProviderPolicySnapshot({
      snapshot: makeSnapshot(patch),
      expected
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /validity window/);
  }
});

test("snapshot digest mutation and unsupported fields fail closed", () => {
  const valid = makeSnapshot();
  const changed = { ...valid, rootKeyId: "substituted-root" };
  assert.match(validateTrustProviderPolicySnapshot({
    snapshot: changed,
    expected
  }).reason, /digest mismatch/);

  const extra = { ...valid, trusted: true };
  assert.match(validateTrustProviderPolicySnapshot({
    snapshot: extra,
    expected
  }).reason, /schema is malformed/);
});

test("duplicate approval identifiers and malformed fingerprints fail closed", () => {
  for (const patch of [
    { approvalRecordIds: ["same-approval", "same-approval"] },
    { providerKeyFingerprint: "not-a-sha256-fingerprint" },
    { rootPublicKeyFingerprint: "not-a-sha256-fingerprint" }
  ]) {
    const result = validateTrustProviderPolicySnapshot({
      snapshot: makeSnapshot(patch),
      expected
    });
    assert.equal(result.ok, false);
  }
});

test("accessor-backed inputs are rejected without invoking getters", () => {
  let invoked = false;
  const snapshot = makeSnapshot();
  Object.defineProperty(snapshot, "providerId", {
    enumerable: true,
    configurable: true,
    get() {
      invoked = true;
      return "independent-trust-provider";
    }
  });
  const result = validateTrustProviderPolicySnapshot({ snapshot, expected });
  assert.equal(result.ok, false);
  assert.equal(invoked, false);
});

test("hostile Proxy reflection traps are contained and fail closed", () => {
  const hostile = new Proxy({}, {
    getPrototypeOf() {
      throw new Error("prototype trap");
    },
    ownKeys() {
      throw new Error("ownKeys trap");
    }
  });
  const result = validateTrustProviderPolicySnapshot({
    snapshot: hostile,
    expected
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /hostile or unsupported input/);
  assert.equal(result.providerIdentityAuthenticated, false);
  assert.equal(result.execution, "not-authorized");
});


test("Proxy get traps are never invoked while copying snapshot and expected policy data", () => {
  let snapshotReads = 0;
  let expectedReads = 0;
  let approvalReads = 0;
  const rawSnapshot = makeSnapshot();
  const approvalProxy = new Proxy(rawSnapshot.approvalRecordIds, {
    get(target, property, receiver) {
      approvalReads += 1;
      return Reflect.get(target, property, receiver);
    }
  });
  const snapshotProxy = new Proxy({ ...rawSnapshot, approvalRecordIds: approvalProxy }, {
    get(target, property, receiver) {
      snapshotReads += 1;
      return Reflect.get(target, property, receiver);
    }
  });
  const expectedProxy = new Proxy({ ...expected }, {
    get(target, property, receiver) {
      expectedReads += 1;
      return Reflect.get(target, property, receiver);
    }
  });

  const result = validateTrustProviderPolicySnapshot({
    snapshot: snapshotProxy,
    expected: expectedProxy
  });
  assert.equal(result.ok, true);
  assert.equal(snapshotReads, 0);
  assert.equal(expectedReads, 0);
  assert.equal(approvalReads, 0);
  assert.deepEqual(result.snapshot.approvalRecordIds, rawSnapshot.approvalRecordIds);
  assert.equal(result.execution, "not-authorized");
});


test("throwing reflection traps on snapshot, expected bindings, or approval IDs fail closed", () => {
  const trap = () => { throw new Error("untrusted reflection trap"); };
  const hostileSnapshot = new Proxy(makeSnapshot(), { ownKeys: trap });
  const hostileExpected = new Proxy({ ...expected }, { ownKeys: trap });
  const hostileApprovals = makeSnapshot();
  hostileApprovals.approvalRecordIds = new Proxy(
    hostileApprovals.approvalRecordIds,
    { ownKeys: trap }
  );

  for (const result of [
    validateTrustProviderPolicySnapshot({ snapshot: hostileSnapshot, expected }),
    validateTrustProviderPolicySnapshot({ snapshot: makeSnapshot(), expected: hostileExpected }),
    validateTrustProviderPolicySnapshot({ snapshot: hostileApprovals, expected })
  ]) {
    assert.equal(result.ok, false);
    assert.equal(result.providerIdentityAuthenticated, false);
    assert.equal(result.policyAuthenticityVerified, false);
    assert.equal(result.execution, "not-authorized");
  }
});

test("bounded canonical UTF-8 JSON snapshot bytes validate without gaining trust", () => {
  const snapshot = makeSnapshot();
  const body = new TextEncoder().encode(canonicalizeAgaveReplayPayload(snapshot));
  const result = parseTrustProviderPolicySnapshotBytes({ body, expected });
  assert.equal(result.ok, true);
  assert.equal(result.status, "policy-snapshot-structurally-valid-untrusted");
  assert.equal(result.providerIdentityAuthenticated, false);
  assert.equal(result.policyAuthenticityVerified, false);
  assert.equal(result.trustedTimeVerified, false);
  assert.equal(result.antiRollbackStateVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("snapshot byte parser rejects non-byte, empty, and oversized bodies", () => {
  for (const body of [
    "not bytes",
    new Uint8Array(),
    new Uint8Array(64 * 1024 + 1)
  ]) {
    const result = parseTrustProviderPolicySnapshotBytes({ body, expected });
    assert.equal(result.ok, false);
    assert.equal(result.execution, "not-authorized");
  }
});

test("snapshot byte parser rejects malformed JSON and invalid UTF-8", () => {
  for (const body of [
    new TextEncoder().encode("{"),
    Uint8Array.from([0xc3, 0x28])
  ]) {
    const result = parseTrustProviderPolicySnapshotBytes({ body, expected });
    assert.equal(result.ok, false);
    assert.equal(result.execution, "not-authorized");
  }
});

test("snapshot byte parser rejects non-canonical JSON and duplicate keys", () => {
  const canonical = canonicalizeAgaveReplayPayload(makeSnapshot());
  const nonCanonical = new TextEncoder().encode(` ${canonical}`);
  const duplicateKeyJson = canonical.replace(
    '"providerId":"independent-trust-provider"',
    '"providerId":"attacker","providerId":"independent-trust-provider"'
  );

  for (const body of [
    nonCanonical,
    new TextEncoder().encode(duplicateKeyJson)
  ]) {
    const result = parseTrustProviderPolicySnapshotBytes({ body, expected });
    assert.equal(result.ok, false);
    assert.match(result.reason, /canonical and unambiguous/);
    assert.equal(result.execution, "not-authorized");
  }
});

test("snapshot byte parser rejects JSON values other than an object", () => {
  const result = parseTrustProviderPolicySnapshotBytes({
    body: new TextEncoder().encode("[]"),
    expected
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /must be an object/);
  assert.equal(result.execution, "not-authorized");
});
