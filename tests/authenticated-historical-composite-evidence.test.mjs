import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";
import { validateAuthenticatedHistoricalCompositeEvidence } from "../authenticated-historical-composite-evidence.mjs";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function encodeBase58(bytes) {
  let number = 0n;
  for (const byte of bytes) number = number * 256n + BigInt(byte);
  let result = "";
  while (number > 0n) {
    result = ALPHABET[Number(number % 58n)] + result;
    number /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    result = "1" + result;
  }
  return result;
}
function canonicalJson(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort((a, b) =>
      Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"))
    ).map(key => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

const privateKey = new Uint8Array(32).fill(53);
const operatorPublicKey = encodeBase58(ed25519.getPublicKey(privateKey));
const rootHash = encodeBase58(new Uint8Array(32).fill(61));
const txBlockhash = encodeBase58(new Uint8Array(32).fill(62));
const rootedTipHash = encodeBase58(new Uint8Array(32).fill(63));
const txSignature = encodeBase58(new Uint8Array(64).fill(64));
const source = encodeBase58(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
const destination = encodeBase58(Uint8Array.from({ length: 32 }, (_, i) => 255 - i));
const previousDigest = "b".repeat(64);
const genesisHash = encodeBase58(new Uint8Array(32).fill(70));

function makeEvents() {
  return [
    {
      schema: "solana-historical-capture-event/v1",
      clusterGenesisHash: genesisHash,
      providerId: "geyser-provider-a",
      streamId: "geyser-stream-a",
      streamEpoch: "epoch-1",
      sequence: 7,
      eventKind: "transaction.notification",
      slot: 101,
      transactionSignature: txSignature,
      transactionIndex: 4,
      payload: { status: "processed" },
      sourceContext: { commitment: "confirmed" }
    },
    {
      schema: "solana-historical-capture-event/v1",
      clusterGenesisHash: genesisHash,
      providerId: "geyser-provider-a",
      streamId: "geyser-stream-a",
      streamEpoch: "epoch-1",
      sequence: 8,
      eventKind: "account.update",
      slot: 101,
      transactionSignature: txSignature,
      transactionIndex: 4,
      writeVersion: 9,
      payload: {
        accountPubkey: source,
        ownerProgramId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
        lamports: 2039280,
        executable: false,
        rentEpoch: 0,
        dataBase64: "AQIDBA==",
        isStartup: false
      },
      sourceContext: { commitment: "confirmed" }
    }
  ];
}
function makeManifest(events = makeEvents()) {
  const payload = {
    schema: "solana-historical-capture-manifest/v1",
    operatorPublicKey,
    streamId: "geyser-stream-a",
    sequenceStart: 7,
    sequenceEnd: 8,
    eventCount: events.length,
    eventRangeDigest: createHash("sha256").update(canonicalJson(events), "utf8").digest("hex"),
    previousManifestSha256: previousDigest,
    transaction: { signature: txSignature, slot: 101, transactionIndex: 4, blockhash: txBlockhash },
    coverage: {
      startupSnapshotComplete: true,
      accountUpdatesComplete: true,
      transactionNotificationsComplete: true,
      gaps: []
    },
    rootedChain: [
      { slot: 101, blockhash: txBlockhash, parentSlot: 100, parentBlockhash: rootHash },
      { slot: 105, blockhash: rootedTipHash, parentSlot: 101, parentBlockhash: txBlockhash }
    ]
  };
  return {
    payload,
    signature: encodeBase58(ed25519.sign(
      new TextEncoder().encode(canonicalJson(payload)), privateKey
    ))
  };
}
function makeEvidence() {
  const state = dataHex => ({
    ownerProgramId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    lamports: 2039280,
    executable: false,
    rentEpoch: 0,
    dataHex,
    sha256: createHash("sha256").update(Buffer.from(dataHex, "hex")).digest("hex")
  });
  const unchanged = state("01020304");
  return {
    schema: "solana-historical-token-account-state-evidence/v1",
    transaction: { signature: txSignature, slot: 101, transactionIndex: 4, blockhash: txBlockhash },
    capture: {
      providerId: "geyser-provider-a",
      streamId: "geyser-stream-a",
      startupSnapshotComplete: true,
      accountUpdatesComplete: true,
      transactionNotificationsComplete: true,
      rootedSlot: 105,
      rootedBlockhash: rootedTipHash,
      gaps: []
    },
    accounts: [
      { pubkey: source, preState: unchanged, writes: [{
        slot: 101,
        transactionSignature: txSignature,
        transactionIndex: 4,
        writeVersion: 9,
        state: unchanged
      }], postState: unchanged },
      { pubkey: destination, preState: unchanged, writes: [], postState: unchanged }
    ]
  };
}
function makeManifestTrust() {
  return {
    pinnedOperatorPublicKey: operatorPublicKey,
    expectedStreamId: "geyser-stream-a",
    expectedNextSequence: 7,
    expectedPreviousManifestSha256: previousDigest,
    rootAnchor: { slot: 100, blockhash: rootHash }
  };
}
function makeEventTrust() {
  return {
    eventSchema: "solana-historical-capture-event/v1",
    clusterGenesisHash: genesisHash,
    providerId: "geyser-provider-a",
    streamId: "geyser-stream-a",
    streamEpoch: "epoch-1",
    allowedEventKinds: ["transaction.notification", "account.update"]
  };
}

test("binds recomputed event bytes to the signed manifest and same account-state transaction", () => {
  const events = makeEvents();
  const result = validateAuthenticatedHistoricalCompositeEvidence(
    events, makeEvidence(), makeManifest(events), makeManifestTrust(), makeEventTrust(),
    { signature: txSignature, slot: 101, transactionIndex: 4 }
  );
  assert.equal(result.status, "operator-attested-event-range-and-structural-account-evidence");
  assert.equal(result.eventRangeDigestRecomputed, true);
  assert.equal(result.eventCount, 2);
  assert.equal(result.providerId, "geyser-provider-a");
  assert.equal(result.transactionSignature, txSignature);
  assert.equal(result.transactionBlockhash, txBlockhash);
  assert.equal(result.operatorAttestationAuthenticated, true);
  assert.equal(result.structuralValidation, true);
  assert.equal(result.accountWriteEventsCorrelated, true);
  assert.equal(result.correlatedWriteCount, 1);
  assert.equal(result.providerEventCompletenessVerified, false);
  assert.equal(result.historicalAccountStateVerified, false);
  assert.equal(result.verified, false);
});

test("fails closed when retained event bytes do not match the signed manifest digest", () => {
  const events = makeEvents();
  const manifest = makeManifest(events);
  events[1].payload.dataBase64 = "BAUG";
  const result = validateAuthenticatedHistoricalCompositeEvidence(
    events, makeEvidence(), manifest, makeManifestTrust(), makeEventTrust()
  );
  assert.equal(result.status, "rejected");
  assert.equal(result.reason, "historical-event-range-recomputation-failed");
  assert.equal(result.eventRangeDigestRecomputed, false);
  assert.equal(result.verified, false);
});

test("fails closed when event provider identity differs from the account capture provider", () => {
  const events = makeEvents();
  const trust = makeEventTrust();
  trust.providerId = "different-provider";
  const result = validateAuthenticatedHistoricalCompositeEvidence(
    events, makeEvidence(), makeManifest(events), makeManifestTrust(), trust
  );
  assert.equal(result.status, "rejected");
  assert.equal(result.reason, "event-range-provider-stream-or-manifest-binding-mismatch");
  assert.equal(result.eventRangeDigestRecomputed, true);
  assert.equal(result.verified, false);
});

test("fails closed when the event range belongs to a different transaction", () => {
  const events = makeEvents();
  for (const event of events) event.transactionSignature = encodeBase58(new Uint8Array(64).fill(65));
  const manifest = makeManifest(events);
  const result = validateAuthenticatedHistoricalCompositeEvidence(
    events, makeEvidence(), manifest, makeManifestTrust(), makeEventTrust()
  );
  assert.equal(result.status, "rejected");
  assert.equal(result.reason, "historical-event-range-recomputation-failed");
  assert.equal(result.verified, false);
});

test("rejects hostile event accessors without invoking getters", () => {
  const events = makeEvents();
  const manifest = makeManifest(events);
  let getterCalled = false;
  Object.defineProperty(events[0], "payload", {
    enumerable: true,
    get() {
      getterCalled = true;
      throw new Error("must not execute");
    }
  });
  const result = validateAuthenticatedHistoricalCompositeEvidence(
    events, makeEvidence(), manifest, makeManifestTrust(), makeEventTrust()
  );
  assert.equal(result.status, "rejected");
  assert.equal(result.reason, "composite-evidence-input-inspection-failed");
  assert.equal(getterCalled, false);
  assert.equal(result.verified, false);
});


test("fails closed when a target account update does not match retained write bytes", () => {
  const events = makeEvents();
  events[1].payload.dataBase64 = "BQYHCA==";
  const manifest = makeManifest(events);
  const result = validateAuthenticatedHistoricalCompositeEvidence(
    events, makeEvidence(), manifest, makeManifestTrust(), makeEventTrust()
  );
  assert.equal(result.status, "rejected");
  assert.equal(result.reason, "historical-account-write-event-correlation-failed");
  assert.equal(result.verified, false);
});
