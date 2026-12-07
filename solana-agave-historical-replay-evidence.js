import { isValidSolanaPublicKey } from "./solana-wallet-reconciliation.js";

export const PINNED_AGAVE_HISTORICAL_REPLAY_COMMIT =
  "1e809a7adad6b413f70c3e2171ab7a89b4fa9e87";

const MAX_TRACE_FRAMES = 320;
const MAX_ACCOUNTS_PER_FRAME = 256;
const MAX_TRANSACTION_ACCOUNT_INDEX = 0xffff;
const MAX_INSTRUCTION_DATA_BYTES = 4096;
const MAX_PROGRAM_VERSIONS = 128;
const BASE58_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{80,90}$/;
const SHA256 = /^[a-f0-9]{64}$/;

function canonicalBase64(value) {
  if (typeof value !== "string" ||
      value.length > Math.ceil(MAX_INSTRUCTION_DATA_BYTES / 3) * 4 ||
      value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    return false;
  }
  try {
    const binary = atob(value);
    return binary.length <= MAX_INSTRUCTION_DATA_BYTES &&
      btoa(binary) === value;
  } catch {
    return false;
  }
}

function invalid(reason) {
  return Object.freeze({
    ok: false,
    status: "invalid-historical-replay-artifact",
    reason,
    producerAuthenticityVerified: false,
    historicalReplayVerified: false,
    signerPrivilegesVerified: false,
    writablePrivilegesVerified: false,
    routeCpiVerified: false,
    deployedProgramReconciliationVerified: false,
    execution: "not-authorized"
  });
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}


function readRuntimeSignerAuthorization(value) {
  if (!isRecord(value)) return null;
  try {
    const expectedKeys = ["callerProgramId", "calleeProgramId", "transactionAccountIndex", "pubkey"];
    const keys = Reflect.ownKeys(value);
    if (keys.length !== expectedKeys.length ||
        keys.some(key => typeof key !== "string" || !expectedKeys.includes(key))) return null;
    const record = Object.create(null);
    for (const key of expectedKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !descriptor.enumerable ||
          !Object.prototype.hasOwnProperty.call(descriptor, "value")) return null;
      record[key] = descriptor.value;
    }
    if (!isValidSolanaPublicKey(record.callerProgramId) ||
        !isValidSolanaPublicKey(record.calleeProgramId) ||
        !Number.isSafeInteger(record.transactionAccountIndex) ||
        record.transactionAccountIndex < 0 ||
        !isValidSolanaPublicKey(record.pubkey)) return null;
    return record;
  } catch {
    return null;
  }
}

/**
 * Bounded structural/binding validation for the proposed Agave historical
 * replay schema v2. It does not authenticate the producer or independently
 * prove that the supplied ledger was replayed. A valid result remains untrusted.
 */
export function validateAgaveHistoricalReplayArtifact({ artifact, expected } = {}) {
  if (!isRecord(artifact) || !isRecord(expected)) {
    return invalid("Artifact and expected transaction binding are required");
  }

  const { cluster, slot, transaction, runtime, replay, capture, programVersions } = artifact;
  if (artifact.schemaVersion !== 2 ||
      artifact.evidenceClass !== "agave-historical-replay-trace-untrusted" ||
      !isRecord(cluster) || !isValidSolanaPublicKey(cluster.genesisHash) ||
      !isRecord(slot) || !Number.isSafeInteger(slot.number) || slot.number < 0 ||
      !isValidSolanaPublicKey(slot.blockId) ||
      !isRecord(transaction) || !BASE58_SIGNATURE.test(transaction.signature || "") ||
      !isValidSolanaPublicKey(transaction.recentBlockhash) ||
      transaction.slot !== slot.number ||
      !Number.isSafeInteger(transaction.transactionIndex) || transaction.transactionIndex < 0) {
    return invalid("Cluster, slot, block ID, or transaction identity is malformed");
  }

  if (!isRecord(runtime) || runtime.name !== "agave" ||
      runtime.commit !== PINNED_AGAVE_HISTORICAL_REPLAY_COMMIT ||
      !SHA256.test(runtime.binarySha256 || "") ||
      !SHA256.test(runtime.featureSetDigest || "")) {
    return invalid("Agave source/build/feature-set identity is missing or unpinned");
  }

  if (!isRecord(replay) || replay.complete !== true ||
      !SHA256.test(replay.manifestDigest || "") ||
      !Number.isSafeInteger(replay.ancestorStartSlot) ||
      !Number.isSafeInteger(replay.ancestorEndSlot) ||
      !isRecord(replay.snapshot) ||
      !Number.isSafeInteger(replay.snapshot.rootSlot) ||
      !SHA256.test(replay.snapshot.bankHash || "") ||
      !SHA256.test(replay.snapshot.provenanceDigest || "") ||
      !SHA256.test(replay.targetBankHash || "") ||
      replay.snapshot.rootSlot >= slot.number ||
      replay.ancestorStartSlot !== replay.snapshot.rootSlot + 1 ||
      replay.ancestorEndSlot !== slot.number) {
    return invalid("Historical snapshot provenance or contiguous replay range is invalid");
  }

  if (cluster.genesisHash !== expected.genesisHash ||
      slot.number !== expected.slot ||
      slot.blockId !== expected.blockId ||
      transaction.signature !== expected.signature ||
      transaction.recentBlockhash !== expected.recentBlockhash ||
      transaction.slot !== expected.slot ||
      transaction.transactionIndex !== expected.transactionIndex) {
    return invalid("Historical replay artifact does not match the expected transaction identity");
  }

  if (!Number.isSafeInteger(expected.outerInstructionIndex) ||
      expected.outerInstructionIndex < 0 || expected.outerInstructionIndex >= 64) {
    return invalid("Expected outer instruction index is invalid");
  }
  if (!Array.isArray(expected.transactionAccountKeys) ||
      expected.transactionAccountKeys.length < 1 ||
      expected.transactionAccountKeys.length > 256 ||
      expected.transactionAccountKeys.some(key => !isValidSolanaPublicKey(key)) ||
      new Set(expected.transactionAccountKeys).size !== expected.transactionAccountKeys.length) {
    return invalid("Canonical SDK-decoded transaction account keys are missing, malformed, or duplicated");
  }
  if (!isValidSolanaPublicKey(expected.outerInstructionProgramId) ||
      !canonicalBase64(expected.outerInstructionDataBase64) ||
      !Array.isArray(expected.outerInstructionAccountIndexes) ||
      expected.outerInstructionAccountIndexes.length > 256 ||
      expected.outerInstructionAccountIndexes.some(index =>
        !Number.isSafeInteger(index) || index < 0 || index >= expected.transactionAccountKeys.length)) {
    return invalid("Canonical compiled outer-instruction metadata is missing or malformed");
  }

  if (!Array.isArray(programVersions) || programVersions.length < 1 ||
      programVersions.length > MAX_PROGRAM_VERSIONS) {
    return invalid("Historical program-version manifest is missing or oversized");
  }
  const programHashes = new Map();
  for (const program of programVersions) {
    if (!isRecord(program) || !isValidSolanaPublicKey(program.programId) ||
        !Number.isSafeInteger(program.deploymentSlot) || program.deploymentSlot < 0 ||
        program.deploymentSlot > slot.number ||
        !SHA256.test(program.executableSha256 || "") ||
        (program.programDataSha256 !== null &&
          program.programDataSha256 !== undefined &&
          !SHA256.test(program.programDataSha256))) {
      return invalid("Historical program deployment identity is malformed");
    }
    if (programHashes.has(program.programId)) {
      return invalid("Historical program deployment identity is duplicated");
    }
    programHashes.set(program.programId, program);
  }

  if (!isRecord(capture) || capture.complete !== true ||
      !Array.isArray(capture.frames) || capture.frames.length < 1 ||
      capture.frames.length > MAX_TRACE_FRAMES) {
    return invalid("Runtime trace is incomplete, missing, or oversized");
  }

  const roots = new Set();
  const transactionAccounts = new Map();
  let nextRootIndex = 0;
  let runtimeAcceptedInvokeSignedObservationCount = 0;
  for (let index = 0; index < capture.frames.length; index += 1) {
    const frame = capture.frames[index];
    if (!isRecord(frame) || frame.traceIndex !== index ||
        !Number.isSafeInteger(frame.topLevelInstructionIndex) ||
        frame.topLevelInstructionIndex < 0 || frame.topLevelInstructionIndex >= 64 ||
        !Number.isSafeInteger(frame.stackHeight) ||
        frame.stackHeight < 1 || frame.stackHeight > 64 ||
        !isValidSolanaPublicKey(frame.programId) ||
        !canonicalBase64(frame.instructionDataBase64) ||
        !Array.isArray(frame.accounts) ||
        frame.accounts.length > MAX_ACCOUNTS_PER_FRAME ||
        !programHashes.has(frame.programId)) {
      return invalid("Runtime trace frame is malformed or lacks a historical program hash");
    }

    if (frame.stackHeight === 1) {
      if (frame.callerTraceIndex !== null ||
          roots.has(frame.topLevelInstructionIndex) ||
          frame.topLevelInstructionIndex !== nextRootIndex) {
        return invalid("Top-level instruction roots are missing, duplicated, or out of order");
      }
      roots.add(frame.topLevelInstructionIndex);
      nextRootIndex += 1;
    } else {
      const parentIndex = frame.callerTraceIndex;
      if (!Number.isSafeInteger(parentIndex) || parentIndex < 0 || parentIndex >= index) {
        return invalid("CPI frame has a missing, forward, or invalid caller trace index");
      }
      const parent = capture.frames[parentIndex];
      if (parent.stackHeight + 1 !== frame.stackHeight ||
          parent.topLevelInstructionIndex !== frame.topLevelInstructionIndex) {
        return invalid("CPI caller ancestry or top-level instruction binding is inconsistent");
      }
    }

    if (frame.signerAuthorizations !== undefined) {
      if (!Array.isArray(frame.signerAuthorizations) ||
          frame.signerAuthorizations.length > frame.accounts.length ||
          (frame.stackHeight === 1 && frame.signerAuthorizations.length !== 0)) {
        return invalid("Runtime signer authorization collection is malformed or attached to a top-level frame");
      }
      if (frame.stackHeight > 1) {
        const parent = capture.frames[frame.callerTraceIndex];
        const seenAuthorizationIndexes = new Set();
        for (const rawAuthorization of frame.signerAuthorizations) {
          const authorization = readRuntimeSignerAuthorization(rawAuthorization);
          if (!authorization ||
              authorization.callerProgramId !== parent.programId ||
              authorization.calleeProgramId !== frame.programId ||
              seenAuthorizationIndexes.has(authorization.transactionAccountIndex)) {
            return invalid("Runtime signer authorization does not bind to its exact caller, callee, or unique account");
          }
          const callerHasSigner = parent.accounts.some(account =>
            account.transactionAccountIndex === authorization.transactionAccountIndex &&
            account.pubkey === authorization.pubkey && account.isSigner
          );
          const childHasSigner = frame.accounts.some(account =>
            account.transactionAccountIndex === authorization.transactionAccountIndex &&
            account.pubkey === authorization.pubkey && account.isSigner
          );
          if (callerHasSigner || !childHasSigner ||
              authorization.transactionAccountIndex >= expected.transactionAccountKeys.length ||
              expected.transactionAccountKeys[authorization.transactionAccountIndex] !== authorization.pubkey) {
            return invalid("Runtime signer authorization is not a child-only signer for a canonical transaction account");
          }
          seenAuthorizationIndexes.add(authorization.transactionAccountIndex);
          runtimeAcceptedInvokeSignedObservationCount += 1;
        }
        for (const account of frame.accounts) {
          const callerHasSigner = parent.accounts.some(candidate =>
            candidate.transactionAccountIndex === account.transactionAccountIndex &&
            candidate.pubkey === account.pubkey && candidate.isSigner
          );
          if (account.isSigner && !callerHasSigner &&
              !seenAuthorizationIndexes.has(account.transactionAccountIndex)) {
            return invalid("Runtime signer authorization evidence is incomplete for a child-only signer");
          }
        }
      }
    }

    for (const account of frame.accounts) {
      if (!isRecord(account) || !isValidSolanaPublicKey(account.pubkey) ||
          !Number.isSafeInteger(account.transactionAccountIndex) ||
          account.transactionAccountIndex < 0 ||
          account.transactionAccountIndex > MAX_TRANSACTION_ACCOUNT_INDEX ||
          typeof account.isSigner !== "boolean" ||
          typeof account.isWritable !== "boolean") {
        return invalid("Instruction account key, transaction index, or privilege is malformed");
      }
      if (account.transactionAccountIndex >= expected.transactionAccountKeys.length ||
          expected.transactionAccountKeys[account.transactionAccountIndex] !== account.pubkey) {
        return invalid("Runtime account index or public key does not match the SDK-decoded transaction account list");
      }

    if (frame.stackHeight > 1) {
      const parent = capture.frames[frame.callerTraceIndex];
      const parentMetas = parent.accounts.filter(meta =>
        meta.transactionAccountIndex === account.transactionAccountIndex);
      if (parentMetas.length === 0) {
        return invalid("CPI account index is not present in its caller instruction account list");
      }
      if (account.isWritable && !parentMetas.some(meta => meta.isWritable)) {
        return invalid("CPI writable privilege exceeds the caller instruction account privileges");
      }
    }
      const priorKey = transactionAccounts.get(account.transactionAccountIndex);
      if (priorKey !== undefined && priorKey !== account.pubkey) {
        return invalid("A transaction account index maps to conflicting public keys");
      }
      transactionAccounts.set(account.transactionAccountIndex, account.pubkey);
    }
  }

  if (!roots.has(expected.outerInstructionIndex)) {
    return invalid("Expected outer instruction is absent from the runtime trace");
  }
  const rootFrame = capture.frames.find(frame => frame.stackHeight === 1 &&
    frame.topLevelInstructionIndex === expected.outerInstructionIndex);
  if (!rootFrame || rootFrame.programId !== expected.outerInstructionProgramId ||
      rootFrame.instructionDataBase64 !== expected.outerInstructionDataBase64 ||
      rootFrame.accounts.length !== expected.outerInstructionAccountIndexes.length ||
      rootFrame.accounts.some((account, index) =>
        account.transactionAccountIndex !== expected.outerInstructionAccountIndexes[index])) {
    return invalid("Runtime root program, data, or ordered duplicate-preserving account indexes do not match the compiled outer instruction");
  }

  return Object.freeze({
    ok: true,
    status: "historical-replay-structure-valid-untrusted",
    evidenceClass: artifact.evidenceClass,
    frameCount: capture.frames.length,
    outerInstructionIndex: expected.outerInstructionIndex,
    runtimeAcceptedInvokeSignedObservationCount,
    producerAuthenticityVerified: false,
    historicalReplayVerified: false,
    signerPrivilegesVerified: false,
    writablePrivilegesVerified: false,
    routeCpiVerified: false,
    deployedProgramReconciliationVerified: false,
    execution: "not-authorized"
  });
}
