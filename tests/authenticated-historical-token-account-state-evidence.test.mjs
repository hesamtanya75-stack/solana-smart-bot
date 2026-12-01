import test from "node:test";
import assert from "node:assert/strict";
import { ed25519 } from "@noble/curves/ed25519";
import { createHash } from "node:crypto";
import { validateAuthenticatedHistoricalTokenAccountStateEvidence } from "../authenticated-historical-token-account-state-evidence.mjs";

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

const privateKey = new Uint8Array(32).fill(53);
const publicKey = encodeBase58(ed25519.getPublicKey(privateKey));
const rootHash = encodeBase58(new Uint8Array(32).fill(61));
const txBlockhash = encodeBase58(new Uint8Array(32).fill(62));
const rootedTipHash = encodeBase58(new Uint8Array(32).fill(63));
const txSignature = encodeBase58(new Uint8Array(64).fill(64));
const source = encodeBase58(Uint8Array.from({length:32},(_,i)=>i+1));
const destination = encodeBase58(Uint8Array.from({length:32},(_,i)=>255-i));
const previousDigest = "b".repeat(64);

function makeManifest() {
  const payload = {
    schema: "solana-historical-capture-manifest/v1",
    operatorPublicKey: publicKey,
    streamId: "geyser-stream-a",
    sequenceStart: 7,
    sequenceEnd: 8,
    eventCount: 2,
    eventRangeDigest: "a".repeat(64),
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
    transaction: {
      signature: txSignature,
      slot: 101,
      transactionIndex: 4,
      blockhash: txBlockhash
    },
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
      { pubkey: source, preState: unchanged, writes: [], postState: unchanged },
      { pubkey: destination, preState: unchanged, writes: [], postState: unchanged }
    ]
  };
}
function makeTrust() {
  return {
    pinnedOperatorPublicKey: publicKey,
    expectedStreamId: "geyser-stream-a",
    expectedNextSequence: 7,
    expectedPreviousManifestSha256: previousDigest,
    rootAnchor: { slot: 100, blockhash: rootHash }
  };
}

test("joins a pinned signed manifest to the exact historical transaction, stream, and rooted tip", () => {
  const result = validateAuthenticatedHistoricalTokenAccountStateEvidence(
    makeEvidence(), makeManifest(), makeTrust(),
    { signature: txSignature, slot: 101, transactionIndex: 4 }
  );
  assert.equal(result.operatorAttestationAuthenticated, true);
  assert.equal(result.rootedSlotContinuityVerified, true);
  assert.equal(result.structuralValidation, true);
  assert.equal(result.transactionBlockhash, txBlockhash);
  assert.equal(result.rootedSlot, 105);
  assert.equal(result.accountCount, 2);
  assert.equal(result.verified, false);
});

test("rejects evidence transaction signature mismatch", () => {
  const evidence = makeEvidence();
  evidence.transaction.signature = encodeBase58(new Uint8Array(64).fill(65));
  const result = validateAuthenticatedHistoricalTokenAccountStateEvidence(
    evidence, makeManifest(), makeTrust()
  );
  assert.equal(result.reason, "evidence-transaction-does-not-match-authenticated-manifest");
  assert.equal(result.verified, false);
});

test("rejects evidence blockhash mismatch even when signature, slot, and index match", () => {
  const evidence = makeEvidence();
  evidence.transaction.blockhash = encodeBase58(new Uint8Array(32).fill(66));
  const result = validateAuthenticatedHistoricalTokenAccountStateEvidence(
    evidence, makeManifest(), makeTrust()
  );
  assert.equal(result.reason, "evidence-transaction-does-not-match-authenticated-manifest");
});

test("rejects stream or rooted-tip mismatch", () => {
  const evidence = makeEvidence();
  evidence.capture.rootedBlockhash = rootHash;
  const result = validateAuthenticatedHistoricalTokenAccountStateEvidence(
    evidence, makeManifest(), makeTrust()
  );
  assert.equal(result.reason, "evidence-capture-stream-or-rooted-tip-mismatch");
});

test("rejects caller expected-transaction mismatch", () => {
  const result = validateAuthenticatedHistoricalTokenAccountStateEvidence(
    makeEvidence(), makeManifest(), makeTrust(), { slot: 102 }
  );
  assert.equal(result.reason, "caller-expected-transaction-binding-mismatch");
});

test("rejects structurally invalid account evidence after manifest authentication", () => {
  const evidence = makeEvidence();
  evidence.accounts[0].postState.dataHex = "ffff";
  const result = validateAuthenticatedHistoricalTokenAccountStateEvidence(
    evidence, makeManifest(), makeTrust()
  );
  assert.equal(result.reason, "historical-token-account-structural-validation-failed");
  assert.equal(result.operatorAttestationAuthenticated, true);
  assert.equal(result.structuralValidation, false);
});

test("rejects an unpinned or invalid manifest before accepting evidence", () => {
  const manifest = makeManifest();
  const trust = makeTrust();
  trust.pinnedOperatorPublicKey = encodeBase58(new Uint8Array(32).fill(67));
  const result = validateAuthenticatedHistoricalTokenAccountStateEvidence(
    makeEvidence(), manifest, trust
  );
  assert.equal(result.reason, "operator-stream-or-manifest-chain-binding-mismatch");
  assert.equal(result.verified, false);
});

test("rejects accessor-backed evidence envelopes without invoking getters", () => {
  let getterCalled = false;
  const evidence = makeEvidence();
  Object.defineProperty(evidence, "transaction", {
    enumerable: true,
    get() {
      getterCalled = true;
      throw new Error("unexpected evidence getter execution");
    }
  });
  const result = validateAuthenticatedHistoricalTokenAccountStateEvidence(
    evidence, makeManifest(), makeTrust()
  );
  assert.equal(result.reason, "authenticated-evidence-input-inspection-failed");
  assert.equal(getterCalled, false);
});

test("rejects accessor-backed caller expectations without invoking getters", () => {
  let getterCalled = false;
  const expected = {};
  Object.defineProperty(expected, "slot", {
    enumerable: true,
    get() {
      getterCalled = true;
      throw new Error("unexpected expected-binding getter execution");
    }
  });
  const result = validateAuthenticatedHistoricalTokenAccountStateEvidence(
    makeEvidence(), makeManifest(), makeTrust(), expected
  );
  assert.equal(result.reason, "authenticated-evidence-input-inspection-failed");
  assert.equal(getterCalled, false);
});


test("uses descriptor snapshots for evidence, manifest, trust, and expected bindings", () => {
  const evidence = makeEvidence();
  const manifest = makeManifest();
  const trust = makeTrust();
  const expected = { signature: txSignature, slot: 101, transactionIndex: 4 };
  let getTrapCalls = 0;
  const evidenceProxy = new Proxy(evidence, {
    get(target, key, receiver) {
      getTrapCalls += 1;
      if (key === "transaction") return { ...target.transaction, signature: "1".repeat(64) };
      return Reflect.get(target, key, receiver);
    }
  });
  const manifestProxy = new Proxy(manifest, {
    get(target, key, receiver) {
      getTrapCalls += 1;
      if (key === "payload") return { ...target.payload, operatorPublicKey: "1".repeat(32) };
      return Reflect.get(target, key, receiver);
    }
  });
  const trustProxy = new Proxy(trust, {
    get(target, key, receiver) {
      getTrapCalls += 1;
      if (key === "pinnedOperatorPublicKey") return encodeBase58(new Uint8Array(32).fill(99));
      return Reflect.get(target, key, receiver);
    }
  });
  const expectedProxy = new Proxy(expected, {
    get(target, key, receiver) {
      getTrapCalls += 1;
      if (key === "slot") return 999;
      return Reflect.get(target, key, receiver);
    }
  });
  const result = validateAuthenticatedHistoricalTokenAccountStateEvidence(
    evidenceProxy, manifestProxy, trustProxy, expectedProxy
  );
  assert.equal(result.operatorAttestationAuthenticated, true);
  assert.equal(result.structuralValidation, true);
  assert.equal(result.verified, false);
  assert.equal(getTrapCalls, 0);
});

test("rejects throwing Proxy reflection traps without throwing from the composite verifier", () => {
  const hostileEvidence = new Proxy(makeEvidence(), {
    ownKeys() { throw new Error("hostile ownKeys trap"); }
  });
  const result = validateAuthenticatedHistoricalTokenAccountStateEvidence(
    hostileEvidence, makeManifest(), makeTrust()
  );
  assert.equal(result.status, "rejected");
  assert.equal(result.verified, false);
  assert.equal(result.reason, "authenticated-evidence-input-inspection-failed");
});
