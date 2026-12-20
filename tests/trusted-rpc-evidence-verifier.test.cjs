"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { verifyTrustedRpcEvidence } = require("../trusted-rpc-evidence-verifier.js");

const nowMs = 1_800_000_000_000;
const request = {
  method: "getAccountInfo",
  params: { pubkey: "ALT_TABLE_PUBLIC_KEY", encoding: "base64", commitment: "finalized" },
  minContextSlot: 900
};
const rawAccountData = Buffer.from("verified-alt-account-bytes");
const account = {
  pubkey: request.params.pubkey,
  owner: "AddressLookupTab1e1111111111111111111111111",
  dataBase64: rawAccountData.toString("base64")
};

async function fixture() {
  const keys = [];
  const providers = [];
  const evidence = [];
  for (let i = 0; i < 3; i++) {
    const pair = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const publicKey = new Uint8Array(await webcrypto.subtle.exportKey("raw", pair.publicKey));
    const providerId = "provider-" + i;
    const operatorId = "operator-" + i;
    keys.push(pair.privateKey);
    providers.push({ providerId, operatorId, publicKeyBase64: Buffer.from(publicKey).toString("base64") });
    const item = {
      providerId,
      operatorId,
      method: request.method,
      params: { ...request.params },
      commitment: "finalized",
      contextSlot: 901 + i,
      observedAtMs: nowMs - 1000,
      account: { ...account }
    };
    const payload = new TextEncoder().encode(canonicalize(item));
    const signature = await webcrypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, payload);
    evidence.push({ ...item, signatureBase64: Buffer.from(signature).toString("base64") });
  }
  return { providers, evidence, keys };
}

function canonicalize(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalize).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map(key => JSON.stringify(key) + ":" + canonicalize(value[key])).join(",") + "}";
}

async function resign(item, privateKey) {
  const { signatureBase64, ...payload } = item;
  const signature = await webcrypto.subtle.sign(
    { name: "Ed25519" }, privateKey, new TextEncoder().encode(canonicalize(payload))
  );
  return { ...payload, signatureBase64: Buffer.from(signature).toString("base64") };
}

test("accepts a finalized account snapshot signed by a quorum of independent pinned operators", async () => {
  const f = await fixture();
  const result = await verifyTrustedRpcEvidence({
    evidence: f.evidence,
    policy: { quorum: 2, providers: f.providers },
    expectedRequest: request,
    nowMs
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.providerCount, 3);
  assert.equal(result.operatorCount, 3);
  assert.equal(result.accountDataBase64, account.dataBase64);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.providerEvidence), true);
});

test("rejects a quorum whose providers share one operator identity", async () => {
  const f = await fixture();
  f.providers[1].operatorId = f.providers[0].operatorId;
  const result = await verifyTrustedRpcEvidence({
    evidence: f.evidence, policy: { quorum: 2, providers: f.providers },
    expectedRequest: request, nowMs
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /independently identified/);
});

test("rejects distinct provider and operator labels that reuse one attestation key", async () => {
  const f = await fixture();
  f.providers[1].publicKeyBase64 = f.providers[0].publicKeyBase64;
  f.evidence[1] = await resign({
    ...f.evidence[1],
    providerId: f.providers[1].providerId,
    operatorId: f.providers[1].operatorId
  }, f.keys[0]);
  const result = await verifyTrustedRpcEvidence({
    evidence: f.evidence.slice(0, 2),
    policy: { quorum: 2, providers: f.providers.slice(0, 2) },
    expectedRequest: request,
    nowMs
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /distinct attestation public keys/);
});

test("rejects duplicate evidence from one provider", async () => {
  const f = await fixture();
  const result = await verifyTrustedRpcEvidence({
    evidence: [f.evidence[0], f.evidence[0]], policy: { quorum: 2, providers: f.providers },
    expectedRequest: request, nowMs
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /duplicate/);
});

test("rejects non-finalized commitment", async () => {
  const f = await fixture();
  const item = { ...f.evidence[0], commitment: "confirmed" };
  f.evidence[0] = await resign(item, f.keys[0]);
  const result = await verifyTrustedRpcEvidence({
    evidence: f.evidence, policy: { quorum: 2, providers: f.providers },
    expectedRequest: request, nowMs
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /commitment/);
});

test("rejects an invalid Ed25519 attestation signature", async () => {
  const f = await fixture();
  f.evidence[0].signatureBase64 = Buffer.alloc(64).toString("base64");
  const result = await verifyTrustedRpcEvidence({
    evidence: f.evidence, policy: { quorum: 2, providers: f.providers },
    expectedRequest: request, nowMs
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /signature/);
});

test("rejects provider disagreement on raw account bytes", async () => {
  const f = await fixture();
  f.evidence[1].account.dataBase64 = Buffer.from("different-account-data").toString("base64");
  f.evidence[1] = await resign(f.evidence[1], f.keys[1]);
  const result = await verifyTrustedRpcEvidence({
    evidence: f.evidence, policy: { quorum: 2, providers: f.providers },
    expectedRequest: request, nowMs
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /disagree/);
});

test("rejects stale provider evidence", async () => {
  const f = await fixture();
  const item = { ...f.evidence[0], observedAtMs: nowMs - 120_000 };
  f.evidence[0] = await resign(item, f.keys[0]);
  const result = await verifyTrustedRpcEvidence({
    evidence: f.evidence, policy: { quorum: 2, providers: f.providers },
    expectedRequest: request, nowMs, maxObservedAgeMs: 60_000
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /stale/);
});

test("rejects context-slot disagreement beyond the configured bound", async () => {
  const f = await fixture();
  const item = { ...f.evidence[2], contextSlot: 950 };
  f.evidence[2] = await resign(item, f.keys[2]);
  const result = await verifyTrustedRpcEvidence({
    evidence: f.evidence, policy: { quorum: 2, providers: f.providers },
    expectedRequest: request, nowMs, maxSlotSkew: 2
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /slots disagree/);
});

test("rejects an RPC request that is not explicitly finalized", async () => {
  const f = await fixture();
  const result = await verifyTrustedRpcEvidence({
    evidence: f.evidence, policy: { quorum: 2, providers: f.providers },
    expectedRequest: {
      ...request,
      params: { ...request.params, commitment: "confirmed" }
    },
    nowMs
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /exactly match/);
});

test("rejects evidence signed by a provider outside the pinned registry", async () => {
  const f = await fixture();
  f.evidence[0].providerId = "untrusted-provider";
  const result = await verifyTrustedRpcEvidence({
    evidence: f.evidence, policy: { quorum: 2, providers: f.providers },
    expectedRequest: request, nowMs
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /not in the pinned trust policy/);
});

test("rejects malformed minimum context-slot policy values", async () => {
  const f = await fixture();
  for (const minContextSlot of [-1, 1.5, NaN, "900"]) {
    const result = await verifyTrustedRpcEvidence({
      evidence: f.evidence,
      policy: { quorum: 2, providers: f.providers },
      expectedRequest: { ...request, minContextSlot },
      nowMs
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /minimum context slot is invalid/);
  }
});

test("rejects an account context below the required minimum slot", async () => {
  const f = await fixture();
  const item = { ...f.evidence[0], contextSlot: 899 };
  f.evidence[0] = await resign(item, f.keys[0]);
  const result = await verifyTrustedRpcEvidence({
    evidence: f.evidence, policy: { quorum: 2, providers: f.providers },
    expectedRequest: request, nowMs
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /below required minimum/);
});

test("rejects malformed account base64", async () => {
  const f = await fixture();
  const item = { ...f.evidence[0], account: { ...account, dataBase64: "not-base64!" } };
  f.evidence[0] = await resign(item, f.keys[0]);
  const result = await verifyTrustedRpcEvidence({
    evidence: f.evidence, policy: { quorum: 2, providers: f.providers },
    expectedRequest: request, nowMs
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /base64/);
});
