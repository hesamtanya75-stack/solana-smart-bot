import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";
import { HistoricalCaptureManifestCursor } from "../historical-token-account-capture-cursor.mjs";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function encodeBase58(bytes) {
  let number = 0n;
  for (const byte of bytes) number = number * 256n + BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    encoded = ALPHABET[Number(number % 58n)] + encoded;
    number /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    encoded = "1" + encoded;
  }
  return encoded;
}
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key =>
      `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const privateKey = new Uint8Array(32).fill(31);
const publicKey = encodeBase58(ed25519.getPublicKey(privateKey));
const rootHash = encodeBase58(new Uint8Array(32).fill(41));
const targetHash = encodeBase58(new Uint8Array(32).fill(42));
const tipHash = encodeBase58(new Uint8Array(32).fill(43));
const txSignature = encodeBase58(new Uint8Array(64).fill(44));
const previousDigest = "b".repeat(64);
const genesisHash = encodeBase58(new Uint8Array(32).fill(51));
const internalToken = "cursor-internal-test-token-0123456789";
const eventIngestToken = "event-ingest-internal-token-0123456789";

function makeEnv() {
  return {
    HISTORICAL_CAPTURE_TRUST_CONFIG_VERSION: "1",
    HISTORICAL_CAPTURE_OPERATOR_KEY_ID: "operator-key-a",
    HISTORICAL_CAPTURE_OPERATOR_PUBLIC_KEY: publicKey,
    HISTORICAL_CAPTURE_STREAM_ID: "geyser-stream-a",
    HISTORICAL_CAPTURE_ROOT_ANCHOR_ID: "trusted-root-a",
    HISTORICAL_CAPTURE_ROOT_ANCHOR_SLOT: "100",
    HISTORICAL_CAPTURE_ROOT_ANCHOR_BLOCKHASH: rootHash,
    HISTORICAL_CAPTURE_CLUSTER_GENESIS_HASH: genesisHash,
    HISTORICAL_CAPTURE_PROVIDER_ID: "provider-a",
    HISTORICAL_CAPTURE_STREAM_EPOCH: "epoch-1",
    HISTORICAL_CAPTURE_ALLOWED_EVENT_KINDS: "transaction.notification,account.update",
    HISTORICAL_CAPTURE_CURSOR_INTERNAL_TOKEN: internalToken,
    HISTORICAL_CAPTURE_EVENT_INGEST_TOKEN: eventIngestToken,
    HISTORICAL_CAPTURE_INITIAL_SEQUENCE: "40",
    HISTORICAL_CAPTURE_INITIAL_PREVIOUS_MANIFEST_SHA256: previousDigest
  };
}

function makeEvents(payload) {
  const tx = payload.transaction;
  const common = {
    schema: "solana-historical-capture-event/v1",
    clusterGenesisHash: genesisHash,
    providerId: "provider-a",
    streamId: "geyser-stream-a",
    streamEpoch: "epoch-1",
    slot: tx.slot,
    transactionSignature: tx.signature,
    transactionIndex: tx.transactionIndex
  };
  return [
    { ...common, sequence: payload.sequenceStart, eventKind: "transaction.notification",
      payload: { status: "finalized" }, sourceContext: { source: "geyser-v3", commitment: "finalized" } },
    { ...common, sequence: payload.sequenceStart + 1, eventKind: "account.update", writeVersion: 8,
      payload: { account: "token-account-a", dataBase64: "AQID" }, sourceContext: { source: "geyser-v3", notification: "account" } },
    { ...common, sequence: payload.sequenceStart + 2, eventKind: "account.update", writeVersion: 9,
      payload: { account: "token-account-b", dataBase64: "BAUG" }, sourceContext: { source: "geyser-v3", notification: "account" } }
  ];
}
function digestEvents(events) {
  return createHash("sha256").update(canonicalJson(events), "utf8").digest("hex");
}
function eventBatchId(events) {
  const withoutCallerSequence = events.map(({ sequence, ...event }) => event);
  return digestEvents(withoutCallerSequence);
}
function signManifest(manifest) {
  manifest.payload.eventRangeDigest = digestEvents(makeEvents(manifest.payload));
  manifest.signature = encodeBase58(ed25519.sign(
    new TextEncoder().encode(canonicalJson(manifest.payload)), privateKey
  ));
  return manifest;
}
function makeManifest() {
  const payload = {
    schema: "solana-historical-capture-manifest/v1",
    operatorPublicKey: publicKey,
    streamId: "geyser-stream-a",
    sequenceStart: 40,
    sequenceEnd: 42,
    eventCount: 3,
    eventRangeDigest: "",
    previousManifestSha256: previousDigest,
    transaction: {
      signature: txSignature,
      slot: 101,
      transactionIndex: 2,
      blockhash: targetHash
    },
    coverage: {
      startupSnapshotComplete: true,
      accountUpdatesComplete: true,
      transactionNotificationsComplete: true,
      gaps: []
    },
    rootedChain: [
      { slot: 101, blockhash: targetHash, parentSlot: 100, parentBlockhash: rootHash },
      { slot: 105, blockhash: tipHash, parentSlot: 101, parentBlockhash: targetHash }
    ]
  };
  return signManifest({ payload });
}

class MemoryStorage {
  constructor() { this.values = new Map(); this.tail = Promise.resolve(); }
  async get(key) {
    const value = this.values.get(key);
    return value === undefined ? undefined : structuredClone(value);
  }
  async transaction(callback) {
    const previous = this.tail;
    let release;
    this.tail = new Promise(resolve => { release = resolve; });
    await previous;
    try {
      const txn = {
        get: async key => {
          const value = this.values.get(key);
          return value === undefined ? undefined : structuredClone(value);
        },
        put: async (key, value) => { this.values.set(key, structuredClone(value)); },
        list: async ({ prefix = "", limit = Infinity } = {}) => new Map(
          [...this.values.entries()]
            .filter(([key]) => key.startsWith(prefix))
            .sort(([left], [right]) => left.localeCompare(right))
            .slice(0, limit)
            .map(([key, value]) => [key, structuredClone(value)])
        )
      };
      return await callback(txn);
    } finally {
      release();
    }
  }
}

function setup(env = makeEnv()) {
  const storage = new MemoryStorage();
  const ctx = { storage };
  const cursor = new HistoricalCaptureManifestCursor(ctx, env);
  // Test harness models the trusted internal ingestion caller separately from
  // the commit caller. Production code never accepts events on /commit.
  const object = {
    fetch: async request => {
      const url = new URL(request.url);
      if (url.pathname !== "/commit" || request.method !== "POST" ||
          request.headers.get("Authorization") !== `Bearer ${internalToken}`) {
        return cursor.fetch(request);
      }
      let body;
      try { body = await request.clone().json(); } catch { return cursor.fetch(request); }
      if (!body || Object.keys(body).length !== 2 ||
          !Object.hasOwn(body, "manifest") || !Array.isArray(body.events)) {
        return cursor.fetch(request);
      }
      const ingest = await cursor.fetch(new Request("https://cursor.internal/ingest", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${eventIngestToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ batchId: eventBatchId(body.events), events: body.events })
      }));
      if (!ingest.ok) return ingest;
      return cursor.fetch(new Request("https://cursor.internal/commit", {
        method: "POST",
        headers: {
          Authorization: request.headers.get("Authorization") || `Bearer ${internalToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ manifest: body.manifest })
      }));
    }
  };
  return { storage, object, cursor };
}
function rawJsonRequest(path, rawBody) {
  return new Request(`https://cursor.internal${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${internalToken}`,
      "Content-Type": "application/json"
    },
    body: rawBody
  });
}
function request(path, { method = "GET", token = internalToken, body } = {}) {
  const headers = {};
  if (token !== null) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let requestBody = body?.manifest?.payload?.transaction && !Object.hasOwn(body, "events")
    ? { ...body, events: makeEvents(body.manifest.payload) }
    : body;
  if (path === "/ingest" && requestBody && Array.isArray(requestBody.events) &&
      !Object.hasOwn(requestBody, "batchId")) {
    requestBody = { ...requestBody, batchId: eventBatchId(requestBody.events) };
  }
  return new Request(`https://cursor.internal${path}`, {
    method, headers, body: requestBody === undefined ? undefined : JSON.stringify(requestBody)
  });
}

async function initializeCursor(object) {
  const response = await object.fetch(request("/initialize", { method: "POST" }));
  assert.equal(response.status, 200);
}

test("does not execute accessor-backed cursor Worker bindings", async () => {
  const env = makeEnv();
  let getterCalls = 0;
  Object.defineProperty(env, "HISTORICAL_CAPTURE_CURSOR_INTERNAL_TOKEN", {
    enumerable: true,
    get() { getterCalls++; throw new Error("must not execute"); }
  });
  const { object, storage } = setup(env);
  const response = await object.fetch(request("/initialize", { method: "POST" }));
  assert.equal(response.status, 503);
  assert.equal(getterCalls, 0);
  assert.equal(await storage.get("historical_capture_manifest_cursor_v1"), undefined);
});

test("fails closed when cursor Worker environment reflection throws", async () => {
  const env = new Proxy(makeEnv(), {
    ownKeys() { throw new Error("reflection denied"); }
  });
  const { object, storage } = setup(env);
  const response = await object.fetch(request("/initialize", { method: "POST" }));
  assert.equal(response.status, 503);
  assert.equal(await storage.get("historical_capture_manifest_cursor_v1"), undefined);
});

test("cursor reads are side-effect free and initialization is explicit", async () => {
  const { object, storage } = setup();
  const before = await object.fetch(request("/cursor"));
  assert.equal(before.status, 503);
  assert.equal(await storage.get("historical_capture_manifest_cursor_v1"), undefined);

  const response = await object.fetch(request("/initialize", { method: "POST" }));
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.cursor.nextSequence, 40);
  assert.equal(result.cursor.previousManifestSha256, previousDigest);
  assert.equal(result.cursor.revision, 0);
  assert.equal("pinnedOperatorPublicKey" in result.cursor, false);
  const after = await object.fetch(request("/cursor"));
  assert.equal(after.status, 200);
  assert.equal((await after.json()).cursor.nextSequence, 40);
});

test("does not overwrite falsy or null persisted cursor values during initialization", async () => {
  for (const corrupted of [null, false, 0, ""]) {
    const { object, storage } = setup();
    storage.values.set("historical_capture_manifest_cursor_v1", corrupted);
    const response = await object.fetch(request("/initialize", { method: "POST" }));
    assert.equal(response.status, 503);
    assert.equal(await storage.get("historical_capture_manifest_cursor_v1"), corrupted);
  }

  // Exercise the transaction re-check when a corrupt value appears after the
  // initial read but before the initialization transaction obtains the lock.
  const { object, storage } = setup();
  storage.values.set("historical_capture_manifest_cursor_v1", null);
  storage.get = async () => undefined;
  const raced = await object.fetch(request("/initialize", { method: "POST" }));
  assert.equal(raced.status, 503);
  assert.equal(storage.values.get("historical_capture_manifest_cursor_v1"), null);
});

test("rejects GET initialization and bodies on the explicit initialization route", async () => {
  const { object, storage } = setup();
  assert.equal((await object.fetch(request("/initialize"))).status, 405);
  assert.equal((await object.fetch(request("/initialize", {
    method: "POST", body: { nextSequence: 999 }
  }))).status, 400);
  assert.equal(await storage.get("historical_capture_manifest_cursor_v1"), undefined);
});

test("commit requires explicit initialization and never creates cursor state", async () => {
  const { object, storage } = setup();
  const uninitialized = await object.fetch(request("/commit", {
    method: "POST", body: { manifest: makeManifest() }
  }));
  assert.equal(uninitialized.status, 503);
  assert.equal(await storage.get("historical_capture_manifest_cursor_v1"), undefined);

  const invalidSetup = setup();
  const invalidManifest = makeManifest();
  invalidManifest.payload.eventRangeDigest = "c".repeat(64);
  const rejected = await invalidSetup.object.fetch(request("/commit", {
    method: "POST", body: { manifest: invalidManifest }
  }));
  assert.equal(rejected.status, 503);
  assert.equal(await invalidSetup.storage.get("historical_capture_manifest_cursor_v1"), undefined);

  await initializeCursor(object);
  const committed = await object.fetch(request("/commit", {
    method: "POST", body: { manifest: makeManifest() }
  }));
  assert.equal(committed.status, 200);
});

test("authenticates then atomically advances sequence and previous-manifest digest", async () => {
  const { object } = setup();
  await initializeCursor(object);
  const response = await object.fetch(request("/commit", {
    method: "POST", body: { manifest: makeManifest() }
  }));
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.committed, true);
  assert.equal(result.manifestAuthenticated, true);
  assert.equal(result.rootedSlotContinuityVerified, true);
  assert.equal(result.verified, false);
  assert.equal(result.cursor.nextSequence, 43);
  assert.equal(result.cursor.revision, 1);
  assert.equal(result.cursor.previousManifestSha256, result.manifestSha256);
});

test("returns idempotent duplicate success after commit when the original response is lost", async () => {
  const { object, storage } = setup();
  await initializeCursor(object);
  const manifest = makeManifest();
  const first = await object.fetch(request("/commit", { method: "POST", body: { manifest } }));
  const firstResult = await first.json();
  assert.equal(first.status, 200);
  assert.equal(firstResult.committed, true);
  assert.equal(firstResult.duplicate, undefined);

  // Simulate response loss by retrying the exact signed request.
  const persistedAfterCommit = await storage.get("historical_capture_manifest_cursor_v1");
  const retry = await object.fetch(request("/commit", { method: "POST", body: { manifest } }));
  const retryResult = await retry.json();
  assert.equal(retry.status, 200);
  assert.equal(retryResult.committed, true);
  assert.equal(retryResult.duplicate, true);
  assert.equal(retryResult.manifestSha256, firstResult.manifestSha256);
  assert.deepEqual(retryResult.cursor, firstResult.cursor);
  assert.deepEqual(
    await storage.get("historical_capture_manifest_cursor_v1"),
    persistedAfterCommit
  );
});

test("does not classify an older committed manifest as the latest idempotent retry", async () => {
  const { object } = setup();
  await initializeCursor(object);
  const firstManifest = makeManifest();
  const first = await object.fetch(request("/commit", { method: "POST", body: { manifest: firstManifest } }));
  const firstResult = await first.json();
  assert.equal(first.status, 200);

  const laterManifest = makeManifest();
  laterManifest.payload.transaction.signature = encodeBase58(new Uint8Array(64).fill(45));
  laterManifest.payload.transaction.transactionIndex = 3;
  laterManifest.payload.sequenceStart = 43;
  laterManifest.payload.sequenceEnd = 45;
  laterManifest.payload.previousManifestSha256 = firstResult.manifestSha256;
  laterManifest.payload.eventRangeDigest = "c".repeat(64);
  signManifest(laterManifest);
  const later = await object.fetch(request("/commit", { method: "POST", body: { manifest: laterManifest } }));
  assert.equal(later.status, 200);

  const staleRetry = await object.fetch(request("/commit", { method: "POST", body: { manifest: firstManifest } }));
  assert.equal(staleRetry.status, 422);
  const cursor = await (await object.fetch(request("/cursor"))).json();
  assert.equal(cursor.cursor.nextSequence, 46);
  assert.equal(cursor.cursor.revision, 2);
});

test("does not accept a stale duplicate snapshot after a later manifest commits", async () => {
  const { object, storage } = setup();
  await initializeCursor(object);
  const firstManifest = makeManifest();
  const first = await object.fetch(request("/commit", { method: "POST", body: { manifest: firstManifest } }));
  const firstResult = await first.json();
  assert.equal(first.status, 200);

  const laterManifest = makeManifest();
  laterManifest.payload.transaction.signature = encodeBase58(new Uint8Array(64).fill(46));
  laterManifest.payload.transaction.transactionIndex = 3;
  laterManifest.payload.sequenceStart = 43;
  laterManifest.payload.sequenceEnd = 45;
  laterManifest.payload.previousManifestSha256 = firstResult.manifestSha256;
  laterManifest.payload.eventRangeDigest = "c".repeat(64);
  signManifest(laterManifest);

  let releaseRead;
  let markReadStarted;
  const readStarted = new Promise(resolve => { markReadStarted = resolve; });
  const readGate = new Promise(resolve => { releaseRead = resolve; });
  const originalGet = storage.get.bind(storage);
  let holdFirstRead = true;
  storage.get = async key => {
    const value = await originalGet(key);
    if (holdFirstRead) {
      holdFirstRead = false;
      markReadStarted();
      await readGate;
    }
    return value;
  };

  const staleRetryPromise = object.fetch(request("/commit", {
    method: "POST", body: { manifest: firstManifest }
  }));
  await readStarted;

  const later = await object.fetch(request("/commit", {
    method: "POST", body: { manifest: laterManifest }
  }));
  assert.equal(later.status, 200);
  releaseRead();

  const staleRetry = await staleRetryPromise;
  assert.equal(staleRetry.status, 422);
  const cursor = await (await object.fetch(request("/cursor"))).json();
  assert.equal(cursor.cursor.nextSequence, 46);
  assert.equal(cursor.cursor.revision, 2);
});

test("concurrent identical commits can advance the cursor only once", async () => {
  const { object } = setup();
  await initializeCursor(object);
  const manifest = makeManifest();
  const responses = await Promise.all([
    object.fetch(request("/commit", { method: "POST", body: { manifest } })),
    object.fetch(request("/commit", { method: "POST", body: { manifest } }))
  ]);
  const results = await Promise.all(responses.map(async response => ({
    status: response.status,
    body: await response.json()
  })));
  // Both callers may receive success: the second is an idempotent duplicate,
  // but the persisted cursor must advance exactly once.
  assert.ok(results.every(result => result.status === 200));
  assert.equal(results.filter(result => result.body.duplicate === true).length, 1);
  assert.equal(results.filter(result => result.body.duplicate !== true).length, 1);
  const cursor = await (await object.fetch(request("/cursor"))).json();
  assert.equal(cursor.cursor.nextSequence, 43);
  assert.equal(cursor.cursor.revision, 1);
});

test("simultaneous identical commits from the same cursor snapshot advance exactly once", async () => {
  const { object, storage } = setup();
  await initializeCursor(object);
  const manifest = makeManifest();
  const cursorKey = "historical_capture_manifest_cursor_v1";
  const originalGet = storage.get.bind(storage);
  let snapshotReads = 0;
  let releaseSnapshots;
  let markBothSnapshots;
  const snapshotsReady = new Promise(resolve => { markBothSnapshots = resolve; });
  const snapshotGate = new Promise(resolve => { releaseSnapshots = resolve; });
  storage.get = async key => {
    const value = await originalGet(key);
    if (key === cursorKey && snapshotReads < 2) {
      snapshotReads++;
      if (snapshotReads === 2) markBothSnapshots();
      await snapshotGate;
    }
    return value;
  };

  const firstPromise = object.fetch(request("/commit", {
    method: "POST", body: { manifest }
  }));
  const secondPromise = object.fetch(request("/commit", {
    method: "POST", body: { manifest }
  }));
  await snapshotsReady;
  releaseSnapshots();

  const responses = await Promise.all([firstPromise, secondPromise]);
  const results = await Promise.all(responses.map(async response => ({
    status: response.status,
    body: await response.json()
  })));
  assert.ok(results.every(result => result.status === 200));
  assert.equal(results.filter(result => result.body.duplicate === true).length, 1);
  assert.equal(results.filter(result => result.body.duplicate !== true).length, 1);

  const persisted = await originalGet(cursorKey);
  assert.equal(persisted.nextSequence, 43);
  assert.equal(persisted.revision, 1);
  assert.equal(persisted.previousManifestSha256, results[0].body.manifestSha256);
});


test("fails closed when the atomic cursor write throws before commit", async () => {
  const { object, storage } = setup();
  await initializeCursor(object);
  const manifest = makeManifest();
  const ingested = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events: makeEvents(manifest.payload) }
  }));
  assert.equal(ingested.status, 200);
  const before = await storage.get("historical_capture_manifest_cursor_v1");
  const originalTransaction = storage.transaction.bind(storage);
  storage.transaction = callback => originalTransaction(txn => callback({
    get: txn.get,
    put: async () => { throw new Error("simulated durable write failure"); }
  }));

  const response = await object.fetch(request("/commit", {
    method: "POST", body: { manifest }
  }));
  assert.equal(response.status, 503);
  assert.deepEqual(
    await storage.get("historical_capture_manifest_cursor_v1"),
    before
  );
});

test("recovers idempotently when storage commits but the response path throws", async () => {
  const { object, storage } = setup();
  await initializeCursor(object);
  const manifest = makeManifest();
  const ingested = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events: makeEvents(manifest.payload) }
  }));
  assert.equal(ingested.status, 200);
  const before = await storage.get("historical_capture_manifest_cursor_v1");
  const originalTransaction = storage.transaction.bind(storage);
  let injected = false;

  storage.transaction = callback => originalTransaction(async txn => callback({
    get: txn.get,
    put: async (key, value) => {
      await txn.put(key, value);
      if (!injected) {
        injected = true;
        throw new Error("simulated ambiguous transaction outcome");
      }
    }
  }));

  const first = await object.fetch(request("/commit", {
    method: "POST", body: { manifest }
  }));
  assert.equal(first.status, 503);
  const afterAmbiguousOutcome = await storage.get("historical_capture_manifest_cursor_v1");
  assert.equal(afterAmbiguousOutcome.nextSequence, 43);
  assert.equal(afterAmbiguousOutcome.revision, before.revision + 1);

  const retry = await object.fetch(request("/commit", {
    method: "POST", body: { manifest }
  }));
  const result = await retry.json();
  assert.equal(retry.status, 200);
  assert.equal(result.duplicate, true);
  assert.equal(result.cursor.nextSequence, 43);
  assert.equal(result.cursor.revision, before.revision + 1);
  assert.deepEqual(
    await storage.get("historical_capture_manifest_cursor_v1"),
    afterAmbiguousOutcome
  );
});

test("rejects tampered manifests and leaves cursor unchanged", async () => {
  const { object } = setup();
  await initializeCursor(object);
  const manifest = makeManifest();
  manifest.payload.eventRangeDigest = "c".repeat(64);
  const response = await object.fetch(request("/commit", {
    method: "POST", body: { manifest }
  }));
  const result = await response.json();
  const cursor = await (await object.fetch(request("/cursor"))).json();
  assert.equal(response.status, 422);
  assert.equal(result.reason, "event-range-digest-mismatch");
  assert.equal(cursor.cursor.nextSequence, 40);
  assert.equal(cursor.cursor.revision, 0);
});

test("requires internal authentication and rejects extra request fields", async () => {
  const { object } = setup();
  const unauthorized = await object.fetch(request("/cursor", { token: "wrong-token" }));
  assert.equal(unauthorized.status, 401);
  const malformed = await object.fetch(request("/commit", {
    method: "POST", body: { manifest: makeManifest(), nextSequence: 999 }
  }));
  assert.equal(malformed.status, 400);
});

test("compares bearer tokens without prefix acceptance or variable-length byte loops", async () => {
  const { object } = setup();
  const valid = await object.fetch(request("/cursor"));
  assert.equal(valid.status, 503); // Authenticated; cursor is simply not initialized.

  for (const token of [
    "wrong-token",
    internalToken.slice(0, -1),
    internalToken + "x",
    "wrong token",
    internalToken + " x",
    "x".repeat(257)
  ]) {
    const response = await object.fetch(request("/cursor", { token }));
    assert.equal(response.status, 401);
  }
});

test("fails closed when initial cursor bindings are absent or malformed", async () => {
  const missing = makeEnv();
  delete missing.HISTORICAL_CAPTURE_INITIAL_SEQUENCE;
  const first = await setup(missing).object.fetch(request("/cursor"));
  assert.equal(first.status, 503);

  const malformed = makeEnv();
  malformed.HISTORICAL_CAPTURE_INITIAL_PREVIOUS_MANIFEST_SHA256 = "not-a-digest";
  const second = await setup(malformed).object.fetch(request("/cursor"));
  assert.equal(second.status, 503);
});

test("does not silently reset a persisted cursor when trusted anchors change", async () => {
  const env = makeEnv();
  const { object, storage } = setup(env);
  await object.fetch(request("/initialize", { method: "POST" }));
  const changedEnv = { ...env, HISTORICAL_CAPTURE_ROOT_ANCHOR_ID: "replacement-root" };
  const changed = new HistoricalCaptureManifestCursor({ storage }, changedEnv);
  const response = await changed.fetch(request("/cursor"));
  assert.equal(response.status, 503);
});


test("rejects operator public-key rotation against an initialized cursor without resetting state", async () => {
  const env = makeEnv();
  const { object, storage } = setup(env);
  const initial = await object.fetch(request("/initialize", { method: "POST" }));
  assert.equal(initial.status, 200);

  const rotatedEnv = {
    ...env,
    HISTORICAL_CAPTURE_OPERATOR_PUBLIC_KEY:
      encodeBase58(ed25519.getPublicKey(new Uint8Array(32).fill(99)))
  };
  const rotated = new HistoricalCaptureManifestCursor({ storage }, rotatedEnv);
  const response = await rotated.fetch(request("/cursor"));
  assert.equal(response.status, 503);
  const persisted = await storage.get("historical_capture_manifest_cursor_v1");
  assert.equal(persisted.nextSequence, 40);
  assert.equal(persisted.revision, 0);
  assert.equal(persisted.pinnedOperatorPublicKey, publicKey);
});

test("rejects stream identity rotation against an initialized cursor without resetting state", async () => {
  const env = makeEnv();
  const { object, storage } = setup(env);
  assert.equal((await object.fetch(request("/initialize", { method: "POST" }))).status, 200);

  const rotatedEnv = { ...env, HISTORICAL_CAPTURE_STREAM_ID: "geyser-stream-b" };
  const rotated = new HistoricalCaptureManifestCursor({ storage }, rotatedEnv);
  assert.equal((await rotated.fetch(request("/cursor"))).status, 503);
  const persisted = await storage.get("historical_capture_manifest_cursor_v1");
  assert.equal(persisted.streamId, "geyser-stream-a");
  assert.equal(persisted.nextSequence, 40);
  assert.equal(persisted.revision, 0);
});

test("rejects a correctly signed forked rooted chain without advancing the cursor", async () => {
  const { object } = setup();
  await initializeCursor(object);
  const manifest = makeManifest();
  manifest.payload.rootedChain[1].parentBlockhash = rootHash;
  manifest.signature = encodeBase58(ed25519.sign(
    new TextEncoder().encode(canonicalJson(manifest.payload)), privateKey
  ));

  const response = await object.fetch(request("/commit", {
    method: "POST", body: { manifest }
  }));
  const result = await response.json();
  assert.equal(response.status, 422);
  assert.equal(result.reason, "rooted-slot-parent-chain-discontinuity");

  const cursor = await (await object.fetch(request("/cursor"))).json();
  assert.equal(cursor.cursor.nextSequence, 40);
  assert.equal(cursor.cursor.revision, 0);
  assert.equal(cursor.cursor.previousManifestSha256, previousDigest);
});

test("rejects a signed sequence gap without advancing the cursor", async () => {
  const { object } = setup();
  await initializeCursor(object);
  const manifest = makeManifest();
  manifest.payload.sequenceStart = 41;
  manifest.payload.sequenceEnd = 43;
  signManifest(manifest);

  const response = await object.fetch(request("/commit", {
    method: "POST", body: { manifest }
  }));
  const result = await response.json();
  assert.equal(response.status, 422);
  assert.equal(result.reason, "event-store-range-missing-or-untrusted");

  const cursor = await (await object.fetch(request("/cursor"))).json();
  assert.equal(cursor.cursor.nextSequence, 40);
  assert.equal(cursor.cursor.revision, 0);
});


test("requires JSON content type and does not initialize the cursor for rejected media types", async () => {
  const { object, storage } = setup();
  const response = await object.fetch(new Request("https://cursor.internal/commit", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${internalToken}`,
      "Content-Type": "text/plain"
    },
    body: JSON.stringify({ manifest: makeManifest() })
  }));
  assert.equal(response.status, 415);
  assert.equal(await storage.get("historical_capture_manifest_cursor_v1"), undefined);
});

test("rejects duplicate JSON keys at every object depth before cursor initialization", async () => {
  const { object, storage } = setup();
  const duplicateTopLevel = await object.fetch(rawJsonRequest(
    "/commit", '{"manifest":{},"manifest":{}}'
  ));
  assert.equal(duplicateTopLevel.status, 400);

  const duplicateNested = await object.fetch(rawJsonRequest(
    "/commit", '{"manifest":{"payload":{"streamId":"one","streamId":"two"}}}'
  ));
  assert.equal(duplicateNested.status, 400);

  const escapedEquivalent = await object.fetch(rawJsonRequest(
    "/commit", '{"manifest":{"payload":{"a":1,"\\u0061":2}}}'
  ));
  assert.equal(escapedEquivalent.status, 400);
  assert.equal(await storage.get("historical_capture_manifest_cursor_v1"), undefined);
});

test("rejects JSON bodies exceeding parser depth and node budgets", async () => {
  const { object, storage } = setup();
  const tooDeep = '{"manifest":' + "[".repeat(66) + "0" + "]".repeat(66) + "}";
  const depthResponse = await object.fetch(rawJsonRequest("/commit", tooDeep));
  assert.equal(depthResponse.status, 400);

  const tooManyNodes = '{"manifest":[' + "0,".repeat(120001) + "0]}";
  const nodeResponse = await object.fetch(rawJsonRequest("/commit", tooManyNodes));
  assert.equal(nodeResponse.status, 400);
  assert.equal(await storage.get("historical_capture_manifest_cursor_v1"), undefined);
});

test("rejects malformed JSON and invalid UTF-8 without initializing cursor state", async () => {
  const { object, storage } = setup();
  const malformed = await object.fetch(new Request("https://cursor.internal/commit", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${internalToken}`,
      "Content-Type": "application/json"
    },
    body: "{"
  }));
  assert.equal(malformed.status, 400);

  const invalidUtf8 = await object.fetch(new Request("https://cursor.internal/commit", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${internalToken}`,
      "Content-Type": "application/json"
    },
    body: new Uint8Array([0xff, 0xfe, 0xfd])
  }));
  assert.equal(invalidUtf8.status, 400);
  assert.equal(await storage.get("historical_capture_manifest_cursor_v1"), undefined);
});

test("rejects an oversized manifest body before cursor initialization", async () => {
  const { object, storage } = setup();
  const oversized = { manifest: "x".repeat(5 * 1024 * 1024 + 1) };
  const response = await object.fetch(request("/commit", {
    method: "POST",
    body: oversized
  }));
  assert.equal(response.status, 413);
  assert.equal(await storage.get("historical_capture_manifest_cursor_v1"), undefined);
});

test("returns 405 for unsupported methods on known cursor paths", async () => {
  const { object } = setup();
  const response = await object.fetch(new Request("https://cursor.internal/commit", {
    method: "PUT",
    headers: { Authorization: `Bearer ${internalToken}` }
  }));
  assert.equal(response.status, 405);
});

test("fails closed on persisted cursor records with unexpected fields", async () => {
  const { object, storage } = setup();
  assert.equal((await object.fetch(request("/initialize", { method: "POST" }))).status, 200);
  const persisted = await storage.get("historical_capture_manifest_cursor_v1");
  persisted.untrustedExtra = "must-not-be-ignored";
  await storage.values.set("historical_capture_manifest_cursor_v1", persisted);

  const response = await object.fetch(request("/cursor"));
  assert.equal(response.status, 503);
  const unchanged = await storage.get("historical_capture_manifest_cursor_v1");
  assert.equal(unchanged.nextSequence, 40);
  assert.equal(unchanged.revision, 0);
});

test("refuses commits before cursor sequence or revision counters become unusable", async () => {
  for (const field of ["nextSequence", "revision"]) {
    const { object, storage } = setup();
    assert.equal((await object.fetch(request("/initialize", { method: "POST" }))).status, 200);
    const persisted = await storage.get("historical_capture_manifest_cursor_v1");
    persisted[field] = Number.MAX_SAFE_INTEGER - 1;
    await storage.values.set("historical_capture_manifest_cursor_v1", persisted);

    const response = await object.fetch(request("/commit", {
      method: "POST",
      body: { manifest: makeManifest() }
    }));
    assert.equal(response.status, 503);
    const unchanged = await storage.get("historical_capture_manifest_cursor_v1");
    assert.equal(unchanged[field], Number.MAX_SAFE_INTEGER - 1);
  }
});

test("rejects an oversized internal cursor token configuration", async () => {
  const env = { ...makeEnv(), HISTORICAL_CAPTURE_CURSOR_INTERNAL_TOKEN: "x".repeat(257) };
  const response = await setup(env).object.fetch(request("/cursor"));
  assert.equal(response.status, 503);
});


test("requires retained event records in every commit request", async () => {
  const { object } = setup();
  await initializeCursor(object);
  const manifest = makeManifest();
  const response = await object.fetch(rawJsonRequest("/commit", JSON.stringify({ manifest })));
  assert.equal(response.status, 422);
  assert.equal((await response.json()).reason, "event-store-range-missing-or-untrusted");
  const cursor = await (await object.fetch(request("/cursor"))).json();
  assert.equal(cursor.cursor.nextSequence, 40);
  assert.equal(cursor.cursor.revision, 0);
});

test("rejects event digest mismatch and missing sequence records without advancing cursor", async () => {
  const { object } = setup();
  await initializeCursor(object);
  const manifest = makeManifest();
  const altered = makeEvents(manifest.payload);
  altered[1].payload.dataBase64 = "////";
  const mismatch = await object.fetch(request("/commit", {
    method: "POST", body: { manifest, events: altered }
  }));
  assert.equal(mismatch.status, 422);
  assert.equal((await mismatch.json()).reason, "event-range-digest-mismatch");

  const missingSetup = setup();
  await initializeCursor(missingSetup.object);
  const missing = await missingSetup.object.fetch(request("/commit", {
    method: "POST", body: { manifest, events: makeEvents(manifest.payload).slice(0, 2) }
  }));
  assert.equal(missing.status, 422);
  assert.equal((await missing.json()).reason, "event-store-range-missing-or-untrusted");
  const cursor = await (await missingSetup.object.fetch(request("/cursor"))).json();
  assert.equal(cursor.cursor.nextSequence, 40);
  assert.equal(cursor.cursor.revision, 0);
});

test("recomputes the retained event digest before acknowledging a manifest replay", async () => {
  const { object, storage } = setup();
  await initializeCursor(object);
  const manifest = makeManifest();
  const first = await object.fetch(request("/commit", { method: "POST", body: { manifest } }));
  assert.equal(first.status, 200);
  const committed = await storage.get("historical_capture_manifest_cursor_v1");

  const altered = makeEvents(manifest.payload);
  altered[0].payload.status = "separate-later-batch-with-altered-bytes";
  const appended = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken,
    body: { events: altered, batchId: eventBatchId(altered) }
  }));
  assert.equal(appended.status, 200);
  assert.equal((await appended.json()).sequenceStart, 43);

  const replay = await object.fetch(request("/commit", {
    method: "POST", body: { manifest }
  }));
  assert.equal(replay.status, 200);
  const replayResult = await replay.json();
  assert.equal(replayResult.duplicate, true);
  assert.equal(replayResult.eventRangeDigestRecomputed, true);
  assert.deepEqual(await storage.get("historical_capture_manifest_cursor_v1"), committed);
});

test("concurrent competing manifests cannot both advance the same cursor revision", async () => {
  const { object } = setup();
  await initializeCursor(object);
  const first = makeManifest();
  const second = makeManifest();
  second.payload.rootedChain.push({
    slot: 110,
    blockhash: encodeBase58(new Uint8Array(32).fill(45)),
    parentSlot: 105,
    parentBlockhash: tipHash
  });
  signManifest(second);
  const responses = await Promise.all([
    object.fetch(request("/commit", { method: "POST", body: { manifest: first } })),
    object.fetch(request("/commit", { method: "POST", body: { manifest: second } }))
  ]);
  const statuses = responses.map(response => response.status).sort();
  assert.equal(statuses.filter(status => status === 200).length, 1);
  assert.ok(statuses.every(status => status === 200 || status === 409 || status === 422));
  const cursor = await (await object.fetch(request("/cursor"))).json();
  assert.equal(cursor.cursor.nextSequence, 43);
  assert.equal(cursor.cursor.revision, 1);
});


test("event ingestion requires its distinct internal credential", async () => {
  const { object } = setup();
  const unauthorized = await object.fetch(request("/ingest", {
    method: "POST", token: internalToken, body: { events: makeEvents(makeManifest().payload) }
  }));
  assert.equal(unauthorized.status, 401);
  const authorized = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events: makeEvents(makeManifest().payload) }
  }));
  assert.equal(authorized.status, 200);
  const result = await authorized.json();
  assert.equal(result.ingested, true);
  assert.equal(result.providerEventCompletenessVerified, false);
  assert.equal(result.verified, false);
});

test("event store accepts exact idempotent ingestion and rejects conflicting reuse of a batch ID", async () => {
  const { object, storage } = setup();
  const events = makeEvents(makeManifest().payload);
  const batchId = "stable-event-batch-id-0001";
  const first = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events, batchId }
  }));
  assert.equal(first.status, 200);
  const firstResult = await first.json();
  assert.equal(firstResult.duplicate, false);
  assert.equal(firstResult.nextSequence, 43);

  const duplicate = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events, batchId }
  }));
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json()).duplicate, true);

  const altered = structuredClone(events);
  altered[1].payload.dataBase64 = "////";
  const conflict = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events: altered, batchId }
  }));
  assert.equal(conflict.status, 422);
  assert.equal((await conflict.json()).reason, "event-store-batch-id-conflict");
  const meta = await storage.get("historical_capture_event_store_meta_v1");
  assert.equal(meta.nextSequence, 43);
  assert.equal(meta.revision, 1);
});

test("event store allocates its own contiguous sequences and ignores caller sequence values", async () => {
  const { object, storage } = setup();
  const events = makeEvents(makeManifest().payload).map(event => ({
    ...event, sequence: event.sequence + 900
  }));
  const response = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events }
  }));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.sequenceStart, 40);
  assert.equal(result.sequenceEnd, 42);
  assert.deepEqual(result.events.map(event => event.sequence), [40, 41, 42]);
  const meta = await storage.get("historical_capture_event_store_meta_v1");
  assert.equal(meta.nextSequence, 43);
  assert.equal(meta.revision, 1);
});

test("cursor commit reads only the server event store and rejects caller-supplied event fields", async () => {
  const { object, cursor } = setup();
  await initializeCursor(object);
  const manifest = makeManifest();
  const direct = await cursor.fetch(new Request("https://cursor.internal/commit", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${internalToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ manifest, events: makeEvents(manifest.payload) })
  }));
  assert.equal(direct.status, 400);
  const ingested = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events: makeEvents(manifest.payload) }
  }));
  assert.equal(ingested.status, 200);
  const committed = await object.fetch(request("/commit", { method: "POST", body: { manifest } }));
  assert.equal(committed.status, 200);
  const result = await committed.json();
  assert.equal(result.eventRangeDigestRecomputed, true);
  assert.equal(result.cursor.nextSequence, 43);
});


test("manifest cursor cannot advance when the referenced batch receipt is missing", async () => {
  const { object, cursor, storage } = setup();
  await initializeCursor(object);
  const manifest = makeManifest();
  const events = makeEvents(manifest.payload);
  const batchId = eventBatchId(events);
  const ingested = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events, batchId }
  }));
  assert.equal(ingested.status, 200);

  const before = await storage.get("historical_capture_manifest_cursor_v1");
  storage.values.delete("historical_capture_event_batch_v1:" + batchId);

  const response = await cursor.fetch(rawJsonRequest("/commit", JSON.stringify({ manifest })));
  assert.equal(response.status, 422);
  assert.equal((await response.json()).reason, "event-store-range-missing-or-untrusted");
  assert.deepEqual(
    await storage.get("historical_capture_manifest_cursor_v1"),
    before
  );
  const visible = await (await object.fetch(request("/cursor"))).json();
  assert.equal(visible.cursor.nextSequence, 40);
  assert.equal(visible.cursor.revision, 0);
});


test("manifest cursor cannot advance when a batch receipt content is altered", async () => {
  const { object, cursor, storage } = setup();
  await initializeCursor(object);
  const manifest = makeManifest();
  const events = makeEvents(manifest.payload);
  const batchId = eventBatchId(events);
  const ingested = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events, batchId }
  }));
  assert.equal(ingested.status, 200);

  const before = await storage.get("historical_capture_manifest_cursor_v1");
  const receiptKey = "historical_capture_event_batch_v1:" + batchId;
  const receipt = await storage.get(receiptKey);
  receipt.canonicalInput += " ";
  storage.values.set(receiptKey, receipt);

  const response = await cursor.fetch(rawJsonRequest("/commit", JSON.stringify({ manifest })));
  assert.equal(response.status, 422);
  assert.equal((await response.json()).reason, "event-store-range-missing-or-untrusted");
  assert.deepEqual(await storage.get("historical_capture_manifest_cursor_v1"), before);
  const visible = await (await object.fetch(request("/cursor"))).json();
  assert.equal(visible.cursor.nextSequence, 40);
  assert.equal(visible.cursor.revision, 0);
});


test("cursor commit rejects an interior event-sequence gap and preserves cursor state", async () => {
  const { object, cursor, storage } = setup();
  await initializeCursor(object);
  const manifest = makeManifest();
  const events = makeEvents(manifest.payload);
  const batchId = eventBatchId(events);
  const ingested = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events, batchId }
  }));
  assert.equal(ingested.status, 200);

  const metaBefore = await storage.get("historical_capture_event_store_meta_v1");
  const firstRecord = await storage.get("historical_capture_event_v1:0000000000000040");
  const thirdRecord = await storage.get("historical_capture_event_v1:0000000000000042");
  storage.values.delete("historical_capture_event_v1:0000000000000041");

  const response = await cursor.fetch(rawJsonRequest("/commit", JSON.stringify({ manifest })));
  assert.equal(response.status, 422);
  assert.equal((await response.json()).reason, "event-store-range-missing-or-untrusted");
  assert.deepEqual(await storage.get("historical_capture_event_store_meta_v1"), metaBefore);
  assert.deepEqual(await storage.get("historical_capture_event_v1:0000000000000040"), firstRecord);
  assert.equal(await storage.get("historical_capture_event_v1:0000000000000041"), undefined);
  assert.deepEqual(await storage.get("historical_capture_event_v1:0000000000000042"), thirdRecord);

  const cursorState = await (await object.fetch(request("/cursor"))).json();
  assert.equal(cursorState.cursor.nextSequence, 40);
  assert.equal(cursorState.cursor.revision, 0);
});


test("event store rejects persisted metadata with unexpected fields", async () => {
  const { object, cursor, storage } = setup();
  const manifest = makeManifest();
  const ingested = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events: makeEvents(manifest.payload) }
  }));
  assert.equal(ingested.status, 200);
  const meta = await storage.get("historical_capture_event_store_meta_v1");
  meta.untrustedExtra = true;
  storage.values.set("historical_capture_event_store_meta_v1", meta);

  await initializeCursor(object);
  const response = await cursor.fetch(rawJsonRequest("/commit", JSON.stringify({ manifest })));
  assert.equal(response.status, 422);
  assert.equal((await response.json()).reason, "event-store-range-missing-or-untrusted");
  const cursorState = await (await object.fetch(request("/cursor"))).json();
  assert.equal(cursorState.cursor.nextSequence, 40);
  assert.equal(cursorState.cursor.revision, 0);
});

test("event-ingest storage transaction failures are unavailable, not accepted", async () => {
  const { object, storage } = setup();
  const original = storage.transaction.bind(storage);
  storage.transaction = callback => original(txn => callback({
    get: txn.get,
    put: async () => { throw new Error("simulated event-store write failure"); }
  }));
  const response = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken,
    body: { events: makeEvents(makeManifest().payload) }
  }));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).reason, "event-store-transaction-failed");
  assert.equal(await storage.get("historical_capture_event_store_meta_v1"), undefined);
});


test("event batch retry after a transient first-write failure stores once and replays idempotently", async () => {
  const { object, storage } = setup();
  const events = makeEvents(makeManifest().payload);
  const batchId = eventBatchId(events);
  const originalTransaction = storage.transaction.bind(storage);
  let failNextWrite = true;
  storage.transaction = callback => originalTransaction(txn => callback({
    get: key => txn.get(key),
    list: options => txn.list(options),
    put: async (key, value) => {
      if (failNextWrite) {
        failNextWrite = false;
        throw new Error("simulated transient first-write failure");
      }
      return txn.put(key, value);
    }
  }));

  const failed = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events, batchId }
  }));
  assert.equal(failed.status, 503);
  assert.equal((await failed.json()).reason, "event-store-transaction-failed");
  assert.equal(await storage.get("historical_capture_event_store_meta_v1"), undefined);
  assert.equal(await storage.get("historical_capture_event_v1:0000000000000040"), undefined);
  assert.equal(await storage.get("historical_capture_event_batch_v1:" + batchId), undefined);

  const retried = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events, batchId }
  }));
  assert.equal(retried.status, 200);
  const retryBody = await retried.json();
  assert.equal(retryBody.duplicate, false);
  assert.equal(retryBody.sequenceStart, 40);
  assert.equal(retryBody.sequenceEnd, 42);

  const replay = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events, batchId }
  }));
  assert.equal(replay.status, 200);
  const replayBody = await replay.json();
  assert.equal(replayBody.duplicate, true);
  assert.equal(replayBody.sequenceStart, 40);
  assert.equal(replayBody.sequenceEnd, 42);

  const meta = await storage.get("historical_capture_event_store_meta_v1");
  assert.equal(meta.nextSequence, 43);
  assert.equal(meta.revision, 1);
  assert.ok(await storage.get("historical_capture_event_batch_v1:" + batchId));
});


test("event-store receipt write failure rolls back every staged event and metadata write", async () => {
  const { object, storage } = setup();
  const events = makeEvents(makeManifest().payload);
  const batchId = eventBatchId(events);
  const originalTransaction = storage.transaction.bind(storage);
  let writes = 0;
  storage.transaction = callback => originalTransaction(async txn => {
    // This transaction adapter stages changes and commits them only when the
    // callback succeeds, matching Durable Object transaction rollback behavior.
    const staged = new Map([...storage.values.entries()].map(([key, value]) =>
      [key, structuredClone(value)]
    ));
    const stagedTxn = {
      get: async key => {
        const value = staged.get(key);
        return value === undefined ? undefined : structuredClone(value);
      },
      list: async ({ prefix = "", limit = Infinity } = {}) => new Map(
        [...staged.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .sort(([left], [right]) => left.localeCompare(right))
          .slice(0, limit)
          .map(([key, value]) => [key, structuredClone(value)])
      ),
      put: async (key, value) => {
        writes++;
        if (writes === events.length + 2) {
          throw new Error("simulated batch receipt write failure");
        }
        staged.set(key, structuredClone(value));
      }
    };
    const result = await callback(stagedTxn);
    storage.values.clear();
    for (const [key, value] of staged) storage.values.set(key, value);
    return result;
  });

  const response = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events, batchId }
  }));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).reason, "event-store-transaction-failed");
  assert.equal(writes, events.length + 2);
  assert.equal(await storage.get("historical_capture_event_store_meta_v1"), undefined);
  assert.equal(await storage.get("historical_capture_event_batch_v1:" + batchId), undefined);
  for (let sequence = 40; sequence < 40 + events.length; sequence++) {
    const key = "historical_capture_event_v1:" + String(sequence).padStart(16, "0");
    assert.equal(await storage.get(key), undefined);
  }
});


test("event store refuses reuse after a trusted stream epoch rotation", async () => {
  const { object, storage } = setup();
  const events = makeEvents(makeManifest().payload);
  const first = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events }
  }));
  assert.equal(first.status, 200);

  const rotatedEnv = { ...makeEnv(), HISTORICAL_CAPTURE_STREAM_EPOCH: "epoch-2" };
  const rotated = new HistoricalCaptureManifestCursor({ storage }, rotatedEnv);
  const response = await rotated.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events }
  }));
  assert.equal(response.status, 422);
  assert.equal((await response.json()).reason, "event-store-trust-anchor-mismatch");
  const meta = await storage.get("historical_capture_event_store_meta_v1");
  assert.equal(meta.streamEpoch, "epoch-1");
  assert.equal(meta.nextSequence, 43);
});

test("cursor commit rejects event-store records changed after append", async () => {
  const { object, storage, cursor } = setup();
  await initializeCursor(object);
  const manifest = makeManifest();
  const ingested = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken,
    body: { events: makeEvents(manifest.payload) }
  }));
  assert.equal(ingested.status, 200);

  const key = "historical_capture_event_v1:0000000000000040";
  const record = await storage.get(key);
  record.event.payload.status = "mutated-after-append";
  storage.values.set(key, record);

  const response = await cursor.fetch(rawJsonRequest("/commit", JSON.stringify({ manifest })));
  assert.equal(response.status, 422);
  assert.equal((await response.json()).reason, "event-store-range-missing-or-untrusted");
  const persistedCursor = await storage.get("historical_capture_manifest_cursor_v1");
  assert.equal(persistedCursor.nextSequence, 40);
  assert.equal(persistedCursor.revision, 0);
});


test("concurrent exact event ingestions are idempotent and advance the store once", async () => {
  const { object, storage } = setup();
  const events = makeEvents(makeManifest().payload);
  const responses = await Promise.all([
    object.fetch(request("/ingest", { method: "POST", token: eventIngestToken, body: { events } })),
    object.fetch(request("/ingest", { method: "POST", token: eventIngestToken, body: { events } }))
  ]);
  assert.ok(responses.every(response => response.status === 200));
  const bodies = await Promise.all(responses.map(response => response.json()));
  assert.equal(bodies.filter(body => body.duplicate === false).length, 1);
  assert.equal(bodies.filter(body => body.duplicate === true).length, 1);
  const meta = await storage.get("historical_capture_event_store_meta_v1");
  assert.equal(meta.nextSequence, 43);
  assert.equal(meta.revision, 1);
});

test("concurrent distinct event batches receive disjoint contiguous sequence ranges", async () => {
  const { object, storage } = setup();
  const firstEvents = makeEvents(makeManifest().payload);
  const secondEvents = structuredClone(firstEvents);
  secondEvents[1].payload.dataBase64 = "////";
  secondEvents[2].payload.dataBase64 = "AAECAw==";
  const firstBatchId = eventBatchId(firstEvents);
  const secondBatchId = eventBatchId(secondEvents);
  assert.notEqual(firstBatchId, secondBatchId);

  const responses = await Promise.all([
    object.fetch(request("/ingest", {
      method: "POST", token: eventIngestToken,
      body: { events: firstEvents, batchId: firstBatchId }
    })),
    object.fetch(request("/ingest", {
      method: "POST", token: eventIngestToken,
      body: { events: secondEvents, batchId: secondBatchId }
    }))
  ]);
  assert.ok(responses.every(response => response.status === 200));
  const results = await Promise.all(responses.map(response => response.json()));
  const ranges = results.map(result => [result.sequenceStart, result.sequenceEnd])
    .sort((a, b) => a[0] - b[0]);
  assert.deepEqual(ranges, [[40, 42], [43, 45]]);

  const meta = await storage.get("historical_capture_event_store_meta_v1");
  assert.equal(meta.nextSequence, 46);
  assert.equal(meta.revision, 2);
  for (let sequence = 40; sequence <= 45; sequence++) {
    const key = "historical_capture_event_v1:" + String(sequence).padStart(16, "0");
    const record = await storage.get(key);
    assert.ok(record);
    assert.equal(record.sequence, sequence);
    assert.ok([firstBatchId, secondBatchId].includes(record.batchId));
  }
  const receipts = [
    await storage.get("historical_capture_event_batch_v1:" + firstBatchId),
    await storage.get("historical_capture_event_batch_v1:" + secondBatchId)
  ];
  assert.ok(receipts.every(Boolean));
  assert.deepEqual(receipts.map(receipt => [receipt.sequenceStart, receipt.sequenceEnd])
    .sort((a, b) => a[0] - b[0]), [[40, 42], [43, 45]]);
});


test("event store refuses reuse after provider or stream trust pins rotate", async () => {
  const { object, storage } = setup();
  const events = makeEvents(makeManifest().payload);
  assert.equal((await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events }
  }))).status, 200);
  const rotatedEnv = { ...makeEnv(), HISTORICAL_CAPTURE_PROVIDER_ID: "provider-b" };
  const rotated = new HistoricalCaptureManifestCursor({ storage }, rotatedEnv);
  const response = await rotated.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events }
  }));
  assert.equal(response.status, 422);
  assert.equal((await response.json()).reason, "event-store-trust-anchor-mismatch");
  const meta = await storage.get("historical_capture_event_store_meta_v1");
  assert.equal(meta.providerId, "provider-a");
  assert.equal(meta.nextSequence, 43);
});


test("event store refuses initial sequence anchor rotation", async () => {
  const { object, storage } = setup();
  const events = makeEvents(makeManifest().payload);
  const first = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events }
  }));
  assert.equal(first.status, 200);
  const rotatedEnv = { ...makeEnv(), HISTORICAL_CAPTURE_INITIAL_SEQUENCE: "41" };
  const rotated = new HistoricalCaptureManifestCursor({ storage }, rotatedEnv);
  const response = await rotated.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events }
  }));
  assert.equal(response.status, 422);
  assert.equal((await response.json()).reason, "event-store-trust-anchor-mismatch");
  const meta = await storage.get("historical_capture_event_store_meta_v1");
  assert.equal(meta.initialSequence, 40);
  assert.equal(meta.nextSequence, 43);
});


test("event-store batch receipt cannot be replayed when its metadata anchor is missing", async () => {
  const { object, storage } = setup();
  const events = makeEvents(makeManifest().payload);
  const first = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events }
  }));
  assert.equal(first.status, 200);
  storage.values.delete("historical_capture_event_store_meta_v1");

  const replay = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events }
  }));
  assert.equal(replay.status, 422);
  assert.equal((await replay.json()).reason, "event-store-metadata-missing");
  assert.equal(await storage.get("historical_capture_event_store_meta_v1"), undefined);
});


test("event-store batch receipt cannot redirect a retry to another valid retained batch", async () => {
  const { object, storage } = setup();
  const firstEvents = makeEvents(makeManifest().payload);
  const firstBatchId = "receipt-binding-batch-0001";
  const first = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken,
    body: { batchId: firstBatchId, events: firstEvents }
  }));
  assert.equal(first.status, 200);
  const firstResult = await first.json();

  const secondEvents = makeEvents(makeManifest().payload).map(event => ({
    ...event, payload: { ...event.payload, batchMarker: "second-batch" }
  }));
  const second = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken,
    body: { batchId: "receipt-binding-batch-0002", events: secondEvents }
  }));
  assert.equal(second.status, 200);
  const secondResult = await second.json();
  assert.notEqual(firstResult.sequenceStart, secondResult.sequenceStart);

  const receiptKey = "historical_capture_event_batch_v1:" + firstBatchId;
  const receipt = await storage.get(receiptKey);
  receipt.sequenceStart = secondResult.sequenceStart;
  receipt.sequenceEnd = secondResult.sequenceEnd;
  storage.values.set(receiptKey, receipt);

  const replay = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken,
    body: { batchId: firstBatchId, events: firstEvents }
  }));
  assert.equal(replay.status, 422);
  assert.equal((await replay.json()).reason, "event-store-replay-record-mismatch");
});


test("event store enforces a bounded retained payload-byte budget atomically", async () => {
  const { object, storage } = setup();
  const events = makeEvents(makeManifest().payload);
  const first = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken,
    body: { events, batchId: "payload-budget-initial-0001" }
  }));
  assert.equal(first.status, 200);

  const meta = await storage.get("historical_capture_event_store_meta_v1");
  meta.retainedPayloadBytes = 256 * 1024 * 1024 - 1;
  storage.values.set("historical_capture_event_store_meta_v1", meta);

  const before = structuredClone(meta);
  const rejected = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken,
    body: { events, batchId: "payload-budget-overflow-0001" }
  }));
  assert.equal(rejected.status, 422);
  assert.equal((await rejected.json()).reason, "event-store-retained-payload-cap-reached");
  assert.deepEqual(await storage.get("historical_capture_event_store_meta_v1"), before);
  assert.equal(await storage.get("historical_capture_event_v1:0000000000000043"), undefined);
});


test("event store refuses to overwrite orphaned event rows after metadata loss", async () => {
  const { object, storage } = setup();
  const events = makeEvents(makeManifest().payload);
  const batchId = eventBatchId(events);
  const first = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events, batchId }
  }));
  assert.equal(first.status, 200);
  const original = await storage.get("historical_capture_event_v1:0000000000000040");
  storage.values.delete("historical_capture_event_store_meta_v1");
  storage.values.delete("historical_capture_event_batch_v1:" + batchId);

  const replay = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events, batchId }
  }));
  assert.equal(replay.status, 422);
  assert.equal((await replay.json()).reason, "event-store-metadata-missing");
  assert.deepEqual(await storage.get("historical_capture_event_v1:0000000000000040"), original);
});


test("event store detects later orphaned rows when the first row and metadata are missing", async () => {
  const { object, storage } = setup();
  const events = makeEvents(makeManifest().payload);
  const batchId = eventBatchId(events);
  const first = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events, batchId }
  }));
  assert.equal(first.status, 200);

  const originalSecond = await storage.get("historical_capture_event_v1:0000000000000041");
  const originalThird = await storage.get("historical_capture_event_v1:0000000000000042");
  storage.values.delete("historical_capture_event_store_meta_v1");
  storage.values.delete("historical_capture_event_v1:0000000000000040");
  storage.values.delete("historical_capture_event_batch_v1:" + batchId);

  const attemptedReplacement = await object.fetch(request("/ingest", {
    method: "POST",
    token: eventIngestToken,
    body: { events, batchId: "orphan-recovery-attempt-0001" }
  }));
  assert.equal(attemptedReplacement.status, 422);
  assert.equal((await attemptedReplacement.json()).reason, "event-store-metadata-missing");
  assert.equal(await storage.get("historical_capture_event_store_meta_v1"), undefined);
  assert.deepEqual(await storage.get("historical_capture_event_v1:0000000000000041"), originalSecond);
  assert.deepEqual(await storage.get("historical_capture_event_v1:0000000000000042"), originalThird);
});


test("event store never overwrites an occupied sequence key beyond metadata nextSequence", async () => {
  const { object, storage } = setup();
  const events = makeEvents(makeManifest().payload);
  const first = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken,
    body: { events, batchId: eventBatchId(events) }
  }));
  assert.equal(first.status, 200);

  const metaBefore = await storage.get("historical_capture_event_store_meta_v1");
  const occupiedKey = "historical_capture_event_v1:0000000000000043";
  const sentinel = { damaged: true, preserve: "append-only" };
  storage.values.set(occupiedKey, sentinel);

  const attemptedAppend = await object.fetch(request("/ingest", {
    method: "POST",
    token: eventIngestToken,
    body: { events, batchId: "occupied-sequence-key-test-0001" }
  }));
  assert.equal(attemptedAppend.status, 422);
  assert.equal((await attemptedAppend.json()).reason, "event-store-sequence-key-already-exists");
  assert.deepEqual(await storage.get(occupiedKey), sentinel);
  assert.deepEqual(await storage.get("historical_capture_event_store_meta_v1"), metaBefore);
});


test("event store byte accounting includes receipt and both canonical event representations", async () => {
  const { object, storage } = setup();
  const events = makeEvents(makeManifest().payload);
  const batchId = "payload-accounting-batch-0001";
  const response = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events, batchId }
  }));
  assert.equal(response.status, 200);
  const result = await response.json();

  const receipt = await storage.get("historical_capture_event_batch_v1:" + batchId);
  let expectedBytes = Buffer.byteLength(receipt.canonicalInput, "utf8");
  for (let sequence = result.sequenceStart; sequence <= result.sequenceEnd; sequence++) {
    const record = await storage.get("historical_capture_event_v1:" + String(sequence).padStart(16, "0"));
    expectedBytes += Buffer.byteLength(record.canonicalEvent, "utf8");
    expectedBytes += Buffer.byteLength(record.canonicalInputEvent, "utf8");
  }
  const metaBeforeRetry = await storage.get("historical_capture_event_store_meta_v1");
  assert.equal(metaBeforeRetry.retainedPayloadBytes, expectedBytes);

  const retry = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken, body: { events, batchId }
  }));
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).duplicate, true);
  const metaAfterRetry = await storage.get("historical_capture_event_store_meta_v1");
  assert.equal(metaAfterRetry.retainedPayloadBytes, expectedBytes);
});

test("event store enforces the retained-event count cap atomically", async () => {
  const { object, storage } = setup();
  const events = makeEvents(makeManifest().payload);
  const first = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken,
    body: { events, batchId: "event-count-cap-initial-0001" }
  }));
  assert.equal(first.status, 200);

  // Move the persisted counter to the final valid retained-event position so
  // this test exercises the boundary without creating a million fixture rows.
  const meta = await storage.get("historical_capture_event_store_meta_v1");
  meta.nextSequence = meta.initialSequence + 1_000_000 - 1;
  storage.values.set("historical_capture_event_store_meta_v1", meta);
  const before = structuredClone(meta);
  const nextEventKey = "historical_capture_event_v1:" + String(meta.nextSequence).padStart(16, "0");

  const rejected = await object.fetch(request("/ingest", {
    method: "POST", token: eventIngestToken,
    body: { events, batchId: "event-count-cap-overflow-0001" }
  }));
  assert.equal(rejected.status, 422);
  assert.equal((await rejected.json()).reason, "event-store-retention-cap-reached");
  assert.deepEqual(await storage.get("historical_capture_event_store_meta_v1"), before);
  assert.equal(await storage.get(nextEventKey), undefined);
  assert.equal(await storage.get("historical_capture_event_batch_v1:event-count-cap-overflow-0001"), undefined);
});
