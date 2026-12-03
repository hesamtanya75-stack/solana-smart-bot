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

test("SQLite integrity verification rejects tampered CHECK constraints and restore never overwrites", async () => {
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
      /integrity_check failed/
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
