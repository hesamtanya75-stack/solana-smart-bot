import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteGeyserStore } from "../geyser-readonly-sqlite-store.mjs";
import { createReadOnlyGeyserCollector } from "../geyser-readonly-collector.mjs";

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
