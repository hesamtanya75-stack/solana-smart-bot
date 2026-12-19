import test from "node:test";
import assert from "node:assert/strict";
import {
  trustedTimeV2SigningPayload,
  verifyTrustedTimeV2AttestationProof
} from "../trusted-time-attestation-v2.js";

const now = 1_800_000_000_000;
const nonce = "a".repeat(64);
const sourceOperatorIds = ["cloudflare-roughtime", "int08h-roughtime", "roughtime-se"];

function toBase64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

async function makeKeyPair() {
  return crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
}

async function makeProof(keyPair, overrides = {}) {
  const fields = {
    keyId: "gateway-key-2026-01",
    nonce,
    timestampMs: now,
    uncertaintyMs: 4000,
    sourceOperatorIds,
    ...overrides
  };
  const signature = await crypto.subtle.sign(
    { name: "Ed25519" }, keyPair.privateKey,
    new TextEncoder().encode(trustedTimeV2SigningPayload(fields))
  );
  return {
    ...fields,
    expectedKeyId: fields.keyId,
    signature: toBase64(signature),
    pinnedPublicKeyBase64: toBase64(await crypto.subtle.exportKey("raw", keyPair.publicKey))
  };
}

test("V2 verifies signature bound to nonce, key ID, uncertainty, and all three sorted operators", async () => {
  const keyPair = await makeKeyPair();
  const proof = await makeProof(keyPair);
  const result = await verifyTrustedTimeV2AttestationProof(proof);
  assert.equal(result.ok, true);
  assert.equal(result.version, 2);
  assert.equal(result.timestampMs, now);
  assert.equal(result.uncertaintyMs, 4000);
  assert.deepEqual(result.sourceOperatorIds, sourceOperatorIds);
  assert.equal(result.evidenceClass, "ed25519-signed-three-source-trusted-time-v2");
});

test("V2 rejects tampering with any signed evidence field", async () => {
  const keyPair = await makeKeyPair();
  const proof = await makeProof(keyPair);
  for (const mutation of [
    { nonce: "b".repeat(64) },
    { timestampMs: now + 1 },
    { uncertaintyMs: 4001 },
    { keyId: "gateway-key-rotated" },
    { sourceOperatorIds: ["cloudflare-roughtime", "other-operator", "roughtime-se"] }
  ]) {
    assert.equal((await verifyTrustedTimeV2AttestationProof({
      ...proof, ...mutation
    })).ok, false);
  }
});

test("V2 rejects malformed, duplicate, unsorted, or excessive-uncertainty evidence", async () => {
  const keyPair = await makeKeyPair();
  const proof = await makeProof(keyPair);
  for (const mutation of [
    { nonce: "not-a-nonce" },
    { keyId: "../untrusted" },
    { timestampMs: 0 },
    { uncertaintyMs: -1 },
    { uncertaintyMs: 10_001 },
    { sourceOperatorIds: ["same-operator", "same-operator", "third-operator"] },
    { sourceOperatorIds: ["alpha-operator", "beta-operator", "beta-operator"] },
    { sourceOperatorIds: ["alpha-operator", "charlie-operator", "bravo-operator"] },
    { sourceOperatorIds: ["zulu-operator", "middle-operator", "alpha-operator"] },
    { sourceOperatorIds: ["only-one-operator"] },
    { sourceOperatorIds: ["cloudflare-roughtime", "int08h-roughtime"] }
  ]) {
    assert.equal((await verifyTrustedTimeV2AttestationProof({
      ...proof, ...mutation
    })).ok, false);
  }
});

test("V2 rejects invalid signature and key encodings", async () => {
  const keyPair = await makeKeyPair();
  const proof = await makeProof(keyPair);
  assert.equal((await verifyTrustedTimeV2AttestationProof({
    ...proof, signature: "invalid"
  })).ok, false);
  assert.equal((await verifyTrustedTimeV2AttestationProof({
    ...proof, pinnedPublicKeyBase64: "invalid"
  })).ok, false);
});

test("V2 canonical payload is stable and includes every trust field", () => {
  const payload = trustedTimeV2SigningPayload({
    keyId: "gateway-key-2026-01",
    nonce,
    timestampMs: now,
    uncertaintyMs: 4000,
    sourceOperatorIds
  });
  assert.equal(payload.split("\n").length, 8);
  assert.match(payload, /solana-smart-bot-trusted-time-v2/);
  assert.match(payload, /cloudflare-roughtime\nint08h-roughtime\nroughtime-se$/);
});

test("V2 rejects an unpinned or mismatched gateway key identity", async () => {
  const keyPair = await makeKeyPair();
  const proof = await makeProof(keyPair);
  assert.equal((await verifyTrustedTimeV2AttestationProof({
    ...proof, expectedKeyId: "different-pinned-key"
  })).ok, false);
  assert.equal((await verifyTrustedTimeV2AttestationProof((({ expectedKeyId, ...rest }) => rest)(proof))).ok, false);
  assert.equal((await verifyTrustedTimeV2AttestationProof({
    ...proof, pinnedPublicKeyBase64: undefined
  })).ok, false);
});
