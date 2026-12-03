import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteGeyserStore } from "../geyser-readonly-sqlite-store.mjs";
import { createReadOnlyGeyserCollector } from "../geyser-readonly-collector.mjs";
import { normalizeHeliusLaserstreamV2Update } from "../helius-laserstream-event-normalizer.mjs";

const EPOCH = "helius-devnet-session-a";

function slotObservation(slot, parentSlot, key = `slot-${slot}`) {
  return {
    streamEpoch: EPOCH,
    sourceIdentity: { scheme: "provider.slot.v1", key },
    eventKind: "slot",
    slot,
    finalized: true,
    parentSlot,
    payload: { status: "finalized", slot }
  };
}

test("SQLite store rejects accessor, sparse, and cyclic payloads without invoking getters or writing", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-store-boundary-"));
  const databasePath = join(directory, "collector.sqlite");
  const store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
  let getterCalled = false;
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 50 });

    const accessor = slotObservation(51, 50, "slot-accessor");
    Object.defineProperty(accessor.payload, "hostile", {
      enumerable: true,
      get() { getterCalled = true; return "must-not-run"; }
    });
    await assert.rejects(store.commitObservation({
      observation: accessor,
      expectedCheckpoint: { streamEpoch: EPOCH, lastFinalizedSlot: 50 },
      nextCheckpoint: { streamEpoch: EPOCH, lastFinalizedSlot: 51 },
      expectedParentSlot: 50
    }), /accessors|plain payload/);
    assert.equal(getterCalled, false);

    const topLevelAccessor = slotObservation(51, 50, "slot-top-level-accessor");
    Object.defineProperty(topLevelAccessor, "streamEpoch", {
      enumerable: true,
      get() { getterCalled = true; return EPOCH; }
    });
    await assert.rejects(store.commitObservation({
      observation: topLevelAccessor,
      expectedCheckpoint: { streamEpoch: EPOCH, lastFinalizedSlot: 50 },
      nextCheckpoint: { streamEpoch: EPOCH, lastFinalizedSlot: 51 },
      expectedParentSlot: 50
    }), /accessors|hidden fields/);
    assert.equal(getterCalled, false);

    const sparse = slotObservation(51, 50, "slot-sparse");
    sparse.payload.items = new Array(1);
    await assert.rejects(store.commitObservation({
      observation: sparse,
      expectedCheckpoint: { streamEpoch: EPOCH, lastFinalizedSlot: 50 },
      nextCheckpoint: { streamEpoch: EPOCH, lastFinalizedSlot: 51 },
      expectedParentSlot: 50
    }), /dense|bounded/);

    const cyclic = slotObservation(51, 50, "slot-cyclic");
    cyclic.payload.self = cyclic.payload;
    await assert.rejects(store.commitObservation({
      observation: cyclic,
      expectedCheckpoint: { streamEpoch: EPOCH, lastFinalizedSlot: 50 },
      nextCheckpoint: { streamEpoch: EPOCH, lastFinalizedSlot: 51 },
      expectedParentSlot: 50
    }), /acyclic/);

    assert.deepEqual(await store.loadCheckpoint(), {
      streamEpoch: EPOCH,
      lastFinalizedSlot: 50
    });
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite Geyser store atomically persists observations and checkpoint across reopen", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-readonly-"));
  const databasePath = join(directory, "collector.sqlite");
  let store;
  try {
    store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
    assert.equal(await store.loadCheckpoint(), null);
    const anchor = await store.initializeCheckpoint({ lastFinalizedSlot: 40 });
    assert.deepEqual(anchor, { streamEpoch: EPOCH, lastFinalizedSlot: 40 });

    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    await collector.start();
    const first = await collector.ingest(slotObservation(41, 40));
    assert.equal(first.inserted, true);
    assert.equal(first.checkpoint.lastFinalizedSlot, 41);

    const replay = await collector.ingest(slotObservation(41, 40));
    assert.equal(replay.inserted, false);
    assert.equal(replay.duplicate, true);
    assert.equal(replay.checkpoint.lastFinalizedSlot, 41);
    await store.close();
    store = null;

    store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
    assert.deepEqual(await store.loadCheckpoint(), {
      streamEpoch: EPOCH,
      lastFinalizedSlot: 41
    });
    const restartedCollector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    await restartedCollector.start();
    const afterRestartReplay = await restartedCollector.ingest(slotObservation(41, 40));
    assert.equal(afterRestartReplay.inserted, false);
    assert.equal(afterRestartReplay.checkpoint.lastFinalizedSlot, 41);

    const next = await restartedCollector.ingest(slotObservation(42, 41));
    assert.equal(next.inserted, true);
    assert.equal(next.checkpoint.lastFinalizedSlot, 42);
  } finally {
    if (store) await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite Geyser store rejects identity collisions and parent gaps without partial writes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-readonly-"));
  const databasePath = join(directory, "collector.sqlite");
  const store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 70 });
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    await collector.start();
    await collector.ingest(slotObservation(71, 70));

    const collision = slotObservation(71, 70);
    collision.payload.status = "different-bytes";
    await assert.rejects(
      store.commitObservation({
        observation: collision,
        expectedCheckpoint: { streamEpoch: EPOCH, lastFinalizedSlot: 71 },
        nextCheckpoint: { streamEpoch: EPOCH, lastFinalizedSlot: 71 },
        expectedParentSlot: 70
      }),
      /identity collision/
    );

    await assert.rejects(
      collector.ingest(slotObservation(73, 72)),
      /continuity|transition/
    );
    assert.deepEqual(await store.loadCheckpoint(), {
      streamEpoch: EPOCH,
      lastFinalizedSlot: 71
    });
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite Geyser store keeps non-finalized observations from advancing the checkpoint", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-readonly-"));
  const databasePath = join(directory, "collector.sqlite");
  const store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 90 });
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    await collector.start();
    const result = await collector.ingest({
      streamEpoch: EPOCH,
      sourceIdentity: { scheme: "provider.account.v1", key: "account-update-1" },
      eventKind: "account",
      slot: 91,
      payload: { pubkey: "11111111111111111111111111111111", lamports: 1 }
    });
    assert.equal(result.inserted, true);
    assert.equal(result.checkpoint.lastFinalizedSlot, 90);
    assert.deepEqual(await store.loadCheckpoint(), {
      streamEpoch: EPOCH,
      lastFinalizedSlot: 90
    });
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});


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

test("SQLite finalized-slot reader rejects a persisted marker whose payload is not finalized", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-finalized-slot-marker-"));
  const databasePath = join(directory, "collector.sqlite");
  let store;
  let raw;
  try {
    store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
    await store.initializeCheckpoint({ lastFinalizedSlot: 119 });
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    await collector.start();
    await collector.ingest(finalizedSlotUpdate(120, 119));
    await store.close();
    store = null;

    // Simulate persisted-byte corruption while leaving the convenience
    // finalized flag and source identity key untouched.
    raw = new DatabaseSync(databasePath);
    const identityKey = JSON.stringify(["120", 2, "119", "44"]);
    const row = raw.prepare(
      "SELECT canonical_json AS canonicalJson FROM geyser_observations WHERE stream_epoch = ? AND identity_scheme = ? AND identity_key = ?"
    ).get(EPOCH, "helius.laserstream.v2.slot-status.v1", identityKey);
    assert.ok(row);
    const observation = JSON.parse(row.canonicalJson);
    observation.payload.status = 1;
    raw.prepare(
      "UPDATE geyser_observations SET canonical_json = ? WHERE stream_epoch = ? AND identity_scheme = ? AND identity_key = ?"
    ).run(JSON.stringify(observation), EPOCH, "helius.laserstream.v2.slot-status.v1", identityKey);
    raw.close();
    raw = null;

    store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
    await assert.rejects(
      store.loadFinalizedSlotTransactions(120),
      /identity does not match its finalized payload/
    );
  } finally {
    if (raw) raw.close();
    if (store) await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite finalized-slot reader returns only contiguous transactions with matching persisted identities", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-finalized-slot-"));
  const databasePath = join(directory, "collector.sqlite");
  const store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 119 });
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    await collector.start();
    await collector.ingest(finalizedSlotUpdate(120, 119));
    const first = transactionUpdate(120, 0, 3);
    const second = transactionUpdate(120, 1, 4);
    await collector.ingest(first);
    await collector.ingest(second);

    const result = await store.loadFinalizedSlotTransactions(120);
    assert.equal(result.slot, 120);
    assert.equal(result.parentSlot, 119);
    assert.equal(result.transactionCount, 2);
    assert.deepEqual(result.transactions.map(item => item.index), [0, 1]);
    assert.deepEqual(result.transactions.map(item => item.signature), [
      JSON.parse(first.sourceIdentity.key)[0],
      JSON.parse(second.sourceIdentity.key)[0]
    ]);
    assert.equal(result.providerEventCompletenessVerified, false);
    assert.equal(result.historicalAccountStateVerified, false);
    assert.equal(result.verified, false);
    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.transactions), true);
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite finalized-slot reader fails closed on missing markers, index gaps, and payload identity mismatch", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-finalized-slot-"));
  const databasePath = join(directory, "collector.sqlite");
  const store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 129 });
    await assert.rejects(store.loadFinalizedSlotTransactions(130), /exactly one.*finalized slot marker/);

    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    await collector.start();
    await collector.ingest(finalizedSlotUpdate(130, 129));
    await collector.ingest(transactionUpdate(130, 0, 5));
    await collector.ingest(transactionUpdate(130, 2, 6));
    await assert.rejects(store.loadFinalizedSlotTransactions(130), /contiguous/);

    await store.close();
  } finally {
    try { await store.close(); } catch {}
    await rm(directory, { recursive: true, force: true });
  }
});



test("SQLite backup preserves the committed WAL snapshot and refuses overwrite", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-backup-"));
  const databasePath = join(directory, "collector.sqlite");
  const backupPath = join(directory, "collector-backup.sqlite");
  let store;
  let backup;
  try {
    store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
    await store.initializeCheckpoint({ lastFinalizedSlot: 159 });
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    await collector.start();
    await collector.ingest(finalizedSlotUpdate(160, 159));
    const transaction = transactionUpdate(160, 0, 9);
    await collector.ingest(transaction);

    await store.backupTo(backupPath);
    backup = createSqliteGeyserStore({ databasePath: backupPath, streamEpoch: EPOCH });
    assert.deepEqual(await backup.loadCheckpoint(), {
      streamEpoch: EPOCH,
      lastFinalizedSlot: 160
    });
    const restored = await backup.loadFinalizedSlotTransactions(160);
    assert.equal(restored.transactionCount, 1);
    assert.equal(restored.transactions[0].signature, JSON.parse(transaction.sourceIdentity.key)[0]);

    await assert.rejects(store.backupTo(backupPath), /already exists/);
    await assert.rejects(store.backupTo(databasePath), /must differ/);
  } finally {
    if (backup) await backup.close();
    if (store) await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite finalized-slot reader rejects a transaction payload whose signature differs from its source identity", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-finalized-slot-"));
  const databasePath = join(directory, "collector.sqlite");
  const store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 139 });
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    await collector.start();
    await collector.ingest(finalizedSlotUpdate(140, 139));
    const tampered = transactionUpdate(140, 0, 7);
    tampered.payload.transaction.signature = Buffer.alloc(64, 8).toString("base64");
    await store.commitObservation({
      observation: tampered,
      expectedCheckpoint: { streamEpoch: EPOCH, lastFinalizedSlot: 140 },
      nextCheckpoint: { streamEpoch: EPOCH, lastFinalizedSlot: 140 },
      expectedParentSlot: null
    });
    await assert.rejects(store.loadFinalizedSlotTransactions(140), /payload does not match its signature/);
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});


test("SQLite durable store rejects in-memory databases before opening them", () => {
  assert.throws(
    () => createSqliteGeyserStore({ databasePath: ":memory:", streamEpoch: EPOCH }),
    /file-backed database|:memory:/
  );
});

test("SQLite durable store exposes only verified WAL and FULL synchronous settings", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-durability-config-"));
  const databasePath = join(directory, "collector.sqlite");
  const store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
  try {
    assert.deepEqual(store.durability, {
      journalMode: "wal",
      synchronous: 2
    });
    assert.equal(Object.isFrozen(store.durability), true);
    await store.initializeCheckpoint({ lastFinalizedSlot: 10 });
    assert.deepEqual(await store.loadCheckpoint(), {
      streamEpoch: EPOCH,
      lastFinalizedSlot: 10
    });
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
