"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { ALT_PROGRAM_ID, verifyAltSnapshot } = require("../alt-snapshot-verifier.js");

const U64_MAX = (1n << 64n) - 1n;

function makeAltData({
  state = 1,
  deactivationSlot = U64_MAX,
  lastExtendedSlot = 90n,
  startIndex = 2,
  authorityTag = 0,
  addressCount = 3,
  badPadding = false
} = {}) {
  const bytes = Buffer.alloc(56 + addressCount * 32);
  bytes.writeUInt32LE(state, 0);
  bytes.writeBigUInt64LE(deactivationSlot, 4);
  bytes.writeBigUInt64LE(lastExtendedSlot, 12);
  bytes[20] = startIndex;
  bytes[21] = authorityTag;
  if (authorityTag === 1) bytes.fill(8, 22, 54);
  if (badPadding) bytes[55] = 1;
  for (let i = 0; i < addressCount; i++) bytes.fill(i + 1, 56 + i * 32, 56 + (i + 1) * 32);
  return bytes.toString("base64");
}

function verify(overrides = {}) {
  return verifyAltSnapshot({
    accountOwner: ALT_PROGRAM_ID,
    accountDataBase64: makeAltData(),
    contextSlot: 100,
    evaluationSlot: 100,
    slotHashes: [],
    writableIndexes: [0],
    readonlyIndexes: [1],
    ...overrides
  });
}

test("validates ALT owner, snapshot freshness, and resolves selected address bytes", () => {
  const result = verify();
  assert.equal(result.ok, true);
  assert.equal(result.addressCount, 3);
  assert.equal(result.visibleAddressCount, 3);
  assert.equal(result.writableAddresses[0].index, 0);
  assert.equal(result.readonlyAddresses[0].index, 1);
  assert.equal(result.writableAddresses[0].source, "verified-alt-snapshot");
  assert.equal(Object.isFrozen(result.writableAddresses[0]), true);
});

test("rejects a table not owned by the Address Lookup Table Program", () => {
  assert.match(verify({ accountOwner: "11111111111111111111111111111111" }).reason, /owner is not/);
});

test("rejects uninitialized and malformed ALT account data", () => {
  assert.match(verify({ accountDataBase64: makeAltData({ state: 0 }) }).reason, /not initialized/);
  assert.match(verify({ accountDataBase64: Buffer.alloc(57).toString("base64") }).reason, /length is invalid/);
});

test("enforces the same-slot address warm-up boundary", () => {
  const data = makeAltData({ lastExtendedSlot: 100n, startIndex: 2 });
  assert.match(verify({
    accountDataBase64: data,
    writableIndexes: [2],
    readonlyIndexes: []
  }).reason, /out of range or not warmed up/);
  const prior = verify({
    accountDataBase64: data,
    evaluationSlot: 101,
    contextSlot: 101,
    writableIndexes: [2],
    readonlyIndexes: []
  });
  assert.equal(prior.ok, true);
  assert.equal(prior.visibleAddressCount, 3);
});

test("rejects an ALT extension that is later than the evaluation slot", () => {
  assert.match(verify({
    accountDataBase64: makeAltData({ lastExtendedSlot: 101n }),
    contextSlot: 101,
    evaluationSlot: 100
  }).reason, /snapshot is newer/);
});

test("rejects stale snapshots and missing SlotHashes evidence", () => {
  assert.match(verify({ contextSlot: 1, evaluationSlot: 100 }).reason, /snapshot is stale/);
  assert.match(verify({ slotHashes: null }).reason, /SlotHashes evidence is required/);
});

test("accepts a deactivating table only while its deactivation slot remains recent", () => {
  const data = makeAltData({ deactivationSlot: 95n });
  assert.match(verify({ accountDataBase64: data, slotHashes: [] }).reason, /deactivated outside/);
  const result = verify({ accountDataBase64: data, slotHashes: [95] });
  assert.equal(result.ok, true);
  assert.equal(result.active, false);
});

test("accepts deactivation at the evaluation slot", () => {
  const result = verify({
    accountDataBase64: makeAltData({ deactivationSlot: 100n }),
    slotHashes: []
  });
  assert.equal(result.ok, true);
  assert.equal(result.active, false);
});

test("rejects invalid, duplicated, or unavailable selected indexes", () => {
  assert.match(verify({ writableIndexes: [3], readonlyIndexes: [] }).reason, /out of range or not warmed up/);
  assert.match(verify({ writableIndexes: [1], readonlyIndexes: [1] }).reason, /duplicated/);
  assert.match(verify({ writableIndexes: [-1], readonlyIndexes: [] }).reason, /out of range or not warmed up/);
});

test("rejects invalid metadata tags, padding, and address-count bounds", () => {
  const badTag = Buffer.from(makeAltData(), "base64");
  badTag[21] = 2;
  assert.match(verify({ accountDataBase64: badTag.toString("base64") }).reason, /authority option tag/);
  assert.match(verify({ accountDataBase64: makeAltData({ badPadding: true }) }).reason, /padding is not zero/);
  assert.match(verify({ accountDataBase64: makeAltData({ addressCount: 257, startIndex: 0 }) }).reason, /more than 256/);
});

test("rejects a last-extended start index larger than the address vector", () => {
  assert.match(verify({
    accountDataBase64: makeAltData({ startIndex: 4 }),
    evaluationSlot: 101,
    contextSlot: 101
  }).reason, /start index exceeds address count/);
});
