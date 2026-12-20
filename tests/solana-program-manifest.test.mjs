import test from "node:test";
import assert from "node:assert/strict";
import {
  getProgramManifestStatus,
  isApprovedProgramInstruction,
  isApprovedInstructionSet
} from "../solana-program-manifest.js";

const validIdentity = Object.freeze({
  cluster: "mainnet-beta",
  programId: "11111111111111111111111111111111",
  programDataAddress: "SysvarRent111111111111111111111111111111111",
  loaderProgramId: "BPFLoaderUpgradeab1e11111111111111111111111",
  deployedProgramDataSha256: "a".repeat(64),
  idlSha256: "b".repeat(64),
  instructionDiscriminatorHex: "01020304",
  accountSchemaSha256: "c".repeat(64),
  upgradeAuthority: null
});

test("V29 production program and instruction manifest remains explicitly empty", () => {
  const status = getProgramManifestStatus();
  assert.deepEqual(status, {
    schemaVersion: 1,
    status: "blocked-no-reviewed-programs",
    programCount: 0,
    instructionVariantCount: 0,
    executionAuthorization: false
  });
  assert.equal(Object.isFrozen(status), true);
});

test("no program instruction is approved while the reviewed manifest is empty", () => {
  assert.equal(isApprovedProgramInstruction(validIdentity), false);
  assert.equal(isApprovedProgramInstruction({
    ...validIdentity,
    programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
  }), false);
});

test("malformed or incomplete deployment and ABI identity fails closed", () => {
  for (const identity of [
    null,
    [],
    {},
    { ...validIdentity, cluster: "localnet" },
    { ...validIdentity, deployedProgramDataSha256: "not-a-digest" },
    { ...validIdentity, idlSha256: "A".repeat(64) },
    { ...validIdentity, instructionDiscriminatorHex: "" },
    { ...validIdentity, accountSchemaSha256: "bad" },
    { ...validIdentity, upgradeAuthority: "not-a-public-key" }
  ]) {
    assert.equal(isApprovedProgramInstruction(identity), false);
  }
});

test("caller-controlled fields cannot add programs or instruction variants", () => {
  const forged = {
    ...validIdentity,
    approved: true,
    allowedProgramIds: [validIdentity.programId],
    instructionAllowlist: ["01020304"]
  };
  assert.equal(isApprovedProgramInstruction(forged), false);
  assert.deepEqual(getProgramManifestStatus(), {
    schemaVersion: 1,
    status: "blocked-no-reviewed-programs",
    programCount: 0,
    instructionVariantCount: 0,
    executionAuthorization: false
  });
});

test("transaction instruction-set gate rejects sparse arrays instead of vacuous approval", () => {
  const sparseOne = new Array(1);
  const sparseTwo = new Array(2);
  sparseTwo[1] = validIdentity;
  assert.equal(isApprovedInstructionSet(sparseOne), false);
  assert.equal(isApprovedInstructionSet(sparseTwo), false);
});

test("transaction instruction-set gate rejects empty, malformed, and oversized sets", () => {
  assert.equal(isApprovedInstructionSet([]), false);
  assert.equal(isApprovedInstructionSet(null), false);
  assert.equal(isApprovedInstructionSet({ length: 1 }), false);
  assert.equal(isApprovedInstructionSet(Array(65).fill(validIdentity)), false);
});

test("transaction instruction-set gate is all-or-nothing and ignores caller allowlist claims", () => {
  assert.equal(isApprovedInstructionSet([validIdentity]), false);
  assert.equal(isApprovedInstructionSet([validIdentity, null]), false);
  assert.equal(isApprovedInstructionSet([{
    ...validIdentity,
    approved: true,
    allowedProgramIds: [validIdentity.programId],
    instructionAllowlist: ["01020304"]
  }]), false);
});
