import { createHash } from "node:crypto";
import { canonicalizeAgaveReplayPayload } from "./solana-agave-replay-attestation.js";
import { isValidSolanaPublicKey } from "./solana-wallet-reconciliation.js";

const SHA256 = /^[a-f0-9]{64}$/;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_APPROVALS = 16;
const MAX_POLICY_SNAPSHOT_BYTES = 64 * 1024;

// This helper avoids ordinary property reads and accessor invocation. Reflection on a
// Proxy can still execute its getPrototypeOf/ownKeys/getOwnPropertyDescriptor traps;
// the exported boundary catches thrown traps, but JavaScript has no general reliable
// Proxy detector. Callers must pass JSON-parsed plain data from the authenticated
// provider boundary, never arbitrary objects supplied by an untrusted caller.
function copyExactPlainObject(value, expected) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== expected.length) return null;

  const copy = {};
  for (const key of keys) {
    if (typeof key !== "string" || !expected.includes(key)) return null;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable ||
        !Object.prototype.hasOwnProperty.call(descriptor, "value")) return null;
    Object.defineProperty(copy, key, {
      value: descriptor.value,
      enumerable: true,
      configurable: true,
      writable: true
    });
  }
  if (!expected.every(key => Object.prototype.hasOwnProperty.call(copy, key))) return null;
  return copy;
}

function copyApprovalIds(value) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return null;
  const keys = Reflect.ownKeys(value);
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (!lengthDescriptor || !Object.prototype.hasOwnProperty.call(lengthDescriptor, "value") ||
      lengthDescriptor.enumerable || !Number.isSafeInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < 1 || lengthDescriptor.value > MAX_APPROVALS ||
      keys.length !== lengthDescriptor.value + 1 || !keys.includes("length")) return null;

  const approvals = [];
  for (let index = 0; index < lengthDescriptor.value; index += 1) {
    const key = String(index);
    if (!keys.includes(key)) return null;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable ||
        !Object.prototype.hasOwnProperty.call(descriptor, "value") ||
        typeof descriptor.value !== "string" || !IDENTIFIER.test(descriptor.value)) return null;
    approvals.push(descriptor.value);
  }
  if (new Set(approvals).size !== approvals.length) return null;
  return approvals;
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

  const snapshotRecord = copyExactPlainObject(snapshot, snapshotKeys);
  if (!snapshotRecord || snapshotRecord.schemaVersion !== 1) {
    return fail("Provider policy snapshot schema is malformed or contains unsupported fields");
  }
  const expectedRecord = copyExactPlainObject(expected, expectedKeys);
  if (!expectedRecord ||
      !IDENTIFIER.test(expectedRecord.providerId || "") ||
      !IDENTIFIER.test(expectedRecord.approvedSigningPurpose || "") ||
      !IDENTIFIER.test(expectedRecord.environment || "") ||
      typeof expectedRecord.clusterGenesisHash !== "string" ||
      !isValidSolanaPublicKey(expectedRecord.clusterGenesisHash) ||
      !Number.isSafeInteger(expectedRecord.minimumPolicyVersion) || expectedRecord.minimumPolicyVersion < 1 ||
      !Number.isSafeInteger(expectedRecord.minimumRegistryVersion) || expectedRecord.minimumRegistryVersion < 1 ||
      !Number.isSafeInteger(expectedRecord.minimumAntiRollbackSequence) || expectedRecord.minimumAntiRollbackSequence < 1 ||
      !Number.isSafeInteger(expectedRecord.nowUnixSeconds) || expectedRecord.nowUnixSeconds < 0) {
    return fail("Expected policy bindings are malformed");
  }

  const approvals = copyApprovalIds(snapshotRecord.approvalRecordIds);
  if (!approvals) return fail("Provider policy snapshot fields or bounds are invalid");
  snapshotRecord.approvalRecordIds = approvals;

  const identifiers = [
    snapshotRecord.providerId, snapshotRecord.providerKeyId, snapshotRecord.rootKeyId,
    snapshotRecord.approvedSigningPurpose, snapshotRecord.environment,
    snapshotRecord.quorumApprovalPolicyVersion
  ];
  if (!identifiers.every(value => typeof value === "string" && IDENTIFIER.test(value)) ||
      !SHA256.test(snapshotRecord.providerKeyFingerprint || "") ||
      !SHA256.test(snapshotRecord.rootPublicKeyFingerprint || "") ||
      !Number.isSafeInteger(snapshotRecord.policyVersion) || snapshotRecord.policyVersion < 1 ||
      !Number.isSafeInteger(snapshotRecord.registryVersionFloor) || snapshotRecord.registryVersionFloor < 1 ||
      !Number.isSafeInteger(snapshotRecord.antiRollbackSequence) || snapshotRecord.antiRollbackSequence < 1 ||
      !Number.isSafeInteger(snapshotRecord.activatedAt) || snapshotRecord.activatedAt < 0 ||
      !Number.isSafeInteger(snapshotRecord.expiresAt) || snapshotRecord.expiresAt <= snapshotRecord.activatedAt ||
      typeof snapshotRecord.revoked !== "boolean" || typeof snapshotRecord.emergencyDeny !== "boolean" ||
      !SHA256.test(snapshotRecord.responseDigest || "")) {
    return fail("Provider policy snapshot fields or bounds are invalid");
  }

  if (snapshotRecord.providerId !== expectedRecord.providerId ||
      snapshotRecord.approvedSigningPurpose !== expectedRecord.approvedSigningPurpose ||
      snapshotRecord.environment !== expectedRecord.environment ||
      snapshotRecord.clusterGenesisHash !== expectedRecord.clusterGenesisHash ||
      !isValidSolanaPublicKey(snapshotRecord.clusterGenesisHash)) {
    return fail("Provider identity, signing purpose, environment, or cluster binding mismatch");
  }
  if (snapshotRecord.policyVersion < expectedRecord.minimumPolicyVersion ||
      snapshotRecord.registryVersionFloor < expectedRecord.minimumRegistryVersion ||
      snapshotRecord.antiRollbackSequence < expectedRecord.minimumAntiRollbackSequence) {
    return fail("Policy version, registry floor, or anti-rollback sequence is below the requested floor");
  }
  if (snapshotRecord.revoked || snapshotRecord.emergencyDeny) {
    return fail("Provider policy is revoked or emergency-denied");
  }
  if (expectedRecord.nowUnixSeconds < snapshotRecord.activatedAt ||
      expectedRecord.nowUnixSeconds >= snapshotRecord.expiresAt) {
    return fail("Provider policy snapshot is outside its requested validity window");
  }

  const { responseDigest, ...digestPayload } = snapshotRecord;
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

  const immutableSnapshot = Object.freeze({
    ...snapshotRecord,
    approvalRecordIds: Object.freeze([...approvals])
  });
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

/**
 * Decode a bounded, canonical UTF-8 JSON snapshot before structural validation.
 * This is a parsing boundary only: it does not authenticate transport/provider
 * identity, establish trusted time, or prove external anti-rollback state.
 */
export function parseTrustProviderPolicySnapshotBytes({ body, expected } = {}) {
  try {
    if (!(body instanceof Uint8Array)) {
      return fail("Provider policy snapshot body must be UTF-8 bytes");
    }
    if (body.byteLength < 1 || body.byteLength > MAX_POLICY_SNAPSHOT_BYTES) {
      return fail("Provider policy snapshot body is empty or exceeds the byte limit");
    }

    const bytes = Uint8Array.from(body);
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const snapshot = JSON.parse(text);
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
      return fail("Provider policy snapshot JSON must be an object");
    }

    let canonical;
    try {
      canonical = canonicalizeAgaveReplayPayload(snapshot);
    } catch {
      return fail("Provider policy snapshot JSON cannot be canonically encoded");
    }
    if (canonical !== text) {
      return fail("Provider policy snapshot JSON must be canonical and unambiguous");
    }

    return validateTrustProviderPolicySnapshot({ snapshot, expected });
  } catch {
    return fail("Provider policy snapshot body is malformed UTF-8 or JSON");
  }
}
