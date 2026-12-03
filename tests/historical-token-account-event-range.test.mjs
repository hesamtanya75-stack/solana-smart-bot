import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { recomputeHistoricalCaptureEventRange } from "../historical-token-account-event-range.mjs";

const txSignature = "1".repeat(64);
const txBlockhash = "1".repeat(32);
const genesisHash = "1".repeat(32);
const eventSchema = "solana-historical-capture-event/v1";

function canonicalJson(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort((left, right) => Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"))).map(key =>
      JSON.stringify(key) + ":" + canonicalJson(value[key])
    ).join(",") + "}";
  }
  return JSON.stringify(value);
}
function makeEvents() {
  return [
    {
      schema: eventSchema,
      clusterGenesisHash: genesisHash,
      providerId: "provider-a",
      streamId: "stream-a",
      streamEpoch: "epoch-1",
      sequence: 20,
      eventKind: "transaction.notification",
      slot: 101,
      transactionSignature: txSignature,
      transactionIndex: 4,
      payload: { status: "processed", nested: { b: 2, a: 1 } },
      sourceContext: { commitment: "confirmed", notification: "transaction" }
    },
    {
      schema: eventSchema,
      clusterGenesisHash: genesisHash,
      providerId: "provider-a",
      streamId: "stream-a",
      streamEpoch: "epoch-1",
      sequence: 21,
      eventKind: "account.update",
      slot: 101,
      transactionSignature: txSignature,
      transactionIndex: 4,
      writeVersion: 8,
      payload: { account: "token-account", dataBase64: "AQID" },
      sourceContext: { commitment: "confirmed", notification: "account" }
    }
  ];
}
function makeManifest(events = makeEvents()) {
  return {
    schema: "solana-historical-capture-manifest/v1",
    operatorPublicKey: "1".repeat(32),
    streamId: "stream-a",
    sequenceStart: 20,
    sequenceEnd: 21,
    eventCount: events.length,
    eventRangeDigest: createHash("sha256").update(canonicalJson(events)).digest("hex"),
    previousManifestSha256: "a".repeat(64),
    transaction: { signature: txSignature, slot: 101, transactionIndex: 4, blockhash: txBlockhash },
    coverage: { startupSnapshotComplete: true, accountUpdatesComplete: true, transactionNotificationsComplete: true, gaps: [] },
    rootedChain: [{ slot: 101, blockhash: txBlockhash, parentSlot: 100, parentBlockhash: "1".repeat(32) }]
  };
}
function makeTrust() {
  return {
    eventSchema,
    clusterGenesisHash: genesisHash,
    providerId: "provider-a",
    streamId: "stream-a",
    streamEpoch: "epoch-1",
    allowedEventKinds: ["transaction.notification", "account.update"]
  };
}

test("recomputes a pinned contiguous event range without claiming provider completeness", () => {
  const events = makeEvents();
  const result = recomputeHistoricalCaptureEventRange(events, makeManifest(events), makeTrust());
  assert.equal(result.eventRangeDigestRecomputed, true);
  assert.equal(result.eventCount, 2);
  assert.equal(result.sequenceStart, 20);
  assert.equal(result.sequenceEnd, 21);
  assert.equal(result.targetTransactionObserved, true);
  assert.equal(result.providerEventCompletenessVerified, false);
  assert.equal(result.historicalAccountStateVerified, false);
  assert.equal(result.verified, false);
});

test("canonical digest is independent of object insertion order", () => {
  const events = makeEvents().map(event => ({
    sourceContext: event.sourceContext,
    payload: event.payload,
    eventKind: event.eventKind,
    sequence: event.sequence,
    streamEpoch: event.streamEpoch,
    streamId: event.streamId,
    providerId: event.providerId,
    clusterGenesisHash: event.clusterGenesisHash,
    schema: event.schema,
    ...(event.slot === undefined ? {} : { slot: event.slot }),
    ...(event.transactionSignature === undefined ? {} : { transactionSignature: event.transactionSignature }),
    ...(event.transactionIndex === undefined ? {} : { transactionIndex: event.transactionIndex }),
    ...(event.writeVersion === undefined ? {} : { writeVersion: event.writeVersion })
  }));
  const result = recomputeHistoricalCaptureEventRange(events, makeManifest(), makeTrust());
  assert.equal(result.eventRangeDigestRecomputed, true);
});

test("rejects missing, duplicate, reordered, and cross-stream sequence records", () => {
  const cases = [
    makeEvents().slice(0, 1),
    [makeEvents()[0], { ...makeEvents()[1], sequence: 20 }],
    makeEvents().reverse(),
    [makeEvents()[0], { ...makeEvents()[1], streamId: "other-stream" }]
  ];
  for (const events of cases) {
    const result = recomputeHistoricalCaptureEventRange(events, makeManifest(), makeTrust());
    assert.equal(result.eventRangeDigestRecomputed, false);
    assert.equal(result.verified, false);
  }
});

test("rejects altered payload and a digest not recomputed from retained event bytes", () => {
  const events = makeEvents();
  events[1].payload.dataBase64 = "BAUG";
  const result = recomputeHistoricalCaptureEventRange(events, makeManifest(), makeTrust());
  assert.equal(result.reason, "event-range-digest-mismatch");
  assert.equal(result.providerEventCompletenessVerified, false);
});

test("rejects unpinned provider, cluster, epoch, and event kind", () => {
  const mutations = [
    event => { event.providerId = "other"; },
    event => { event.clusterGenesisHash = "2".repeat(32); },
    event => { event.streamEpoch = "epoch-2"; },
    event => { event.eventKind = "unknown.variant"; }
  ];
  for (const mutate of mutations) {
    const events = makeEvents();
    mutate(events[0]);
    const result = recomputeHistoricalCaptureEventRange(events, makeManifest(), makeTrust());
    assert.equal(result.eventRangeDigestRecomputed, false);
  }
});

test("does not treat an account update as the target transaction notification", () => {
  const events = makeEvents();
  events[0].eventKind = "account.update";
  const manifest = makeManifest(events);
  const result = recomputeHistoricalCaptureEventRange(events, manifest, makeTrust());
  assert.equal(result.reason, "target-transaction-not-present-in-event-range");
  assert.equal(result.targetTransactionObserved, undefined);
  assert.equal(result.verified, false);
});

test("rejects duplicate notifications for the exact target transaction", () => {
  const events = makeEvents();
  events[1] = { ...events[0], sequence: 21 };
  const result = recomputeHistoricalCaptureEventRange(events, makeManifest(events), makeTrust());
  assert.equal(result.reason, "duplicate-target-transaction-notification");
  assert.equal(result.verified, false);
});

test("rejects a range without the exact target transaction signature, slot, and index", () => {
  const events = makeEvents();
  for (const event of events) event.transactionIndex = 5;
  const manifest = makeManifest();
  manifest.eventRangeDigest = createHash("sha256").update(canonicalJson(events)).digest("hex");
  const result = recomputeHistoricalCaptureEventRange(events, manifest, makeTrust());
  assert.equal(result.reason, "target-transaction-not-present-in-event-range");
});

test("rejects hostile accessors without invoking them", () => {
  const events = makeEvents();
  let invoked = false;
  Object.defineProperty(events[0], "payload", {
    enumerable: true,
    get() { invoked = true; throw new Error("getter must not run"); }
  });
  const result = recomputeHistoricalCaptureEventRange(events, makeManifest(), makeTrust());
  assert.equal(result.eventRangeDigestRecomputed, false);
  assert.equal(invoked, false);
});


test("rejects oversized event string payloads before digest allocation", () => {
  const events = makeEvents();
  events[0].payload.oversized = "x".repeat(4 * 1024 * 1024 + 1);
  const result = recomputeHistoricalCaptureEventRange(events, makeManifest(), makeTrust());
  assert.equal(result.eventRangeDigestRecomputed, false);
  assert.equal(result.reason, "event-range-input-inspection-failed");
});
