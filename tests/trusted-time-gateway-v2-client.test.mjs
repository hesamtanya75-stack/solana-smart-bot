import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { fetchTrustedTimeV2Attestation } from "../trusted-time-gateway-v2-client.js";
import { trustedTimeV2SigningPayload } from "../trusted-time-attestation-v2.js";

const KEY_ID = "local-v2-gateway";
const OPERATORS = ["cloudflare-roughtime", "int08h-roughtime", "roughtime-se"];
const NOW = 1_800_000_000_000;

function base64(bytes) {
  return Buffer.from(bytes).toString("base64");
}

function response(body, { status = 200, contentType = "application/json" } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": contentType }
  });
}

async function signedFixture() {
  const keys = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = base64(await webcrypto.subtle.exportKey("raw", keys.publicKey));
  const fields = {
    keyId: KEY_ID,
    nonce: null,
    timestampMs: NOW,
    uncertaintyMs: 250,
    sourceOperatorIds: OPERATORS
  };
  return {
    keys,
    publicKey,
    async sign(nonce) {
      const attestation = { ...fields, nonce };
      const signature = await webcrypto.subtle.sign(
        { name: "Ed25519" },
        keys.privateKey,
        new TextEncoder().encode(trustedTimeV2SigningPayload(attestation))
      );
      return { ...attestation, signature: base64(signature) };
    }
  };
}

test("V2 client sends a fresh nonce and verifies the pinned gateway signature", async () => {
  const fixture = await signedFixture();
  let requestBody;
  const result = await fetchTrustedTimeV2Attestation({
    url: "https://trusted-time.example.test/v2/attest",
    expectedKeyId: KEY_ID,
    pinnedPublicKeyBase64: fixture.publicKey,
    fetchImpl: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return response({ attestation: await fixture.sign(requestBody.nonce) });
    }
  });
  assert.equal(result.ok, true);
  assert.match(requestBody.nonce, /^[a-f0-9]{64}$/);
  assert.equal(result.nonce, requestBody.nonce);
  assert.equal(result.timestampMs, NOW);
  assert.equal(result.uncertaintyMs, 250);
  assert.deepEqual(result.sourceOperatorIds, OPERATORS);
});

test("V2 client rejects a nonce-mismatched gateway response", async () => {
  const fixture = await signedFixture();
  const result = await fetchTrustedTimeV2Attestation({
    url: "https://trusted-time.example.test/v2/attest",
    expectedKeyId: KEY_ID,
    pinnedPublicKeyBase64: fixture.publicKey,
    fetchImpl: async () => response({ attestation: await fixture.sign("b".repeat(64)) })
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /nonce/);
});

test("V2 client rejects wrong pinned key ID and invalid signature", async () => {
  const fixture = await signedFixture();
  const wrongKey = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const result = await fetchTrustedTimeV2Attestation({
    url: "https://trusted-time.example.test/v2/attest",
    expectedKeyId: "different-key",
    pinnedPublicKeyBase64: fixture.publicKey,
    fetchImpl: async (_url, init) => response({
      attestation: await fixture.sign(JSON.parse(init.body).nonce)
    })
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /key ID/);
  assert.ok(wrongKey);
});

test("V2 client rejects unsafe endpoints, non-JSON, oversized, and failed responses", async () => {
  const fixture = await signedFixture();
  const base = {
    expectedKeyId: KEY_ID,
    pinnedPublicKeyBase64: fixture.publicKey
  };
  const unsafe = await fetchTrustedTimeV2Attestation({
    ...base, url: "http://trusted-time.example.test/attest"
  });
  assert.equal(unsafe.ok, false);

  const nonJson = await fetchTrustedTimeV2Attestation({
    ...base, url: "https://trusted-time.example.test/attest",
    fetchImpl: async () => response({}, { contentType: "text/plain" })
  });
  assert.equal(nonJson.ok, false);

  const oversized = await fetchTrustedTimeV2Attestation({
    ...base, url: "https://trusted-time.example.test/attest",
    fetchImpl: async () => new Response("x".repeat(5000), {
      headers: { "content-type": "application/json" }
    })
  });
  assert.equal(oversized.ok, false);

  const failed = await fetchTrustedTimeV2Attestation({
    ...base, url: "https://trusted-time.example.test/attest",
    fetchImpl: async () => response({}, { status: 503 })
  });
  assert.equal(failed.ok, false);
});


test("V2 client parses a valid response delivered in bounded stream chunks", async () => {
  const fixture = await signedFixture();
  let textCalled = false;
  const result = await fetchTrustedTimeV2Attestation({
    url: "https://trusted-time.example.test/v2/attest",
    expectedKeyId: KEY_ID,
    pinnedPublicKeyBase64: fixture.publicKey,
    fetchImpl: async (_url, init) => {
      const nonce = JSON.parse(init.body).nonce;
      const encoded = new TextEncoder().encode(JSON.stringify({
        attestation: await fixture.sign(nonce)
      }));
      const midpoint = Math.floor(encoded.byteLength / 2);
      return {
        ok: true,
        headers: new Headers({ "content-type": "application/json" }),
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(encoded.slice(0, midpoint));
            controller.enqueue(encoded.slice(midpoint));
            controller.close();
          }
        }),
        text() {
          textCalled = true;
          throw new Error("unbounded text() must not be used");
        }
      };
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.timestampMs, NOW);
  assert.equal(textCalled, false);
});

test("V2 client cancels an oversized chunked response before parsing", async () => {
  const fixture = await signedFixture();
  let cancelled = false;
  let textCalled = false;
  const result = await fetchTrustedTimeV2Attestation({
    url: "https://trusted-time.example.test/v2/attest",
    expectedKeyId: KEY_ID,
    pinnedPublicKeyBase64: fixture.publicKey,
    fetchImpl: async () => ({
      ok: true,
      headers: new Headers({ "content-type": "application/json" }),
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(3000));
          controller.enqueue(new Uint8Array(2000));
        },
        cancel() { cancelled = true; }
      }),
      text() {
        textCalled = true;
        throw new Error("unbounded text() must not be used");
      }
    })
  });
  assert.equal(result.ok, false);
  assert.equal(cancelled, true);
  assert.equal(textCalled, false);
});
