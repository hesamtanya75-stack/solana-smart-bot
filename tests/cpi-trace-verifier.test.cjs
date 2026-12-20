"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { verifyCpiTrace } = require("../cpi-trace-verifier.js");

function encodeBase58(bytes) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const byte of bytes) number = (number << 8n) | BigInt(byte);
  let output = "";
  while (number > 0n) {
    const remainder = Number(number % 58n);
    output = alphabet[remainder] + output;
    number /= 58n;
  }
  let leadingZeroes = 0;
  while (leadingZeroes < bytes.length && bytes[leadingZeroes] === 0) leadingZeroes++;
  return "1".repeat(leadingZeroes) + output;
}

const signature = encodeBase58(new Uint8Array(64).fill(5));
const otherSignature = encodeBase58(new Uint8Array(64).fill(4));
const staticA = "11111111111111111111111111111111";
const staticB = "SysvarRent111111111111111111111111111111111";
const loadedW = "Vote111111111111111111111111111111111111111";
const loadedR = "Stake11111111111111111111111111111111111111";

function fixture(overrides = {}) {
  return {
    slot: 900,
    version: 0,
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: [staticA, staticB],
        addressTableLookups: [{
          accountKey: staticA,
          writableIndexes: [0],
          readonlyIndexes: [1]
        }],
        instructions: [{ programIdIndex: 1, accounts: [0], data: "" }]
      }
    },
    meta: {
      err: null,
      loadedAddresses: { writable: [loadedW], readonly: [loadedR] },
      innerInstructions: [{
        index: 0,
        instructions: [{
          programIdIndex: 2,
          accounts: [0, 3],
          data: "abc",
          stackHeight: 2
        }]
      }]
    },
    ...overrides
  };
}

function verify(rpcTransaction = fixture(), extra = {}) {
  return verifyCpiTrace({
    expectedSignature: signature,
    expectedSlot: 900,
    rpcTransaction,
    ...extra
  });
}

test("resolves CPI program and accounts using static, loaded-writable, loaded-readonly order", () => {
  const result = verify();
  assert.equal(result.ok, true);
  assert.equal(result.cpiObserved, true);
  assert.equal(result.trace[0].programId, loadedW);
  assert.equal(result.trace[0].programIdSource, "loaded-writable");
  assert.deepEqual(result.trace[0].accounts.map(item => item.source), ["static", "loaded-readonly"]);
  assert.equal(result.totalInstructionTraceCount, 2);
});

test("accepts canonical 64-byte signatures with leading zero bytes", () => {
  const leadingZeroSignature = encodeBase58(
    Uint8Array.from([0, ...new Uint8Array(63).fill(6)])
  );
  const rpc = fixture();
  rpc.transaction.signatures = [leadingZeroSignature];
  const result = verify(rpc, { expectedSignature: leadingZeroSignature });
  assert.equal(result.ok, true, result.reason);
});

test("rejects malformed non-canonical transaction signatures", () => {
  assert.match(verify(fixture(), { expectedSignature: "5".repeat(64) }).reason,
    /canonical base58 encoding of 64 bytes/);

  const malformedRpc = fixture();
  malformedRpc.transaction.signatures = ["5".repeat(64)];
  assert.match(verify(malformedRpc).reason,
    /canonical base58 encoding of 64 bytes/);
});

test("binds CPI trace to the exact expected transaction signature", () => {
  const rpc = fixture();
  rpc.transaction.signatures = [otherSignature];
  const result = verify(rpc);
  assert.equal(result.ok, false);
  assert.match(result.reason, /signature does not match/);
});

test("rejects a matching co-signer signature when the transaction id differs", () => {
  const rpc = fixture();
  rpc.transaction.signatures = [otherSignature, signature];
  const result = verify(rpc);
  assert.equal(result.ok, false);
  assert.match(result.reason, /first signature does not match expected transaction id/);
});

test("binds CPI trace to the exact expected slot", () => {
  const rpc = fixture();
  rpc.slot = 901;
  const result = verify(rpc);
  assert.equal(result.ok, false);
  assert.match(result.reason, /slot does not match/);
});

test("fails closed when inner-instruction metadata is missing", () => {
  const rpc = fixture();
  delete rpc.meta.innerInstructions;
  const result = verify(rpc);
  assert.equal(result.ok, false);
  assert.match(result.reason, /absence is not proof of no CPI/);
});

test("distinguishes a present empty CPI trace from missing trace metadata", () => {
  const rpc = fixture();
  rpc.meta.innerInstructions = [];
  const result = verify(rpc);
  assert.equal(result.ok, true);
  assert.equal(result.traceMetadataPresent, true);
  assert.equal(result.cpiObserved, false);
  assert.deepEqual(result.trace, []);
});

test("rejects duplicate outer instruction trace groups", () => {
  const rpc = fixture();
  rpc.meta.innerInstructions.push({ ...rpc.meta.innerInstructions[0] });
  const result = verify(rpc);
  assert.equal(result.ok, false);
  assert.match(result.reason, /duplicate outer instruction/);
});

test("rejects inner-instruction groups that are not in canonical outer-index order", () => {
  const rpc = fixture();
  rpc.transaction.message.instructions.push({
    programIdIndex: 1, accounts: [0], data: ""
  });
  rpc.meta.innerInstructions.push({
    index: 1,
    instructions: [{ programIdIndex: 2, accounts: [0], data: "abc", stackHeight: 2 }]
  });
  rpc.meta.innerInstructions.reverse();
  const result = verify(rpc);
  assert.equal(result.ok, false);
  assert.match(result.reason, /not in canonical ascending order/);
});

test("rejects out-of-range outer and account indexes", () => {
  const badOuter = fixture();
  badOuter.meta.innerInstructions[0].index = 1;
  assert.match(verify(badOuter).reason, /outer instruction index is out of range/);

  const badAccount = fixture();
  badAccount.meta.innerInstructions[0].instructions[0].accounts = [99];
  assert.match(verify(badAccount).reason, /inner account index is out of range/);
});

test("rejects invalid stack heights but preserves missing stack height as unavailable", () => {
  const bad = fixture();
  bad.meta.innerInstructions[0].instructions[0].stackHeight = 1;
  assert.match(verify(bad).reason, /stack height is invalid/);

  const missing = fixture();
  delete missing.meta.innerInstructions[0].instructions[0].stackHeight;
  const result = verify(missing);
  assert.equal(result.ok, true);
  assert.equal(result.trace[0].stackHeight, null);
  assert.equal(result.trace[0].stackHeightAvailable, false);
});

test("rejects incomplete loaded-address metadata and unsuccessful transactions", () => {
  const badLoaded = fixture();
  badLoaded.meta.loadedAddresses = { writable: [loadedW] };
  assert.match(verify(badLoaded).reason, /loaded address metadata is incomplete/);

  const failed = fixture();
  failed.meta.err = { InstructionError: [0, "Custom"] };
  assert.match(verify(failed).reason, /missing or unsuccessful/);
});

test("rejects malformed outer instruction indexes and missing/non-base58 data", () => {
  const badProgram = fixture();
  badProgram.transaction.message.instructions[0].programIdIndex = 99;
  assert.match(verify(badProgram).reason, /outer program id index is out of range/);

  const badAccount = fixture();
  badAccount.transaction.message.instructions[0].accounts = [99];
  assert.match(verify(badAccount).reason, /outer account index is out of range/);

  const missingData = fixture();
  delete missingData.transaction.message.instructions[0].data;
  assert.match(verify(missingData).reason, /outer instruction data is missing/);

  const invalidData = fixture();
  invalidData.transaction.message.instructions[0].data = "0OIl";
  assert.match(verify(invalidData).reason, /outer instruction data is missing or not canonical base58/);
});

test("rejects missing or non-base58 inner instruction data", () => {
  const missing = fixture();
  delete missing.meta.innerInstructions[0].instructions[0].data;
  assert.match(verify(missing).reason, /inner instruction data is missing/);

  const invalid = fixture();
  invalid.meta.innerInstructions[0].instructions[0].data = "0OIl";
  assert.match(verify(invalid).reason, /inner instruction data is missing or not canonical base58/);
});

test("rejects an inner instruction with an out-of-range program index", () => {
  const rpc = fixture();
  rpc.meta.innerInstructions[0].instructions[0].programIdIndex = 99;
  assert.match(verify(rpc).reason, /inner program id index is out of range/);
});

test("accepts exactly 64 combined top-level and CPI instructions and rejects 65", () => {
  const atLimit = fixture();
  atLimit.meta.innerInstructions[0].instructions =
    Array.from({ length: 63 }, () => ({
      programIdIndex: 2, accounts: [0, 3], data: "x", stackHeight: 2
    }));
  const accepted = verify(atLimit);
  assert.equal(accepted.ok, true, accepted.reason);
  assert.equal(accepted.totalInstructionTraceCount, 64);

  const overLimit = fixture();
  overLimit.meta.innerInstructions[0].instructions =
    Array.from({ length: 64 }, () => ({
      programIdIndex: 2, accounts: [0, 3], data: "x", stackHeight: 2
    }));
  const rejected = verify(overLimit);
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /total top-level and CPI instruction trace exceeds runtime limit of 64/);
});

test("accepts 64 resolved account keys and rejects 65", () => {
  const atLimit = fixture();
  atLimit.transaction.message.accountKeys = Array.from({ length: 2 }, (_, i) =>
    encodeBase58(new Uint8Array(32).fill(i + 1))
  );
  atLimit.transaction.message.addressTableLookups = [{
    accountKey: staticA,
    writableIndexes: Array.from({ length: 61 }, (_, i) => i),
    readonlyIndexes: [61]
  }];
  atLimit.meta.loadedAddresses = {
    writable: Array.from({ length: 61 }, (_, i) =>
      encodeBase58(new Uint8Array(32).fill(i + 3))
    ),
    readonly: [encodeBase58(new Uint8Array(32).fill(66))]
  };
  const accepted = verify(atLimit);
  assert.equal(accepted.ok, true, accepted.reason);
  assert.equal(accepted.accountKeyCount, 64);

  const overLimit = fixture();
  overLimit.transaction.message.accountKeys = Array.from({ length: 65 }, (_, i) =>
    encodeBase58(new Uint8Array(32).fill(i + 1))
  );
  overLimit.transaction.message.addressTableLookups = [{
    accountKey: staticA, writableIndexes: [], readonlyIndexes: []
  }];
  overLimit.meta.loadedAddresses = { writable: [], readonly: [] };
  const rejected = verify(overLimit);
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /resolved account key count exceeds runtime limit of 64/);
});

test("rejects malformed static and loaded account public keys", () => {
  const badStatic = fixture();
  badStatic.transaction.message.accountKeys[0] = "not-a-solana-public-key";
  assert.match(verify(badStatic).reason, /canonical 32-byte base58 public key/);

  const badLoaded = fixture();
  badLoaded.meta.loadedAddresses.writable[0] = "also-invalid";
  assert.match(verify(badLoaded).reason, /canonical 32-byte base58 public key/);
});

test("rejects more than 64 top-level instructions even when no CPI is present", () => {
  const rpc = fixture();
  rpc.transaction.message.instructions = Array.from({ length: 65 }, () => ({
    programIdIndex: 1, accounts: [0], data: ""
  }));
  rpc.meta.innerInstructions = [];
  const result = verify(rpc);
  assert.equal(result.ok, false);
  assert.match(result.reason, /total top-level and CPI instruction trace exceeds runtime limit of 64/);
});


test("rejects missing loaded-address metadata for declared address table lookups", () => {
  const rpc = fixture();
  rpc.transaction.message.addressTableLookups = [{
    accountKey: staticA,
    writableIndexes: [1],
    readonlyIndexes: []
  }];
  delete rpc.meta.loadedAddresses;
  const result = verify(rpc);
  assert.equal(result.ok, false);
  assert.match(result.reason, /loaded address metadata is missing/);
});

test("rejects loaded-address counts that do not match lookup descriptors", () => {
  const rpc = fixture();
  rpc.transaction.message.addressTableLookups = [{
    accountKey: staticA,
    writableIndexes: [1, 2],
    readonlyIndexes: [3]
  }];
  const result = verify(rpc);
  assert.equal(result.ok, false);
  assert.match(result.reason, /count does not match address table lookup descriptors/);
});

test("rejects malformed address table lookup descriptors", () => {
  const rpc = fixture();
  rpc.transaction.message.addressTableLookups = [{
    accountKey: staticA,
    writableIndexes: [256],
    readonlyIndexes: []
  }];
  const result = verify(rpc);
  assert.equal(result.ok, false);
  assert.match(result.reason, /writable lookup index is invalid/);
});


test("rejects version-0 transactions with missing address table lookup descriptors", () => {
  const rpc = fixture();
  delete rpc.transaction.message.addressTableLookups;
  const result = verify(rpc);
  assert.equal(result.ok, false);
  assert.match(result.reason, /version-0 transaction is missing address table lookup descriptors/);
});

test("rejects loaded-address metadata without matching lookup descriptors", () => {
  const rpc = fixture();
  delete rpc.version;
  delete rpc.transaction.message.addressTableLookups;
  const result = verify(rpc);
  assert.equal(result.ok, false);
  assert.match(result.reason, /no matching address table lookup descriptors/);
});
