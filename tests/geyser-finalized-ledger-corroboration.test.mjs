import test from "node:test";
import assert from "node:assert/strict";
import { corroborateFinalizedSlot } from "../geyser-finalized-ledger-corroboration.mjs";

const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const BLOCK_HASH = "1".repeat(32);
const PARENT_HASH = "1".repeat(31) + "2";
const SIG_A = "1".repeat(64);
const SIG_B = "1".repeat(63) + "2";

function makeClient({ sourceId = "archive-provider-a", matched = true, block } = {}) {
  const calls = [];
  return {
    calls,
    client: {
      status: { sourceId },
      async verifyClusterIdentity() {
        calls.push("identity");
        return {
          expectedGenesisHash: GENESIS,
          observedGenesisHash: matched ? GENESIS : "1".repeat(31) + "2",
          matched
        };
      },
      async getFinalizedBlock(slot) {
        calls.push("block:" + slot);
        return block || {
          slot: 501,
          parentSlot: 500,
          blockhash: BLOCK_HASH,
          previousBlockhash: PARENT_HASH,
          transactions: [SIG_A, SIG_B],
          sourceId,
          commitment: "finalized"
        };
      }
    }
  };
}

function args(archiveClient) {
  return {
    archiveClient,
    expectedGenesisHash: GENESIS,
    streamSourceId: "helius-laserstream-devnet",
    finalizedSlot: 501,
    finalizedParentSlot: 500,
    streamTransactions: [
      { signature: SIG_A, slot: 501, index: 0 },
      { signature: SIG_B, slot: 501, index: 1 }
    ]
  };
}

test("verifies cluster identity and binds finalized block evidence to the configured archive source", async () => {
  const fake = makeClient();
  const result = await corroborateFinalizedSlot(args(fake.client));
  assert.deepEqual(fake.calls, ["identity", "block:501"]);
  assert.equal(result.matched, true);
  assert.equal(result.archiveClusterIdentityMatched, true);
  assert.equal(result.sourceIndependenceVerified, false);
  assert.equal(result.providerEventCompletenessVerified, false);
  assert.equal(result.historicalAccountStateVerified, false);
  assert.equal(result.verified, false);
});

test("fails closed and does not fetch a block when archive cluster identity mismatches", async () => {
  const fake = makeClient({ matched: false });
  await assert.rejects(corroborateFinalizedSlot(args(fake.client)), /identity verification/);
  assert.deepEqual(fake.calls, ["identity"]);
});

test("rejects a block whose source identity differs from the configured archive client", async () => {
  const fake = makeClient({
    block: {
      slot: 501,
      parentSlot: 500,
      blockhash: BLOCK_HASH,
      previousBlockhash: PARENT_HASH,
      transactions: [SIG_A, SIG_B],
      sourceId: "different-archive-source",
      commitment: "finalized"
    }
  });
  await assert.rejects(corroborateFinalizedSlot(args(fake.client)), /source identity/);
  assert.deepEqual(fake.calls, ["identity", "block:501"]);
});

test("rejects archive evidence without an explicit finalized commitment", async () => {
  const fake = makeClient({
    block: {
      slot: 501,
      parentSlot: 500,
      blockhash: BLOCK_HASH,
      previousBlockhash: PARENT_HASH,
      transactions: [SIG_A, SIG_B],
      sourceId: "archive-provider-a",
      commitment: "confirmed"
    }
  });
  await assert.rejects(corroborateFinalizedSlot(args(fake.client)), /not explicitly finalized/);
});

test("reports matching signatures but refuses same-source corroboration", async () => {
  const fake = makeClient({ sourceId: "helius-laserstream-devnet" });
  const result = await corroborateFinalizedSlot(args(fake.client));
  assert.equal(result.matched, false);
  assert.ok(result.mismatches.includes("source-identifiers-not-distinct"));
  assert.equal(result.verified, false);
});

test("returns transaction mismatch evidence without promoting trust", async () => {
  const fake = makeClient({
    block: {
      slot: 501,
      parentSlot: 500,
      blockhash: BLOCK_HASH,
      previousBlockhash: PARENT_HASH,
      transactions: [SIG_B, SIG_A],
      sourceId: "archive-provider-a",
      commitment: "finalized"
    }
  });
  const result = await corroborateFinalizedSlot(args(fake.client));
  assert.equal(result.matched, false);
  assert.ok(result.mismatches.includes("transaction-signature-order-mismatch:0"));
  assert.equal(result.verified, false);
});

test("requires a configured archive client", async () => {
  await assert.rejects(corroborateFinalizedSlot(args(null)), /archive RPC client/);
});
