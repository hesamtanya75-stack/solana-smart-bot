import test from "node:test";
import assert from "node:assert/strict";
import {
  PINNED_AGAVE_HISTORICAL_REPLAY_COMMIT,
  validateAgaveHistoricalReplayArtifact
} from "../solana-agave-historical-replay-evidence.js";

const key = "11111111111111111111111111111111";
const signature = "1".repeat(88);
const digest = "a".repeat(64);
const expected = {
  genesisHash: key,
  slot: 123,
  blockId: key,
  signature,
  recentBlockhash: key,
  transactionIndex: 2,
  outerInstructionIndex: 0,
  transactionAccountKeys: [key],
  outerInstructionProgramId: key,
  outerInstructionDataBase64: "",
  outerInstructionAccountIndexes: [0, 0]
};

function artifact() {
  return {
    schemaVersion: 2,
    evidenceClass: "agave-historical-replay-trace-untrusted",
    cluster: { genesisHash: key },
    slot: { number: 123, blockId: key },
    transaction: {
      signature,
      slot: 123,
      recentBlockhash: key,
      transactionIndex: 2
    },
    runtime: {
      name: "agave",
      commit: PINNED_AGAVE_HISTORICAL_REPLAY_COMMIT,
      binarySha256: digest,
      featureSetDigest: digest
    },
    replay: {
      complete: true,
      manifestDigest: digest,
      snapshot: {
        rootSlot: 100,
        bankHash: digest,
        provenanceDigest: digest
      },
      ancestorStartSlot: 101,
      ancestorEndSlot: 123,
      targetBankHash: digest
    },
    programVersions: [{
      programId: key,
      deploymentSlot: 90,
      executableSha256: digest,
      programDataSha256: null
    }],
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
          accounts: [
            { pubkey: key, transactionAccountIndex: 0, isSigner: true, isWritable: false },
            { pubkey: key, transactionAccountIndex: 0, isSigner: false, isWritable: true }
          ]
        },
        {
          traceIndex: 1,
          callerTraceIndex: 0,
          topLevelInstructionIndex: 0,
          stackHeight: 2,
          programId: key,
          instructionDataBase64: "AQID",
          accounts: [
            { pubkey: key, transactionAccountIndex: 0, isSigner: false, isWritable: true }
          ]
        }
      ]
    }
  };
}

test("accepts a bounded v2 trace with explicit replay and account-index metadata as untrusted", () => {
  const result = validateAgaveHistoricalReplayArtifact({ artifact: artifact(), expected });
  assert.equal(result.ok, true);
  assert.equal(result.status, "historical-replay-structure-valid-untrusted");
  assert.equal(result.frameCount, 2);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.signerPrivilegesVerified, false);
  assert.equal(result.writablePrivilegesVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("rejects v1 and any evidence class that is not the explicit v2 untrusted class", () => {
  const oldSchema = artifact();
  oldSchema.schemaVersion = 1;
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: oldSchema, expected }).ok, false);

  const promoted = artifact();
  promoted.evidenceClass = "agave-historical-replay-verified";
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: promoted, expected }).ok, false);
});

test("binds genesis, slot, block ID, signature, recent blockhash, and ordinal independently", () => {
  for (const change of [
    { genesisHash: "So11111111111111111111111111111111111111112" },
    { slot: 124 },
    { blockId: "So11111111111111111111111111111111111111112" },
    { signature: "2".repeat(88) },
    { recentBlockhash: "So11111111111111111111111111111111111111112" },
    { transactionIndex: 3 }
  ]) {
    assert.equal(validateAgaveHistoricalReplayArtifact({
      artifact: artifact(),
      expected: { ...expected, ...change }
    }).ok, false);
  }
});

test("rejects an unpinned build or incomplete historical replay manifest", () => {
  const wrongCommit = artifact();
  wrongCommit.runtime.commit = "0".repeat(40);
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: wrongCommit, expected }).ok, false);

  for (const mutate of [
    value => { value.replay.complete = false; },
    value => { value.replay.snapshot.rootSlot = 123; },
    value => { value.replay.ancestorStartSlot = 103; },
    value => { value.replay.ancestorEndSlot = 122; },
    value => { value.replay.snapshot.provenanceDigest = "bad"; },
    value => { value.runtime.featureSetDigest = "bad"; }
  ]) {
    const value = artifact();
    mutate(value);
    assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: value, expected }).ok, false);
  }
});

test("requires a historical program hash for every program in the trace", () => {
  const missingProgram = artifact();
  missingProgram.programVersions = [];
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: missingProgram, expected }).ok, false);

  const missingTraceProgram = artifact();
  missingTraceProgram.capture.frames[1].programId = "So11111111111111111111111111111111111111112";
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: missingTraceProgram, expected }).ok, false);

  const duplicateProgram = artifact();
  duplicateProgram.programVersions.push({ ...duplicateProgram.programVersions[0] });
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: duplicateProgram, expected }).ok, false);
});

test("preserves duplicate account metas but rejects conflicting transaction-index mappings", () => {
  const duplicateMeta = artifact();
  duplicateMeta.capture.frames[0].accounts.push({
    pubkey: key,
    transactionAccountIndex: 0,
    isSigner: false,
    isWritable: false
  });
  assert.equal(validateAgaveHistoricalReplayArtifact({
    artifact: duplicateMeta,
    expected: { ...expected, outerInstructionAccountIndexes: [0, 0, 0] }
  }).ok, true);

  const conflict = artifact();
  conflict.capture.frames[1].accounts[0].pubkey = "So11111111111111111111111111111111111111112";
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: conflict, expected }).ok, false);
});

test("rejects missing, reordered, malformed, or oversized runtime frames", () => {
  const missing = artifact();
  missing.capture.frames[1].traceIndex = 4;
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: missing, expected }).ok, false);

  const brokenParent = artifact();
  brokenParent.capture.frames[1].callerTraceIndex = 3;
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: brokenParent, expected }).ok, false);

  const malformedPrivilege = artifact();
  malformedPrivilege.capture.frames[1].accounts[0].isSigner = "false";
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: malformedPrivilege, expected }).ok, false);

  const oversized = artifact();
  oversized.capture.frames = Array(321).fill(oversized.capture.frames[0]);
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: oversized, expected }).ok, false);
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
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: missingParentAccount, expected: withSecondKey }).ok, false);

  const writableEscalation = artifact();
  writableEscalation.capture.frames[0].accounts.forEach(account => { account.isWritable = false; });
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: writableEscalation, expected }).ok, false);

  const pdaSigner = artifact();
  pdaSigner.capture.frames[0].accounts.forEach(account => { account.isSigner = false; });
  pdaSigner.capture.frames[1].accounts[0].isSigner = true;
  const pdaResult = validateAgaveHistoricalReplayArtifact({ artifact: pdaSigner, expected });
  assert.equal(pdaResult.ok, true);
  assert.equal(pdaResult.signerPrivilegesVerified, false);
  assert.equal(pdaResult.execution, "not-authorized");
});

test("binds the runtime root to the exact compiled outer instruction, preserving duplicate account positions", () => {
  const valid = artifact();
  valid.capture.frames[0].accounts.push({
    pubkey: key,
    transactionAccountIndex: 0,
    isSigner: false,
    isWritable: false
  });
  const duplicateExpected = {
    ...expected,
    outerInstructionAccountIndexes: [0, 0, 0]
  };
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: valid, expected: duplicateExpected }).ok, true);

  const wrongOrder = artifact();
  wrongOrder.capture.frames[0].accounts[0].transactionAccountIndex = 1;
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: wrongOrder, expected }).ok, false);

  const wrongProgram = artifact();
  wrongProgram.capture.frames[0].programId = "So11111111111111111111111111111111111111112";
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: wrongProgram, expected }).ok, false);

  const wrongData = artifact();
  wrongData.capture.frames[0].instructionDataBase64 = "AQ==";
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: wrongData, expected }).ok, false);

  const secondKey = "So11111111111111111111111111111111111111112";
  const ordered = artifact();
  ordered.capture.frames[0].accounts = [
    { pubkey: key, transactionAccountIndex: 0, isSigner: true, isWritable: true },
    { pubkey: secondKey, transactionAccountIndex: 1, isSigner: false, isWritable: true }
  ];
  const orderedExpected = {
    ...expected,
    transactionAccountKeys: [key, secondKey],
    outerInstructionAccountIndexes: [0, 1]
  };
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: ordered, expected: orderedExpected }).ok, true);
  ordered.capture.frames[0].accounts.reverse();
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: ordered, expected: orderedExpected }).ok, false);

  const duplicatedTransactionKeys = {
    ...expected,
    transactionAccountKeys: [key, key]
  };
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: artifact(), expected: duplicatedTransactionKeys }).ok, false);
});

test("rejects replay trace keys detached from or missing the canonical SDK account list", () => {
  const detached = artifact();
  const otherKey = "So11111111111111111111111111111111111111112";
  for (const frame of detached.capture.frames) {
    for (const account of frame.accounts) account.pubkey = otherKey;
  }
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: detached, expected }).ok, false);

  const { transactionAccountKeys, ...missingBinding } = expected;
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: artifact(), expected: missingBinding }).ok, false);
});

test("fails closed for absent input and absent expected outer instruction", () => {
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: null, expected }).ok, false);
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: artifact() }).ok, false);
  assert.equal(validateAgaveHistoricalReplayArtifact({
    artifact: artifact(),
    expected: { ...expected, outerInstructionIndex: 1 }
  }).ok, false);
});


test("rejects transaction account indexes outside the Agave u16 range", () => {
  for (const invalidIndex of [-1, 65536, 1.5, Number.NaN]) {
    const value = artifact();
    value.capture.frames[1].accounts[0].transactionAccountIndex = invalidIndex;
    assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: value, expected }).ok, false);
  }

  const boundary = artifact();
  boundary.capture.frames[1].accounts[0].transactionAccountIndex = 65535;
  assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: boundary, expected }).ok, false);
});


test("validates runtime-accepted invoke-signed PDA evidence in schema-v2 replay frames without promoting trust", () => {
  const value = artifact();
  value.capture.frames[0].accounts.forEach(account => { account.isSigner = false; });
  value.capture.frames[0].signerAuthorizations = [];
  value.capture.frames[1].accounts[0].isSigner = true;
  value.capture.frames[1].signerAuthorizations = [{
    callerProgramId: key,
    calleeProgramId: key,
    transactionAccountIndex: 0,
    pubkey: key
  }];
  const result = validateAgaveHistoricalReplayArtifact({ artifact: value, expected });
  assert.equal(result.ok, true);
  assert.equal(result.runtimeAcceptedInvokeSignedObservationCount, 1);
  assert.equal(result.signerPrivilegesVerified, false);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("allows empty root and inherited-signer authorization lists but never misclassifies inherited signers", () => {
  const value = artifact();
  value.capture.frames[0].signerAuthorizations = [];
  value.capture.frames[1].signerAuthorizations = [];
  value.capture.frames[1].accounts[0].isSigner = true;
  const result = validateAgaveHistoricalReplayArtifact({ artifact: value, expected });
  assert.equal(result.ok, true);
  assert.equal(result.runtimeAcceptedInvokeSignedObservationCount, 0);
  assert.equal(result.signerPrivilegesVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("rejects mismatched, duplicated, malformed, or missing schema-v2 runtime signer authorization records", () => {
  const base = artifact();
  base.capture.frames[0].accounts.forEach(account => { account.isSigner = false; });
  base.capture.frames[0].signerAuthorizations = [];
  base.capture.frames[1].accounts[0].isSigner = true;
  base.capture.frames[1].signerAuthorizations = [{
    callerProgramId: key,
    calleeProgramId: key,
    transactionAccountIndex: 0,
    pubkey: key
  }];

  const mutations = [
    value => { value.capture.frames[1].signerAuthorizations[0].callerProgramId = "So11111111111111111111111111111111111111112"; },
    value => { value.capture.frames[1].signerAuthorizations[0].calleeProgramId = "So11111111111111111111111111111111111111112"; },
    value => { value.capture.frames[1].signerAuthorizations.push({ ...value.capture.frames[1].signerAuthorizations[0] }); },
    value => { value.capture.frames[1].signerAuthorizations = []; },
    value => { value.capture.frames[0].signerAuthorizations.push({ ...value.capture.frames[1].signerAuthorizations[0] }); }
  ];
  for (const mutate of mutations) {
    const value = structuredClone(base);
    mutate(value);
    assert.equal(validateAgaveHistoricalReplayArtifact({ artifact: value, expected }).ok, false);
  }
});
