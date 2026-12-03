import test from "node:test";
import assert from "node:assert/strict";
import { createReadOnlyGeyserCollector } from "../geyser-readonly-collector.mjs";

function makeCheckpoint(slot = 100, epoch = "epoch-a") {
  return { streamEpoch: epoch, lastFinalizedSlot: slot };
}
function event(overrides = {}) {
  return {
    eventKind: "account",
    streamEpoch: "epoch-a",
    sourceIdentity: { scheme: "yellowstone.account.write-version", key: "slot:101:pubkey:abc:write:8" },
    slot: 101,
    payload: { pubkey: "abc", writeVersion: 8, dataBase64: "AQID" },
    ...overrides
  };
}
function fakeStore(initial = makeCheckpoint()) {
  const rows = new Map();
  let checkpoint = { ...initial };
  return {
    rows,
    async loadCheckpoint() { return { ...checkpoint }; },
    async commitObservation({ observation, expectedCheckpoint, nextCheckpoint, expectedParentSlot }) {
      const key = observation.sourceIdentity.scheme + ":" + observation.sourceIdentity.key;
      const bytes = JSON.stringify(observation);
      // Durable uniqueness is checked before parent continuity so a replayed
      // finalized slot is idempotent even after the checkpoint has advanced.
      if (rows.has(key)) {
        if (rows.get(key) !== bytes) throw new Error("source identity collision with different bytes");
        return { inserted: false, checkpoint: { ...checkpoint } };
      }
      assert.deepEqual(checkpoint, expectedCheckpoint);
      if (expectedParentSlot !== null &&
          (expectedParentSlot !== checkpoint.lastFinalizedSlot ||
           observation.slot <= checkpoint.lastFinalizedSlot)) {
        throw new Error("finalized parent continuity mismatch");
      }
      rows.set(key, bytes);
      checkpoint = { ...nextCheckpoint };
      return { inserted: true, checkpoint: { ...checkpoint } };
    }
  };
}

test("requires a durable checkpoint pinned to the exact stream epoch", async () => {
  const collector = createReadOnlyGeyserCollector({ store: fakeStore(makeCheckpoint(100, "other")), streamEpoch: "epoch-a" });
  await assert.rejects(collector.start(), /durable checkpoint/);
  assert.equal(collector.status.faulted, true);
  assert.equal(collector.status.verified, false);
});

test("persists source observations without inventing or rewriting their identity", async () => {
  const store = fakeStore();
  const collector = createReadOnlyGeyserCollector({ store, streamEpoch: "epoch-a" });
  await collector.start();
  const input = event();
  const result = await collector.ingest(input);
  assert.equal(result.inserted, true);
  assert.equal(result.sourceIdentity.scheme, input.sourceIdentity.scheme);
  assert.equal(result.sourceIdentity.key, input.sourceIdentity.key);
  assert.equal(store.rows.size, 1);
  assert.equal(result.verified, false);
});

test("snapshots accepted observations synchronously before queued writes", async () => {
  const store = fakeStore();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const originalCommit = store.commitObservation.bind(store);
  store.commitObservation = async args => {
    await gate;
    return originalCommit(args);
  };
  const collector = createReadOnlyGeyserCollector({ store, streamEpoch: "epoch-a" });
  await collector.start();

  const input = event();
  const accepted = collector.ingest(input);
  input.payload.dataBase64 = "mutated-after-ingest";
  input.sourceIdentity.key = "mutated-identity-after-ingest";
  release();

  const result = await accepted;
  assert.equal(result.sourceIdentity.key, "slot:101:pubkey:abc:write:8");
  assert.equal(store.rows.size, 1);
  const [stored] = [...store.rows.values()];
  const persisted = JSON.parse(stored);
  assert.equal(persisted.payload.dataBase64, "AQID");
  assert.equal(persisted.sourceIdentity.key, "slot:101:pubkey:abc:write:8");
});

test("deduplicates replay only through the durable store's source-identity constraint", async () => {
  const store = fakeStore();
  const collector = createReadOnlyGeyserCollector({ store, streamEpoch: "epoch-a" });
  await collector.start();
  const first = event();
  const second = event();
  assert.equal((await collector.ingest(first)).inserted, true);
  assert.equal((await collector.ingest(second)).duplicate, true);
  assert.equal(store.rows.size, 1);
});

test("quarantines source-identity collisions with different payload bytes", async () => {
  const store = fakeStore();
  const collector = createReadOnlyGeyserCollector({ store, streamEpoch: "epoch-a" });
  await collector.start();
  await collector.ingest(event());
  await assert.rejects(collector.ingest(event({ payload: { pubkey: "abc", writeVersion: 8, dataBase64: "BAUG" } })));
  assert.equal(collector.status.faulted, true);
  assert.equal(collector.status.verified, false);
});

test("advances finalized checkpoint only with exact parent continuity", async () => {
  const store = fakeStore(makeCheckpoint(100));
  const collector = createReadOnlyGeyserCollector({ store, streamEpoch: "epoch-a" });
  await collector.start();
  const result = await collector.ingest(event({
    eventKind: "slot",
    sourceIdentity: { scheme: "yellowstone.slot.parent", key: "slot:101:parent:100" },
    slot: 101,
    parentSlot: 100,
    finalized: true,
    payload: { status: "finalized" }
  }));
  assert.equal(result.checkpoint.lastFinalizedSlot, 101);
  assert.deepEqual(store.rows.size, 1);
});


test("replayed finalized slot is idempotent after its checkpoint has advanced", async () => {
  const store = fakeStore(makeCheckpoint(100));
  const collector = createReadOnlyGeyserCollector({ store, streamEpoch: "epoch-a" });
  await collector.start();
  const finalizedSlot = event({
    eventKind: "slot",
    sourceIdentity: { scheme: "yellowstone.slot.parent", key: "slot:101:parent:100" },
    slot: 101,
    parentSlot: 100,
    finalized: true,
    payload: { status: "finalized" }
  });
  assert.equal((await collector.ingest(finalizedSlot)).inserted, true);
  assert.equal((await collector.ingest(finalizedSlot)).duplicate, true);
  assert.equal(collector.status.checkpoint.lastFinalizedSlot, 101);
  assert.equal(store.rows.size, 1);
});

test("quarantines a finalized parent gap without persisting or advancing checkpoint", async () => {
  const store = fakeStore(makeCheckpoint(100));
  const collector = createReadOnlyGeyserCollector({ store, streamEpoch: "epoch-a" });
  await collector.start();
  await assert.rejects(collector.ingest(event({
    eventKind: "slot",
    sourceIdentity: { scheme: "yellowstone.slot.parent", key: "slot:103:parent:102" },
    slot: 103,
    parentSlot: 102,
    finalized: true,
    payload: { status: "finalized" }
  })));
  assert.equal(collector.status.faulted, true);
  assert.equal(collector.status.checkpoint.lastFinalizedSlot, 100);
  assert.equal(store.rows.size, 0);
});

test("rejects fabricated/missing identity, wrong epoch, and malformed slot fields", async () => {
  const collector = createReadOnlyGeyserCollector({ store: fakeStore(), streamEpoch: "epoch-a" });
  await collector.start();
  await assert.rejects(collector.ingest(event({ sourceIdentity: undefined })));
  assert.equal(collector.status.faulted, true);
  const other = createReadOnlyGeyserCollector({ store: fakeStore(), streamEpoch: "epoch-a" });
  await other.start();
  await assert.rejects(other.ingest(event({ streamEpoch: "epoch-b" })));
  assert.equal(other.status.faulted, true);
});

test("rejects accessors without invoking them", async () => {
  const collector = createReadOnlyGeyserCollector({ store: fakeStore(), streamEpoch: "epoch-a" });
  await collector.start();
  let invoked = false;
  const hostile = event();
  Object.defineProperty(hostile, "payload", { enumerable: true, get() { invoked = true; throw new Error("no"); } });
  await assert.rejects(collector.ingest(hostile));
  assert.equal(invoked, false);
});

test("serializes concurrent writes and enforces bounded pending work", async () => {
  const store = fakeStore();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const original = store.commitObservation.bind(store);
  let calls = 0;
  store.commitObservation = async args => {
    calls += 1;
    if (calls === 1) await gate;
    return original(args);
  };
  const collector = createReadOnlyGeyserCollector({ store, streamEpoch: "epoch-a", maxPending: 1 });
  await collector.start();
  const first = collector.ingest(event());
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(collector.ingest(event({
    sourceIdentity: { scheme: "yellowstone.account.write-version", key: "slot:101:pubkey:def:write:9" }
  })), /backpressure/);
  release();
  await first;
  await collector.drain();
  assert.equal(calls, 1);
  assert.equal(collector.status.faulted, true);
});

test("stop drains accepted work and rejects subsequent ingestion", async () => {
  const store = fakeStore();
  const collector = createReadOnlyGeyserCollector({ store, streamEpoch: "epoch-a" });
  await collector.start();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const original = store.commitObservation.bind(store);
  store.commitObservation = async args => {
    await gate;
    return original(args);
  };
  const accepted = collector.ingest(event());
  const stopping = collector.stop();
  release();
  await Promise.all([accepted, stopping]);
  await assert.rejects(collector.ingest(event({ sourceIdentity: { scheme: "yellowstone.account.write-version", key: "later" } })));
  assert.equal(collector.status.stopped, true);
});
