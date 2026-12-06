import { isValidSolanaPublicKey } from "./solana-wallet-reconciliation.js";

export const PINNED_AGAVE_RUNTIME_COMMIT =
  "1e809a7adad6b413f70c3e2171ab7a89b4fa9e87";

const MAX_TRACE_FRAMES = 320;
const MAX_ACCOUNTS_PER_FRAME = 256;
const MAX_TRANSACTION_ACCOUNT_INDEX = 0xffff;
const MAX_INSTRUCTION_DATA_BYTES = 4096;
const BASE58_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{80,90}$/;

function isCanonicalBase64(value) {
  if (typeof value !== "string" || value.length > Math.ceil(MAX_INSTRUCTION_DATA_BYTES / 3) * 4) return false;
  if (value.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return false;
  try {
    const binary = atob(value);
    if (binary.length > MAX_INSTRUCTION_DATA_BYTES) return false;
    let encoded = "";
    for (let index = 0; index < binary.length; index += 1) {
      encoded += binary.charCodeAt(index).toString(16).padStart(2, "0");
    }
    const bytes = Uint8Array.from(encoded.match(/.{2}/g) || [], byte => Number.parseInt(byte, 16));
    let raw = "";
    for (const byte of bytes) raw += String.fromCharCode(byte);
    return btoa(raw) === value;
  } catch {
    return false;
  }
}

function isExactPrivilegeBinding(value, expectedIndex, expectedPubkey) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const keys = Reflect.ownKeys(value);
  const expectedKeys = ["transactionAccountIndex", "pubkey", "isSigner", "isWritable"];
  if (keys.length !== expectedKeys.length ||
      keys.some(key => typeof key !== "string" || !expectedKeys.includes(key))) return false;
  const fields = Object.create(null);
  for (const key of expectedKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable ||
        !Object.prototype.hasOwnProperty.call(descriptor, "value")) return false;
    fields[key] = descriptor.value;
  }
  return fields.transactionAccountIndex === expectedIndex &&
    fields.pubkey === expectedPubkey &&
    typeof fields.isSigner === "boolean" &&
    typeof fields.isWritable === "boolean";
}

function fail(reason) {
  return Object.freeze({
    ok: false,
    status: "invalid-runtime-trace-artifact",
    reason,
    signerPrivilegesVerified: false,
    writablePrivilegesVerified: false,
    routeCpiVerified: false,
    providerCompletenessVerified: false,
    execution: "not-authorized"
  });
}

/**
 * Validate only the bounded structure and transaction binding of an Agave
 * runtime trace artifact. This does NOT authenticate its producer, prove
 * historical bank replay, reconcile deployed programs, or authorize execution.
 */
export function validateAgaveRuntimeCpiTraceArtifact({ artifact, expected } = {}) {
  if (!artifact || typeof artifact !== "object" || Array.isArray(artifact) ||
      !expected || typeof expected !== "object" || Array.isArray(expected)) {
    return fail("Runtime trace artifact or expected transaction binding is missing");
  }

  const transaction = artifact.transaction;
  const cluster = artifact.cluster;
  const runtime = artifact.runtime;
  const capture = artifact.capture;
  if (artifact.schemaVersion !== 1 ||
      artifact.evidenceClass !== "agave-runtime-trace-untrusted" ||
      !cluster || !isValidSolanaPublicKey(cluster.genesisHash) ||
      !transaction || !BASE58_SIGNATURE.test(transaction.signature || "") ||
      !Number.isSafeInteger(transaction.slot) || transaction.slot < 0 ||
      !isValidSolanaPublicKey(transaction.blockhash) ||
      !Number.isSafeInteger(transaction.transactionIndex) || transaction.transactionIndex < 0) {
    return fail("Runtime trace transaction or cluster identity is malformed");
  }

  if (runtime?.name !== "agave" ||
      runtime.commit !== PINNED_AGAVE_RUNTIME_COMMIT ||
      capture?.complete !== true ||
      !Array.isArray(capture.frames) ||
      capture.frames.length < 1 || capture.frames.length > MAX_TRACE_FRAMES) {
    return fail("Runtime identity, pinned build, completeness claim, or trace bounds are invalid");
  }

  if (cluster.genesisHash !== expected.genesisHash ||
      transaction.signature !== expected.signature ||
      transaction.slot !== expected.slot ||
      transaction.blockhash !== expected.blockhash ||
      transaction.transactionIndex !== expected.transactionIndex) {
    return fail("Runtime trace does not match the expected finalized transaction identity");
  }

  if (!Number.isSafeInteger(expected.outerInstructionIndex) ||
      expected.outerInstructionIndex < 0 || expected.outerInstructionIndex >= 64) {
    return fail("Expected outer instruction index is invalid");
  }
  if (!Array.isArray(expected.transactionAccountKeys) ||
      expected.transactionAccountKeys.length < 1 ||
      expected.transactionAccountKeys.length > 256 ||
      expected.transactionAccountKeys.some(key => !isValidSolanaPublicKey(key)) ||
      new Set(expected.transactionAccountKeys).size !== expected.transactionAccountKeys.length) {
    return fail("Canonical SDK-decoded transaction account keys are missing, malformed, or duplicated");
  }
  if (!isValidSolanaPublicKey(expected.outerInstructionProgramId) ||
      !isCanonicalBase64(expected.outerInstructionDataBase64) ||
      !Array.isArray(expected.outerInstructionAccountIndexes) ||
      expected.outerInstructionAccountIndexes.length > 256 ||
      expected.outerInstructionAccountIndexes.some(index =>
        !Number.isSafeInteger(index) || index < 0 || index >= expected.transactionAccountKeys.length) ||
      !Array.isArray(expected.outerInstructionAccountPrivileges) ||
      expected.outerInstructionAccountPrivileges.length !== expected.outerInstructionAccountIndexes.length ||
      expected.outerInstructionAccountPrivileges.some((privilege, index) =>
        !isExactPrivilegeBinding(
          privilege,
          expected.outerInstructionAccountIndexes[index],
          expected.transactionAccountKeys[expected.outerInstructionAccountIndexes[index]]
        ))) {
    return fail("Canonical compiled outer-instruction metadata or exact account privilege bindings are missing or malformed");
  }

  const frames = capture.frames;
  const rootsByOuterIndex = new Set();
  const transactionAccounts = new Map();
  let nextRootInstructionIndex = 0;
  for (let index = 0; index < frames.length; index += 1) {
    const frame = frames[index];
    if (!frame || typeof frame !== "object" ||
        frame.traceIndex !== index ||
        !Number.isSafeInteger(frame.topLevelInstructionIndex) ||
        frame.topLevelInstructionIndex < 0 || frame.topLevelInstructionIndex >= 64 ||
        !Number.isSafeInteger(frame.stackHeight) ||
        frame.stackHeight < 1 || frame.stackHeight > 64 ||
        !isValidSolanaPublicKey(frame.programId) ||
        !isCanonicalBase64(frame.instructionDataBase64) ||
        !Array.isArray(frame.accounts) ||
        frame.accounts.length > MAX_ACCOUNTS_PER_FRAME) {
      return fail("Runtime instruction frame is malformed, unordered, or exceeds bounds");
    }

    if (frame.stackHeight === 1) {
      if (frame.callerTraceIndex !== null ||
          rootsByOuterIndex.has(frame.topLevelInstructionIndex)) {
        return fail("Top-level runtime frame has an invalid caller or duplicate outer index");
      }
      if (frame.topLevelInstructionIndex !== nextRootInstructionIndex) {
        return fail("Top-level runtime instruction roots are missing or out of order");
      }
      rootsByOuterIndex.add(frame.topLevelInstructionIndex);
      nextRootInstructionIndex += 1;
    } else {
      const parentIndex = frame.callerTraceIndex;
      if (!Number.isSafeInteger(parentIndex) || parentIndex < 0 || parentIndex >= index) {
        return fail("CPI frame has a missing, forward, or invalid caller trace index");
      }
      const parent = frames[parentIndex];
      if (parent.stackHeight + 1 !== frame.stackHeight ||
          parent.topLevelInstructionIndex !== frame.topLevelInstructionIndex) {
        return fail("CPI frame parent relationship or outer-instruction binding is inconsistent");
      }
    }

    for (const account of frame.accounts) {
      if (!account || typeof account !== "object" || Array.isArray(account) ||
          !isValidSolanaPublicKey(account.pubkey) ||
          !Number.isSafeInteger(account.transactionAccountIndex) ||
          account.transactionAccountIndex < 0 ||
          account.transactionAccountIndex > MAX_TRANSACTION_ACCOUNT_INDEX ||
          typeof account.isSigner !== "boolean" ||
          typeof account.isWritable !== "boolean") {
        return fail("Runtime account key, transaction index, or effective privilege fields are malformed");
      }
      if (account.transactionAccountIndex >= expected.transactionAccountKeys.length ||
          expected.transactionAccountKeys[account.transactionAccountIndex] !== account.pubkey) {
        return fail("Runtime account index or public key does not match the SDK-decoded transaction account list");
      }

    if (frame.stackHeight > 1) {
      const parent = frames[frame.callerTraceIndex];
      const parentMetas = parent.accounts.filter(meta =>
        meta.transactionAccountIndex === account.transactionAccountIndex);
      if (parentMetas.length === 0) {
        return fail("CPI account index is not present in its caller instruction account list");
      }
      if (account.isWritable && !parentMetas.some(meta => meta.isWritable)) {
        return fail("CPI writable privilege exceeds the caller instruction account privileges");
      }
    }
      const priorKey = transactionAccounts.get(account.transactionAccountIndex);
      if (priorKey !== undefined && priorKey !== account.pubkey) {
        return fail("A transaction account index maps to conflicting public keys");
      }
      transactionAccounts.set(account.transactionAccountIndex, account.pubkey);
    }
  }

  if (!rootsByOuterIndex.has(expected.outerInstructionIndex)) {
    return fail("Expected outer instruction is absent from the runtime trace");
  }
  const rootFrame = frames.find(frame => frame.stackHeight === 1 &&
    frame.topLevelInstructionIndex === expected.outerInstructionIndex);
  if (!rootFrame || rootFrame.programId !== expected.outerInstructionProgramId ||
      rootFrame.instructionDataBase64 !== expected.outerInstructionDataBase64 ||
      rootFrame.accounts.length !== expected.outerInstructionAccountIndexes.length ||
      rootFrame.accounts.some((account, index) =>
        account.transactionAccountIndex !== expected.outerInstructionAccountIndexes[index] ||
        account.pubkey !== expected.outerInstructionAccountPrivileges[index].pubkey ||
        account.isSigner !== expected.outerInstructionAccountPrivileges[index].isSigner ||
        account.isWritable !== expected.outerInstructionAccountPrivileges[index].isWritable)) {
    return fail("Runtime root program, data, ordered account indexes, or signer/writable privileges do not match the compiled outer instruction");
  }

  return Object.freeze({
    ok: true,
    status: "runtime-trace-structure-valid-untrusted",
    evidenceClass: artifact.evidenceClass,
    frameCount: frames.length,
    outerInstructionIndex: expected.outerInstructionIndex,
    outerInstructionPrivilegesBound: true,
    cpiWritablePrivilegesBound: true,
    signerPrivilegesVerified: false,
    writablePrivilegesVerified: false,
    routeCpiVerified: false,
    providerCompletenessVerified: false,
    producerAuthenticityVerified: false,
    historicalReplayVerified: false,
    deployedProgramReconciliationVerified: false,
    execution: "not-authorized"
  });
}
