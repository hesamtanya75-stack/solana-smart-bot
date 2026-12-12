import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { verifyAgaveProducerRegistry } from "../solana-agave-trust-registry.js";
import { canonicalizeAgaveReplayPayload } from "../solana-agave-replay-attestation.js";

const root = generateKeyPairSync("ed25519");
const producer = generateKeyPairSync("ed25519");
const rootPublicPem = root.publicKey.export({ type: "spki", format: "pem" });
const producerPublicPem = producer.publicKey.export({ type: "spki", format: "pem" });
const now = 1_800_000_000;
const genesis = "11111111111111111111111111111111";
const commit = "1e809a7adad6b413f70c3e2171ab7a89b4fa9e87";
const binarySha256 = "a".repeat(64);

function makeManifest(overrides = {}) {
  return {
    schemaVersion: 1,
    registryVersion: 7,
    issuedAt: now - 100,
    expiresAt: now + 100,
    entries: [{
      keyId: "replay-prod-01",
      publicKeyPem: producerPublicPem,
      role: "historical-replay-producer",
      clusterGenesisHash: genesis,
      artifactSchemaVersion: 2,
      agaveCommit: commit,
      binarySha256,
      notBefore: now - 50,
      notAfter: now + 50,
      revoked: false
    }],
    ...overrides
  };
}

function attest(manifest, privateKey = root.privateKey) {
  const bytes = Buffer.from(canonicalizeAgaveReplayPayload(manifest));
  return {
    schemaVersion: 1,
    algorithm: "Ed25519",
    payloadSha256: createHash("sha256").update(bytes).digest("hex"),
    signatureBase64: sign(null, bytes, privateKey).toString("base64")
  };
}

const expected = {
  minimumRegistryVersion: 7,
  nowUnixSeconds: now,
  keyId: "replay-prod-01",
  role: "historical-replay-producer",
  clusterGenesisHash: genesis,
  artifactSchemaVersion: 2,
  agaveCommit: commit,
  binarySha256
};

function verify(manifest = makeManifest(), options = {}) {
  return verifyAgaveProducerRegistry({
    manifest,
    attestation: options.attestation || attest(manifest),
    rootPublicKey: options.rootPublicKey || rootPublicPem,
    expected: options.expected || expected
  });
}

test("root-signed registry policy match remains untrusted and non-authorizing", () => {
  const result = verify();
  assert.equal(result.ok, true);
  assert.equal(result.registrySignatureVerified, true);
  assert.equal(result.producerKeyPolicyMatched, true);
  assert.equal(result.trustedTimeVerified, false);
  assert.equal(result.antiRollbackStateVerified, false);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("manifest tampering fails digest verification", () => {
  const manifest = makeManifest();
  const tampered = { ...manifest, registryVersion: 8 };
  const result = verify(tampered, { attestation: attest(manifest) });
  assert.equal(result.ok, false);
  assert.match(result.reason, /digest mismatch/);
});

test("a caller-selected root key cannot be promoted to a governed trust root", () => {
  const attacker = generateKeyPairSync("ed25519");
  const attackerPublicPem = attacker.publicKey.export({ type: "spki", format: "pem" });
  const manifest = makeManifest();
  const result = verify(manifest, {
    rootPublicKey: attackerPublicPem,
    attestation: attest(manifest, attacker.privateKey)
  });
  assert.equal(result.ok, true);
  assert.equal(result.registrySignatureVerified, true);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("registry rollback below the minimum version fails closed", () => {
  const manifest = makeManifest({ registryVersion: 6 });
  const result = verify(manifest, { expected: { ...expected, minimumRegistryVersion: 7 } });
  assert.equal(result.ok, false);
  assert.match(result.reason, /anti-rollback floor/);
});

test("expired registry and producer keys fail closed", () => {
  const expiredManifest = makeManifest({ expiresAt: now });
  assert.match(verify(expiredManifest).reason, /not currently valid/);
  const manifest = makeManifest({
    entries: [{ ...makeManifest().entries[0], notAfter: now }]
  });
  assert.match(verify(manifest).reason, /validity interval/);
});

test("revoked keys fail closed", () => {
  const manifest = makeManifest({
    entries: [{ ...makeManifest().entries[0], revoked: true }]
  });
  assert.match(verify(manifest).reason, /revoked/);
});

test("wrong role, cluster, schema, or build binding fails closed", () => {
  for (const patch of [
    { role: "dashboard-client" },
    { clusterGenesisHash: "SysvarRent111111111111111111111111111111111" },
    { artifactSchemaVersion: 3 },
    { binarySha256: "b".repeat(64) }
  ]) {
    const manifest = makeManifest({
      entries: [{ ...makeManifest().entries[0], ...patch }]
    });
    assert.equal(verify(manifest).ok, false);
  }
});

test("unknown and duplicate key IDs fail closed", () => {
  assert.match(verify(makeManifest(), {
    expected: { ...expected, keyId: "missing-key" }
  }).reason, /absent/);
  const first = makeManifest().entries[0];
  const manifest = makeManifest({ entries: [first, { ...first }] });
  assert.match(verify(manifest).reason, /duplicate/);
});

test("private keys and malformed envelope fields are rejected", () => {
  const manifest = makeManifest({
    entries: [{ ...makeManifest().entries[0],
      publicKeyPem: root.privateKey.export({ type: "pkcs8", format: "pem" }) }]
  });
  assert.match(verify(manifest).reason, /malformed/);
  const good = makeManifest();
  const result = verify(good, { attestation: { ...attest(good), trusted: true } });
  assert.equal(result.ok, false);
});

test("oversized root signature strings are rejected before base64 decoding", () => {
  const manifest = makeManifest();
  const attestation = { ...attest(manifest), signatureBase64: "A".repeat(1_000_000) };
  const result = verify(manifest, { attestation });
  assert.equal(result.ok, false);
  assert.match(result.reason, /attestation envelope is malformed/i);
});

test("malformed expected bindings fail closed", () => {
  const result = verify(makeManifest(), {
    expected: { ...expected, minimumRegistryVersion: 0 }
  });
  assert.equal(result.ok, false);
});

test("attestation accessors and non-plain objects are rejected without invoking getters", () => {
  let invoked = false;
  const attestation = {};
  for (const [key, value] of Object.entries(attest(makeManifest()))) {
    Object.defineProperty(attestation, key, {
      enumerable: true,
      get() {
        invoked = true;
        return value;
      }
    });
  }
  const result = verify(makeManifest(), { attestation });
  assert.equal(result.ok, false);
  assert.equal(invoked, false);
});

test("expected policy bindings reject accessor properties", () => {
  let invoked = false;
  const supplied = { ...expected };
  Object.defineProperty(supplied, "keyId", {
    enumerable: true,
    configurable: true,
    get() {
      invoked = true;
      return expected.keyId;
    }
  });
  const result = verify(makeManifest(), { expected: supplied });
  assert.equal(result.ok, false);
  assert.equal(invoked, false);
});


test("hostile Proxy reflection traps fail closed without escaping the trust registry verifier", () => {
  const hostile = new Proxy({}, {
    getPrototypeOf() {
      throw new Error("prototype trap");
    },
    ownKeys() {
      throw new Error("ownKeys trap");
    }
  });
  const result = verifyAgaveProducerRegistry({
    manifest: hostile,
    attestation: attest(makeManifest()),
    rootPublicKey: rootPublicPem,
    expected
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /inspection failed/i);
  assert.equal(result.registrySignatureVerified, false);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.execution, "not-authorized");
});


test("all rejected registry inputs keep time, anti-rollback, authenticity, and execution untrusted", () => {
  const tamperedManifest = { ...makeManifest(), registryVersion: 8 };
  const malformedExpected = { ...expected, minimumRegistryVersion: 0 };
  const results = [
    verify(tamperedManifest, { attestation: attest(makeManifest()) }),
    verify(makeManifest(), { expected: malformedExpected }),
    verify(makeManifest(), {
      attestation: { ...attest(makeManifest()), signatureBase64: "A".repeat(88) }
    })
  ];

  for (const result of results) {
    assert.equal(result.ok, false);
    assert.equal(result.trustedTimeVerified, false);
    assert.equal(result.antiRollbackStateVerified, false);
    assert.equal(result.producerAuthenticityVerified, false);
    assert.equal(result.historicalReplayVerified, false);
    assert.equal(result.execution, "not-authorized");
  }
});

test("caller-controlled clock and rollback floor can validate stale registry data only as untrusted evidence", () => {
  const staleNow = now - 75;
  const manifest = makeManifest({
    registryVersion: 1,
    issuedAt: now - 200,
    expiresAt: now - 50,
    entries: [{
      ...makeManifest().entries[0],
      notBefore: now - 150,
      notAfter: now - 40
    }]
  });

  const result = verify(manifest, {
    expected: {
      ...expected,
      minimumRegistryVersion: 1,
      nowUnixSeconds: staleNow
    }
  });

  assert.equal(result.ok, true);
  assert.equal(result.registrySignatureVerified, true);
  assert.equal(result.producerKeyPolicyMatched, true);
  assert.equal(result.registryVersion, 1);
  assert.equal(result.trustedTimeVerified, false);
  assert.equal(result.antiRollbackStateVerified, false);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.execution, "not-authorized");
});
