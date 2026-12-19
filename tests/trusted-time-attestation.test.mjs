import test from "node:test";
import assert from "node:assert/strict";
import {
  fetchTrustedTimeAttestation,
  trustedTimeSigningPayload,
  verifyTrustedTimeAttestationProof
} from "../trusted-time-attestation.js";

const encoder = new TextEncoder();
const now = 1_800_000_000_000;

function toBase64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

async function signedGatewayResponse(requestBody, timestampMs, keyPair, overrides = {}) {
  const payload = encoder.encode(trustedTimeSigningPayload(requestBody.nonce, timestampMs));
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, keyPair.privateKey, payload);
  return {
    nonce: requestBody.nonce,
    timestampMs,
    signature: toBase64(signature),
    ...overrides
  };
}

async function makeKeyPair() {
  return crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
}

function jsonResponse(body, contentType = "application/json; charset=utf-8", declaredLength) {
  const raw = JSON.stringify(body);
  return {
    ok: true,
    headers: {
      get: name => name.toLowerCase() === "content-type" ? contentType :
        name.toLowerCase() === "content-length" ? (declaredLength ?? null) : null
    },
    text: async () => raw
  };
}

test("trusted time accepts a fresh Ed25519 attestation bound to the request nonce", async () => {
  const keyPair = await makeKeyPair();
  const publicKey = toBase64(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  let request;
  let requestOptions;
  const result = await fetchTrustedTimeAttestation({
    url: "https://time-gateway.example/v1/attest",
    publicKeyBase64: publicKey,
    now,
    fetchImpl: async (_url, options) => {
      request = JSON.parse(options.body);
      requestOptions = options;
      return jsonResponse(await signedGatewayResponse(request, now - 1000, keyPair));
    }
  });

  assert.equal(result.ok, true);
  assert.equal(result.timestampMs, now - 1000);
  assert.equal(result.evidenceClass, "ed25519-signed-trusted-time");
  assert.match(request.nonce, /^[a-f0-9]{64}$/);
  assert.equal(requestOptions.method, "POST");
  assert.equal(requestOptions.redirect, "error");
  assert.equal(requestOptions.cache, "no-store");
});

test("trusted time rejects JSONP and other non-JSON MIME types", async () => {
  const keyPair = await makeKeyPair();
  const publicKey = toBase64(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  const result = await fetchTrustedTimeAttestation({
    url: "https://time-gateway.example/v1/attest",
    publicKeyBase64: publicKey,
    now,
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      const body = await signedGatewayResponse(request, now, keyPair);
      return jsonResponse(body, "application/jsonp");
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /content type is invalid/);
});

test("trusted time rejects a response signed for a different nonce", async () => {
  const keyPair = await makeKeyPair();
  const publicKey = toBase64(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  const result = await fetchTrustedTimeAttestation({
    url: "https://time-gateway.example/v1/attest",
    publicKeyBase64: publicKey,
    now,
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      return jsonResponse(await signedGatewayResponse({ nonce: "f".repeat(64) }, now, keyPair));
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /nonce/);
});

test("trusted time evaluates freshness after the gateway response returns", async () => {
  const keyPair = await makeKeyPair();
  const publicKey = toBase64(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  let observedNow = now;
  const result = await fetchTrustedTimeAttestation({
    url: "https://time-gateway.example/v1/attest",
    publicKeyBase64: publicKey,
    now: () => observedNow,
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      const body = await signedGatewayResponse(request, now, keyPair);
      observedNow = now + 15001;
      return jsonResponse(body);
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /stale/);
});

test("trusted time rejects invalid signatures and stale or future attestations", async () => {
  const keyPair = await makeKeyPair();
  const publicKey = toBase64(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  const invalidSignature = await fetchTrustedTimeAttestation({
    url: "https://time-gateway.example/v1/attest",
    publicKeyBase64: publicKey,
    now,
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      const body = await signedGatewayResponse(request, now, keyPair);
      body.timestampMs += 1;
      return jsonResponse(body);
    }
  });
  assert.equal(invalidSignature.ok, false);
  assert.match(invalidSignature.reason, /signature verification/);

  for (const timestampMs of [now - 15001, now + 30001]) {
    const result = await fetchTrustedTimeAttestation({
      url: "https://time-gateway.example/v1/attest",
      publicKeyBase64: publicKey,
      now,
      fetchImpl: async (_url, options) => {
        const request = JSON.parse(options.body);
        return jsonResponse(await signedGatewayResponse(request, timestampMs, keyPair));
      }
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /stale|clock-skew/);
  }
});

test("trusted time rejects missing configuration, non-HTTPS endpoints, and malformed response fields", async () => {
  const missing = await fetchTrustedTimeAttestation({});
  assert.equal(missing.ok, false);

  const keyPair = await makeKeyPair();
  const publicKey = toBase64(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  const insecure = await fetchTrustedTimeAttestation({
    url: "http://time-gateway.example/v1/attest",
    publicKeyBase64: publicKey,
    now
  });
  assert.equal(insecure.ok, false);
  assert.match(insecure.reason, /HTTPS/);

  const malformed = await fetchTrustedTimeAttestation({
    url: "https://time-gateway.example/v1/attest",
    publicKeyBase64: publicKey,
    now,
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      return jsonResponse({ nonce: request.nonce, timestampMs: now, signature: "bad", extra: true });
    }
  });
  assert.equal(malformed.ok, false);
  assert.match(malformed.reason, /shape or nonce/);
});


test("trusted time rejects oversized and mismatched response bodies before parsing", async () => {
  const keyPair = await makeKeyPair();
  const publicKey = toBase64(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  const oversized = await fetchTrustedTimeAttestation({
    url: "https://time-gateway.example/v1/attest",
    publicKeyBase64: publicKey,
    now,
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      return jsonResponse({ nonce: request.nonce, timestampMs: now, signature: "x".repeat(1400) });
    }
  });
  assert.equal(oversized.ok, false);
  assert.match(oversized.reason, /too large/);

  const mismatch = await fetchTrustedTimeAttestation({
    url: "https://time-gateway.example/v1/attest",
    publicKeyBase64: publicKey,
    now,
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      return jsonResponse(await signedGatewayResponse(request, now, keyPair), "application/json", "1");
    }
  });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.reason, /mismatched length/);
});

test("in-process local trusted-time gateway enforces the provider contract without network access", async () => {
  const timestampMs = now - 1000;
  const keyPair = await makeKeyPair();
  const publicKey = toBase64(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  const observed = {};
  const localGatewayService = {
    async fetch(url, options) {
      observed.url = url;
      observed.method = options.method;
      observed.accept = options.headers.Accept;
      observed.contentType = options.headers["Content-Type"];
      assert.equal(url, "https://local-time-gateway.test/v1/attest");
      assert.equal(options.method, "POST");
      assert.equal(options.redirect, "error");
      assert.equal(options.cache, "no-store");
      assert.equal(options.headers.Accept, "application/json");
      assert.equal(options.headers["Content-Type"], "application/json");
      const request = JSON.parse(options.body);
      assert.deepEqual(Object.keys(request), ["nonce"]);
      assert.match(request.nonce, /^[a-f0-9]{64}$/);
      observed.nonce = request.nonce;
      return jsonResponse(await signedGatewayResponse(request, timestampMs, keyPair));
    }
  };
  const result = await fetchTrustedTimeAttestation({
    url: "https://local-time-gateway.test/v1/attest",
    publicKeyBase64: publicKey,
    now,
    fetchImpl: (url, options) => localGatewayService.fetch(url, options)
  });
  assert.equal(result.ok, true);
  assert.equal(result.timestampMs, timestampMs);
  assert.equal(result.evidenceClass, "ed25519-signed-trusted-time");
  assert.equal(observed.method, "POST");
  assert.equal(observed.accept, "application/json");
  assert.equal(observed.contentType, "application/json");
  assert.match(observed.nonce, /^[a-f0-9]{64}$/);
});

test("trusted-time proof can be independently re-verified by a durable authority", async () => {
  const keyPair = await makeKeyPair();
  const publicKey = toBase64(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  const nonce = "a".repeat(64);
  const timestampMs = now;
  const signature = toBase64(await crypto.subtle.sign(
    { name: "Ed25519" }, keyPair.privateKey,
    encoder.encode(trustedTimeSigningPayload(nonce, timestampMs))
  ));
  assert.equal((await verifyTrustedTimeAttestationProof({
    nonce, timestampMs, signature, publicKeyBase64: publicKey
  })).ok, true);
  assert.equal((await verifyTrustedTimeAttestationProof({
    nonce, timestampMs: timestampMs + 1, signature, publicKeyBase64: publicKey
  })).ok, false);
  assert.equal((await verifyTrustedTimeAttestationProof({
    nonce, timestampMs, signature, publicKeyBase64: toBase64(new Uint8Array(32))
  })).ok, false);
});


test("trusted-time gateway failures, HTTP errors, and malformed lengths fail closed", async () => {
  const keyPair = await makeKeyPair();
  const publicKey = toBase64(await crypto.subtle.exportKey("raw", keyPair.publicKey));

  const unavailable = await fetchTrustedTimeAttestation({
    url: "https://time-gateway.example/v1/attest",
    publicKeyBase64: publicKey,
    now,
    fetchImpl: async () => { throw new Error("network detail must not escape"); }
  });
  assert.equal(unavailable.ok, false);
  assert.match(unavailable.reason, /failed or timed out/);
  assert.doesNotMatch(unavailable.reason, /network detail/);

  const httpFailure = await fetchTrustedTimeAttestation({
    url: "https://time-gateway.example/v1/attest",
    publicKeyBase64: publicKey,
    now,
    fetchImpl: async () => ({ ok: false, status: 503 })
  });
  assert.equal(httpFailure.ok, false);
  assert.match(httpFailure.reason, /unsuccessful response/);

  const malformedLength = await fetchTrustedTimeAttestation({
    url: "https://time-gateway.example/v1/attest",
    publicKeyBase64: publicKey,
    now,
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      return jsonResponse(await signedGatewayResponse(request, now, keyPair), "application/json", "1x");
    }
  });
  assert.equal(malformedLength.ok, false);
  assert.match(malformedLength.reason, /too large or has an invalid length/);
});

test("each trusted-time request uses a fresh nonce and rejects a replayed signed response", async () => {
  const keyPair = await makeKeyPair();
  const publicKey = toBase64(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  const seen = [];
  let firstSignedResponse;
  const fetchImpl = async (_url, options) => {
    const request = JSON.parse(options.body);
    seen.push(request.nonce);
    if (!firstSignedResponse) {
      firstSignedResponse = await signedGatewayResponse(request, now, keyPair);
    }
    return jsonResponse(firstSignedResponse);
  };
  const first = await fetchTrustedTimeAttestation({
    url: "https://time-gateway.example/v1/attest",
    publicKeyBase64: publicKey,
    now,
    fetchImpl
  });
  const second = await fetchTrustedTimeAttestation({
    url: "https://time-gateway.example/v1/attest",
    publicKeyBase64: publicKey,
    now,
    fetchImpl
  });

  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
  assert.match(second.reason, /nonce/);
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0], seen[1]);
  assert.match(seen[0], /^[a-f0-9]{64}$/);
  assert.match(seen[1], /^[a-f0-9]{64}$/);
});


test("trusted-time response streaming is cancelled when the byte limit is exceeded", async () => {
  const keyPair = await makeKeyPair();
  const publicKey = toBase64(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  let cancelled = false;
  const result = await fetchTrustedTimeAttestation({
    url: "https://time-gateway.example/v1/attest",
    publicKeyBase64: publicKey,
    now,
    fetchImpl: async () => ({
      ok: true,
      headers: {
        get: name => name.toLowerCase() === "content-type" ? "application/json" : null
      },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(1024).fill(0x20));
          controller.enqueue(new Uint8Array(1024).fill(0x20));
        },
        cancel() { cancelled = true; }
      })
    })
  });

  assert.equal(result.ok, false);
  assert.match(result.reason, /too large/);
  assert.equal(cancelled, true);
});


test("trusted-time gateway request deadline aborts a stalled provider", async () => {
  const keyPair = await makeKeyPair();
  const publicKey = toBase64(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  let aborted = false;
  const keepAlive = setTimeout(() => {}, 1000);
  const result = await fetchTrustedTimeAttestation({
    url: "https://time-gateway.example/v1/attest",
    publicKeyBase64: publicKey,
    now,
    timeoutMs: 100,
    fetchImpl: async (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        aborted = true;
        reject(new Error("aborted"));
      }, { once: true });
    })
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /failed or timed out/);
  assert.equal(aborted, true);
  clearTimeout(keepAlive);
});

test("trusted-time gateway deadline also bounds a stalled streamed response body", async () => {
  const keyPair = await makeKeyPair();
  const publicKey = toBase64(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  let aborted = false;
  const keepAlive = setTimeout(() => {}, 1000);
  const result = await fetchTrustedTimeAttestation({
    url: "https://time-gateway.example/v1/attest",
    publicKeyBase64: publicKey,
    now,
    timeoutMs: 100,
    fetchImpl: async (_url, options) => ({
      ok: true,
      headers: {
        get: name => name.toLowerCase() === "content-type" ? "application/json" : null
      },
      body: new ReadableStream({
        start(controller) {
          options.signal.addEventListener("abort", () => {
            aborted = true;
            controller.error(new Error("aborted"));
          }, { once: true });
        }
      })
    })
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /body could not be read/);
  assert.equal(aborted, true);
  clearTimeout(keepAlive);
});

test("trusted-time endpoint rejects credentials, query strings, and fragments before network access", async () => {
  const keyPair = await makeKeyPair();
  const publicKey = toBase64(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  let called = false;
  const fetchImpl = async () => { called = true; throw new Error("must not fetch"); };

  for (const url of [
    "https://user:password@time-gateway.example/v1/attest",
    "https://time-gateway.example/v1/attest?token=secret",
    "https://time-gateway.example/v1/attest#fragment"
  ]) {
    const result = await fetchTrustedTimeAttestation({
      url, publicKeyBase64: publicKey, now, fetchImpl
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /HTTPS URL without credentials, query, or fragment/);
  }
  assert.equal(called, false);
});
