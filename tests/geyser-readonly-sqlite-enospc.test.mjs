import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, open, rm, statfs } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createSqliteGeyserStore } from "../geyser-readonly-sqlite-store.mjs";
import { verifySqliteGeyserDatabase } from "../geyser-readonly-sqlite-backup.mjs";

const loopbackToolsAvailable = process.platform === "linux" &&
  spawnSync("sudo", ["-n", "true"]).status === 0 &&
  spawnSync("mkfs.ext4", ["-V"]).status === 0 &&
  spawnSync("fallocate", ["--version"]).status === 0;

test("SQLite rolls back event and checkpoint on a disposable ext4 ENOSPC and recovers after space returns",
  { skip: !loopbackToolsAvailable }, async () => {
    const hostDirectory = await mkdtemp(join(tmpdir(), "geyser-ext4-enospc-"));
    const imagePath = join(hostDirectory, "test-disk.img");
    const mountPath = join(hostDirectory, "mnt");
    const databasePath = join(mountPath, "collector.sqlite");
    const fillerPath = join(mountPath, "space-filler.bin");
    const streamEpoch = "real-ext4-enospc-test";
    let mounted = false;
    let store;
    let fillerHandle;

    try {
      await mkdir(mountPath);
      // This loopback image is a disposable 64 MiB block-backed filesystem.
      // It consumes only its own image file and never fills the runner disk.
      execFileSync("fallocate", ["-l", "64M", imagePath]);
      execFileSync("mkfs.ext4", ["-F", "-m", "0", "-q", imagePath]);
      execFileSync("sudo", ["mount", "-o", "loop", imagePath, mountPath]);
      mounted = true;
      execFileSync("sudo", ["chown", `${process.getuid()}:${process.getgid()}`, mountPath]);

      const fsInfo = await statfs(mountPath);
      assert.equal(fsInfo.type >>> 0, 0xef53, "test mount must be ext4");
      assert.ok(fsInfo.bsize * fsInfo.bavail >= 8 * 1024 * 1024,
        "ext4 image must have enough free space for SQLite setup");

      // Keep SQLite and its WAL/SHM files open before exhausting the
      // disposable filesystem, so ENOSPC occurs during the transaction.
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

      assert.equal(enospc, true, "filler must receive a real ext4 ENOSPC error");
      const exhaustedFs = await statfs(mountPath);
      assert.ok(exhaustedFs.bavail < fsInfo.bavail,
        "ext4 available blocks must decrease to exhaustion");
      console.log(JSON.stringify({
        phase: "ext4-enospc",
        initialAvailableBlocks: fsInfo.bavail,
        remainingAvailableBlocks: exhaustedFs.bavail
      }));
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
      assert.ok(writeError, "SQLite write must fail while ext4 is full");
      assert.match(String(writeError.message), /full|space|ENOSPC|SQLITE_FULL/i);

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
      if (mounted) {
        execFileSync("sudo", ["umount", mountPath]);
      }
      await rm(hostDirectory, { recursive: true, force: true });
    }
  });
