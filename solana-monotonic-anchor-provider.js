import { createHash } from "node:crypto";
import { canonicalizeAgaveReplayPayload } from "./solana-agave-replay-attestation.js";
import { isValidSolanaPublicKey } from "./solana-wallet-reconciliation.js";

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_REFERENCE_LENGTH = 512;

function copyExactDataRecord(value, keys) {
  try {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return null;

    const actual = Reflect.ownKeys(value);
    if (actual.length !== keys.length) return null;

    const copy = {};
    for (const key of actual) {
      if (typeof key !== "string" || !keys.includes(key)) return null;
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
    if (!keys.every(key => Object.prototype.hasOwnProperty.call(copy, key))) return null;
    return copy;
  } catch {
    // Reflection on a hostile Proxy can execute traps. Reject it without
    // allowing those traps to escape this fail-closed validation boundary.
    return null;
  }
}

function copyValidScope(scope) {
  const copy = copyExactDataRecord(scope, [
    "providerId", "policyId", "environment", "clusterGenesisHash"
  ]);
  if (!copy ||
      !IDENTIFIER.test(copy.providerId) ||
      !IDENTIFIER.test(copy.policyId) ||
      !IDENTIFIER.test(copy.environment) ||
      !isValidSolanaPublicKey(copy.clusterGenesisHash)) return null;
  return Object.freeze(copy);
}
 
function copyAdapterMethods(adapter, methodNames) {
  try {
    if (!adapter || (typeof adapter !== "object" && typeof adapter !== "function")) {
      return null;
    }

    const methods = Object.create(null);
    for (const name of methodNames) {
      let current = adapter;
      let method = null;
      while (current !== null) {
        const descriptor = Object.getOwnPropertyDescriptor(current, name);
        if (descriptor) {
          // Never invoke adapter accessors while validating the trust boundary.
          if (!Object.prototype.hasOwnProperty.call(descriptor, "value") ||
              typeof descriptor.value !== "function") return null;
          method = descriptor.value;
          break;
        }
        current = Object.getPrototypeOf(current);
      }
      if (!method) return null;
      methods[name] = (...args) => Reflect.apply(method, adapter, args);
    }
    return Object.freeze(methods);
  } catch {
    // Hostile Proxy reflection must not escape this fail-closed boundary.
    return null;
  }
}

function copyWitnessAdapters(value) {
  try {
    if (!Array.isArray(value) || value.length !== 2) return null;
    const keys = Reflect.ownKeys(value);
    if (keys.length !== 3 || !keys.includes("0") || !keys.includes("1") || !keys.includes("length")) return null;
    const first = Object.getOwnPropertyDescriptor(value, "0");
    const second = Object.getOwnPropertyDescriptor(value, "1");
    if (!first || !Object.prototype.hasOwnProperty.call(first, "value") ||
        !second || !Object.prototype.hasOwnProperty.call(second, "value")) return null;
    return [first.value, second.value];
  } catch {
    return null;
  }
}

function copyWitnessIdentity(adapter) {
  try {
    if (!adapter || typeof adapter !== "object") return null;
    const identity = {};
    for (const key of ["witnessId", "administrativeDomain", "verifierKeyId"]) {
      const descriptor = Object.getOwnPropertyDescriptor(adapter, key);
      if (!descriptor || !descriptor.enumerable ||
          !Object.prototype.hasOwnProperty.call(descriptor, "value") ||
          typeof descriptor.value !== "string") return null;
      identity[key] = descriptor.value;
    }
    const domain = identity.administrativeDomain;
    const validDomain = domain.length <= 253 &&
      /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain);
    if (!IDENTIFIER.test(identity.witnessId) ||
        !validDomain ||
        !IDENTIFIER.test(identity.verifierKeyId)) return null;
    return Object.freeze(identity);
  } catch {
    return null;
  }
}

function validReference(value) {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_REFERENCE_LENGTH &&
    !/[\r\n\u0000]/.test(value);
}

function result(status, reason, details = {}) {
  return Object.freeze({
    ok: false,
    status,
    reason,
    authorityCommitted: details.authorityCommitted ?? false,
    authorityCommitStatus: details.authorityCommitStatus ?? "not-attempted",
    transparencyVerified: details.transparencyVerified ?? false,
    witnessVerified: details.witnessVerified ?? false,
    execution: "not-authorized"
  });
}

function eventDigest(payload) {
  return createHash("sha256")
    .update(canonicalizeAgaveReplayPayload(payload), "utf8")
    .digest("hex");
}

/**
 * Orchestrate one monotonic-anchor advance across independently implemented
 * authority, transparency, and two independently identified witness adapters.
 *
 * This module is deliberately not a provider implementation. Adapter methods
 * must authenticate their own endpoints and cryptographically verify receipts,
 * inclusion proofs, and signed checkpoints. Witness identities, administrative
 * domains, and verifier key IDs must be pinned out of band; distinct strings
 * alone do not prove independent governance. Local/fake adapters are suitable
 * only for unit tests and never establish independent trust.
 */
export async function advanceMonotonicAnchor({
  scope,
  expectedSequence,
  nextSequence,
  operationId,
  requestDigest,
  authority,
  transparency,
  witnesses
} = {}) {
  const scopeCopy = copyValidScope(scope);
  if (!scopeCopy ||
      !Number.isSafeInteger(expectedSequence) || expectedSequence < 0 ||
      !Number.isSafeInteger(nextSequence) || nextSequence !== expectedSequence + 1 ||
      typeof operationId !== "string" || !IDENTIFIER.test(operationId) ||
      typeof requestDigest !== "string" || !SHA256.test(requestDigest)) {
    return result("rejected", "Monotonic anchor request is malformed or non-monotonic");
  }

  const authorityMethods = copyAdapterMethods(authority, ["compareAndCommit", "verifyReceipt"]);
  const transparencyMethods = copyAdapterMethods(transparency, ["append", "verifyInclusion"]);
  const witnessAdapters = copyWitnessAdapters(witnesses);
  const witnessIdentities = witnessAdapters?.map(copyWitnessIdentity);
  const witnessMethods = witnessAdapters?.map(adapter =>
    copyAdapterMethods(adapter, ["verifyAndRetain", "verifyCheckpoint"])
  );
  if (!authorityMethods || !transparencyMethods ||
      !witnessAdapters || !witnessIdentities?.every(Boolean) ||
      !witnessMethods?.every(Boolean) ||
      new Set(witnessIdentities.map(item => item.witnessId)).size !== 2 ||
      new Set(witnessIdentities.map(item => item.administrativeDomain)).size !== 2 ||
      new Set(witnessIdentities.map(item => item.verifierKeyId)).size !== 2) {
    return result("rejected", "Two independently identified witness adapters with distinct operator domains and verifier keys are required");
  }

  const commitRequest = Object.freeze({
    scope: scopeCopy,
    expectedSequence,
    nextSequence,
    operationId,
    requestDigest
  });

  let authorityResponse;
  try {
    authorityResponse = await authorityMethods.compareAndCommit(commitRequest);
  } catch {
    return result("pending", "Authority commit outcome is unknown; resolve by operation ID before retrying", {
      authorityCommitStatus: "unknown"
    });
  }

  const authorityRecord = copyExactDataRecord(authorityResponse, [
    "status", "sequence", "operationId", "requestDigest", "receipt"
  ]);
  if (!authorityRecord || authorityRecord.status !== "committed" ||
      authorityRecord.sequence !== nextSequence ||
      authorityRecord.operationId !== operationId ||
      authorityRecord.requestDigest !== requestDigest ||
      !validReference(authorityRecord.receipt)) {
    // A malformed or mismatched response cannot prove that the authority
    // rejected the write: it may have committed before returning bad data.
    // Keep the outcome ambiguous and require operation-ID reconciliation.
    return result("pending", "Authority response is malformed or mismatched; resolve the commit outcome by operation ID before retrying", {
      authorityCommitStatus: "unknown"
    });
  }

  let receiptVerified = false;
  try {
    receiptVerified = await authorityMethods.verifyReceipt(authorityRecord, commitRequest);
  } catch {
    receiptVerified = false;
  }
  if (receiptVerified !== true) {
    return result("pending", "Authority receipt could not be independently verified", {
      authorityCommitted: true,
      authorityCommitStatus: "committed"
    });
  }

  const commitment = Object.freeze({
    schemaVersion: 1,
    scope: scopeCopy,
    sequence: nextSequence,
    operationId,
    requestDigest,
    authorityReceipt: authorityRecord.receipt
  });
  const digest = eventDigest(commitment);

  let logEntry;
  try {
    logEntry = await transparencyMethods.append(Object.freeze({
      commitment,
      eventDigest: digest
    }));
  } catch {
    return result("pending", "Authority committed but transparency publication is pending", {
      authorityCommitted: true,
      authorityCommitStatus: "committed"
    });
  }

  const logRecord = copyExactDataRecord(logEntry, [
    "entryReference", "inclusionProofReference"
  ]);
  if (!logRecord || !validReference(logRecord.entryReference) ||
      !validReference(logRecord.inclusionProofReference)) {
    return result("pending", "Transparency log did not return bounded proof references", {
      authorityCommitted: true,
      authorityCommitStatus: "committed"
    });
  }

  let inclusionVerified = false;
  try {
    inclusionVerified = await transparencyMethods.verifyInclusion(logRecord, digest);
  } catch {
    inclusionVerified = false;
  }
  if (inclusionVerified !== true) {
    return result("pending", "Transparency inclusion proof is not verified", {
      authorityCommitted: true,
      authorityCommitStatus: "committed"
    });
  }

  const witnessCheckpointRecords = [];
  for (let index = 0; index < witnessMethods.length; index += 1) {
    const identity = witnessIdentities[index];
    let checkpoint;
    try {
      checkpoint = await witnessMethods[index].verifyAndRetain(Object.freeze({
        scope: scopeCopy,
        sequence: nextSequence,
        eventDigest: digest,
        logEntry: logRecord,
        witness: identity
      }));
    } catch {
      return result("pending", "Both independent witness checkpoints are required; at least one witness is unavailable", {
        authorityCommitted: true,
        authorityCommitStatus: "committed",
        transparencyVerified: true
      });
    }

    const checkpointRecord = copyExactDataRecord(checkpoint, ["checkpointReference", "checkpointDigest"]);
    if (!checkpointRecord ||
        !validReference(checkpointRecord.checkpointReference) ||
        typeof checkpointRecord.checkpointDigest !== "string" ||
        !SHA256.test(checkpointRecord.checkpointDigest)) {
      return result("pending", "A witness did not return a bounded checkpoint reference and canonical checkpoint digest", {
        authorityCommitted: true,
        authorityCommitStatus: "committed",
        transparencyVerified: true
      });
    }
    witnessCheckpointRecords.push(checkpointRecord);
  }

  // A quorum must sign the same checkpoint body, not merely two valid checkpoints
  // at different tree sizes or roots.
  if (witnessCheckpointRecords[0].checkpointDigest !== witnessCheckpointRecords[1].checkpointDigest) {
    return result("pending", "Independent witnesses returned different checkpoint bodies", {
      authorityCommitted: true,
      authorityCommitStatus: "committed",
      transparencyVerified: true
    });
  }

  const checkpointReferences = [];
  for (let index = 0; index < witnessMethods.length; index += 1) {
    const identity = witnessIdentities[index];
    const checkpointRecord = witnessCheckpointRecords[index];
    let checkpointVerified = false;
    try {
      checkpointVerified = await witnessMethods[index].verifyCheckpoint(checkpointRecord, {
        scope: scopeCopy,
        sequence: nextSequence,
        eventDigest: digest,
        logEntry: logRecord,
        witness: identity
      });
    } catch {
      checkpointVerified = false;
    }
    if (checkpointVerified !== true) {
      return result("pending", "Both independent witness signatures must verify against their separately pinned keys", {
        authorityCommitted: true,
        authorityCommitStatus: "committed",
        transparencyVerified: true
      });
    }
    checkpointReferences.push(Object.freeze({
      witnessId: identity.witnessId,
      administrativeDomain: identity.administrativeDomain,
      verifierKeyId: identity.verifierKeyId,
      checkpointReference: checkpointRecord.checkpointReference,
      checkpointDigest: checkpointRecord.checkpointDigest
    }));
  }

  return Object.freeze({
    ok: true,
    status: "anchor-advance-witnessed",
    sequence: nextSequence,
    operationId,
    requestDigest,
    eventDigest: digest,
    authorityReceipt: authorityRecord.receipt,
    transparencyEntryReference: logRecord.entryReference,
    inclusionProofReference: logRecord.inclusionProofReference,
    checkpointReferences: Object.freeze(checkpointReferences),
    authorityCommitted: true,
    authorityCommitStatus: "committed",
    transparencyVerified: true,
    witnessVerified: true,
    // A witnessed anchor event is not policy approval or trading authorization.
    execution: "not-authorized"
  });
}
