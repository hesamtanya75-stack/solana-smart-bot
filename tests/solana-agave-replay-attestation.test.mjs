import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  canonicalizeAgaveReplayPayload,
  verifyAgaveReplayAttestation
} from "../solana-agave-replay-attestation.js";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicPem = publicKey.export({ type: "spki", format: "pem" });
const payload = Object.freeze({
  transaction: { signature: "fixture-signature", index: 3 },
  slot: { blockId: "fixture-block", number: 42 },
  trace: [{ index: 0, programId: "11111111111111111111111111111111" }]
});

function makeAttestation(value = payload, key = privateKey, keyId = "offline-fixture-v1") {
  const bytes = Buffer.from(canonicalizeAgaveReplayPayload(value), "utf8");
  return {
    schemaVersion: 1,
    algorithm: "Ed25519",
    keyId,
    payloadSha256: createHash("sha256").update(bytes).digest("hex"),
    signatureBase64: sign(null, bytes, key).toString("base64")
  };
}

test("valid detached signature verifies but never authenticates replay or authorizes execution", () => {
  const result = verifyAgaveReplayAttestation({
    payload,
    attestation: makeAttestation(),
    trustedKeys: new Map([["offline-fixture-v1", publicPem]])
  });
  assert.equal(result.ok, true);
  assert.equal(result.signatureVerified, true);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("canonicalization is stable across object insertion order", () => {
  assert.equal(
    canonicalizeAgaveReplayPayload({ z: 1, a: { y: true, b: "x" } }),
    canonicalizeAgaveReplayPayload({ a: { b: "x", y: true }, z: 1 })
  );
});

test("payload modification fails the digest check", () => {
  const result = verifyAgaveReplayAttestation({
    payload: { ...payload, extra: "tampered" },
    attestation: makeAttestation(),
    trustedKeys: { "offline-fixture-v1": publicPem }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /digest mismatch/);
});

test("unknown key IDs fail closed", () => {
  const result = verifyAgaveReplayAttestation({
    payload,
    attestation: makeAttestation(),
    trustedKeys: {}
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /not in the supplied trust registry/);
});

test("signature from a different key fails verification", () => {
  const other = generateKeyPairSync("ed25519");
  const result = verifyAgaveReplayAttestation({
    payload,
    attestation: makeAttestation(payload, other.privateKey),
    trustedKeys: { "offline-fixture-v1": publicPem }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /signature verification failed/);
});

test("unsupported envelope fields are rejected", () => {
  const attestation = { ...makeAttestation(), replayVerified: true };
  const result = verifyAgaveReplayAttestation({
    payload, attestation, trustedKeys: { "offline-fixture-v1": publicPem }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /unsupported fields/);
});

test("non-JSON values and oversized payloads fail closed", () => {
  assert.throws(() => canonicalizeAgaveReplayPayload({ amount: 1n }));
  const result = verifyAgaveReplayAttestation({
    payload: { data: "x".repeat(128) },
    attestation: makeAttestation({ data: "x".repeat(128) }),
    trustedKeys: { "offline-fixture-v1": publicPem },
    maxPayloadBytes: 64
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /byte limit/);
});


test("canonicalization rejects accessors, symbol keys, and hidden properties", () => {
  let getterCalled = false;
  const accessorPayload = {};
  Object.defineProperty(accessorPayload, "value", {
    enumerable: true,
    get() {
      getterCalled = true;
      return "must-not-run";
    }
  });
  assert.throws(() => canonicalizeAgaveReplayPayload(accessorPayload), /accessors/);
  assert.equal(getterCalled, false);

  assert.throws(
    () => canonicalizeAgaveReplayPayload({ value: 1, [Symbol("hidden")]: 2 }),
    /symbol keys/
  );
  const hidden = { visible: 1 };
  Object.defineProperty(hidden, "secret", { value: 2, enumerable: false });
  assert.throws(() => canonicalizeAgaveReplayPayload(hidden), /hidden properties/);
});

test("oversized detached signature strings are rejected before base64 decoding", () => {
  const attestation = { ...makeAttestation(), signatureBase64: "A".repeat(1_000_000) };
  const result = verifyAgaveReplayAttestation({
    payload,
    attestation,
    trustedKeys: { "offline-fixture-v1": publicPem }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /envelope fields are invalid/);
});

test("trust registry rejects a private Ed25519 key", () => {
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" });
  const result = verifyAgaveReplayAttestation({
    payload,
    attestation: makeAttestation(),
    trustedKeys: { "offline-fixture-v1": privatePem }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /public keys only/);
});

test("self-asserted producer and replay claims remain untrusted even with a valid caller-supplied key", () => {
  const attacker = generateKeyPairSync("ed25519");
  const attackerPublicPem = attacker.publicKey.export({ type: "spki", format: "pem" });
  const forgedClaims = {
    ...payload,
    producerAuthenticityVerified: true,
    historicalReplayVerified: true,
    signerPrivilegesVerified: true,
    writablePrivilegesVerified: true,
    routeCpiVerified: true,
    execution: "authorized"
  };
  const result = verifyAgaveReplayAttestation({
    payload: forgedClaims,
    attestation: makeAttestation(forgedClaims, attacker.privateKey, "caller-selected-key"),
    trustedKeys: { "caller-selected-key": attackerPublicPem }
  });

  // This only proves that the supplied key matches the supplied signature.
  // The caller-controlled key and payload cannot promote any trust or execution claim.
  assert.equal(result.ok, true);
  assert.equal(result.signatureVerified, true);
  assert.equal(result.status, "producer-signature-valid-untrusted");
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.execution, "not-authorized");
});


test("hostile Proxy reflection traps fail closed without escaping replay attestation verification", () => {
  const hostile = new Proxy({}, {
    ownKeys() {
      throw new Error("ownKeys trap");
    },
    getPrototypeOf() {
      throw new Error("prototype trap");
    }
  });
  const result = verifyAgaveReplayAttestation({
    payload,
    attestation: hostile,
    trustedKeys: { "offline-fixture-v1": publicPem }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /inspection failed/i);
  assert.equal(result.signatureVerified, false);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("accessor-backed attestation envelope is rejected without invoking getters", () => {
  let getterCalled = false;
  const attestation = { ...makeAttestation() };
  const keyId = attestation.keyId;
  Object.defineProperty(attestation, "keyId", {
    enumerable: true,
    configurable: true,
    get() {
      getterCalled = true;
      return keyId;
    }
  });
  const result = verifyAgaveReplayAttestation({
    payload,
    attestation,
    trustedKeys: { "offline-fixture-v1": publicPem }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /accessor-backed/i);
  assert.equal(getterCalled, false);
  assert.equal(result.signatureVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("accessor-backed trusted-key lookup is rejected without invoking getters", () => {
  let getterCalled = false;
  const trustedKeys = {};
  Object.defineProperty(trustedKeys, "offline-fixture-v1", {
    enumerable: true,
    get() {
      getterCalled = true;
      return publicPem;
    }
  });
  const result = verifyAgaveReplayAttestation({
    payload,
    attestation: makeAttestation(),
    trustedKeys
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /not in the supplied trust registry/);
  assert.equal(getterCalled, false);
  assert.equal(result.signatureVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("Map trusted-key lookup ignores a caller-overridden get method", () => {
  let overriddenGetCalled = false;
  const trustedKeys = new Map([["offline-fixture-v1", publicPem]]);
  trustedKeys.get = () => {
    overriddenGetCalled = true;
    throw new Error("caller-overridden Map#get");
  };
  const result = verifyAgaveReplayAttestation({
    payload,
    attestation: makeAttestation(),
    trustedKeys
  });
  assert.equal(result.ok, true);
  assert.equal(result.signatureVerified, true);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.execution, "not-authorized");
  assert.equal(overriddenGetCalled, false);
});
