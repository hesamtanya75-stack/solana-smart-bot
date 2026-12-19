import test from "node:test";
import assert from "node:assert/strict";
import { createMockSignerContract } from "../mock-signer-contract.js";

const owner = "SysvarC1ock11111111111111111111111111111111";
const approved = "11111111111111111111111111111111";
const unknown = "SysvarRent111111111111111111111111111111111";
const transaction = {
  ok: true,
  mode: "unsigned-swap-construction-only",
  execution: "not-authorized",
  authorization: false,
  signed: false,
  submitted: false,
  owner,
  signerPublicKeys: [owner],
  transactionBase64: "AQID"
};
const orderDigest = "a".repeat(64);

test("captures an independent test program policy and accepts only a well-formed mock contract request", () => {
  const contract = createMockSignerContract({ approvedProgramIds: [approved] });
  const result = contract.validate({
    transaction,
    instructionProgramIds: [approved],
    orderDigest
  });
  assert.equal(result.ok, true);
  assert.equal(result.decision, "mock-contract-accepted-no-signature");
  assert.equal(result.authorization, false);
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
  assert.equal("signature" in result, false);
});

test("rejects caller-added programs outside the captured policy", () => {
  const contract = createMockSignerContract({ approvedProgramIds: [approved] });
  const result = contract.validate({
    transaction,
    instructionProgramIds: [approved, unknown],
    orderDigest
  });
  assert.equal(result.ok, false);
  assert.equal(result.authorization, false);
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});

test("rejects missing, malformed, and duplicate policy at construction", () => {
  for (const approvedProgramIds of [undefined, [], [unknown, unknown], ["not-a-program"], Array(33).fill(approved)]) {
    assert.throws(() => createMockSignerContract({ approvedProgramIds }), TypeError);
  }
});

test("rejects signed, submitted, authorized, or wrong-owner transaction envelopes", () => {
  const contract = createMockSignerContract({ approvedProgramIds: [approved] });
  for (const change of [
    { signed: true },
    { submitted: true },
    { authorization: true },
    { execution: "authorized" },
    { signerPublicKeys: [unknown] },
    { owner: "invalid" },
    { transactionBase64: "" }
  ]) {
    const result = contract.validate({
      transaction: { ...transaction, ...change },
      instructionProgramIds: [approved],
      orderDigest
    });
    assert.equal(result.ok, false);
    assert.equal(result.signed, false);
    assert.equal(result.submitted, false);
  }
});

test("rejects malformed program sets and order digests", () => {
  const contract = createMockSignerContract({ approvedProgramIds: [approved] });
  for (const request of [
    { transaction, instructionProgramIds: [], orderDigest },
    { transaction, instructionProgramIds: [unknown], orderDigest },
    { transaction, instructionProgramIds: [approved], orderDigest: "bad" },
    { transaction, instructionProgramIds: "not-an-array", orderDigest }
  ]) {
    const result = contract.validate(request);
    assert.equal(result.ok, false);
    assert.equal(result.authorization, false);
    assert.equal(result.signed, false);
    assert.equal(result.submitted, false);
  }
});
