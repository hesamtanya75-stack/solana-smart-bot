import { createHash } from "node:crypto";
import { canonicalizeAgaveReplayPayload } from "./solana-agave-replay-attestation.js";
import { isValidSolanaPublicKey } from "./solana-wallet-reconciliation.js";

const SHA256 = /^[a-f0-9]{64}$/;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_APPROVALS = 16;

function exactPlainKeys(value, expected) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const keys = Reflect.ownKeys(value);
  return keys.length === expected.length && keys.every(key => {
    if (typeof key !== "string" || !expected.includes(key)) return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return Boolean(descriptor && descriptor.enumerable &&
      Object.prototype.hasOwnProperty.call(descriptor, "value"));
  }) && expected.every(key => Object.prototype.hasOwnProperty.call(value, key));
}

function fail(reason) {
  return Object.freeze({
    ok: false,
    status: "trust-provider-contract-unverified",
    reason,
    policySnapshotStructurallyValid: false,
    providerIdentityAuthenticated: false,
    policyAuthenticityVerified: false,
    trustedTimeVerified: false,
    antiRollbackStateVerified: false,
    producerAuthenticityVerified: false,
    historicalReplayVerified: false,
    execution: "not-authorized"
  });
}

function validApprovalIds(value) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < 1 || value.length > MAX_APPROVALS) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== value.length + 1 || !keys.includes("length")) return false;
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable ||
        !Object.prototype.hasOwnProperty.call(descriptor, "value") ||
        typeof descriptor.value !== "string" || !IDENTIFIER.test(descriptor.value)) return false;
  }
  return new Set(value).size === value.length;
}

function freezeSnapshot(snapshot) {
  const approvals = Object.freeze([...snapshot.approvalRecordIds]);
  return Object.freeze({ ...snapshot, approvalRecordIds: approvals });
}

/**
 * Validate only the shape, digest, and caller-requested bindings of a provider
 * policy snapshot. This function deliberately cannot authenticate the provider,
 * establish trusted time, or prove durable anti-rollback state.
 *
 * The expected values and time are caller inputs. A structurally valid result
 * MUST NOT be promoted to a trust anchor or producer-authenticity decision.
 */
function validateSnapshotInternal({ snapshot, expected } = {}) {
  const snapshotKeys = [
    "schemaVersion", "providerId", "providerKeyId", "providerKeyFingerprint",
    "policyVersion", "rootKeyId", "rootPublicKeyFingerprint",
    "approvedSigningPurpose", "registryVersionFloor", "antiRollbackSequence",
    "activatedAt", "expiresAt", "revoked", "emergencyDeny", "environment",
    "clusterGenesisHash", "quorumApprovalPolicyVersion", "approvalRecordIds",
    "responseDigest"
  ];
  const expectedKeys = [
    "providerId", "approvedSigningPurpose", "environment", "clusterGenesisHash",
    "minimumPolicyVersion", "minimumRegistryVersion", "minimumAntiRollbackSequence",
    "nowUnixSeconds"
  ];

  if (!exactPlainKeys(snapshot, snapshotKeys) || snapshot.schemaVersion !== 1) {
    return fail("Provider policy snapshot schema is malformed or contains unsupported fields");
  }
  if (!exactPlainKeys(expected, expectedKeys) ||
      !IDENTIFIER.test(expected.providerId || "") ||
      !IDENTIFIER.test(expected.approvedSigningPurpose || "") ||
      !IDENTIFIER.test(expected.environment || "") ||
      typeof expected.clusterGenesisHash !== "string" || !isValidSolanaPublicKey(expected.clusterGenesisHash) ||
      !Number.isSafeInteger(expected.minimumPolicyVersion) || expected.minimumPolicyVersion < 1 ||
      !Number.isSafeInteger(expected.minimumRegistryVersion) || expected.minimumRegistryVersion < 1 ||
      !Number.isSafeInteger(expected.minimumAntiRollbackSequence) || expected.minimumAntiRollbackSequence < 1 ||
      !Number.isSafeInteger(expected.nowUnixSeconds) || expected.nowUnixSeconds < 0) {
    return fail("Expected policy bindings are malformed");
  }

  const identifiers = [
    snapshot.providerId, snapshot.providerKeyId, snapshot.rootKeyId,
    snapshot.approvedSigningPurpose, snapshot.environment,
    snapshot.quorumApprovalPolicyVersion
  ];
  if (!identifiers.every(value => typeof value === "string" && IDENTIFIER.test(value)) ||
      !SHA256.test(snapshot.providerKeyFingerprint || "") ||
      !SHA256.test(snapshot.rootPublicKeyFingerprint || "") ||
      !Number.isSafeInteger(snapshot.policyVersion) || snapshot.policyVersion < 1 ||
      !Number.isSafeInteger(snapshot.registryVersionFloor) || snapshot.registryVersionFloor < 1 ||
      !Number.isSafeInteger(snapshot.antiRollbackSequence) || snapshot.antiRollbackSequence < 1 ||
      !Number.isSafeInteger(snapshot.activatedAt) || snapshot.activatedAt < 0 ||
      !Number.isSafeInteger(snapshot.expiresAt) || snapshot.expiresAt <= snapshot.activatedAt ||
      typeof snapshot.revoked !== "boolean" || typeof snapshot.emergencyDeny !== "boolean" ||
      !validApprovalIds(snapshot.approvalRecordIds) ||
      !SHA256.test(snapshot.responseDigest || "")) {
    return fail("Provider policy snapshot fields or bounds are invalid");
  }

  if (snapshot.providerId !== expected.providerId ||
      snapshot.approvedSigningPurpose !== expected.approvedSigningPurpose ||
      snapshot.environment !== expected.environment ||
      snapshot.clusterGenesisHash !== expected.clusterGenesisHash ||
      !isValidSolanaPublicKey(snapshot.clusterGenesisHash)) {
    return fail("Provider identity, signing purpose, environment, or cluster binding mismatch");
  }
  if (snapshot.policyVersion < expected.minimumPolicyVersion ||
      snapshot.registryVersionFloor < expected.minimumRegistryVersion ||
      snapshot.antiRollbackSequence < expected.minimumAntiRollbackSequence) {
    return fail("Policy version, registry floor, or anti-rollback sequence is below the requested floor");
  }
  if (snapshot.revoked || snapshot.emergencyDeny) {
    return fail("Provider policy is revoked or emergency-denied");
  }
  if (expected.nowUnixSeconds < snapshot.activatedAt ||
      expected.nowUnixSeconds >= snapshot.expiresAt) {
    return fail("Provider policy snapshot is outside its requested validity window");
  }

  const { responseDigest, ...digestPayload } = snapshot;
  let calculatedDigest;
  try {
    calculatedDigest = createHash("sha256")
      .update(canonicalizeAgaveReplayPayload(digestPayload), "utf8")
      .digest("hex");
  } catch {
    return fail("Provider policy snapshot cannot be canonically encoded");
  }
  if (calculatedDigest !== responseDigest) {
    return fail("Provider policy snapshot digest mismatch");
  }

  const immutableSnapshot = freezeSnapshot(snapshot);
  return Object.freeze({
    ok: true,
    status: "policy-snapshot-structurally-valid-untrusted",
    snapshot: immutableSnapshot,
    snapshotDigest: calculatedDigest,
    policySnapshotStructurallyValid: true,
    // A digest and caller-supplied bindings do not authenticate a provider.
    providerIdentityAuthenticated: false,
    policyAuthenticityVerified: false,
    trustedTimeVerified: false,
    antiRollbackStateVerified: false,
    producerAuthenticityVerified: false,
    historicalReplayVerified: false,
    execution: "not-authorized"
  });
}

export function validateTrustProviderPolicySnapshot(input = {}) {
  try {
    return validateSnapshotInternal(input);
  } catch {
    return fail("Provider policy snapshot inspection failed on hostile or unsupported input");
  }
}
