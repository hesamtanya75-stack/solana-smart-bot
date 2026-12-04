import test from "node:test";
import assert from "node:assert/strict";
import { ed25519 } from "@noble/curves/ed25519";
import { authenticateHistoricalTokenAccountCaptureManifest } from "../historical-token-account-capture-manifest.mjs";
import { loadHistoricalCaptureTrustAnchorsFromWorkerEnv } from "../historical-token-account-capture-trust.mjs";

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
const privateKey = new Uint8Array(32).fill(17);
const publicKey = encodeBase58(ed25519.getPublicKey(privateKey));
const anchorHash = encodeBase58(new Uint8Array(32).fill(3));
const txHash = encodeBase58(new Uint8Array(32).fill(4));
const tipHash = encodeBase58(new Uint8Array(32).fill(5));
const txSignature = encodeBase58(new Uint8Array(64).fill(6));

function fixture() {
  const payload = {
    schema: "solana-historical-capture-manifest/v1",
    operatorPublicKey: publicKey,
    streamId: "geyser-stream-a",
    sequenceStart: 40,
    sequenceEnd: 42,
    eventCount: 3,
    eventRangeDigest: "a".repeat(64),
    previousManifestSha256: "b".repeat(64),
    transaction: { signature: txSignature, slot: 101, transactionIndex: 2, blockhash: txHash },
    coverage: {
      startupSnapshotComplete: true,
      accountUpdatesComplete: true,
      transactionNotificationsComplete: true,
      gaps: []
    },
    rootedChain: [
      { slot: 101, blockhash: txHash, parentSlot: 100, parentBlockhash: anchorHash },
      { slot: 105, blockhash: tipHash, parentSlot: 101, parentBlockhash: txHash }
    ]
  };
  const signature = encodeBase58(ed25519.sign(
    new TextEncoder().encode(canonicalJson(payload)), privateKey
  ));
  return {
    manifest: { payload, signature },
    trust: {
      pinnedOperatorPublicKey: publicKey,
      expectedStreamId: "geyser-stream-a",
      expectedNextSequence: 40,
      expectedPreviousManifestSha256: "b".repeat(64),
      rootAnchor: { slot: 100, blockhash: anchorHash }
    }
  };
}

test("authenticates pinned operator and complete rooted parent chain without claiming global verification", () => {
  const { manifest, trust } = fixture();
  const result = authenticateHistoricalTokenAccountCaptureManifest(manifest, trust);
  assert.equal(result.manifestAuthenticated, true);
  assert.equal(result.rootedSlotContinuityVerified, true);
  assert.equal(result.eventRangeDigestRecomputed, false);
  assert.equal(result.providerEventCompletenessVerified, false);
  assert.equal(result.rootAnchorCanonicalityVerified, false);
  assert.equal(result.historicalAccountStateVerified, false);
  assert.equal(result.transactionSlot, 101);
  assert.equal(result.rootedSlot, 105);
  assert.equal(result.verified, false);
});

test("rejects a signature altered after signing", () => {
  const { manifest, trust } = fixture();
  manifest.payload.eventRangeDigest = "c".repeat(64);
  assert.equal(authenticateHistoricalTokenAccountCaptureManifest(manifest, trust).reason,
    "operator-signature-verification-failed");
});

test("rejects an operator key that is not pinned by verifier configuration", () => {
  const { manifest, trust } = fixture();
  trust.pinnedOperatorPublicKey = encodeBase58(new Uint8Array(32).fill(9));
  assert.equal(authenticateHistoricalTokenAccountCaptureManifest(manifest, trust).reason,
    "operator-stream-or-manifest-chain-binding-mismatch");
});

test("rejects skipped or replayed stream sequence ranges", () => {
  const { manifest, trust } = fixture();
  manifest.payload.sequenceStart = 41;
  assert.equal(authenticateHistoricalTokenAccountCaptureManifest(manifest, trust).reason,
    "operator-stream-or-manifest-chain-binding-mismatch");
});

test("rejects a rooted-slot parent hash discontinuity even with a valid operator signature", () => {
  const { manifest, trust } = fixture();
  manifest.payload.rootedChain[1].parentBlockhash = anchorHash;
  manifest.signature = encodeBase58(ed25519.sign(
    new TextEncoder().encode(canonicalJson(manifest.payload)), privateKey
  ));
  assert.equal(authenticateHistoricalTokenAccountCaptureManifest(manifest, trust).reason,
    "rooted-slot-parent-chain-discontinuity");
});

test("rejects a target transaction not present in an otherwise continuous rooted chain", () => {
  const { manifest, trust } = fixture();
  manifest.payload.transaction.slot = 102;
  manifest.signature = encodeBase58(ed25519.sign(
    new TextEncoder().encode(canonicalJson(manifest.payload)), privateKey
  ));
  assert.equal(authenticateHistoricalTokenAccountCaptureManifest(manifest, trust).reason,
    "target-transaction-not-bound-to-rooted-chain");
});

test("rejects capture coverage gaps", () => {
  const { manifest, trust } = fixture();
  manifest.payload.coverage.gaps = [41];
  manifest.signature = encodeBase58(ed25519.sign(
    new TextEncoder().encode(canonicalJson(manifest.payload)), privateKey
  ));
  assert.equal(authenticateHistoricalTokenAccountCaptureManifest(manifest, trust).reason,
    "invalid-transaction-coverage-or-trust-anchor");
});

test("rejects an unexpected previous manifest digest", () => {
  const { manifest, trust } = fixture();
  trust.expectedPreviousManifestSha256 = "d".repeat(64);
  assert.equal(authenticateHistoricalTokenAccountCaptureManifest(manifest, trust).reason,
    "operator-stream-or-manifest-chain-binding-mismatch");
});

test("rejects oversized Base58 transaction identifiers before BigInt decoding", () => {
  const { manifest, trust } = fixture();
  manifest.payload.transaction.signature = "1".repeat(100_000);
  assert.equal(authenticateHistoricalTokenAccountCaptureManifest(manifest, trust).reason,
    "invalid-transaction-coverage-or-trust-anchor");
});

test("rejects unbounded manifest stream identifiers even when they match trust", () => {
  const { manifest, trust } = fixture();
  const oversizedStreamId = "s".repeat(129);
  manifest.payload.streamId = oversizedStreamId;
  trust.expectedStreamId = oversizedStreamId;
  manifest.signature = encodeBase58(ed25519.sign(
    new TextEncoder().encode(canonicalJson(manifest.payload)), privateKey
  ));
  assert.equal(authenticateHistoricalTokenAccountCaptureManifest(manifest, trust).reason,
    "operator-stream-or-manifest-chain-binding-mismatch");
});

test("accepts the root anchor shape emitted by the Worker trust loader", () => {
  const { manifest } = fixture();
  const loaded = loadHistoricalCaptureTrustAnchorsFromWorkerEnv({
    HISTORICAL_CAPTURE_TRUST_CONFIG_VERSION: "1",
    HISTORICAL_CAPTURE_OPERATOR_KEY_ID: "test-operator",
    HISTORICAL_CAPTURE_OPERATOR_PUBLIC_KEY: publicKey,
    HISTORICAL_CAPTURE_STREAM_ID: "geyser-stream-a",
    HISTORICAL_CAPTURE_ROOT_ANCHOR_ID: "root-anchor-100",
    HISTORICAL_CAPTURE_ROOT_ANCHOR_SLOT: "100",
    HISTORICAL_CAPTURE_ROOT_ANCHOR_BLOCKHASH: anchorHash,
    HISTORICAL_CAPTURE_CLUSTER_GENESIS_HASH: encodeBase58(new Uint8Array(32).fill(7)),
    HISTORICAL_CAPTURE_PROVIDER_ID: "geyser-provider-a",
    HISTORICAL_CAPTURE_STREAM_EPOCH: "epoch-a",
    HISTORICAL_CAPTURE_ALLOWED_EVENT_KINDS: "transaction.notification,account.update"
  });
  assert.equal(loaded.configured, true);
  const trust = {
    pinnedOperatorPublicKey: loaded.pinnedOperatorPublicKey,
    expectedStreamId: loaded.expectedStreamId,
    expectedNextSequence: 40,
    expectedPreviousManifestSha256: "b".repeat(64),
    rootAnchor: loaded.rootAnchor
  };
  const result = authenticateHistoricalTokenAccountCaptureManifest(manifest, trust);
  assert.equal(result.manifestAuthenticated, true);
  assert.equal(result.verified, false);
});

test("rejects malformed optional trust-anchor identifiers", () => {
  const { manifest, trust } = fixture();
  trust.rootAnchor.id = "../unexpected";
  assert.equal(authenticateHistoricalTokenAccountCaptureManifest(manifest, trust).reason,
    "invalid-manifest-or-trust-envelope");
});

function reverseRecordKeyOrder(value) {
  if (Array.isArray(value)) return value.map(reverseRecordKeyOrder);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).reverse().map(([key, child]) =>
      [key, reverseRecordKeyOrder(child)]));
  }
  return value;
}

test("canonical signature verification is independent of JSON object key insertion order", () => {
  const { manifest, trust } = fixture();
  manifest.payload = reverseRecordKeyOrder(manifest.payload);
  const result = authenticateHistoricalTokenAccountCaptureManifest(manifest, trust);
  assert.equal(result.manifestAuthenticated, true);
  assert.equal(result.verified, false);
});

test("rejects a repeated rooted blockhash even when the operator signs the chain", () => {
  const { manifest, trust } = fixture();
  manifest.payload.rootedChain[1].blockhash = txHash;
  manifest.signature = encodeBase58(ed25519.sign(
    new TextEncoder().encode(canonicalJson(manifest.payload)), privateKey
  ));
  assert.equal(authenticateHistoricalTokenAccountCaptureManifest(manifest, trust).reason,
    "rooted-slot-parent-chain-discontinuity");
});

test("rejects sparse and accessor-backed rooted-chain arrays before canonicalization", () => {
  const sparseFixture = fixture();
  sparseFixture.manifest.payload.rootedChain = new Array(1);
  assert.equal(authenticateHistoricalTokenAccountCaptureManifest(
    sparseFixture.manifest, sparseFixture.trust
  ).reason, "invalid-manifest-shape");

  const accessorFixture = fixture();
  let getterCalled = false;
  Object.defineProperty(accessorFixture.manifest.payload.rootedChain, "0", {
    enumerable: true,
    configurable: true,
    get() {
      getterCalled = true;
      throw new Error("unexpected rooted-chain getter execution");
    }
  });
  assert.equal(authenticateHistoricalTokenAccountCaptureManifest(
    accessorFixture.manifest, accessorFixture.trust
  ).reason, "invalid-manifest-shape");
  assert.equal(getterCalled, false);
});

test("rejects non-plain rooted-chain records", () => {
  const { manifest, trust } = fixture();
  class RootRecord {
    constructor(value) { Object.assign(this, value); }
  }
  manifest.payload.rootedChain[0] = new RootRecord(manifest.payload.rootedChain[0]);
  assert.equal(authenticateHistoricalTokenAccountCaptureManifest(manifest, trust).reason,
    "invalid-manifest-shape");
});

test("rejects accessor-backed rooted records before signature canonicalization", () => {
  const { manifest, trust } = fixture();
  let getterCalled = false;
  Object.defineProperty(manifest.payload.rootedChain[0], "slot", {
    enumerable: true,
    configurable: true,
    get() {
      getterCalled = true;
      throw new Error("unexpected rooted-record getter execution");
    }
  });
  assert.equal(authenticateHistoricalTokenAccountCaptureManifest(manifest, trust).reason,
    "invalid-manifest-shape");
  assert.equal(getterCalled, false);
});

test("rejects rooted-chain arrays with custom properties", () => {
  const { manifest, trust } = fixture();
  manifest.payload.rootedChain.metadata = "unexpected";
  assert.equal(authenticateHistoricalTokenAccountCaptureManifest(manifest, trust).reason,
    "invalid-manifest-shape");
});


test("uses descriptor snapshots rather than spoofed Proxy get-trap values", () => {
  const { manifest, trust } = fixture();
  let getTrapCalls = 0;
  const payload = new Proxy(manifest.payload, {
    get(target, key, receiver) {
      getTrapCalls += 1;
      if (key === "operatorPublicKey") return encodeBase58(new Uint8Array(32).fill(99));
      if (key === "transaction") return { ...target.transaction, signature: "1".repeat(64) };
      return Reflect.get(target, key, receiver);
    }
  });
  const rootedChain = new Proxy(manifest.payload.rootedChain, {
    get(target, key, receiver) {
      getTrapCalls += 1;
      if (key === "0") return { ...target[0], blockhash: tipHash };
      return Reflect.get(target, key, receiver);
    }
  });
  const manifestProxy = new Proxy({
    ...manifest,
    payload: new Proxy({ ...manifest.payload, rootedChain }, {
      get(target, key, receiver) {
        getTrapCalls += 1;
        if (key === "operatorPublicKey") return encodeBase58(new Uint8Array(32).fill(98));
        return Reflect.get(target, key, receiver);
      }
    })
  }, {
    get(target, key, receiver) {
      getTrapCalls += 1;
      if (key === "signature") return encodeBase58(new Uint8Array(64).fill(1));
      return Reflect.get(target, key, receiver);
    }
  });
  const trustProxy = new Proxy(trust, {
    get(target, key, receiver) {
      getTrapCalls += 1;
      if (key === "pinnedOperatorPublicKey") return encodeBase58(new Uint8Array(32).fill(97));
      return Reflect.get(target, key, receiver);
    }
  });
  const result = authenticateHistoricalTokenAccountCaptureManifest(manifestProxy, trustProxy);
  assert.equal(result.manifestAuthenticated, true);
  assert.equal(result.rootedSlotContinuityVerified, true);
  assert.equal(result.verified, false);
  assert.equal(getTrapCalls, 0);
});

test("converts throwing Proxy reflection traps into a stable rejection", () => {
  const { manifest, trust } = fixture();
  const hostile = new Proxy(manifest, {
    ownKeys() { throw new Error("hostile ownKeys trap"); }
  });
  const result = authenticateHistoricalTokenAccountCaptureManifest(hostile, trust);
  assert.equal(result.status, "rejected");
  assert.equal(result.manifestAuthenticated, false);
  assert.equal(result.reason, "manifest-input-inspection-failed");
});
