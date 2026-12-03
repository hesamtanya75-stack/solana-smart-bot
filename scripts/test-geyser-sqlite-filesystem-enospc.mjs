import assert from "node:assert/strict";
import { open, rm, statfs } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createSqliteGeyserStore } from "../geyser-readonly-sqlite-store.mjs";
import { verifySqliteGeyserDatabase } from "../geyser-readonly-sqlite-backup.mjs";

const mountPath = resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw new Error("usage: node scripts/test-geyser-sqlite-filesystem-enospc.mjs <dedicated-tmpfs-mount>");
const databasePath = join(mountPath, "collector.sqlite");
const fillerPath = join(mountPath, "space-filler.bin");
const streamEpoch = "filesystem-enospc-disposable-test";
let store;
let filler;
let diskFullObserved = false;

async function fillUntilEnospc(path) {
  const handle = await open(path, "wx");
  const chunk = Buffer.alloc(1024 * 1024, 0xa5);
  let bytesWritten = 0;
  try {
    for (;;) {
      try {
        const result = await handle.write(chunk);
        bytesWritten += result.bytesWritten;
        if (result.bytesWritten === 0) throw new Error("filler write made no progress");
      } catch (error) {
        if (error?.code !== "ENOSPC") throw error;
        diskFullObserved = true;
        break;
      }
    }
    await handle.sync().catch(error => {
      if (error?.code !== "ENOSPC") throw error;
    });
  } finally {
    await handle.close();
  }
  return bytesWritten;
}

try {
  const initialFs = await statfs(mountPath);
  assert.ok(initialFs.bsize * initialFs.bavail >= 8 * 1024 * 1024,
    "dedicated test filesystem must have at least 8 MiB free before setup");

  store = createSqliteGeyserStore({ databasePath, streamEpoch });
  await store.initializeCheckpoint({ lastFinalizedSlot: 500 });

  // Keep the SQLite connection open while the filesystem is exhausted so WAL
  // and shared-memory files already exist before the ENOSPC condition.
  const fillerBytes = await fillUntilEnospc(fillerPath);
  filler = fillerPath;
  assert.equal(diskFullObserved, true, "filler must receive a real filesystem ENOSPC error");
  const fullFs = await statfs(mountPath);
  assert.equal(fullFs.bavail, 0, "filesystem must report zero available blocks after filling");
  console.log(JSON.stringify({ phase: "filesystem-filled", fillerBytes, availableBlocks: fullFs.bavail }));

  const observation = {
    streamEpoch,
    sourceIdentity: { scheme: "test.slot.v1", key: "slot-501-enospc" },
    eventKind: "slot",
    slot: 501,
    finalized: true,
    parentSlot: 500,
    payload: { status: "finalized", slot: 501, pressure: "x".repeat(4 * 1024 * 1024) }
  };

  let writeError;
  try {
    await store.commitObservation({
      observation,
      expectedCheckpoint: { streamEpoch, lastFinalizedSlot: 500 },
      nextCheckpoint: { streamEpoch, lastFinalizedSlot: 501 },
      expectedParentSlot: 500
    });
  } catch (error) {
    writeError = error;
  }
  assert.ok(writeError, "SQLite transaction must fail while the backing filesystem is full");
  assert.match(String(writeError.message), /full|space|ENOSPC|SQLITE_FULL/i,
    "write must fail for a storage-capacity reason");
  console.log(JSON.stringify({ phase: "sqlite-write-rejected", code: writeError.code ?? null, message: writeError.message }));

  await rm(fillerPath, { force: true });
  filler = null;
  await store.close();
  store = null;

  const report = verifySqliteGeyserDatabase(databasePath, { streamEpoch });
  assert.equal(report.ok, true);
  assert.equal(report.integrityCheck, "ok");
  assert.equal(report.observationCount, 0, "failed event must not be partially persisted");
  assert.equal(report.checkpoint.lastFinalizedSlot, 500, "failed transaction must not advance checkpoint");

  store = createSqliteGeyserStore({ databasePath, streamEpoch });
  const recovery = await store.loadCheckpoint();
  assert.deepEqual(recovery, { streamEpoch, lastFinalizedSlot: 500 });
  await store.close();
  store = null;

  console.log(JSON.stringify({
    result: "PASS",
    test: "real tmpfs ENOSPC",
    sqliteError: writeError.code ?? writeError.message,
    integrityCheck: report.integrityCheck,
    observationCount: report.observationCount,
    checkpoint: report.checkpoint
  }, null, 2));
} finally {
  if (filler) await rm(filler, { force: true }).catch(() => {});
  if (store) await store.close().catch(() => {});
}
