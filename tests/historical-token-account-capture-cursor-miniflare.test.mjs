import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { ed25519 } from "@noble/curves/ed25519";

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
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key =>
      JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

const privateKey = new Uint8Array(32).fill(31);
const publicKey = encodeBase58(ed25519.getPublicKey(privateKey));
const rootHash = encodeBase58(new Uint8Array(32).fill(41));
const genesisHash = encodeBase58(new Uint8Array(32).fill(51));
const internalToken = "cursor-runtime-internal-token-longer-than-thirty-two";
const eventIngestToken = "cursor-runtime-event-ingest-token-longer-than-thirty-two";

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
    HISTORICAL_CAPTURE_INITIAL_PREVIOUS_MANIFEST_SHA256: "b".repeat(64)
  };
}

function makeEvents() {
  const common = {
    schema: "solana-historical-capture-event/v1",
    clusterGenesisHash: genesisHash,
    providerId: "provider-a",
    streamId: "geyser-stream-a",
    streamEpoch: "epoch-1",
    slot: 101
  };
  return [
    {
      ...common, sequence: 40, eventKind: "transaction.notification",
      payload: { status: "finalized" },
      sourceContext: { source: "geyser-v3", commitment: "finalized" }
    },
    {
      ...common, sequence: 41, eventKind: "account.update", writeVersion: 8,
      payload: { account: "token-account-a", dataBase64: "AQID" },
      sourceContext: { source: "geyser-v3", notification: "account" }
    },
    {
      ...common, sequence: 42, eventKind: "account.update", writeVersion: 9,
      payload: { account: "token-account-b", dataBase64: "BAUG" },
      sourceContext: { source: "geyser-v3", notification: "account" }
    }
  ];
}

function batchIdFor(events) {
  const withoutCallerSequence = events.map(({ sequence, ...event }) => event);
  return createHash("sha256").update(canonicalJson(withoutCallerSequence), "utf8").digest("hex");
}

function createRuntime(persistPath) {
  return new Miniflare(convertV4MiniflareOptions({
    modules: [
      { type: "ESModule", path: "tests/fixtures/historical-capture-cursor-runtime.mjs" },
      { type: "ESModule", path: "historical-token-account-capture-cursor.mjs" },
      { type: "ESModule", path: "historical-token-account-capture-trust.mjs" },
      {
        type: "ESModule",
        path: "historical-token-account-capture-manifest.mjs",
        // This test exercises Event Store persistence only. Manifest commits
        // are deliberately outside its scope, so keep that route fail-closed.
        contents: `export function authenticateHistoricalTokenAccountCaptureManifest() {
          return {
            manifestAuthenticated: false,
            rootedSlotContinuityVerified: false,
            verified: false,
            reason: "runtime-persistence-test-only"
          };
        }`
      },
      { type: "ESModule", path: "historical-token-account-event-range.mjs" },
      { type: "ESModule", path: "historical-token-account-event-store.mjs" }
    ],
    modulesRoot: process.cwd(),
    compatibilityDate: "2026-11-06",
    durableObjects: {
      HISTORICAL_CAPTURE_CURSOR: "HistoricalCaptureManifestCursor"
    },
    durableObjectsPersist: persistPath,
    bindings: makeEnv()
  }));
}

test("HistoricalCaptureManifestCursor recovers Event Store and cursor state after a Miniflare runtime restart", async () => {
  const persistPath = await mkdtemp(join(tmpdir(), "historical-capture-do-"));
  const events = makeEvents();
  const batchId = batchIdFor(events);
  const objectName = "historical-capture-restart-runtime";
  let firstRuntime;
  let restartedRuntime;

  const call = async (stub, path, { method = "GET", body, token = internalToken } = {}) => {
    const response = await stub.fetch("https://historical-capture.internal" + path, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {})
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    return { status: response.status, body: await response.json() };
  };

  try {
    firstRuntime = createRuntime(persistPath, manifestSource);
    const firstNamespace = await firstRuntime.getDurableObjectNamespace("HISTORICAL_CAPTURE_CURSOR");
    const firstStub = firstNamespace.get(firstNamespace.idFromName(objectName));

    const initialized = await call(firstStub, "/initialize", { method: "POST" });
    assert.equal(initialized.status, 200);
    assert.equal(initialized.body.cursor.nextSequence, 40);

    const ingested = await call(firstStub, "/ingest", {
      method: "POST",
      token: eventIngestToken,
      body: { batchId, events }
    });
    assert.equal(ingested.status, 200);
    assert.equal(ingested.body.duplicate, false);
    assert.equal(ingested.body.sequenceStart, 40);
    assert.equal(ingested.body.sequenceEnd, 42);
    assert.equal(ingested.body.nextSequence, 43);
    assert.equal(ingested.body.revision, 1);

    await firstRuntime.dispose();
    firstRuntime = undefined;

    restartedRuntime = createRuntime(persistPath, manifestSource);
    const restartedNamespace = await restartedRuntime.getDurableObjectNamespace("HISTORICAL_CAPTURE_CURSOR");
    const restartedStub = restartedNamespace.get(restartedNamespace.idFromName(objectName));

    const cursorAfterRestart = await call(restartedStub, "/cursor");
    assert.equal(cursorAfterRestart.status, 200);
    assert.equal(cursorAfterRestart.body.cursor.nextSequence, 40);
    assert.equal(cursorAfterRestart.body.cursor.revision, 0);

    const replayAfterRestart = await call(restartedStub, "/ingest", {
      method: "POST",
      token: eventIngestToken,
      body: { batchId, events }
    });
    assert.equal(replayAfterRestart.status, 200);
    assert.equal(replayAfterRestart.body.duplicate, true);
    assert.equal(replayAfterRestart.body.sequenceStart, 40);
    assert.equal(replayAfterRestart.body.sequenceEnd, 42);
    assert.equal(replayAfterRestart.body.nextSequence, 43);
    assert.equal(replayAfterRestart.body.revision, 1);
  } finally {
    if (firstRuntime) await firstRuntime.dispose();
    if (restartedRuntime) await restartedRuntime.dispose();
    await rm(persistPath, { recursive: true, force: true });
  }
});
