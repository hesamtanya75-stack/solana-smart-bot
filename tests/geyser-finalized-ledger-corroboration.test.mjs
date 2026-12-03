import test from "node:test";
import assert from "node:assert/strict";
import { corroborateFinalizedSlot } from "../geyser-finalized-ledger-corroboration.mjs";

const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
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
          observedGenesisHash: matched ? GENESIS : "wrong-genesis",
          matched
        };
      },
      async getFinalizedBlock(slot) {
        calls.push("block:" + slot);
        return block || {
          slot: 501,
          parentSlot: 500,
          blockhash: "block-hash-501",
          previousBlockhash: "block-hash-500",
          transactions: [SIG_A, SIG_B]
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

test("verifies cluster identity before fetching and comparing the finalized archive block", async () => {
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
      blockhash: "block-hash-501",
      previousBlockhash: "block-hash-500",
      transactions: [SIG_B, SIG_A]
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
