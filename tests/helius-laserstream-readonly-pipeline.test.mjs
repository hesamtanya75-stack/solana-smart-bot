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
  const state = { data: null, error: null, cancelled: false, request: null, config: null };
  state.subscribe = async (configValue, requestValue, onData, onError) => {
    state.config = configValue;
    state.request = requestValue;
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

function makePipeline({ store, source, firstAvailable, onFault, ...watchdogOptions }) {
  const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
  return createHeliusLaserstreamReadOnlyPipeline({
    subscribe: source.subscribe,
    getReplayInfo: async () => firstAvailable === undefined ? {} : ({ firstAvailable }),
    config,
    request,
    collector,
    streamEpoch: EPOCH,
    onFault,
    ...watchdogOptions
  });
}

test("pipeline rejects excessively deep config before starting collector or replay RPC", () => {
  const source = harness();
  let collectorStarted = false;
  let replayRequested = false;
  const collector = {
    async start() { collectorStarted = true; },
    async ingest() {},
    async drain() {},
    async stop() {},
    get status() { return { checkpoint: { streamEpoch: EPOCH, lastFinalizedSlot: 1 } }; }
  };
  let nested = {};
  for (let index = 0; index < 40; index++) nested = { child: nested };
  assert.throws(() => createHeliusLaserstreamReadOnlyPipeline({
    subscribe: source.subscribe,
    getReplayInfo: async () => { replayRequested = true; return { firstAvailable: "0" }; },
    config: { ...config, nested },
    request,
    collector,
    streamEpoch: EPOCH
  }), /nesting exceeds the supported depth/);
  assert.equal(collectorStarted, false);
  assert.equal(replayRequested, false);
  assert.equal(source.data, null);
});

test("pipeline bounds aggregate config and request snapshot nodes before starting", () => {
  const source = harness();
  const collector = {
    async start() {},
    async ingest() {},
    async drain() {},
    async stop() {},
    get status() { return { checkpoint: { streamEpoch: EPOCH, lastFinalizedSlot: 1 } }; }
  };
  const oversized = Array(3_500).fill("x");
  const oversizedConfig = Object.fromEntries(Array.from({ length: 30 }, (_, index) => ["part" + index, oversized]));
  assert.throws(() => createHeliusLaserstreamReadOnlyPipeline({
    subscribe: source.subscribe,
    getReplayInfo: async () => ({ firstAvailable: "0" }),
    config: { ...config, ...oversizedConfig },
    request,
    collector,
    streamEpoch: EPOCH
  }), /aggregate node limit/);
  assert.equal(source.data, null);
});

test("pipeline bounds aggregate config and request snapshot bytes before starting", () => {
  const source = harness();
  const collector = {
    async start() {},
    async ingest() {},
    async drain() {},
    async stop() {},
    get status() { return { checkpoint: { streamEpoch: EPOCH, lastFinalizedSlot: 1 } }; }
  };
  assert.throws(() => createHeliusLaserstreamReadOnlyPipeline({
    subscribe: source.subscribe,
    getReplayInfo: async () => ({ firstAvailable: "0" }),
    config: { ...config, oversized: "x".repeat(16 * 1024 * 1024 + 1) },
    request,
    collector,
    streamEpoch: EPOCH
  }), /aggregate byte limit/);
  assert.equal(source.data, null);
});

test("pipeline obtains replay metadata before subscribing and commits normalized events", async () => {
  const directory = await mkdtemp(join(tmpdir(), "laserstream-pipeline-"));
  const store = createSqliteGeyserStore({ databasePath: join(directory, "pipeline.sqlite"), streamEpoch: EPOCH });
  const source = harness();
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 500 });
    const pipeline = makePipeline({ store, source, firstAvailable: "450" });
    const started = await pipeline.start();
    assert.equal(started.started, true);
    assert.equal(started.verified, false);
    assert.equal(started.replay.accepted, true);
    assert.equal(source.request.fromSlot, 500);

    source.data(slotUpdate(501, 500));
    source.data(accountUpdate());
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
  const store = createSqliteGeyserStore({ databasePath: join(directory, "pipeline.sqlite"), streamEpoch: EPOCH });
  const source = harness();
  const faults = [];
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 600 });
    const pipeline = makePipeline({
      store, source, firstAvailable: "550",
      onFault: fault => faults.push(fault.code)
    });
    await pipeline.start();
    source.data({ account: {}, transaction: {} });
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
  const store = createSqliteGeyserStore({ databasePath: join(directory, "pipeline.sqlite"), streamEpoch: EPOCH });
  const source = harness();
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 700 });
    const pipeline = makePipeline({ store, source, firstAvailable: "701" });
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
  const store = createSqliteGeyserStore({ databasePath: join(directory, "pipeline.sqlite"), streamEpoch: EPOCH });
  const source = harness();
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 800 });
    const pipeline = makePipeline({ store, source, firstAvailable: undefined });
    await assert.rejects(pipeline.start(), /replay gate rejected/);
    assert.equal(source.data, null);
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
  let store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 900 });
    const firstSource = harness();
    const firstPipeline = makePipeline({ store, source: firstSource, firstAvailable: "850" });
    await firstPipeline.start();
    firstSource.data(slotUpdate(901, 900));
    await firstPipeline.drain();
    assert.equal(firstPipeline.status.collector.checkpoint.lastFinalizedSlot, 901);
    await firstPipeline.stop();
    await store.close();

    // Simulate a process restart using the same durable SQLite database.
    store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
    const secondSource = harness();
    const secondPipeline = makePipeline({ store, source: secondSource, firstAvailable: "850" });
    const restarted = await secondPipeline.start();
    assert.equal(secondSource.request.fromSlot, 901);
    assert.equal(restarted.replay.accepted, true);

    // The checkpoint slot is replayed byte-for-byte, then the next contiguous
    // finalized slot advances the cursor.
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


test("pipeline rejects accessor-backed replay metadata without invoking its getter", async () => {
  const directory = await mkdtemp(join(tmpdir(), "laserstream-replay-accessor-"));
  const store = createSqliteGeyserStore({ databasePath: join(directory, "pipeline.sqlite"), streamEpoch: EPOCH });
  const source = harness();
  let getterCalled = false;
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 850 });
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    const pipeline = createHeliusLaserstreamReadOnlyPipeline({
      subscribe: source.subscribe,
      getReplayInfo: async () => Object.defineProperty({}, "firstAvailable", {
        enumerable: true,
        get() { getterCalled = true; return "800"; }
      }),
      config,
      request,
      collector,
      streamEpoch: EPOCH
    });

    await assert.rejects(pipeline.start(), /replay gate rejected/);
    assert.equal(getterCalled, false);
    assert.equal(source.data, null);
    assert.equal(pipeline.status.replay.replayStatus, "replay-unavailable");
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});


test("pipeline snapshots nested request filters and credentials before replay RPC awaits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "laserstream-pipeline-snapshot-"));
  const store = createSqliteGeyserStore({ databasePath: join(directory, "pipeline.sqlite"), streamEpoch: EPOCH });
  const source = harness();
  const mutableConfig = { ...config };
  const mutableRequest = structuredClone(request);
  let releaseReplay;
  let replayRequested = false;
  const replayInfo = new Promise(resolve => { releaseReplay = resolve; });
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 950 });
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    const pipeline = createHeliusLaserstreamReadOnlyPipeline({
      subscribe: source.subscribe,
      getReplayInfo: () => {
        replayRequested = true;
        return replayInfo;
      },
      config: mutableConfig,
      request: mutableRequest,
      collector,
      streamEpoch: EPOCH
    });

    const starting = pipeline.start();
    while (!replayRequested) await new Promise(resolve => setImmediate(resolve));

    // Mutations during the awaited replay-info RPC must not alter what is sent.
    mutableConfig.apiKey = "mutated-key";
    mutableConfig.endpoint = "https://laserstream-mainnet-ewr.helius-rpc.com";
    mutableRequest.accounts.watched.account.push("mutated-account-filter");
    mutableRequest.transactions.watched.vote = true;

    releaseReplay({ firstAvailable: "900" });
    await starting;

    assert.equal(source.config.apiKey, "pipeline-test-key");
    assert.equal(source.config.endpoint, "https://laserstream-devnet-example.helius-rpc.com");
    assert.deepEqual(source.request.accounts.watched.account, []);
    assert.equal(source.request.transactions.watched.vote, false);
    await pipeline.stop();
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});


test("slot-progress watchdog faults and cancels a stream with no advancing finalized slots", async () => {
  const directory = await mkdtemp(join(tmpdir(), "laserstream-slot-watchdog-"));
  const store = createSqliteGeyserStore({ databasePath: join(directory, "pipeline.sqlite"), streamEpoch: EPOCH });
  const source = harness();
  const faults = [];
  let nowMs = 0;
  let tick;
  let timerCleared = false;
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 1_000 });
    const pipeline = makePipeline({
      store, source, firstAvailable: "950",
      onFault: fault => faults.push(fault.code),
      slotProgressTimeoutMs: 1_000,
      slotProgressCheckIntervalMs: 100,
      now: () => nowMs,
      setIntervalFn: callback => {
        tick = callback;
        return { unref() {} };
      },
      clearIntervalFn: () => { timerCleared = true; }
    });
    await pipeline.start();
    assert.equal(pipeline.status.slotProgressWatchdog.lastFinalizedSlot, 1_000);
    nowMs = 1_000;
    await tick();

    assert.equal(pipeline.status.faulted, true);
    assert.equal(pipeline.status.firstFault, "slot-progress-timeout");
    assert.equal(pipeline.status.slotProgressWatchdog.timedOut, true);
    assert.equal(pipeline.status.collector.stopped, true);
    assert.equal(source.cancelled, true);
    assert.deepEqual(faults, ["slot-progress-timeout"]);
    assert.equal(timerCleared, true);
    assert.equal(pipeline.status.verified, false);
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("slot-progress watchdog refreshes only for newly committed advancing finalized slots", async () => {
  const directory = await mkdtemp(join(tmpdir(), "laserstream-slot-watchdog-advance-"));
  const store = createSqliteGeyserStore({ databasePath: join(directory, "pipeline.sqlite"), streamEpoch: EPOCH });
  const source = harness();
  let nowMs = 0;
  let tick;
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 1_100 });
    const pipeline = makePipeline({
      store, source, firstAvailable: "1050",
      slotProgressTimeoutMs: 1_000,
      slotProgressCheckIntervalMs: 100,
      now: () => nowMs,
      setIntervalFn: callback => { tick = callback; return { unref() {} }; },
      clearIntervalFn: () => {}
    });
    await pipeline.start();

    nowMs = 900;
    source.data(slotUpdate(1_101, 1_100));
    await pipeline.drain();
    assert.equal(pipeline.status.slotProgressWatchdog.lastFinalizedSlot, 1_101);
    assert.equal(pipeline.status.slotProgressWatchdog.ageMs, 0);

    // A byte-identical replay duplicate must not refresh the progress clock.
    nowMs = 1_500;
    source.data(slotUpdate(1_101, 1_100));
    await pipeline.drain();
    assert.equal(pipeline.status.slotProgressWatchdog.ageMs, 600);

    nowMs = 1_900;
    await tick();
    assert.equal(pipeline.status.faulted, true);
    assert.equal(pipeline.status.firstFault, "slot-progress-timeout");
    assert.equal(source.cancelled, true);
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});


test("stop during replay-info wait cancels startup before opening a subscription", async () => {
  const directory = await mkdtemp(join(tmpdir(), "laserstream-stop-during-replay-"));
  const store = createSqliteGeyserStore({ databasePath: join(directory, "pipeline.sqlite"), streamEpoch: EPOCH });
  const source = harness();
  let releaseReplay;
  let replayRequested = false;
  const replayInfo = new Promise(resolve => { releaseReplay = resolve; });
  try {
    await store.initializeCheckpoint({ lastFinalizedSlot: 1_200 });
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    const pipeline = createHeliusLaserstreamReadOnlyPipeline({
      subscribe: source.subscribe,
      getReplayInfo: () => {
        replayRequested = true;
        return replayInfo;
      },
      config,
      request,
      collector,
      streamEpoch: EPOCH
    });

    const starting = pipeline.start();
    while (!replayRequested) await new Promise(resolve => setImmediate(resolve));

    await pipeline.stop();
    releaseReplay({ firstAvailable: "1150" });
    await assert.rejects(starting, /pipeline start cancelled by stop request/);

    assert.equal(source.data, null, "stop must prevent a late replay response from opening a stream");
    assert.equal(source.cancelled, false, "no subscription handle should have been created");
    assert.equal(pipeline.status.stopped, true);
    assert.equal(pipeline.status.started, false);
    assert.equal(pipeline.status.faulted, false, "caller cancellation is not a pipeline fault");
    assert.equal(pipeline.status.collector.stopped, true);
  } finally {
    releaseReplay?.({ firstAvailable: "1150" });
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
