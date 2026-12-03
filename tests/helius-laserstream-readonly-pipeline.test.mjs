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
  const state = { data: null, error: null, cancelled: false };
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
    assert.equal(source.data !== null, true);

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
