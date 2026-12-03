import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, open, rm, statfs } from "node:fs/promises";
import { join } from "node:path";
import { createSqliteGeyserStore } from "../geyser-readonly-sqlite-store.mjs";
import { verifySqliteGeyserDatabase } from "../geyser-readonly-sqlite-backup.mjs";

const TMPFS_MAGIC = 0x01021994;
const tmpfsAvailable = process.platform === "linux" &&
  await statfs("/dev/shm").then(info => info.type === TMPFS_MAGIC).catch(() => false);

test("SQLite rolls back event and checkpoint on real tmpfs ENOSPC and recovers after space returns",
  { skip: !tmpfsAvailable }, async () => {
    const directory = await mkdtemp(join("/dev/shm", "geyser-enospc-"));
    const databasePath = join(directory, "collector.sqlite");
    const fillerPath = join(directory, "space-filler.bin");
    const streamEpoch = "real-filesystem-enospc-test";
    let store;
    let fillerHandle;

    try {
      const initial = await statfs(directory);
      assert.ok(initial.bsize * initial.bavail >= 8 * 1024 * 1024,
        "tmpfs must have enough free space for SQLite setup");

      // Keep the SQLite connection and its WAL/SHM files open before exhausting
      // this disposable tmpfs, so the failure occurs during the write itself.
      store = createSqliteGeyserStore({ databasePath, streamEpoch });
      await store.initializeCheckpoint({ lastFinalizedSlot: 500 });

      fillerHandle = await open(fillerPath, "wx");
      const chunk = Buffer.alloc(1024 * 1024, 0xa5);
      let fillerBytes = 0;
      let enospc = false;
      for (;;) {
        try {
          const result = await fillerHandle.write(chunk);
          fillerBytes += result.bytesWritten;
          assert.ok(result.bytesWritten > 0, "filler write must make progress");
        } catch (error) {
          if (error?.code !== "ENOSPC") throw error;
          enospc = true;
          break;
        }
      }
      await fillerHandle.sync().catch(error => {
        if (error?.code !== "ENOSPC") throw error;
      });
      await fillerHandle.close();
      fillerHandle = null;

      assert.equal(enospc, true, "filler must receive a real filesystem ENOSPC error");
      assert.equal((await statfs(directory)).bavail, 0,
        "tmpfs must report zero available blocks");
      assert.ok(fillerBytes > 0);

      let writeError;
      try {
        await store.commitObservation({
          observation: {
            streamEpoch,
            sourceIdentity: { scheme: "test.slot.v1", key: "slot-501-enospc" },
            eventKind: "slot",
            slot: 501,
            finalized: true,
            parentSlot: 500,
            payload: { status: "finalized", pressure: "x".repeat(4 * 1024 * 1024) }
          },
          expectedCheckpoint: { streamEpoch, lastFinalizedSlot: 500 },
          nextCheckpoint: { streamEpoch, lastFinalizedSlot: 501 },
          expectedParentSlot: 500
        });
      } catch (error) {
        writeError = error;
      }
      assert.ok(writeError, "SQLite write must fail while the backing filesystem is full");
      assert.match(String(writeError.message), /full|space|ENOSPC|SQLITE_FULL/i);
      assert.ok(["SQLITE_FULL", "ERR_SQLITE_ERROR", undefined].includes(writeError.code));

      await rm(fillerPath, { force: true });
      await store.close();
      store = null;

      const report = verifySqliteGeyserDatabase(databasePath, { streamEpoch });
      assert.equal(report.ok, true);
      assert.equal(report.integrityCheck, "ok");
      assert.equal(report.observationCount, 0,
        "failed event must not be partially persisted");
      assert.equal(report.checkpoint.lastFinalizedSlot, 500,
        "failed transaction must not advance the durable checkpoint");

      store = createSqliteGeyserStore({ databasePath, streamEpoch });
      assert.deepEqual(await store.loadCheckpoint(),
        { streamEpoch, lastFinalizedSlot: 500 });
      await store.close();
      store = null;
    } finally {
      if (fillerHandle) await fillerHandle.close().catch(() => {});
      await rm(fillerPath, { force: true }).catch(() => {});
      if (store) await store.close().catch(() => {});
      await rm(directory, { recursive: true, force: true });
    }
  });
