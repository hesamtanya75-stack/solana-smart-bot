import test from "node:test";
import assert from "node:assert/strict";
import {
  trustedTimeV2SigningPayload,
  verifyTrustedTimeV2AttestationProof
} from "../trusted-time-attestation-v2.js";
import { evaluateTrustedTimeQuorum } from "../trusted-time-quorum-policy.js";

// This is a local protocol fixture, NOT an implementation of the Roughtime
// wire protocol, packet parser, delegation chain, or production gateway.
const NOW = 1_800_000_000_000;
const NONCE = "a".repeat(64);
const OPERATORS = ["cloudflare-roughtime", "int08h-roughtime", "roughtime-se"];

function toBase64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function fromBase64(value) {
  try {
    const binary = atob(value);
    if (btoa(binary) !== value) return null;
    return Uint8Array.from(binary, character => character.charCodeAt(0));
  } catch {
    return null;
  }
}

function mockRoughtimePayload({ operatorId, nonce, timestampMs, uncertaintyMs }) {
  return [
    "solana-smart-bot-mock-roughtime-v1",
    operatorId,
    nonce,
    String(timestampMs),
    String(uncertaintyMs)
  ].join("\n");
}

async function makeKeyPair() {
  return crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
}

async function makeMockSourceSample(operatorId, nonce, timestampMs, uncertaintyMs, keyPair) {
  const payload = new TextEncoder().encode(mockRoughtimePayload({
    operatorId, nonce, timestampMs, uncertaintyMs
  }));
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, keyPair.privateKey, payload);
  return { operatorId, nonce, timestampMs, uncertaintyMs, signature: toBase64(signature) };
}

/**
 * Local-only gateway harness. It authenticates mock source envelopes against
 * injected test roots, applies the production quorum policy, then signs the
 * V2 attestation. Real Roughtime packet/root/delegation verification remains
 * unimplemented and MUST replace this fixture before any external gateway.
 */
async function issueMockGatewayAttestation({
  nonce,
  samples,
  pinnedSourceRoots,
  gatewayKeyId,
  gatewayPrivateKey
} = {}) {
  if (typeof nonce !== "string" || !/^[a-f0-9]{64}$/.test(nonce) ||
      !Array.isArray(samples) || samples.length !== 3 ||
      !(pinnedSourceRoots instanceof Map) ||
      typeof gatewayKeyId !== "string" || !gatewayPrivateKey) {
    return { ok: false, reason: "mock gateway request or configuration is invalid" };
  }

  const verifiedSamples = [];
  for (const sample of samples) {
    if (!sample || typeof sample !== "object" || sample.nonce !== nonce ||
        typeof sample.operatorId !== "string" ||
        !/^[a-z0-9][a-z0-9.-]{2,127}$/.test(sample.operatorId) ||
        !Number.isSafeInteger(sample.timestampMs) || sample.timestampMs <= 0 ||
        !Number.isSafeInteger(sample.uncertaintyMs) || sample.uncertaintyMs < 0 ||
        sample.uncertaintyMs > 10_000) {
      return { ok: false, reason: "mock source sample fields or nonce are invalid" };
    }
    const root = pinnedSourceRoots.get(sample.operatorId);
    const signature = fromBase64(sample.signature);
    if (!root || !signature || signature.byteLength !== 64) {
      return { ok: false, reason: "mock source root or signature is unavailable" };
    }
    let valid = false;
    try {
      valid = await crypto.subtle.verify(
        { name: "Ed25519" },
        root,
        signature,
        new TextEncoder().encode(mockRoughtimePayload(sample))
      );
    } catch {
      valid = false;
    }
    if (!valid) return { ok: false, reason: "mock source signature verification failed" };
    verifiedSamples.push({
      verified: true,
      operatorId: sample.operatorId,
      timestampMs: sample.timestampMs,
      uncertaintyMs: sample.uncertaintyMs
    });
  }

  const sourceOperatorIds = verifiedSamples.map(sample => sample.operatorId).sort();
  const quorum = evaluateTrustedTimeQuorum(
    verifiedSamples.sort((a, b) => a.operatorId.localeCompare(b.operatorId))
  );
  if (!quorum.ok) return quorum;
  try {
    const fields = {
      keyId: gatewayKeyId,
      nonce,
      timestampMs: quorum.timestampMs,
      uncertaintyMs: quorum.uncertaintyMs,
      sourceOperatorIds
    };
    const payload = new TextEncoder().encode(trustedTimeV2SigningPayload(fields));
    const signature = await crypto.subtle.sign(
      { name: "Ed25519" }, gatewayPrivateKey, payload
    );
    return {
      ok: true,
      attestation: { ...fields, signature: toBase64(signature) }
    };
  } catch {
    return { ok: false, reason: "mock gateway could not issue V2 attestation" };
  }
}

async function fixture() {
  const sourceKeys = await Promise.all(OPERATORS.map(() => makeKeyPair()));
  const gatewayKeys = await makeKeyPair();
  const pinnedSourceRoots = new Map();
  OPERATORS.forEach((operator, index) => {
    pinnedSourceRoots.set(operator, sourceKeys[index].publicKey);
  });
  const samples = await Promise.all([
    makeMockSourceSample(OPERATORS[0], NONCE, NOW, 5_000, sourceKeys[0]),
    makeMockSourceSample(OPERATORS[1], NONCE, NOW + 4_000, 5_000, sourceKeys[1]),
    makeMockSourceSample(OPERATORS[2], NONCE, NOW + 2_000, 5_000, sourceKeys[2])
  ]);
  return { sourceKeys, gatewayKeys, pinnedSourceRoots, samples };
}

test("local mock gateway verifies three test source signatures and issues nonce-bound V2 evidence", async () => {
  const f = await fixture();
  const issued = await issueMockGatewayAttestation({
    nonce: NONCE,
    samples: f.samples,
    pinnedSourceRoots: f.pinnedSourceRoots,
    gatewayKeyId: "local-test-gateway-key",
    gatewayPrivateKey: f.gatewayKeys.privateKey
  });
  assert.equal(issued.ok, true);
  assert.equal(issued.attestation.timestampMs, NOW + 2_000);
  assert.equal(issued.attestation.uncertaintyMs, 3_000);
  assert.deepEqual(issued.attestation.sourceOperatorIds, OPERATORS);
  const verified = await verifyTrustedTimeV2AttestationProof({
    ...issued.attestation,
    expectedKeyId: "local-test-gateway-key",
    pinnedPublicKeyBase64: toBase64(
      await crypto.subtle.exportKey("raw", f.gatewayKeys.publicKey)
    )
  });
  assert.equal(verified.ok, true);
  assert.equal(verified.version, 2);
});

test("local mock gateway rejects a tampered upstream signature", async () => {
  const f = await fixture();
  const samples = f.samples.map(sample => ({ ...sample }));
  samples[0].timestampMs += 1;
  const result = await issueMockGatewayAttestation({
    nonce: NONCE, samples, pinnedSourceRoots: f.pinnedSourceRoots,
    gatewayKeyId: "local-test-gateway-key",
    gatewayPrivateKey: f.gatewayKeys.privateKey
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /signature verification failed/);
});

test("local mock gateway rejects a source response bound to another nonce", async () => {
  const f = await fixture();
  const result = await issueMockGatewayAttestation({
    nonce: NONCE,
    samples: [{ ...f.samples[0], nonce: "b".repeat(64) }, f.samples[1], f.samples[2]],
    pinnedSourceRoots: f.pinnedSourceRoots,
    gatewayKeyId: "local-test-gateway-key",
    gatewayPrivateKey: f.gatewayKeys.privateKey
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /nonce/);
});

test("local mock gateway rejects duplicate operators and missing source roots", async () => {
  const f = await fixture();
  const duplicate = await makeMockSourceSample(
    OPERATORS[0], NONCE, NOW + 1_000, 1_000, f.sourceKeys[0]
  );
  const duplicateResult = await issueMockGatewayAttestation({
    nonce: NONCE, samples: [f.samples[0], duplicate, f.samples[2]],
    pinnedSourceRoots: f.pinnedSourceRoots,
    gatewayKeyId: "local-test-gateway-key",
    gatewayPrivateKey: f.gatewayKeys.privateKey
  });
  assert.equal(duplicateResult.ok, false);
  assert.match(duplicateResult.reason, /independent operators/);

  const missingRoot = await issueMockGatewayAttestation({
    nonce: NONCE, samples: f.samples,
    pinnedSourceRoots: new Map(),
    gatewayKeyId: "local-test-gateway-key",
    gatewayPrivateKey: f.gatewayKeys.privateKey
  });
  assert.equal(missingRoot.ok, false);
  assert.match(missingRoot.reason, /root or signature/);
});

test("local mock gateway rejects disjoint intervals and excessive uncertainty", async () => {
  const f = await fixture();
  const disjoint = await makeMockSourceSample(
    OPERATORS[1], NONCE, NOW + 30_000, 1_000, f.sourceKeys[1]
  );
  const disjointResult = await issueMockGatewayAttestation({
    nonce: NONCE, samples: [f.samples[0], f.samples[2], disjoint],
    pinnedSourceRoots: f.pinnedSourceRoots,
    gatewayKeyId: "local-test-gateway-key",
    gatewayPrivateKey: f.gatewayKeys.privateKey
  });
  assert.equal(disjointResult.ok, false);
  assert.match(disjointResult.reason, /intervals do not overlap/);

  const excessive = await makeMockSourceSample(
    OPERATORS[1], NONCE, NOW, 10_001, f.sourceKeys[1]
  );
  const excessiveResult = await issueMockGatewayAttestation({
    nonce: NONCE, samples: [f.samples[0], f.samples[2], excessive],
    pinnedSourceRoots: f.pinnedSourceRoots,
    gatewayKeyId: "local-test-gateway-key",
    gatewayPrivateKey: f.gatewayKeys.privateKey
  });
  assert.equal(excessiveResult.ok, false);
  assert.match(excessiveResult.reason, /fields or nonce/);
});

test("local mock gateway rejects a single-source response", async () => {
  const f = await fixture();
  const result = await issueMockGatewayAttestation({
    nonce: NONCE, samples: [f.samples[0], f.samples[1]],
    pinnedSourceRoots: f.pinnedSourceRoots,
    gatewayKeyId: "local-test-gateway-key",
    gatewayPrivateKey: f.gatewayKeys.privateKey
  });
  assert.equal(result.ok, false);
});
