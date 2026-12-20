"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const {
  SLOT_HASHES_SYSVAR_ID, SYSVAR_PROGRAM_ID,
  parseSlotHashesAccount, verifySlotHashesEvidence
} = require("../slot-hashes-evidence-verifier.js");

const nowMs = 1_800_000_000_000;

function makeData(slots = [100, 99, 97]) {
  const bytes = Buffer.alloc(8 + slots.length * 40);
  bytes.writeBigUInt64LE(BigInt(slots.length), 0);
  slots.forEach((slot, i) => {
    bytes.writeBigUInt64LE(BigInt(slot), 8 + i * 40);
    bytes.fill(i + 1, 16 + i * 40, 48 + i * 40);
  });
  return bytes.toString("base64");
}

function canonicalize(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalize).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map(k => JSON.stringify(k) + ":" + canonicalize(value[k])).join(",") + "}";
}

async function fixture({ owner = SYSVAR_PROGRAM_ID, slots = [100, 99, 97], contextSlots = [101, 101] } = {}) {
  const providers = [];
  const evidence = [];
  for (let i = 0; i < 2; i++) {
    const pair = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const publicKey = Buffer.from(await webcrypto.subtle.exportKey("raw", pair.publicKey)).toString("base64");
    const providerId = "slot-rpc-" + i;
    const operatorId = "slot-operator-" + i;
    providers.push({ providerId, operatorId, publicKeyBase64: publicKey });
    const item = {
      providerId, operatorId,
      method: "getAccountInfo",
      params: { pubkey: SLOT_HASHES_SYSVAR_ID, encoding: "base64", commitment: "finalized" },
      commitment: "finalized",
      contextSlot: contextSlots[i],
      observedAtMs: nowMs - 300,
      account: { pubkey: SLOT_HASHES_SYSVAR_ID, owner, dataBase64: makeData(slots) }
    };
    const signature = await webcrypto.subtle.sign(
      { name: "Ed25519" }, pair.privateKey,
      new TextEncoder().encode(canonicalize(item))
    );
    evidence.push({ ...item, signatureBase64: Buffer.from(signature).toString("base64") });
  }
  return { policy: { quorum: 2, providers }, evidence };
}

test("parses canonical bincode SlotHashes vector and descending slots", () => {
  const entries = parseSlotHashesAccount(makeData([100, 99, 97]));
  assert.deepEqual(entries.map(x => x.slot), [100, 99, 97]);
  assert.equal(entries[0].hashBase64.length, 44);
  assert.equal(Object.isFrozen(entries), true);
});

test("rejects truncated, oversized, empty, and trailing SlotHashes vectors", () => {
  assert.throws(() => parseSlotHashesAccount(Buffer.alloc(7).toString("base64")), /shorter/);
  const oversized = Buffer.alloc(8);
  oversized.writeBigUInt64LE(513n);
  assert.throws(() => parseSlotHashesAccount(oversized.toString("base64")), /maximum/);
  assert.throws(() => parseSlotHashesAccount(makeData([])), /no recent entries/);
  assert.throws(() => parseSlotHashesAccount(Buffer.concat([Buffer.from(makeData(), "base64"), Buffer.from([0])]).toString("base64")), /length is invalid/);
});

test("rejects duplicate or ascending slots and unsafe u64 slots", () => {
  assert.throws(() => parseSlotHashesAccount(makeData([100, 100])), /strictly descending/);
  assert.throws(() => parseSlotHashesAccount(makeData([99, 100])), /strictly descending/);
  const huge = Buffer.alloc(48);
  huge.writeBigUInt64LE(1n, 0);
  huge.writeBigUInt64LE((1n << 63n), 8);
  assert.throws(() => parseSlotHashesAccount(huge.toString("base64")), /safe integer/);
});

test("verifies finalized two-operator SlotHashes account evidence", async () => {
  const f = await fixture();
  const result = await verifySlotHashesEvidence({
    evidence: f.evidence, policy: f.policy, nowMs, minContextSlot: 100
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.accountPubkey, SLOT_HASHES_SYSVAR_ID);
  assert.equal(result.accountOwner, SYSVAR_PROGRAM_ID);
  assert.equal(result.minContextSlot, 101);
  assert.equal(result.maxContextSlot, 101);
  assert.deepEqual(result.slots, [100, 99, 97]);
});

test("rejects a forged or wrong sysvar owner", async () => {
  const f = await fixture({ owner: "11111111111111111111111111111111" });
  const result = await verifySlotHashesEvidence({
    evidence: f.evidence, policy: f.policy, nowMs, minContextSlot: 100
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /owner is not the Sysvar Program/);
});

test("rejects stale context below required evaluation slot", async () => {
  const f = await fixture({ contextSlots: [98, 99] });
  const result = await verifySlotHashesEvidence({
    evidence: f.evidence, policy: f.policy, nowMs, minContextSlot: 100
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /below required minimum/);
});

test("rejects malformed account vector despite valid signed provider attestations", async () => {
  const f = await fixture();
  f.evidence[0].account.dataBase64 = Buffer.alloc(9).toString("base64");
  const result = await verifySlotHashesEvidence({
    evidence: f.evidence, policy: f.policy, nowMs, minContextSlot: 100
  });
  assert.equal(result.ok, false);
});

test("rejects an incorrect public key request", async () => {
  const f = await fixture();
  f.evidence[0].account.pubkey = "11111111111111111111111111111111";
  const result = await verifySlotHashesEvidence({
    evidence: f.evidence, policy: f.policy, nowMs, minContextSlot: 100
  });
  assert.equal(result.ok, false);
});

test("rejects a SlotHashes quorum split across different bank contexts", async () => {
  const f = await fixture({ contextSlots: [101, 102] });
  const result = await verifySlotHashesEvidence({
    evidence: f.evidence, policy: f.policy, nowMs, minContextSlot: 101
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /does not exactly match the evaluation slot/);
});
