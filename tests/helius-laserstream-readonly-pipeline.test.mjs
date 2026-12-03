import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReadOnlyGeyserCollector } from "../geyser-readonly-collector.mjs";
import { createSqliteGeyserStore } from "../geyser-readonly-sqlite-store.mjs";
import { createHeliusLaserstreamReadOnlyPipeline } from "../helius-laserstream-readonly-pipeline.mjs";

const EPOCH = "helius-devnet-pipeline-test";

const config = {
  apiKey: "pipeline-test-key",
  endpoint: "https://laserstream-devnet-example.helius-rpc.com",
  replay: true,
  intraSlotUpdates: true
};

const request = {
  accounts: { watched: { account: [], owner: [], filters: [] } },
  transactions: { watched: { accountInclude: [], accountExclude: [], accountRequired: [], vote: false, failed: false } },
  slots: { progress: {} },
  commitment: 2
};

function harness() {
  const state = { data: null, error: null, cancelled: false, request: null };
  state.subscribe = async (_config, _request, onData, onError) => {
    state.data = onData;
    state.error = onError;
    return { cancel() { state.cancelled = true; } };
  };
  return state;
}

function slotUpdate(slot, parent) {
  return {
    filters: ["progress"],
    account: undefined,
    transaction: undefined,
    slot: { slot: String(slot), parent: String(parent), status: 2, bankId: "3" },
    transactionStatus: undefined,
    block: undefined,
    blockMeta: undefined,
    entry: undefined,
    ping: undefined,
    pong: undefined,
    blockFooter: undefined,
    entryUpdateParent: undefined,
    createdAt: null
  };
}

function accountUpdate() {
  return {
    filters: ["watched"],
    account: {
      account: {
        pubkey: Buffer.alloc(32, 4),
        lamports: "99",
        owner: Buffer.alloc(32, 5),
        executable: false,
        rentEpoch: "0",
        data: Buffer.from([7, 8]),
        writeVersion: "22",
        txnSignature: Buffer.alloc(64, 6)
      },
      slot: "501",
      isStartup: false,
      bankId: "3"
    },
    transaction: undefined,
    slot: undefined,
    transactionStatus: undefined,
    block: undefined,
    blockMeta: undefined,
    entry: undefined,
    ping: undefined,
    pong: undefined,
    blockFooter: undefined,
    entryUpdateParent: undefined,
    createdAt: null
  };
}

test("pipeline normalizes source events and commits them to the durable collector", async () => {
  const directory = await mkdtemp(join(tmpdir(), "laserstream-pipeline-"));
  const store = createSqliteGeyserStore({
    databasePath: join(directory, "pipeline.sqlite"),
    streamEpoch: EPOCH
  });
  const source = harness();
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 500 });
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    const pipeline = createHeliusLaserstreamReadOnlyPipeline({
      subscribe: source.subscribe,
      config,
      request,
      collector,
      streamEpoch: EPOCH
    });

    const started = await pipeline.start();
    assert.equal(started.started, true);
    assert.equal(started.verified, false);
    assert.equal(source.data !== null, true);\n    assert.equal(source.request.fromSlot, 500);\n    assert.equal(started.replay.accepted, true);

    assert.equal(source.data(slotUpdate(501, 500)), undefined);
    assert.equal(source.data(accountUpdate()), undefined);
    await pipeline.drain();

    assert.equal(pipeline.status.collector.checkpoint.lastFinalizedSlot, 501);
    assert.equal(pipeline.status.faulted, false);
    assert.equal(pipeline.status.providerEventCompletenessVerified, false);
    assert.equal(pipeline.status.historicalAccountStateVerified, false);

    const stopped = await pipeline.stop();
    assert.equal(stopped.stopped, true);
    assert.equal(source.cancelled, true);
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("pipeline cancels and quarantines on an unsupported source notification", async () => {
  const directory = await mkdtemp(join(tmpdir(), "laserstream-pipeline-"));
  const store = createSqliteGeyserStore({
    databasePath: join(directory, "pipeline.sqlite"),
    streamEpoch: EPOCH
  });
  const source = harness();
  const faults = [];
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 600 });
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    const pipeline = createHeliusLaserstreamReadOnlyPipeline({
      subscribe: source.subscribe,
      config,
      request,
      collector,
      streamEpoch: EPOCH,
      onFault: fault => faults.push(fault.code)
    });

    await pipeline.start();
    assert.equal(source.data({ account: {}, transaction: {} }), undefined);
    await pipeline.drain();

    assert.equal(pipeline.status.faulted, true);
    assert.equal(pipeline.status.adapter.faulted, true);
    assert.equal(pipeline.status.collector.stopped, true);
    assert.equal(source.cancelled, true);
    assert.equal(faults.length, 1);
    assert.equal(pipeline.status.verified, false);
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});


test("pipeline refuses to subscribe when replay retention has a checkpoint gap", async () => {
  const directory = await mkdtemp(join(tmpdir(), "laserstream-replay-gap-"));
  const store = createSqliteGeyserStore({
    databasePath: join(directory, "pipeline.sqlite"),
    streamEpoch: EPOCH
  });
  const source = harness();
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 700 });
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    const pipeline = createHeliusLaserstreamReadOnlyPipeline({
      subscribe: source.subscribe,
      getReplayInfo: async () => ({ firstAvailable: "701" }),
      config,
      request,
      collector,
      streamEpoch: EPOCH
    });

    await assert.rejects(pipeline.start(), /replay gate rejected/);
    assert.equal(source.data, null);
    assert.equal(pipeline.status.faulted, true);
    assert.equal(pipeline.status.replay.status, "replay-rejected");
    assert.equal(pipeline.status.collector.stopped, true);
    assert.equal(pipeline.status.verified, false);
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("pipeline refuses to subscribe when replay metadata is missing", async () => {
  const directory = await mkdtemp(join(tmpdir(), "laserstream-replay-missing-"));
  const store = createSqliteGeyserStore({
    databasePath: join(directory, "pipeline.sqlite"),
    streamEpoch: EPOCH
  });
  const source = harness();
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 800 });
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    const pipeline = createHeliusLaserstreamReadOnlyPipeline({
      subscribe: source.subscribe,
      getReplayInfo: async () => ({}),
      config,
      request,
      collector,
      streamEpoch: EPOCH
    });

    await assert.rejects(pipeline.start(), /replay gate rejected/);
    assert.equal(source.data, null);
    assert.equal(pipeline.status.replay.status, "replay-rejected");
    assert.equal(pipeline.status.replay.replayStatus, "replay-unavailable");
    assert.equal(pipeline.status.verified, false);
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("pipeline resumes after process restart from SQLite checkpoint and deduplicates replay", async () => {
  const directory = await mkdtemp(join(tmpdir(), "laserstream-restart-"));
  const databasePath = join(directory, "pipeline.sqlite");
  const firstSource = harness();
  let store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 900 });
    const firstCollector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    const firstPipeline = createHeliusLaserstreamReadOnlyPipeline({
      subscribe: firstSource.subscribe,
      getReplayInfo: async () => ({ firstAvailable: "850" }),
      config,
      request,
      collector: firstCollector,
      streamEpoch: EPOCH
    });
    await firstPipeline.start();
    firstSource.data(slotUpdate(901, 900));
    await firstPipeline.drain();
    assert.equal(firstPipeline.status.collector.checkpoint.lastFinalizedSlot, 901);
    await firstPipeline.stop();
    await store.close();

    // Simulate a new process: reopen the same durable DB and construct a new
    // collector/pipeline. Replay starts at the persisted finalized checkpoint.
    store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
    const secondSource = harness();
    const secondCollector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    const secondPipeline = createHeliusLaserstreamReadOnlyPipeline({
      subscribe: secondSource.subscribe,
      getReplayInfo: async () => ({ firstAvailable: "850" }),
      config,
      request,
      collector: secondCollector,
      streamEpoch: EPOCH
    });
    const restarted = await secondPipeline.start();
    assert.equal(secondSource.request.fromSlot, 901);
    assert.equal(restarted.replay.accepted, true);

    // The checkpoint slot is replayed. Identity-first SQLite dedupe must
    // accept this byte-identical finalized slot without replaying its parent
    // transition, then the next contiguous finalized slot advances the cursor.
    secondSource.data(slotUpdate(901, 900));
    secondSource.data(slotUpdate(902, 901));
    await secondPipeline.drain();

    assert.equal(secondPipeline.status.collector.checkpoint.lastFinalizedSlot, 902);
    assert.equal(secondPipeline.status.faulted, false);
    assert.equal(secondPipeline.status.verified, false);
    await secondPipeline.stop();
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
