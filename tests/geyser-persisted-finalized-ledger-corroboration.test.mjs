import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteGeyserStore } from "../geyser-readonly-sqlite-store.mjs";
import { createReadOnlyGeyserCollector } from "../geyser-readonly-collector.mjs";
import { normalizeHeliusLaserstreamV2Update } from "../helius-laserstream-event-normalizer.mjs";
import { corroboratePersistedFinalizedSlot } from "../geyser-finalized-ledger-corroboration.mjs";

const EPOCH = "helius-devnet-session-persisted-corroboration";
const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const BLOCK_HASH = "1".repeat(32);
const PARENT_HASH = "1".repeat(31) + "2";

function finalizedSlotUpdate(slot, parent) {
  return normalizeHeliusLaserstreamV2Update({
    filters: [],
    createdAt: null,
    slot: { slot: String(slot), parent: String(parent), status: 2, bankId: "44" },
    account: undefined,
    transaction: undefined,
    transactionStatus: undefined,
    block: undefined,
    blockMeta: undefined,
    entry: undefined,
    ping: undefined,
    pong: undefined,
    blockFooter: undefined,
    entryUpdateParent: undefined
  }, { streamEpoch: EPOCH });
}

function transactionUpdate(slot, index, byteValue) {
  return normalizeHeliusLaserstreamV2Update({
    filters: ["watched-transactions"],
    createdAt: null,
    transaction: {
      slot: String(slot),
      bankId: "44",
      transaction: {
        signature: Buffer.alloc(64, byteValue),
        isVote: false,
        index: String(index),
        transaction: { message: { accountKeys: [] } },
        meta: { fee: "5000", err: null }
      }
    },
    account: undefined,
    slot: undefined,
    transactionStatus: undefined,
    block: undefined,
    blockMeta: undefined,
    entry: undefined,
    ping: undefined,
    pong: undefined,
    blockFooter: undefined,
    entryUpdateParent: undefined
  }, { streamEpoch: EPOCH });
}

async function setupStore({ slot = 120, indexes = [0, 1], seedMarker = true } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "geyser-persisted-corroboration-"));
  const store = createSqliteGeyserStore({
    databasePath: join(directory, "collector.sqlite"),
    streamEpoch: EPOCH
  });
  await store.initializeCheckpoint({ lastFinalizedSlot: slot - 1 });
  const transactions = indexes.map((index, position) => transactionUpdate(slot, index, position + 3));
  if (seedMarker) {
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    await collector.start();
    await collector.ingest(finalizedSlotUpdate(slot, slot - 1));
    for (const transaction of transactions) await collector.ingest(transaction);
  }
  return { directory, store, transactions };
}

function archiveClientFor(slot, parentSlot, signatures, { sourceId = "archive-provider-test", reverse = false } = {}) {
  const calls = [];
  const ordered = reverse ? [...signatures].reverse() : signatures;
  return {
    calls,
    client: {
      status: { sourceId },
      async verifyClusterIdentity() {
        calls.push("identity");
        return {
          matched: true,
          expectedGenesisHash: GENESIS,
          observedGenesisHash: GENESIS
        };
      },
      async getFinalizedBlock(requestedSlot) {
        calls.push("block:" + requestedSlot);
        return {
          slot,
          parentSlot,
          blockhash: BLOCK_HASH,
          previousBlockhash: PARENT_HASH,
          transactions: ordered,
          sourceId,
          commitment: "finalized"
        };
      }
    }
  };
}

function signaturesFrom(observations) {
  return observations.map(observation => JSON.parse(observation.sourceIdentity.key)[0]);
}

test("corroborates the persisted SQLite transaction list without promoting trust flags", async () => {
  const { directory, store, transactions } = await setupStore();
  const archive = archiveClientFor(120, 119, signaturesFrom(transactions));
  try {
    const result = await corroboratePersistedFinalizedSlot({
      store,
      archiveClient: archive.client,
      expectedGenesisHash: GENESIS,
      streamSourceId: "helius-laserstream-devnet",
      finalizedSlot: 120
    });

    assert.deepEqual(archive.calls, ["identity", "block:120"]);
    assert.equal(result.matched, true);
    assert.equal(result.slot, 120);
    assert.equal(result.parentSlot, 119);
    assert.equal(result.transactionCount, 2);
    assert.equal(result.streamEvidencePersisted, true);
    assert.equal(result.streamEvidenceTransactionCount, 2);
    assert.equal(result.sourceIndependenceVerified, false);
    assert.equal(result.providerEventCompletenessVerified, false);
    assert.equal(result.historicalAccountStateVerified, false);
    assert.equal(result.verified, false);
    assert.equal(Object.isFrozen(result), true);
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("does not silently omit transaction rows with an unsupported source identity scheme", async () => {
  const { directory, store } = await setupStore();
  const checkpoint = await store.loadCheckpoint();
  const archive = archiveClientFor(120, 119, []);
  try {
    await store.commitObservation({
      observation: {
        streamEpoch: EPOCH,
        sourceIdentity: { scheme: "other.transaction.v1", key: "unexpected-transaction-120" },
        eventKind: "transaction",
        slot: 120,
        payload: { transaction: { index: "2" } }
      },
      expectedCheckpoint: checkpoint,
      nextCheckpoint: checkpoint,
      expectedParentSlot: null
    });

    await assert.rejects(corroboratePersistedFinalizedSlot({
      store,
      archiveClient: archive.client,
      expectedGenesisHash: GENESIS,
      streamSourceId: "helius-laserstream-devnet",
      finalizedSlot: 120
    }), /unsupported identity scheme/);
    assert.deepEqual(archive.calls, []);
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("does not contact archive when the persisted finalized marker is missing", async () => {
  const { directory, store } = await setupStore({ seedMarker: false });
  const archive = archiveClientFor(120, 119, []);
  try {
    await assert.rejects(corroboratePersistedFinalizedSlot({
      store,
      archiveClient: archive.client,
      expectedGenesisHash: GENESIS,
      streamSourceId: "helius-laserstream-devnet",
      finalizedSlot: 120
    }), /exactly one.*finalized slot marker/);
    assert.deepEqual(archive.calls, []);
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("does not contact archive when persisted transaction indexes contain a gap", async () => {
  const { directory, store } = await setupStore({ indexes: [0, 2] });
  const archive = archiveClientFor(120, 119, []);
  try {
    await assert.rejects(corroboratePersistedFinalizedSlot({
      store,
      archiveClient: archive.client,
      expectedGenesisHash: GENESIS,
      streamSourceId: "helius-laserstream-devnet",
      finalizedSlot: 120
    }), /contiguous/);
    assert.deepEqual(archive.calls, []);
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("returns an explicit mismatch when the archive order differs from persisted SQLite evidence", async () => {
  const { directory, store, transactions } = await setupStore();
  const archive = archiveClientFor(120, 119, signaturesFrom(transactions), { reverse: true });
  try {
    const result = await corroboratePersistedFinalizedSlot({
      store,
      archiveClient: archive.client,
      expectedGenesisHash: GENESIS,
      streamSourceId: "helius-laserstream-devnet",
      finalizedSlot: 120
    });
    assert.equal(result.matched, false);
    assert.ok(result.mismatches.includes("transaction-signature-order-mismatch:0"));
    assert.equal(result.streamEvidencePersisted, true);
    assert.equal(result.verified, false);
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
