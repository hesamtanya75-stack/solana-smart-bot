import { verifyAgaveReplayAttestation } from "./solana-agave-replay-attestation.js";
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



function readExactSignerAuthorization(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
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

    if (frame.signerAuthorizations !== undefined) {
      if (!Array.isArray(frame.signerAuthorizations) ||
          frame.signerAuthorizations.length > frame.accounts.length ||
          (frame.stackHeight === 1 && frame.signerAuthorizations.length !== 0)) {
        return fail("Runtime signer authorization collection is malformed or attached to a top-level frame");
      }
      if (frame.stackHeight > 1) {
      const parent = frames[frame.callerTraceIndex];
      const seenAuthorizationIndexes = new Set();
      for (const rawAuthorization of frame.signerAuthorizations) {
        const authorization = readExactSignerAuthorization(rawAuthorization);
        if (!authorization ||
            authorization.callerProgramId !== parent.programId ||
            authorization.calleeProgramId !== frame.programId ||
            seenAuthorizationIndexes.has(authorization.transactionAccountIndex)) {
          return fail("Runtime signer authorization does not bind to its exact caller, callee, or unique account");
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
          return fail("Runtime signer authorization is not a child-only signer for a canonical transaction account");
        }
        seenAuthorizationIndexes.add(authorization.transactionAccountIndex);
      }
      for (const account of frame.accounts) {
        const callerHasSigner = parent.accounts.some(candidate =>
          candidate.transactionAccountIndex === account.transactionAccountIndex &&
          candidate.pubkey === account.pubkey && candidate.isSigner
        );
        if (account.isSigner && !callerHasSigner &&
            !seenAuthorizationIndexes.has(account.transactionAccountIndex)) {
          return fail("Runtime signer authorization evidence is incomplete for a child-only signer");
        }
      }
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


/**
 * Describe observed signer/writable transitions for every CPI account position.
 * A child signer absent from its caller's effective signer set is only an
 * invoke_signed candidate: this trace schema does not capture the seed groups,
 * bump, invoking program derivation, or an authenticated runtime attestation.
 * This function therefore never verifies PDA signing or promotes trace trust.
 */
export function analyzeRuntimeCpiPrivilegeTransitions({ artifact, expected } = {}) {
  const validation = validateAgaveRuntimeCpiTraceArtifact({ artifact, expected });
  if (!validation.ok) {
    return Object.freeze({
      ok: false,
      status: "runtime-cpi-privilege-transition-analysis-failed",
      reason: validation.reason,
      transitions: Object.freeze([]),
      signerPrivilegesVerified: false,
      writablePrivilegesVerified: false,
      invokeSignedDerivationsVerified: false,
      producerAuthenticityVerified: false,
      execution: "not-authorized"
    });
  }

  const transitions = [];
  for (const frame of artifact.capture.frames) {
    if (frame.stackHeight === 1) continue;
    const parent = artifact.capture.frames[frame.callerTraceIndex];
    for (let accountPosition = 0; accountPosition < frame.accounts.length; accountPosition += 1) {
      const account = frame.accounts[accountPosition];
      const parentMatches = parent.accounts.filter(candidate =>
        candidate.transactionAccountIndex === account.transactionAccountIndex &&
        candidate.pubkey === account.pubkey
      );
      if (parentMatches.length === 0) {
        return Object.freeze({
          ok: false,
          status: "runtime-cpi-privilege-transition-analysis-failed",
          reason: "CPI account position has no matching caller account",
          transitions: Object.freeze([]),
          signerPrivilegesVerified: false,
          writablePrivilegesVerified: false,
          invokeSignedDerivationsVerified: false,
          producerAuthenticityVerified: false,
          execution: "not-authorized"
        });
      }
      const callerSigner = parentMatches.some(candidate => candidate.isSigner);
      const callerWritable = parentMatches.some(candidate => candidate.isWritable);
      if (account.isWritable && !callerWritable) {
        return Object.freeze({
          ok: false,
          status: "runtime-cpi-privilege-transition-analysis-failed",
          reason: "CPI writable privilege exceeds caller privilege",
          transitions: Object.freeze([]),
          signerPrivilegesVerified: false,
          writablePrivilegesVerified: false,
          invokeSignedDerivationsVerified: false,
          producerAuthenticityVerified: false,
          execution: "not-authorized"
        });
      }

      transitions.push(Object.freeze({
        traceIndex: frame.traceIndex,
        callerTraceIndex: frame.callerTraceIndex,
        topLevelInstructionIndex: frame.topLevelInstructionIndex,
        accountPosition,
        transactionAccountIndex: account.transactionAccountIndex,
        pubkey: account.pubkey,
        callerEffectiveSignerObserved: callerSigner,
        childEffectiveSignerObserved: account.isSigner,
        signerTransition: account.isSigner
          ? callerSigner ? "inherited-signer-observation"
            : (frame.signerAuthorizations || []).some(authorization =>
                authorization.transactionAccountIndex === account.transactionAccountIndex &&
                authorization.pubkey === account.pubkey)
              ? "runtime-accepted-invoke-signed-pda-observation"
              : "invoke-signed-or-unverified-signer-escalation"
          : "not-signer-observation",
        callerEffectiveWritableObserved: callerWritable,
        childEffectiveWritableObserved: account.isWritable,
        writableTransition: account.isWritable
          ? "writable-within-caller-observation"
          : "readonly-or-restricted-observation",
        duplicateTransactionAccountPositionsPreserved: true,
        evidenceTrust: "untrusted-runtime-observation"
      }));
    }
  }

  const invokeSignedCandidates = transitions.filter(item =>
    item.signerTransition === "invoke-signed-or-unverified-signer-escalation"
  ).length;
  const runtimeAcceptedInvokeSigned = transitions.filter(item =>
    item.signerTransition === "runtime-accepted-invoke-signed-pda-observation"
  ).length;
  return Object.freeze({
    ok: true,
    status: "runtime-cpi-privilege-transitions-classified-untrusted",
    frameCount: artifact.capture.frames.length,
    accountPositionCount: transitions.length,
    invokeSignedCandidateCount: invokeSignedCandidates,
    runtimeAcceptedInvokeSignedObservationCount: runtimeAcceptedInvokeSigned,
    transitions: Object.freeze(transitions),
    signerPrivilegesVerified: false,
    writablePrivilegesVerified: false,
    invokeSignedDerivationsVerified: false,
    producerAuthenticityVerified: false,
    historicalReplayVerified: false,
    execution: "not-authorized"
  });
}


function exactVerifierContext(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const expectedKeys = ["nonce", "audience"];
  const keys = Reflect.ownKeys(value);
  if (keys.length !== expectedKeys.length ||
      keys.some(key => typeof key !== "string" || !expectedKeys.includes(key))) return null;
  const context = Object.create(null);
  for (const key of expectedKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable ||
        !Object.prototype.hasOwnProperty.call(descriptor, "value")) return null;
    context[key] = descriptor.value;
  }
  if (typeof context.nonce !== "string" || !/^[a-f0-9]{64}$/.test(context.nonce) ||
      typeof context.audience !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(context.audience)) return null;
  return context;
}

/**
 * Verify a detached signature over the complete runtime trace and SDK binding.
 * The verifier context must be supplied twice: once as the envelope claim and
 * once as the verifier's expected nonce/audience. A valid signature remains
 * untrusted until the key registry and producer are independently governed.
 */
export function verifyAgaveRuntimeCpiEvidenceAttestation({
  artifact,
  expected,
  verifierContext,
  expectedVerifierContext,
  attestation,
  trustedKeys
} = {}) {
  try {
    const structural = validateAgaveRuntimeCpiTraceArtifact({ artifact, expected });
    if (!structural.ok) {
      return Object.freeze({
        ok: false,
        status: "runtime-cpi-evidence-attestation-unverified",
        reason: structural.reason,
        signatureVerified: false,
        producerAuthenticityVerified: false,
        historicalReplayVerified: false,
        signerPrivilegesVerified: false,
        writablePrivilegesVerified: false,
        execution: "not-authorized"
      });
    }

    const claimedContext = exactVerifierContext(verifierContext);
    const expectedContext = exactVerifierContext(expectedVerifierContext);
    if (!claimedContext || !expectedContext ||
        claimedContext.nonce !== expectedContext.nonce ||
        claimedContext.audience !== expectedContext.audience) {
      return Object.freeze({
        ok: false,
        status: "runtime-cpi-evidence-attestation-unverified",
        reason: "Expected nonce or audience binding is missing or mismatched",
        signatureVerified: false,
        producerAuthenticityVerified: false,
        historicalReplayVerified: false,
        signerPrivilegesVerified: false,
        writablePrivilegesVerified: false,
        execution: "not-authorized"
      });
    }

    const payload = {
      schemaVersion: 1,
      evidenceClass: "agave-runtime-cpi-evidence-envelope-untrusted",
      verifierContext: {
        nonce: expectedContext.nonce,
        audience: expectedContext.audience
      },
      expectedBinding: expected,
      artifact
    };
    const verification = verifyAgaveReplayAttestation({
      payload,
      attestation,
      trustedKeys
    });
    if (!verification.ok) {
      return Object.freeze({
        ok: false,
        status: "runtime-cpi-evidence-attestation-unverified",
        reason: verification.reason,
        signatureVerified: false,
        producerAuthenticityVerified: false,
        historicalReplayVerified: false,
        signerPrivilegesVerified: false,
        writablePrivilegesVerified: false,
        execution: "not-authorized"
      });
    }

    return Object.freeze({
      ok: true,
      status: "runtime-cpi-evidence-signature-valid-untrusted",
      payloadSha256: verification.payloadSha256,
      keyId: verification.keyId,
      signatureVerified: true,
      nonceMatchesExpectedContext: true,
      audienceMatchesExpectedContext: true,
      verifierContextOwnershipVerified: false,
      producerAuthenticityVerified: false,
      historicalReplayVerified: false,
      signerPrivilegesVerified: false,
      writablePrivilegesVerified: false,
      invokeSignedDerivationsVerified: false,
      execution: "not-authorized"
    });
  } catch {
    return Object.freeze({
      ok: false,
      status: "runtime-cpi-evidence-attestation-unverified",
      reason: "Runtime evidence attestation inspection failed closed",
      signatureVerified: false,
      producerAuthenticityVerified: false,
      historicalReplayVerified: false,
      signerPrivilegesVerified: false,
      writablePrivilegesVerified: false,
      execution: "not-authorized"
    });
  }
}
