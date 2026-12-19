import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { createMockSignerContract } from "../mock-signer-contract.js";

const owner = "SysvarC1ock11111111111111111111111111111111";
const approved = SystemProgram.programId.toBase58();
const unknown = "SysvarRent111111111111111111111111111111111";
const blockhash = "11111111111111111111111111111111";
const orderDigest = "a".repeat(64);

function unsignedTransaction(programId = approved) {
  const instruction = new TransactionInstruction({
    programId: new PublicKey(programId),
    keys: [],
    data: Buffer.from([1, 2, 3])
  });
  const message = new TransactionMessage({
    payerKey: new PublicKey(owner),
    recentBlockhash: blockhash,
    instructions: [instruction]
  }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  return {
    ok: true,
    mode: "unsigned-swap-construction-only",
    execution: "not-authorized",
    authorization: false,
    signed: false,
    submitted: false,
    owner,
    signerPublicKeys: [owner],
    transactionBase64: Buffer.from(tx.serialize()).toString("base64")
  };
}

function expectedTransactionDigest() {
  const bytes = Buffer.from(unsignedTransaction().transactionBase64, "base64");
  return createHash("sha256").update(bytes).digest("hex");
}

function request(overrides = {}) {
  return {
    transaction: unsignedTransaction(),
    instructionProgramIds: [approved],
    orderDigest,
    ...overrides
  };
}

test("derives program IDs from serialized message and accepts a well-formed unsigned mock request", () => {
  const contract = createMockSignerContract({ approvedProgramIds: [approved], expectedOrderDigest: orderDigest, expectedTransactionDigest: expectedTransactionDigest() });
  const result = contract.validate(request());
  assert.equal(result.ok, true);
  assert.equal(result.decision, "mock-contract-accepted-no-signature");
  assert.deepEqual(result.instructionProgramIds, [approved]);
  assert.equal(result.authorization, false);
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});

test("rejects a serialized transaction containing a program outside the captured policy", () => {
  const contract = createMockSignerContract({ approvedProgramIds: [approved], expectedOrderDigest: orderDigest, expectedTransactionDigest: expectedTransactionDigest() });
  const result = contract.validate(request({
    transaction: unsignedTransaction(unknown),
    instructionProgramIds: [unknown]
  }));
  assert.equal(result.ok, false);
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});

test("rejects caller-supplied program IDs that differ from the serialized message", () => {
  const contract = createMockSignerContract({ approvedProgramIds: [approved, unknown], expectedOrderDigest: orderDigest, expectedTransactionDigest: expectedTransactionDigest() });
  const result = contract.validate(request({ instructionProgramIds: [unknown] }));
  assert.equal(result.ok, false);
  assert.equal(result.authorization, false);
});

test("captures policy independently from later caller mutation", () => {
  const ids = [approved];
  const contract = createMockSignerContract({ approvedProgramIds: ids, expectedOrderDigest: orderDigest, expectedTransactionDigest: expectedTransactionDigest() });
  ids.push(unknown);
  const result = contract.validate(request({
    transaction: unsignedTransaction(unknown),
    instructionProgramIds: [unknown]
  }));
  assert.equal(result.ok, false);
});

test("rejects missing, malformed, duplicate, and oversized policies", () => {
  for (const approvedProgramIds of [undefined, [], [unknown, unknown], ["not-a-program"], Array(33).fill(approved)]) {
    assert.throws(() => createMockSignerContract({ approvedProgramIds, expectedOrderDigest: orderDigest, expectedTransactionDigest: expectedTransactionDigest() }), TypeError);
  }
});

test("rejects signed, submitted, authorized, and wrong-owner envelopes", () => {
  const contract = createMockSignerContract({ approvedProgramIds: [approved], expectedOrderDigest: orderDigest, expectedTransactionDigest: expectedTransactionDigest() });
  for (const change of [
    { signed: true },
    { submitted: true },
    { authorization: true },
    { execution: "authorized" },
    { signerPublicKeys: [unknown] },
    { owner: "invalid" },
    { transactionBase64: "" },
    { transactionBase64: "AQID" }
  ]) {
    const result = contract.validate({
      transaction: { ...unsignedTransaction(), ...change },
      instructionProgramIds: [approved],
      orderDigest
    });
    assert.equal(result.ok, false);
    assert.equal(result.signed, false);
    assert.equal(result.submitted, false);
  }
});

test("captures the immutable order digest and returns a digest of exact serialized bytes", () => {
  const contract = createMockSignerContract({
    approvedProgramIds: [approved],
    expectedOrderDigest: orderDigest,
    expectedTransactionDigest: expectedTransactionDigest()
  });
  const result = contract.validate(request());
  assert.equal(result.ok, true);
  assert.equal(result.orderDigest, orderDigest);
  assert.match(result.transactionDigest, /^[a-f0-9]{64}$/);
  assert.equal(contract.validate(request({ orderDigest: "b".repeat(64) })).ok, false);
  assert.equal(contract.validate(request({ transaction: unsignedTransaction(unknown), instructionProgramIds: [approved] })).ok, false);
});

test("requires independently captured valid order and transaction digests when constructing the mock contract", () => {
  for (const expectedOrderDigest of [undefined, "", "bad", "A".repeat(64)]) {
    assert.throws(() => createMockSignerContract({
      approvedProgramIds: [approved],
      expectedOrderDigest,
      expectedTransactionDigest: expectedTransactionDigest()
    }), TypeError);
  }
  assert.throws(() => createMockSignerContract({
    approvedProgramIds: [approved],
    expectedOrderDigest: orderDigest
  }), TypeError);
});

test("rejects malformed program lists and order digests", () => {
  const contract = createMockSignerContract({ approvedProgramIds: [approved], expectedOrderDigest: orderDigest, expectedTransactionDigest: expectedTransactionDigest() });
  for (const req of [
    { ...request(), instructionProgramIds: [] },
    { ...request(), instructionProgramIds: "not-an-array" },
    { ...request(), orderDigest: "bad" }
  ]) {
    const result = contract.validate(req);
    assert.equal(result.ok, false);
    assert.equal(result.authorization, false);
    assert.equal(result.signed, false);
    assert.equal(result.submitted, false);
  }
});
