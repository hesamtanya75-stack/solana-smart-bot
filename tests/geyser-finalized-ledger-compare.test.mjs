import test from "node:test";
import assert from "node:assert/strict";
import { compareFinalizedSlotTransactions } from "../geyser-finalized-ledger-compare.mjs";

const HASH_A = "1".repeat(32);
const HASH_B = "1".repeat(31) + "2";
const SIG_A = "1".repeat(64);
const SIG_B = "1".repeat(63) + "2";

function input(overrides = {}) {
  return {
    expectedGenesisHash: HASH_A,
    observedGenesisHash: HASH_A,
    streamSourceId: "helius-laserstream-devnet",
    archiveSourceId: "independent-archive-rpc",
    finalizedSlot: 501,
    finalizedParentSlot: 500,
    streamTransactions: [
      { signature: SIG_A, slot: 501, index: 0 },
      { signature: SIG_B, slot: 501, index: 1 }
    ],
    archiveBlock: {
      slot: 501,
      parentSlot: 500,
      blockhash: HASH_A,
      previousBlockhash: HASH_B,
      transactions: [SIG_A, SIG_B]
    },
    ...overrides
  };
}

test("matches an exact ordered finalized-slot transaction list without asserting trust", () => {
  const result = compareFinalizedSlotTransactions(input());
  assert.equal(result.matched, true);
  assert.equal(result.transactionCount, 2);
  assert.deepEqual(result.mismatches, []);
  assert.equal(result.sourceIndependenceVerified, false);
  assert.equal(result.providerEventCompletenessVerified, false);
  assert.equal(result.historicalAccountStateVerified, false);
  assert.equal(result.verified, false);
});

test("fails closed when the archive reports a different cluster genesis", () => {
  const result = compareFinalizedSlotTransactions(input({ observedGenesisHash: HASH_B }));
  assert.equal(result.matched, false);
  assert.deepEqual(result.mismatches, ["cluster-genesis-mismatch"]);
});

test("does not treat identical source identifiers as independent corroboration", () => {
  const result = compareFinalizedSlotTransactions(input({ archiveSourceId: "helius-laserstream-devnet" }));
  assert.equal(result.matched, false);
  assert.ok(result.mismatches.includes("source-identifiers-not-distinct"));
  assert.equal(result.sourceIndependenceVerified, false);
});

test("detects transaction count differences", () => {
  const result = compareFinalizedSlotTransactions(input({
    archiveBlock: {
      ...input().archiveBlock,
      transactions: [SIG_A]
    }
  }));
  assert.equal(result.matched, false);
  assert.ok(result.mismatches.includes("transaction-count-mismatch"));
});

test("detects ordered signature differences", () => {
  const result = compareFinalizedSlotTransactions(input({
    archiveBlock: {
      ...input().archiveBlock,
      transactions: [SIG_B, SIG_A]
    }
  }));
  assert.equal(result.matched, false);
  assert.ok(result.mismatches.includes("transaction-signature-order-mismatch:0"));
});

test("rejects non-contiguous stream transaction indices", () => {
  assert.throws(() => compareFinalizedSlotTransactions(input({
    streamTransactions: [
      { signature: SIG_A, slot: 501, index: 1 },
      { signature: SIG_B, slot: 501, index: 2 }
    ]
  })), /contiguous ordered block position/);
});

test("rejects archive slot or parent mismatch", () => {
  assert.throws(() => compareFinalizedSlotTransactions(input({
    archiveBlock: { ...input().archiveBlock, parentSlot: 499 }
  })), /archive block slot or parent/);
});

test("rejects malformed genesis and archive block hashes", () => {
  assert.throws(() => compareFinalizedSlotTransactions(input({
    expectedGenesisHash: "not-a-32-byte-hash"
  })), /exactly 32 bytes/);
  assert.throws(() => compareFinalizedSlotTransactions(input({
    archiveBlock: { ...input().archiveBlock, blockhash: "not-a-32-byte-hash" }
  })), /exactly 32 bytes/);
});

test("rejects malformed transaction signatures", () => {
  assert.throws(() => compareFinalizedSlotTransactions(input({
    streamTransactions: [{ signature: "not-base58!", slot: 501, index: 0 }]
  })), /non-base58|exactly 64 bytes/);
});

test("rejects invalid finalized parent ordering", () => {
  assert.throws(() => compareFinalizedSlotTransactions(input({
    finalizedParentSlot: 501
  })), /lower than finalizedSlot/);
});
