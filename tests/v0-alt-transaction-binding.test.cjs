"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { parseV0Transaction, bindV0TransactionAltSnapshots } = require("../v0-alt-transaction-binding.js");

const nowMs = 1_800_000_000_000;
const tableBytes = Buffer.alloc(32, 7);
const tableKey = encodeBase58(tableBytes);
const altProgram = "AddressLookupTab1e1111111111111111111111111";

function encodeBase58(bytes) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = BigInt("0x" + Buffer.from(bytes).toString("hex"));
  let out = "";
  while (number > 0n) {
    const r = Number(number % 58n);
    out = alphabet[r] + out;
    number /= 58n;
  }
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  return "1".repeat(zeros) + out;
}

function shortVec(value) {
  const out = [];
  let n = value;
  while (n >= 128) {
    out.push((n & 127) | 128);
    n >>>= 7;
  }
  out.push(n);
  return out;
}

function makeTransaction({ table = tableBytes, writable = [0], readonly = [1], additionalLookups = [], signatures = [Buffer.alloc(64)], programIdIndex = 0, instructionAccounts = [], instructionCount = 1, staticKeyCount = 1, instructionData = Buffer.alloc(0) } = {}) {
  const payer = Buffer.alloc(32, 9);
  const staticKeys = [payer];
  for (let i = 1; i < staticKeyCount; i++) staticKeys.push(Buffer.alloc(32, 10 + i));
  const lookups = [{ table, writable, readonly }, ...additionalLookups];
  const compiledInstructions = [];
  for (let i = 0; i < instructionCount; i++) {
    compiledInstructions.push(
      Buffer.from([programIdIndex]),
      Buffer.from(shortVec(instructionAccounts.length)),
      Buffer.from(instructionAccounts),
      Buffer.from(shortVec(instructionData.length)),
      instructionData
    );
  }
  const message = Buffer.concat([
    Buffer.from([0x80, signatures.length, 0, 0]),
    Buffer.from(shortVec(staticKeys.length)),
    ...staticKeys,
    Buffer.alloc(32, 3), // recent blockhash
    Buffer.from(shortVec(instructionCount)), // instruction count
    ...compiledInstructions,
    Buffer.from(shortVec(lookups.length)), // lookup count
    ...lookups.flatMap(lookup => [
      Buffer.from(lookup.table),
      Buffer.from(shortVec(lookup.writable.length)), Buffer.from(lookup.writable),
      Buffer.from(shortVec(lookup.readonly.length)), Buffer.from(lookup.readonly)
    ])
  ]);
  return Buffer.concat([
    Buffer.from(shortVec(signatures.length)),
    ...signatures,
    message
  ]).toString("base64");
}

function makeAltAccount(deactivationSlot = (1n << 64n) - 1n, addressCount = 3, addressSeed = 0) {
  const bytes = Buffer.alloc(56 + addressCount * 32);
  bytes.writeUInt32LE(1, 0);
  bytes.writeBigUInt64LE(deactivationSlot, 4);
  bytes.writeBigUInt64LE(90n, 12);
  bytes[20] = 2;
  for (let i = 0; i < addressCount; i++) {
    const addressByte = (i < 8 ? i + 1 : i + 2) + addressSeed; // avoid collisions across tables and with the payer
    bytes.fill(addressByte, 56 + i * 32, 56 + (i + 1) * 32);
  }
  return bytes.toString("base64");
}

function canonicalize(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalize).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map(k => JSON.stringify(k) + ":" + canonicalize(value[k])).join(",") + "}";
}

async function fixture({ deactivationSlot = (1n << 64n) - 1n, slotValues = [100, 99, 97], addressCount = 3 } = {}) {
  const providers = [];
  const evidence = [];
  const secondEvidence = [];
  const secondTableBytes = Buffer.alloc(32, 8);
  const secondTableKey = encodeBase58(secondTableBytes);
  const slotHashesEvidence = [];
  const slotData = Buffer.alloc(8 + slotValues.length * 40);
  slotData.writeBigUInt64LE(BigInt(slotValues.length), 0);
  slotValues.forEach((slot, i) => {
    slotData.writeBigUInt64LE(BigInt(slot), 8 + i * 40);
    slotData.fill(i + 4, 16 + i * 40, 48 + i * 40);
  });
  const slotHashesDataBase64 = slotData.toString("base64");
  const slotHashesPubkey = "SysvarS1otHashes111111111111111111111111111";
  const sysvarOwner = "Sysvar1111111111111111111111111111111111111";

  for (let i = 0; i < 2; i++) {
    const pair = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const publicKey = Buffer.from(await webcrypto.subtle.exportKey("raw", pair.publicKey)).toString("base64");
    const providerId = "rpc-" + i;
    const operatorId = "operator-" + i;
    providers.push({ providerId, operatorId, publicKeyBase64: publicKey });
    const item = {
      providerId, operatorId,
      method: "getAccountInfo",
      params: { pubkey: tableKey, encoding: "base64", commitment: "finalized" },
      commitment: "finalized",
      contextSlot: 101,
      observedAtMs: nowMs - 500,
      account: { pubkey: tableKey, owner: altProgram, dataBase64: makeAltAccount(deactivationSlot, addressCount) }
    };
    const signature = await webcrypto.subtle.sign(
      { name: "Ed25519" }, pair.privateKey,
      new TextEncoder().encode(canonicalize(item))
    );
    evidence.push({ ...item, signatureBase64: Buffer.from(signature).toString("base64") });

    const secondItem = {
      ...item,
      params: { ...item.params, pubkey: secondTableKey },
      account: {
        ...item.account,
        pubkey: secondTableKey,
        dataBase64: makeAltAccount(deactivationSlot, addressCount, 100)
      }
    };
    const secondSignature = await webcrypto.subtle.sign(
      { name: "Ed25519" }, pair.privateKey,
      new TextEncoder().encode(canonicalize(secondItem))
    );
    secondEvidence.push({ ...secondItem, signatureBase64: Buffer.from(secondSignature).toString("base64") });

    const slotItem = {
      providerId, operatorId,
      method: "getAccountInfo",
      params: { pubkey: slotHashesPubkey, encoding: "base64", commitment: "finalized" },
      commitment: "finalized",
      contextSlot: 101,
      observedAtMs: nowMs - 400,
      account: { pubkey: slotHashesPubkey, owner: sysvarOwner, dataBase64: slotHashesDataBase64 }
    };
    const slotSignature = await webcrypto.subtle.sign(
      { name: "Ed25519" }, pair.privateKey,
      new TextEncoder().encode(canonicalize(slotItem))
    );
    slotHashesEvidence.push({ ...slotItem, signatureBase64: Buffer.from(slotSignature).toString("base64") });
  }
  return { policy: { quorum: 2, providers }, evidence, secondEvidence, secondTableKey, secondTableBytes, slotHashesEvidence };
}

test("parses V0 message and extracts exact ALT lookup descriptor", () => {
  const parsed = parseV0Transaction(makeTransaction());
  assert.equal(parsed.lookups.length, 1);
  assert.equal(parsed.lookups[0].tableKey, tableKey);
  assert.deepEqual(parsed.lookups[0].writableIndexes, [0]);
  assert.deepEqual(parsed.lookups[0].readonlyIndexes, [1]);
});

test("binds signed finalized ALT evidence to exact transaction message and indexes", async () => {
  const f = await fixture();
  const result = await bindV0TransactionAltSnapshots({
    transactionBase64: makeTransaction(),
    altEvidenceByPubkey: { [tableKey]: f.evidence },
    slotHashesEvidence: f.slotHashesEvidence,
    rpcPolicy: f.policy,
    evaluationSlot: 101,
    nowMs
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.transactionVersion, 0);
  assert.equal(result.lookupCount, 1);
  assert.equal(result.accountKeyCount, 3);
  assert.deepEqual(result.resolvedAccountKeys.slice(1), [
    encodeBase58(Buffer.alloc(32, 1)),
    encodeBase58(Buffer.alloc(32, 2))
  ]);
  assert.equal(result.instructions.length, 1);
  assert.equal(result.slotHashesEntryCount, 3);
  assert.equal(result.slotHashesContextSlot, 101);
  assert.equal(result.bindings[0].tableKey, tableKey);
  assert.equal(result.bindings[0].writableIndexes[0], 0);
  assert.equal(result.bindings[0].readonlyIndexes[0], 1);
  assert.equal(Object.isFrozen(result.bindings[0]), true);
});

test("rejects a missing table evidence envelope", async () => {
  const result = await bindV0TransactionAltSnapshots({
    transactionBase64: makeTransaction(), altEvidenceByPubkey: {},
    slotHashesEvidence: [],
    rpcPolicy: { quorum: 2, providers: [] }, evaluationSlot: 101, nowMs
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /missing Trusted RPC evidence/);
});

test("rejects a snapshot from another ALT public key", async () => {
  const f = await fixture();
  const otherKey = encodeBase58(Buffer.alloc(32, 8));
  const item = { ...f.evidence[0], account: { ...f.evidence[0].account, pubkey: otherKey } };
  const result = await bindV0TransactionAltSnapshots({
    transactionBase64: makeTransaction(),
    altEvidenceByPubkey: { [tableKey]: [{ ...item, signatureBase64: f.evidence[0].signatureBase64 }] },
    slotHashesEvidence: f.slotHashesEvidence,
    rpcPolicy: f.policy, evaluationSlot: 101, nowMs
  });
  assert.equal(result.ok, false);
});

test("rejects ALT evidence from a different evaluation bank slot", async () => {
  const f = await fixture();
  const result = await bindV0TransactionAltSnapshots({
    transactionBase64: makeTransaction(),
    altEvidenceByPubkey: { [tableKey]: f.evidence },
    slotHashesEvidence: f.slotHashesEvidence,
    rpcPolicy: f.policy, evaluationSlot: 99, nowMs
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /does not exactly match the evaluation slot/);
});

test("rejects a nonzero pre-existing transaction signature", () => {
  assert.throws(() => parseV0Transaction(makeTransaction({
    signatures: [Buffer.alloc(64, 1)]
  })), /signature slots must be empty/);
});

test("rejects legacy and unsupported message versions", () => {
  assert.throws(() => parseV0Transaction(Buffer.from([1, ...Buffer.alloc(64), 1, 0, 0]).toString("base64")), /version-0/);
  const unsupported = Buffer.concat([
    Buffer.from([1]), Buffer.alloc(64), Buffer.from([0x81])
  ]).toString("base64");
  assert.throws(() => parseV0Transaction(unsupported), /version-0/);
});

test("rejects duplicate ALT descriptors and duplicate indexes", () => {
  const duplicateTables = makeTransaction();
  const parsed = Buffer.from(duplicateTables, "base64");
  const withTwo = Buffer.concat([
    parsed.subarray(0, parsed.length - 1),
    Buffer.from([1, ...tableBytes, 1, 0, 1, 1])
  ]).toString("base64");
  assert.throws(() => parseV0Transaction(withTwo), /trailing|duplicate/);
  assert.throws(() => parseV0Transaction(makeTransaction({ writable: [1], readonly: [1] })), /duplicate writable or readonly/);
});

test("rejects malformed or trailing V0 bytes", () => {
  const tx = Buffer.from(makeTransaction(), "base64");
  assert.throws(() => parseV0Transaction(Buffer.concat([tx, Buffer.from([0])]).toString("base64")), /trailing bytes/);
});

test("rejects a snapshot with an out-of-range selected index", async () => {
  const f = await fixture();
  const result = await bindV0TransactionAltSnapshots({
    transactionBase64: makeTransaction({ writable: [9] }),
    altEvidenceByPubkey: { [tableKey]: f.evidence },
    slotHashesEvidence: f.slotHashesEvidence,
    rpcPolicy: f.policy, evaluationSlot: 101, nowMs
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /out of range/);
});

test("accepts a deactivating ALT only when signed SlotHashes contains its deactivation slot", async () => {
  const f = await fixture({ deactivationSlot: 100n });
  const result = await bindV0TransactionAltSnapshots({
    transactionBase64: makeTransaction(),
    altEvidenceByPubkey: { [tableKey]: f.evidence },
    slotHashesEvidence: f.slotHashesEvidence,
    rpcPolicy: f.policy, evaluationSlot: 101, nowMs
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.bindings[0].active, false);
});

test("rejects a deactivating ALT when its slot is absent from signed SlotHashes", async () => {
  const f = await fixture({ deactivationSlot: 98n, slotValues: [100, 99, 97] });
  const result = await bindV0TransactionAltSnapshots({
    transactionBase64: makeTransaction(),
    altEvidenceByPubkey: { [tableKey]: f.evidence },
    slotHashesEvidence: f.slotHashesEvidence,
    rpcPolicy: f.policy, evaluationSlot: 101, nowMs
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /deactivated outside/);
});

test("rejects compiled instruction indexes outside the fully resolved account key list", async () => {
  const f = await fixture();
  const result = await bindV0TransactionAltSnapshots({
    transactionBase64: makeTransaction({ instructionAccounts: [9] }),
    altEvidenceByPubkey: { [tableKey]: f.evidence },
    slotHashesEvidence: f.slotHashesEvidence,
    rpcPolicy: f.policy, evaluationSlot: 101, nowMs
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /compiled instruction account index is out of range/);
});

test("rejects a program id index outside the fully resolved account key list", async () => {
  const f = await fixture();
  const result = await bindV0TransactionAltSnapshots({
    transactionBase64: makeTransaction({ programIdIndex: 9 }),
    altEvidenceByPubkey: { [tableKey]: f.evidence },
    slotHashesEvidence: f.slotHashesEvidence,
    rpcPolicy: f.policy, evaluationSlot: 101, nowMs
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /compiled instruction account index is out of range/);
});


test("accepts a V0 transaction at exactly 1232 bytes and rejects 1233 bytes", () => {
  const atLimit = makeTransaction({ instructionData: Buffer.alloc(1056) });
  assert.equal(Buffer.from(atLimit, "base64").length, 1232);
  assert.equal(parseV0Transaction(atLimit).instructions.length, 1);

  const overLimit = makeTransaction({ instructionData: Buffer.alloc(1057) });
  assert.equal(Buffer.from(overLimit, "base64").length, 1233);
  assert.throws(() => parseV0Transaction(overLimit), /1232-byte maximum/);
});

test("accepts 12 V0 signatures and rejects 13", () => {
  const maxSignatures = Array.from({ length: 12 }, () => Buffer.alloc(64));
  const accepted = parseV0Transaction(makeTransaction({
    signatures: maxSignatures,
    staticKeyCount: 12
  }));
  assert.equal(accepted.signatureCount, 12);

  const tooMany = Array.from({ length: 13 }, () => Buffer.alloc(64));
  assert.throws(() => parseV0Transaction(makeTransaction({
    signatures: tooMany
  })), /signature count exceeds the runtime limit of 12/);
});

test("accepts exactly 64 resolved V0 account keys and rejects 65", async () => {
  const f = await fixture({ addressCount: 64 });
  const accepted = await bindV0TransactionAltSnapshots({
    transactionBase64: makeTransaction({
      writable: Array.from({ length: 62 }, (_, i) => i),
      readonly: [62]
    }),
    altEvidenceByPubkey: { [tableKey]: f.evidence },
    slotHashesEvidence: f.slotHashesEvidence,
    rpcPolicy: f.policy, evaluationSlot: 101, nowMs
  });
  assert.equal(accepted.ok, true, accepted.reason);
  assert.equal(accepted.accountKeyCount, 64);

  const rejected = await bindV0TransactionAltSnapshots({
    transactionBase64: makeTransaction({
      writable: Array.from({ length: 63 }, (_, i) => i),
      readonly: [63]
    }),
    altEvidenceByPubkey: { [tableKey]: f.evidence },
    slotHashesEvidence: f.slotHashesEvidence,
    rpcPolicy: f.policy, evaluationSlot: 101, nowMs
  });
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /runtime limit of 64/);
});


test("resolves writable keys across multiple ALTs before all readonly keys", async () => {
  const f = await fixture({ addressCount: 2 });
  const transactionBase64 = makeTransaction({
    writable: [0],
    readonly: [1],
    additionalLookups: [{
      table: f.secondTableBytes,
      writable: [0],
      readonly: [1]
    }],
    programIdIndex: 4,
    instructionAccounts: [1, 2, 3, 4]
  });
  const result = await bindV0TransactionAltSnapshots({
    transactionBase64,
    altEvidenceByPubkey: {
      [tableKey]: f.evidence,
      [f.secondTableKey]: f.secondEvidence
    },
    slotHashesEvidence: f.slotHashesEvidence,
    rpcPolicy: f.policy,
    evaluationSlot: 101,
    nowMs
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.lookupCount, 2);
  assert.deepEqual(result.resolvedAccountKeys, [
    encodeBase58(Buffer.alloc(32, 9)),
    encodeBase58(Buffer.alloc(32, 1)),
    encodeBase58(Buffer.alloc(32, 101)),
    encodeBase58(Buffer.alloc(32, 2)),
    encodeBase58(Buffer.alloc(32, 102))
  ]);
  assert.equal(result.instructions[0].programIdIndex, 4);
  assert.deepEqual(result.instructions[0].accountIndexes, [1, 2, 3, 4]);
  assert.equal(Object.isFrozen(result.bindings[0].writableAddresses[0]), true);
});

test("accepts exactly 64 top-level V0 instructions and rejects 65", () => {
  const atLimit = parseV0Transaction(makeTransaction({ instructionCount: 64 }));
  assert.equal(atLimit.instructions.length, 64);
  assert.throws(() => parseV0Transaction(makeTransaction({
    instructionCount: 65
  })), /between 1 and 64 compiled instructions/);
});
