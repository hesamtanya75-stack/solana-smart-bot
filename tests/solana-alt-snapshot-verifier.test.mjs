import test from "node:test";
import assert from "node:assert/strict";
import { AddressLookupTableAccount, PublicKey } from "@solana/web3.js";
import { verifyAddressLookupTableSnapshot } from "../solana-alt-snapshot-verifier.js";

const key = new PublicKey("AddressLookupTab1e1111111111111111111111111");
const addressA = new PublicKey("SysvarC1ock11111111111111111111111111111111");
const addressB = new PublicKey("SysvarRent111111111111111111111111111111111");
const ACTIVE = (1n << 64n) - 1n;

function table({ deactivationSlot = ACTIVE, lastExtendedSlot = 10, addresses = [addressA, addressB] } = {}) {
  return new AddressLookupTableAccount({
    key,
    state: {
      deactivationSlot,
      lastExtendedSlot,
      lastExtendedSlotStartIndex: 0,
      authority: undefined,
      addresses
    }
  });
}

function verify(overrides = {}) {
  return verifyAddressLookupTableSnapshot({
    lookupTableAccount: table(),
    expectedLookupTableKey: key,
    contextSlot: 120,
    simulationSlot: 115,
    requestedIndexes: [0, 1],
    ...overrides
  });
}

test("accepts an active decoded table snapshot fetched at or after the simulation slot", () => {
  const result = verify();
  assert.equal(result.ok, true);
  assert.equal(result.lookupTableFreshnessVerified, false);
  assert.equal(result.lookupTableSlotConsistencyVerified, true);
  assert.equal(result.lookupTableDeactivationStateChecked, true);
  assert.equal(result.lookupTableDeactivationVerified, false);
  assert.equal(result.lookupTableAccountOwnerVerified, false);
  assert.equal(result.canonicalAccountDataVerified, false);
  assert.deepEqual(result.resolvedAddresses, [addressA.toBase58(), addressB.toBase58()]);
  assert.equal(result.authorization, false);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});

test("rejects a missing, malformed, or mismatched lookup-table account", () => {
  const otherKey = new PublicKey("SysvarRent111111111111111111111111111111111");
  for (const result of [
    verify({ lookupTableAccount: null }),
    verify({ expectedLookupTableKey: otherKey })
  ]) {
    assert.equal(result.ok, false);
    assert.equal(result.lookupTableFreshnessVerified, false);
    assert.equal(result.authorization, false);
  }
});

test("rejects an RPC snapshot older than the simulation slot", () => {
  const result = verify({ contextSlot: 114 });
  assert.equal(result.ok, false);
  assert.match(result.reason, /older than/);
});

test("rejects deactivated and deactivating lookup tables", () => {
  const result = verify({ lookupTableAccount: table({ deactivationSlot: 119n }) });
  assert.equal(result.ok, false);
  assert.match(result.reason, /Deactivated or deactivating/);
});

test("rejects tables extended in the simulation slot or a later slot", () => {
  for (const lastExtendedSlot of [115, 116]) {
    const result = verify({ lookupTableAccount: table({ lastExtendedSlot }) });
    assert.equal(result.ok, false);
    assert.match(result.reason, /extended at or after/);
  }
});

test("rejects duplicate, absent, malformed, or empty requested indexes", () => {
  for (const requestedIndexes of [[], [0, 0], [2], [-1], [1.5], [256]]) {
    const result = verify({ requestedIndexes });
    assert.equal(result.ok, false);
    assert.equal(result.authorization, false);
  }
});

test("rejects invalid slot metadata and malformed table state", () => {
  for (const [contextSlot, simulationSlot] of [[-1, 1], [1.5, 1], [1, -1], [1, 2]]) {
    const result = verify({ contextSlot, simulationSlot });
    assert.equal(result.ok, false);
  }
  const malformed = new AddressLookupTableAccount({
    key,
    state: {
      deactivationSlot: ACTIVE,
      lastExtendedSlot: -1,
      lastExtendedSlotStartIndex: 0,
      authority: undefined,
      addresses: [addressA]
    }
  });
  assert.equal(verify({ lookupTableAccount: malformed }).ok, false);
});

test("fails closed if a requested address entry is not a PublicKey", () => {
  const malformed = new AddressLookupTableAccount({
    key,
    state: {
      deactivationSlot: ACTIVE,
      lastExtendedSlot: 10,
      lastExtendedSlotStartIndex: 0,
      authority: undefined,
      addresses: ["not-a-public-key"]
    }
  });
  const result = verify({ lookupTableAccount: malformed, requestedIndexes: [0] });
  assert.equal(result.ok, false);
  assert.equal(result.resolvedAddresses, undefined);
});
