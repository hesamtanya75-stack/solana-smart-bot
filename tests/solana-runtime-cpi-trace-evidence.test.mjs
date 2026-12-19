import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { canonicalizeAgaveReplayPayload } from "../solana-agave-replay-attestation.js";
import {
  PINNED_AGAVE_RUNTIME_COMMIT,
  analyzeRuntimeCpiPrivilegeTransitions,
  validateAgaveRuntimeCpiTraceArtifact,
  verifyAgaveRuntimeCpiEvidenceAttestation
} from "../solana-runtime-cpi-trace-evidence.js";

const key = "11111111111111111111111111111111";
const signature = "1".repeat(88);
const expected = {
  genesisHash: key,
  signature,
  slot: 123,
  blockhash: key,
  transactionIndex: 2,
  outerInstructionIndex: 0,
  transactionAccountKeys: [key],
  outerInstructionProgramId: key,
  outerInstructionDataBase64: "",
  outerInstructionAccountIndexes: [0],
  outerInstructionAccountPrivileges: [
    { transactionAccountIndex: 0, pubkey: key, isSigner: true, isWritable: true }
  ]
};

function artifact() {
  return {
    schemaVersion: 1,
    evidenceClass: "agave-runtime-trace-untrusted",
    cluster: { genesisHash: key },
    transaction: {
      signature,
      slot: 123,
      blockhash: key,
      transactionIndex: 2
    },
    runtime: { name: "agave", commit: PINNED_AGAVE_RUNTIME_COMMIT },
    capture: {
      complete: true,
      frames: [
        {
          traceIndex: 0,
          callerTraceIndex: null,
          topLevelInstructionIndex: 0,
          stackHeight: 1,
          programId: key,
          instructionDataBase64: "",
          accounts: [{ pubkey: key, transactionAccountIndex: 0, isSigner: true, isWritable: true }]
        },
        {
          traceIndex: 1,
          callerTraceIndex: 0,
          topLevelInstructionIndex: 0,
          stackHeight: 2,
          programId: key,
          instructionDataBase64: "AQID",
          accounts: [{ pubkey: key, transactionAccountIndex: 0, isSigner: false, isWritable: true }]
        }
      ]
    }
  };
}

test("accepts a bounded trace structure bound to the expected transaction", () => {
  const result = validateAgaveRuntimeCpiTraceArtifact({ artifact: artifact(), expected });
  assert.equal(result.ok, true);
  assert.equal(result.status, "runtime-trace-structure-valid-untrusted");
  assert.equal(result.frameCount, 2);
  assert.equal(result.outerInstructionPrivilegesBound, true);
  assert.equal(result.cpiWritablePrivilegesBound, true);
  assert.equal(result.signerPrivilegesVerified, false);
  assert.equal(result.writablePrivilegesVerified, false);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("rejects a different signature, slot, blockhash, or transaction index", () => {
  for (const change of [
    { signature: "2".repeat(88) },
    { slot: 124 },
    { blockhash: "So11111111111111111111111111111111111111112" },
    { transactionIndex: 3 }
  ]) {
    const result = validateAgaveRuntimeCpiTraceArtifact({
      artifact: artifact(),
      expected: { ...expected, ...change }
    });
    assert.equal(result.ok, false);
    assert.equal(result.execution, "not-authorized");
  }
});

test("rejects a different genesis hash or unpinned runtime build", () => {
  const wrongCluster = artifact();
  wrongCluster.cluster.genesisHash = "So11111111111111111111111111111111111111112";
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: wrongCluster, expected }).ok, false);

  const wrongRuntime = artifact();
  wrongRuntime.runtime.commit = "0".repeat(40);
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: wrongRuntime, expected }).ok, false);
});

test("rejects incomplete, oversized, or reordered trace frames", () => {
  const incomplete = artifact();
  incomplete.capture.complete = false;
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: incomplete, expected }).ok, false);

  const oversized = artifact();
  oversized.capture.frames = Array(321).fill(oversized.capture.frames[0]);
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: oversized, expected }).ok, false);

  const reordered = artifact();
  reordered.capture.frames[1].traceIndex = 3;
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: reordered, expected }).ok, false);
});

test("rejects missing or inconsistent caller relationships", () => {
  const missingParent = artifact();
  missingParent.capture.frames[1].callerTraceIndex = 4;
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: missingParent, expected }).ok, false);

  const wrongHeight = artifact();
  wrongHeight.capture.frames[1].stackHeight = 3;
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: wrongHeight, expected }).ok, false);

  const wrongOuter = artifact();
  wrongOuter.capture.frames[1].topLevelInstructionIndex = 1;
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: wrongOuter, expected }).ok, false);
});

test("rejects malformed privilege fields, keys, and instruction data", () => {
  const malformedPrivilege = artifact();
  malformedPrivilege.capture.frames[1].accounts[0].isWritable = "true";
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: malformedPrivilege, expected }).ok, false);

  const malformedKey = artifact();
  malformedKey.capture.frames[1].accounts[0].pubkey = "not-a-key";
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: malformedKey, expected }).ok, false);

  const malformedData = artifact();
  malformedData.capture.frames[1].instructionDataBase64 = "not base64!";
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: malformedData, expected }).ok, false);
});

test("rejects a trace that omits the expected outer instruction", () => {
  const value = artifact();
  value.capture.frames[0].topLevelInstructionIndex = 1;
  value.capture.frames[1].topLevelInstructionIndex = 1;
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({
    artifact: value,
    expected: { ...expected, outerInstructionIndex: 0 }
  }).ok, false);
});

test("enforces CPI account propagation and writable bounds without rejecting invoke_signed PDA signers", () => {
  const secondKey = "So11111111111111111111111111111111111111112";
  const missingParentAccount = artifact();
  missingParentAccount.capture.frames[1].accounts[0] = {
    pubkey: secondKey,
    transactionAccountIndex: 1,
    isSigner: false,
    isWritable: false
  };
  const withSecondKey = { ...expected, transactionAccountKeys: [key, secondKey] };
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: missingParentAccount, expected: withSecondKey }).ok, false);

  const writableEscalation = artifact();
  writableEscalation.capture.frames[0].accounts[0].isWritable = false;
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: writableEscalation, expected }).ok, false);

  const pdaSigner = artifact();
  pdaSigner.capture.frames[0].accounts[0].isSigner = false;
  pdaSigner.capture.frames[1].accounts[0].isSigner = true;
  const pdaExpected = {
    ...expected,
    outerInstructionAccountPrivileges: [
      { transactionAccountIndex: 0, pubkey: key, isSigner: false, isWritable: true }
    ]
  };
  const pdaResult = validateAgaveRuntimeCpiTraceArtifact({ artifact: pdaSigner, expected: pdaExpected });
  assert.equal(pdaResult.ok, true);
  assert.equal(pdaResult.signerPrivilegesVerified, false);
  assert.equal(pdaResult.execution, "not-authorized");
});

test("binds the runtime root to the exact compiled outer instruction, preserving duplicate account positions", () => {
  const valid = artifact();
  valid.capture.frames[0].accounts.push({
    pubkey: key,
    transactionAccountIndex: 0,
    isSigner: true,
    isWritable: true
  });
  const duplicateExpected = {
    ...expected,
    outerInstructionAccountIndexes: [0, 0],
    outerInstructionAccountPrivileges: [
      { transactionAccountIndex: 0, pubkey: key, isSigner: true, isWritable: true },
      { transactionAccountIndex: 0, pubkey: key, isSigner: true, isWritable: true }
    ]
  };
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: valid, expected: duplicateExpected }).ok, true);

  const wrongOrder = artifact();
  wrongOrder.capture.frames[0].accounts[0].transactionAccountIndex = 1;
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: wrongOrder, expected }).ok, false);

  const wrongProgram = artifact();
  wrongProgram.capture.frames[0].programId = "So11111111111111111111111111111111111111112";
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: wrongProgram, expected }).ok, false);

  const wrongData = artifact();
  wrongData.capture.frames[0].instructionDataBase64 = "AQ==";
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: wrongData, expected }).ok, false);

  const secondKey = "So11111111111111111111111111111111111111112";
  const ordered = artifact();
  ordered.capture.frames[0].accounts.push({
    pubkey: secondKey,
    transactionAccountIndex: 1,
    isSigner: false,
    isWritable: true
  });
  const orderedExpected = {
    ...expected,
    transactionAccountKeys: [key, secondKey],
    outerInstructionAccountIndexes: [0, 1],
    outerInstructionAccountPrivileges: [
      { transactionAccountIndex: 0, pubkey: key, isSigner: true, isWritable: true },
      { transactionAccountIndex: 1, pubkey: secondKey, isSigner: false, isWritable: true }
    ]
  };
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: ordered, expected: orderedExpected }).ok, true);
  ordered.capture.frames[0].accounts.reverse();
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: ordered, expected: orderedExpected }).ok, false);

  const duplicatedTransactionKeys = {
    ...expected,
    transactionAccountKeys: [key, key]
  };
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: artifact(), expected: duplicatedTransactionKeys }).ok, false);
});

test("rejects runtime trace keys detached from or missing the canonical SDK account list", () => {
  const detached = artifact();
  const otherKey = "So11111111111111111111111111111111111111112";
  detached.capture.frames[0].accounts[0].pubkey = otherKey;
  detached.capture.frames[1].accounts[0].pubkey = otherKey;
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: detached, expected }).ok, false);

  const { transactionAccountKeys, ...missingBinding } = expected;
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: artifact(), expected: missingBinding }).ok, false);
});

test("fails closed for missing artifact or expected transaction binding", () => {
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: null, expected }).ok, false);
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: artifact() }).ok, false);
});

test("rejects missing or out-of-order top-level instruction roots", () => {
  const gap = artifact();
  gap.capture.frames[0].topLevelInstructionIndex = 1;
  gap.capture.frames[1].topLevelInstructionIndex = 1;
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({
    artifact: gap,
    expected: { ...expected, outerInstructionIndex: 1 }
  }).ok, false);

  const invalidExpectedIndex = validateAgaveRuntimeCpiTraceArtifact({
    artifact: artifact(),
    expected: { ...expected, outerInstructionIndex: 64 }
  });
  assert.equal(invalidExpectedIndex.ok, false);
});


test("requires bounded u16 transaction account indexes and stable index-to-key identity", () => {
  for (const invalidIndex of [-1, 65536, 1.5, Number.NaN]) {
    const value = artifact();
    value.capture.frames[1].accounts[0].transactionAccountIndex = invalidIndex;
    assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: value, expected }).ok, false);
  }

  const missingIndex = artifact();
  delete missingIndex.capture.frames[1].accounts[0].transactionAccountIndex;
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: missingIndex, expected }).ok, false);

  const conflictingKey = artifact();
  conflictingKey.capture.frames[1].accounts[0].pubkey = "So11111111111111111111111111111111111111112";
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: conflictingKey, expected }).ok, false);

  const boundary = artifact();
  boundary.capture.frames[1].accounts[0].transactionAccountIndex = 65535;
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: boundary, expected }).ok, false);
});


test("binds top-level signer and writable flags to the compiled transaction instruction", () => {
  for (const change of [
    { isSigner: false, isWritable: true },
    { isSigner: true, isWritable: false }
  ]) {
    const changed = artifact();
    Object.assign(changed.capture.frames[0].accounts[0], change);
    const result = validateAgaveRuntimeCpiTraceArtifact({ artifact: changed, expected });
    assert.equal(result.ok, false);
    assert.equal(result.execution, "not-authorized");
  }

  const missing = { ...expected };
  delete missing.outerInstructionAccountPrivileges;
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: artifact(), expected: missing }).ok, false);

  const accessor = {
    transactionAccountIndex: 0,
    pubkey: key,
    isSigner: true,
    get isWritable() { throw new Error("must not invoke accessor"); }
  };
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({
    artifact: artifact(),
    expected: { ...expected, outerInstructionAccountPrivileges: [accessor] }
  }).ok, false);
});


test("classifies inherited CPI signer observations without promoting them to verification", () => {
  const value = artifact();
  value.capture.frames[1].accounts[0].isSigner = true;
  const result = analyzeRuntimeCpiPrivilegeTransitions({ artifact: value, expected });
  assert.equal(result.ok, true);
  assert.equal(result.accountPositionCount, 1);
  assert.equal(result.transitions[0].signerTransition, "inherited-signer-observation");
  assert.equal(result.transitions[0].writableTransition, "writable-within-caller-observation");
  assert.equal(result.signerPrivilegesVerified, false);
  assert.equal(result.writablePrivilegesVerified, false);
  assert.equal(result.invokeSignedDerivationsVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("classifies invoke_signed PDA signer candidates separately from inherited signers", () => {
  const value = artifact();
  value.capture.frames[0].accounts[0].isSigner = false;
  value.capture.frames[1].accounts[0].isSigner = true;
  const pdaExpected = {
    ...expected,
    outerInstructionAccountPrivileges: [
      { transactionAccountIndex: 0, pubkey: key, isSigner: false, isWritable: true }
    ]
  };
  const result = analyzeRuntimeCpiPrivilegeTransitions({ artifact: value, expected: pdaExpected });
  assert.equal(result.ok, true);
  assert.equal(result.invokeSignedCandidateCount, 1);
  assert.equal(result.transitions[0].signerTransition, "invoke-signed-or-unverified-signer-escalation");
  assert.equal(result.invokeSignedDerivationsVerified, false);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("preserves duplicate CPI account positions during privilege transition analysis", () => {
  const value = artifact();
  value.capture.frames[1].accounts.push({
    pubkey: key,
    transactionAccountIndex: 0,
    isSigner: false,
    isWritable: false
  });
  const result = analyzeRuntimeCpiPrivilegeTransitions({ artifact: value, expected });
  assert.equal(result.ok, true);
  assert.equal(result.accountPositionCount, 2);
  assert.deepEqual(result.transitions.map(item => item.accountPosition), [0, 1]);
  assert.equal(result.transitions.every(item => item.duplicateTransactionAccountPositionsPreserved), true);
});

test("fails closed on invalid writable escalation and malformed runtime evidence", () => {
  const value = artifact();
  value.capture.frames[0].accounts[0].isWritable = false;
  const result = analyzeRuntimeCpiPrivilegeTransitions({ artifact: value, expected });
  assert.equal(result.ok, false);
  assert.equal(result.writablePrivilegesVerified, false);
  assert.equal(result.execution, "not-authorized");
});


test("binds runtime-accepted invoke-signed PDA authorization to the exact CPI frame and account", () => {
  const value = artifact();
  value.capture.frames[0].accounts[0].isSigner = false;
  value.capture.frames[1].accounts[0].isSigner = true;
  value.capture.frames[1].signerAuthorizations = [{
    callerProgramId: key,
    calleeProgramId: key,
    transactionAccountIndex: 0,
    pubkey: key
  }];
  const pdaExpected = {
    ...expected,
    outerInstructionAccountPrivileges: [
      { transactionAccountIndex: 0, pubkey: key, isSigner: false, isWritable: true }
    ]
  };
  const validation = validateAgaveRuntimeCpiTraceArtifact({ artifact: value, expected: pdaExpected });
  assert.equal(validation.ok, true);
  const result = analyzeRuntimeCpiPrivilegeTransitions({ artifact: value, expected: pdaExpected });
  assert.equal(result.ok, true);
  assert.equal(result.runtimeAcceptedInvokeSignedObservationCount, 1);
  assert.equal(result.transitions[0].signerTransition, "runtime-accepted-invoke-signed-pda-observation");
  assert.equal(result.invokeSignedDerivationsVerified, false);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("accepts one runtime signer authorization for duplicate PDA account positions", () => {
  const value = artifact();
  value.capture.frames[0].accounts[0].isSigner = false;
  value.capture.frames[1].accounts[0].isSigner = true;
  value.capture.frames[1].accounts.push({ ...value.capture.frames[1].accounts[0] });
  value.capture.frames[1].signerAuthorizations = [{
    callerProgramId: key,
    calleeProgramId: key,
    transactionAccountIndex: 0,
    pubkey: key
  }];
  const pdaExpected = {
    ...expected,
    outerInstructionAccountPrivileges: [
      { transactionAccountIndex: 0, pubkey: key, isSigner: false, isWritable: true }
    ]
  };

  const validation = validateAgaveRuntimeCpiTraceArtifact({ artifact: value, expected: pdaExpected });
  assert.equal(validation.ok, true);
  const result = analyzeRuntimeCpiPrivilegeTransitions({ artifact: value, expected: pdaExpected });
  assert.equal(result.ok, true);
  assert.equal(result.accountPositionCount, 2);
  assert.equal(result.runtimeAcceptedInvokeSignedObservationCount, 2);
  assert.deepEqual(
    result.transitions.map(item => item.signerTransition),
    ["runtime-accepted-invoke-signed-pda-observation", "runtime-accepted-invoke-signed-pda-observation"]
  );
  assert.equal(result.invokeSignedDerivationsVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("rejects mismatched, duplicate, or missing runtime signer authorization records", () => {
  const pdaExpected = {
    ...expected,
    outerInstructionAccountPrivileges: [
      { transactionAccountIndex: 0, pubkey: key, isSigner: false, isWritable: true }
    ]
  };
  const valid = artifact();
  valid.capture.frames[0].accounts[0].isSigner = false;
  valid.capture.frames[1].accounts[0].isSigner = true;
  valid.capture.frames[1].signerAuthorizations = [{
    callerProgramId: key,
    calleeProgramId: key,
    transactionAccountIndex: 0,
    pubkey: key
  }];

  for (const mutate of [
    value => { value.capture.frames[1].signerAuthorizations[0].callerProgramId = "So11111111111111111111111111111111111111112"; },
    value => { value.capture.frames[1].signerAuthorizations.push({ ...value.capture.frames[1].signerAuthorizations[0] }); },
    value => { value.capture.frames[1].signerAuthorizations = []; }
  ]) {
    const value = structuredClone(valid);
    mutate(value);
    assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: value, expected: pdaExpected }).ok, false);
  }
});


const phase90Context = Object.freeze({
  nonce: "a".repeat(64),
  audience: "solana-smart-bot-offline-replay"
});
const phase90Keys = generateKeyPairSync("ed25519");

function makeRuntimeCpiAttestation({
  value = artifact(),
  binding = expected,
  context = phase90Context,
  privateKey = phase90Keys.privateKey,
  keyId = "phase-90-offline-fixture"
} = {}) {
  const payload = {
    schemaVersion: 1,
    evidenceClass: "agave-runtime-cpi-evidence-envelope-untrusted",
    verifierContext: {
      nonce: context.nonce,
      audience: context.audience
    },
    expectedBinding: binding,
    artifact: value
  };
  const bytes = Buffer.from(canonicalizeAgaveReplayPayload(payload), "utf8");
  return {
    schemaVersion: 1,
    algorithm: "Ed25519",
    keyId,
    payloadSha256: createHash("sha256").update(bytes).digest("hex"),
    signatureBase64: sign(null, bytes, privateKey).toString("base64")
  };
}

test("valid runtime CPI signature binds trace, transaction expectation, nonce, and audience but remains untrusted", () => {
  const value = artifact();
  const attestation = makeRuntimeCpiAttestation({ value });
  const result = verifyAgaveRuntimeCpiEvidenceAttestation({
    artifact: value,
    expected,
    verifierContext: phase90Context,
    expectedVerifierContext: phase90Context,
    attestation,
    trustedKeys: { "phase-90-offline-fixture": phase90Keys.publicKey.export({ type: "spki", format: "pem" }) }
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, "runtime-cpi-evidence-signature-valid-untrusted");
  assert.equal(result.signatureVerified, true);
  assert.equal(result.nonceMatchesExpectedContext, true);
  assert.equal(result.audienceMatchesExpectedContext, true);
  assert.equal(result.verifierContextOwnershipVerified, false);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.signerPrivilegesVerified, false);
  assert.equal(result.writablePrivilegesVerified, false);
  assert.equal(result.invokeSignedDerivationsVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("runtime CPI signature rejects altered signer authorization or trace bytes", () => {
  const signedValue = artifact();
  signedValue.capture.frames[1].signerAuthorizations = [];
  const attestation = makeRuntimeCpiAttestation({ value: signedValue });
  const tampered = structuredClone(signedValue);
  tampered.capture.frames[1].instructionDataBase64 = "BAUG";
  const result = verifyAgaveRuntimeCpiEvidenceAttestation({
    artifact: tampered,
    expected,
    verifierContext: phase90Context,
    expectedVerifierContext: phase90Context,
    attestation,
    trustedKeys: { "phase-90-offline-fixture": phase90Keys.publicKey.export({ type: "spki", format: "pem" }) }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /digest mismatch/);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("runtime CPI attestation rejects verifier nonce and audience replay", () => {
  const value = artifact();
  const attestation = makeRuntimeCpiAttestation({ value });
  for (const expectedVerifierContext of [
    { nonce: "b".repeat(64), audience: phase90Context.audience },
    { nonce: phase90Context.nonce, audience: "different-offline-runner" }
  ]) {
    const result = verifyAgaveRuntimeCpiEvidenceAttestation({
      artifact: value,
      expected,
      verifierContext: phase90Context,
      expectedVerifierContext,
      attestation,
      trustedKeys: { "phase-90-offline-fixture": phase90Keys.publicKey }
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /Expected nonce or audience/);
    assert.equal(result.signatureVerified, false);
    assert.equal(result.execution, "not-authorized");
  }
});

test("runtime CPI attestation rejects unknown trust keys and malformed verifier contexts", () => {
  const value = artifact();
  const attestation = makeRuntimeCpiAttestation({ value });
  const unknownKey = verifyAgaveRuntimeCpiEvidenceAttestation({
    artifact: value,
    expected,
    verifierContext: phase90Context,
    expectedVerifierContext: phase90Context,
    attestation,
    trustedKeys: {}
  });
  assert.equal(unknownKey.ok, false);
  assert.match(unknownKey.reason, /not in the supplied trust registry/);

  const malformedContext = verifyAgaveRuntimeCpiEvidenceAttestation({
    artifact: value,
    expected,
    verifierContext: { nonce: "short", audience: phase90Context.audience },
    expectedVerifierContext: phase90Context,
    attestation,
    trustedKeys: { "phase-90-offline-fixture": phase90Keys.publicKey }
  });
  assert.equal(malformedContext.ok, false);
  assert.match(malformedContext.reason, /nonce or audience/);
  assert.equal(malformedContext.execution, "not-authorized");
});


test("accepts explicit empty runtime signer authorization arrays on root and ordinary CPI frames", () => {
  const value = artifact();
  value.capture.frames[0].signerAuthorizations = [];
  value.capture.frames[1].signerAuthorizations = [];
  const result = validateAgaveRuntimeCpiTraceArtifact({ artifact: value, expected });
  assert.equal(result.ok, true);
  assert.equal(result.execution, "not-authorized");
});

test("rejects runtime signer authorization records attached to a top-level frame", () => {
  const value = artifact();
  value.capture.frames[0].signerAuthorizations = [{
    callerProgramId: key,
    calleeProgramId: key,
    transactionAccountIndex: 0,
    pubkey: key
  }];
  assert.equal(validateAgaveRuntimeCpiTraceArtifact({ artifact: value, expected }).ok, false);
});
