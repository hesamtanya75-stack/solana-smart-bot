import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { createSqliteGeyserStore } from "../geyser-readonly-sqlite-store.mjs";
import { createReadOnlyGeyserCollector } from "../geyser-readonly-collector.mjs";
import {
  createSqliteGeyserBackup,
  restoreSqliteGeyserDatabase,
  verifySqliteGeyserDatabase
} from "../geyser-readonly-sqlite-backup.mjs";

const EPOCH = "helius-devnet-session-backup-test";

function slotObservation(slot, parentSlot, key = "slot-" + slot) {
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

test("SQLite online backup verifies integrity and restores checkpoint and identities intact", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-backup-"));
  const sourcePath = join(directory, "source.sqlite");
  const backupPath = join(directory, "backup.sqlite");
  const restoredPath = join(directory, "restored.sqlite");
  let store;
  let restored;
  try {
    store = createSqliteGeyserStore({ databasePath: sourcePath, streamEpoch: EPOCH });
    await store.initializeCheckpoint({ lastFinalizedSlot: 40 });
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    await collector.start();
    await collector.ingest(slotObservation(41, 40));

    const backup = await createSqliteGeyserBackup({ store, backupPath, streamEpoch: EPOCH });
    assert.equal(backup.ok, true);
    assert.equal(backup.integrityCheck, "ok");
    assert.equal(backup.foreignKeyViolations, 0);
    assert.equal(backup.observationCount, 1);
    assert.deepEqual(backup.checkpoint, { streamEpoch: EPOCH, lastFinalizedSlot: 41 });

    const report = await restoreSqliteGeyserDatabase({
      backupPath, databasePath: restoredPath, streamEpoch: EPOCH
    });
    assert.equal(report.ok, true);
    assert.equal(report.observationCount, 1);
    assert.equal(report.checkpoint.lastFinalizedSlot, 41);

    restored = createSqliteGeyserStore({ databasePath: restoredPath, streamEpoch: EPOCH });
    const restoredCollector = createReadOnlyGeyserCollector({ store: restored, streamEpoch: EPOCH });
    await restoredCollector.start();
    const replay = await restoredCollector.ingest(slotObservation(41, 40));
    assert.equal(replay.inserted, false);
    assert.equal(replay.checkpoint.lastFinalizedSlot, 41);
    const next = await restoredCollector.ingest(slotObservation(42, 41));
    assert.equal(next.inserted, true);
    assert.equal(next.checkpoint.lastFinalizedSlot, 42);
  } finally {
    if (restored) await restored.close();
    if (store) await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite verification rejects a tampered checkpoint and restore never overwrites", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-integrity-"));
  const databasePath = join(directory, "source.sqlite");
  const backupPath = join(directory, "backup.sqlite");
  const store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 8 });
    await createSqliteGeyserBackup({ store, backupPath, streamEpoch: EPOCH });
    await assert.rejects(
      restoreSqliteGeyserDatabase({ backupPath, databasePath, streamEpoch: EPOCH }),
      /EEXIST/
    );
    const tampered = new DatabaseSync(backupPath);
    try {
      tampered.exec("PRAGMA ignore_check_constraints = ON; UPDATE geyser_checkpoints SET last_finalized_slot = -1;");
    } finally {
      tampered.close();
    }
    assert.throws(
      () => verifySqliteGeyserDatabase(backupPath, { streamEpoch: EPOCH }),
      /valid checkpoint/
    );
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite crash recovery rolls back an interrupted uncommitted event-plus-checkpoint transaction", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-crash-"));
  const databasePath = join(directory, "collector.sqlite");
  let store;
  try {
    store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
    await store.initializeCheckpoint({ lastFinalizedSlot: 100 });
    await store.close();
    store = null;

    const script = [
      'const { DatabaseSync } = require("node:sqlite");',
      'const db = new DatabaseSync(process.argv[1]);',
      'db.exec("BEGIN IMMEDIATE");',
      'db.prepare("INSERT INTO geyser_observations (stream_epoch, identity_scheme, identity_key, canonical_json, event_kind, slot) VALUES (?, ?, ?, ?, ?, ?)").run("' + EPOCH + '", "provider.slot.v1", "slot-101", \'{"slot":101}\', "slot", 101);',
      'db.prepare("UPDATE geyser_checkpoints SET last_finalized_slot = 101 WHERE stream_epoch = ?").run("' + EPOCH + '");',
      'process.exit(71);'
    ].join("\n");
    const child = spawnSync(process.execPath, ["--experimental-sqlite", "-e", script, databasePath], {
      encoding: "utf8"
    });
    assert.equal(child.status, 71, child.stderr);

    store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
    assert.deepEqual(await store.loadCheckpoint(), {
      streamEpoch: EPOCH, lastFinalizedSlot: 100
    });
    const report = verifySqliteGeyserDatabase(databasePath, { streamEpoch: EPOCH });
    assert.equal(report.ok, true);
    assert.equal(report.observationCount, 0);
    assert.equal(report.checkpoint.lastFinalizedSlot, 100);
  } finally {
    if (store) await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});


test("SQLite write failure after observation insert rolls back event and checkpoint atomically", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-write-failure-"));
  const databasePath = join(directory, "collector.sqlite");
  const store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
  let faultDb;
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 100 });
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    await collector.start();

    faultDb = new DatabaseSync(databasePath);
    faultDb.exec(`
      CREATE TRIGGER inject_checkpoint_write_failure
      BEFORE UPDATE ON geyser_checkpoints
      BEGIN
        SELECT RAISE(ABORT, 'injected storage full');
      END;
    `);

    await assert.rejects(
      collector.ingest(slotObservation(101, 100)),
      /injected storage full/
    );
    faultDb.exec("DROP TRIGGER inject_checkpoint_write_failure");
    const afterFailure = verifySqliteGeyserDatabase(databasePath, { streamEpoch: EPOCH });
    assert.equal(afterFailure.observationCount, 0);
    assert.equal(afterFailure.checkpoint.lastFinalizedSlot, 100);
    // The collector quarantines itself after a durable-store error. Recovery
    // requires a fresh collector instance after the operator resolves the fault.
    const recoveredCollector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    await recoveredCollector.start();
    const recovered = await recoveredCollector.ingest(slotObservation(101, 100));
    assert.equal(recovered.inserted, true);
    assert.equal(recovered.checkpoint.lastFinalizedSlot, 101);
  } finally {
    if (faultDb) faultDb.close();
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite process termination immediately after COMMIT preserves event and checkpoint together", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-committed-crash-"));
  const databasePath = join(directory, "collector.sqlite");
  let store;
  try {
    const script = `
      (async () => {
        const { createSqliteGeyserStore } = await import("./geyser-readonly-sqlite-store.mjs");
        const epoch = ${JSON.stringify(EPOCH)};
        const store = createSqliteGeyserStore({ databasePath: process.argv[1], streamEpoch: epoch });
        await store.initializeCheckpoint({ lastFinalizedSlot: 100 });
        await store.commitObservation({
          observation: {
            streamEpoch: epoch,
            sourceIdentity: { scheme: "provider.slot.v1", key: "slot-101-committed" },
            eventKind: "slot",
            slot: 101,
            finalized: true,
            parentSlot: 100,
            payload: { status: "finalized", slot: 101 }
          },
          expectedCheckpoint: { streamEpoch: epoch, lastFinalizedSlot: 100 },
          nextCheckpoint: { streamEpoch: epoch, lastFinalizedSlot: 101 },
          expectedParentSlot: 100
        });
        process.exit(72);
      })().catch(error => { console.error(error); process.exit(1); });
    `;
    const child = spawnSync(process.execPath, ["--experimental-sqlite", "-e", script, databasePath], {
      encoding: "utf8"
    });
    assert.equal(child.status, 72, child.stderr);

    store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
    assert.deepEqual(await store.loadCheckpoint(), {
      streamEpoch: EPOCH, lastFinalizedSlot: 101
    });
    const report = verifySqliteGeyserDatabase(databasePath, { streamEpoch: EPOCH });
    assert.equal(report.ok, true);
    assert.equal(report.observationCount, 1);
    assert.equal(report.checkpoint.lastFinalizedSlot, 101);
  } finally {
    if (store) await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});


test("SQLite max_page_count disk-full simulation rolls back observation and checkpoint", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-disk-full-"));
  const databasePath = join(directory, "collector.sqlite");
  const store = createSqliteGeyserStore({
    databasePath,
    streamEpoch: EPOCH,
    maxPageCount: 6
  });
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 100 });
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    await collector.start();

    await assert.rejects(
      collector.ingest({
        streamEpoch: EPOCH,
        sourceIdentity: { scheme: "provider.slot.v1", key: "slot-101-large" },
        eventKind: "slot",
        slot: 101,
        finalized: true,
        parentSlot: 100,
        payload: { status: "finalized", data: "x".repeat(100_000) }
      }),
      /database or disk is full/
    );

    const report = verifySqliteGeyserDatabase(databasePath, { streamEpoch: EPOCH });
    assert.equal(report.ok, true);
    assert.equal(report.observationCount, 0);
    assert.equal(report.checkpoint.lastFinalizedSlot, 100);
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});


test("SQLite backup verification rejects a schema missing source-identity uniqueness", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-schema-contract-"));
  const databasePath = join(directory, "source.sqlite");
  const backupPath = join(directory, "backup.sqlite");
  const store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 12 });
    await createSqliteGeyserBackup({ store, backupPath, streamEpoch: EPOCH });

    const tampered = new DatabaseSync(backupPath);
    try {
      tampered.exec(`
        PRAGMA foreign_keys = OFF;
        ALTER TABLE geyser_observations RENAME TO geyser_observations_original;
        CREATE TABLE geyser_observations (
          stream_epoch TEXT NOT NULL,
          identity_scheme TEXT NOT NULL,
          identity_key TEXT NOT NULL,
          canonical_json TEXT NOT NULL,
          event_kind TEXT NOT NULL CHECK (event_kind IN ('account', 'transaction', 'slot')),
          slot INTEGER NOT NULL CHECK (slot >= 1)
        );
        DROP TABLE geyser_observations_original;
      `);
    } finally {
      tampered.close();
    }

    assert.throws(
      () => verifySqliteGeyserDatabase(backupPath, { streamEpoch: EPOCH }),
      /source-identity uniqueness/
    );
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite backup verification rejects unexpected triggers on collector tables", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-schema-trigger-"));
  const databasePath = join(directory, "source.sqlite");
  const backupPath = join(directory, "backup.sqlite");
  const store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 12 });
    await createSqliteGeyserBackup({ store, backupPath, streamEpoch: EPOCH });

    const tampered = new DatabaseSync(backupPath);
    try {
      tampered.exec(`
        CREATE TRIGGER unexpected_checkpoint_trigger
        AFTER UPDATE ON geyser_checkpoints
        BEGIN
          SELECT 1;
        END;
      `);
    } finally {
      tampered.close();
    }

    assert.throws(
      () => verifySqliteGeyserDatabase(backupPath, { streamEpoch: EPOCH }),
      /unexpected triggers/
    );
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});


test("SQLite restore includes committed WAL pages that are not checkpointed into the main database file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "geyser-restore-wal-"));
  const databasePath = join(directory, "source.sqlite");
  const backupPath = join(directory, "backup.sqlite");
  const restoredPath = join(directory, "restored.sqlite");
  const store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
  let walWriter;
  let restored;
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 12 });
    await createSqliteGeyserBackup({ store, backupPath, streamEpoch: EPOCH });

    // Leave a committed transaction in the source WAL without checkpointing
    // it into the main database file. A plain copyFile() would omit this data.
    walWriter = new DatabaseSync(backupPath);
    walWriter.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;");
    walWriter.exec("BEGIN IMMEDIATE");
    walWriter.prepare(
      "INSERT INTO geyser_observations (stream_epoch, identity_scheme, identity_key, canonical_json, event_kind, slot) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(EPOCH, "provider.slot.v1", "slot-13", JSON.stringify(slotObservation(13, 12)), "slot", 13);
    walWriter.prepare(
      "UPDATE geyser_checkpoints SET last_finalized_slot = 13 WHERE stream_epoch = ?"
    ).run(EPOCH);
    walWriter.exec("COMMIT");

    const restoredReport = await restoreSqliteGeyserDatabase({
      backupPath, databasePath: restoredPath, streamEpoch: EPOCH
    });
    assert.equal(restoredReport.observationCount, 1);
    assert.equal(restoredReport.checkpoint.lastFinalizedSlot, 13);
    assert.deepEqual(restoredReport.sourceCheckpoint, {
      streamEpoch: EPOCH, lastFinalizedSlot: 13
    });

    restored = createSqliteGeyserStore({ databasePath: restoredPath, streamEpoch: EPOCH });
    assert.deepEqual(await restored.loadCheckpoint(), {
      streamEpoch: EPOCH, lastFinalizedSlot: 13
    });
  } finally {
    if (restored) await restored.close();
    if (walWriter) walWriter.close();
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
