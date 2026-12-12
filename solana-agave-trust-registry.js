import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import { canonicalizeAgaveReplayPayload } from "./solana-agave-replay-attestation.js";
import { isValidSolanaPublicKey } from "./solana-wallet-reconciliation.js";
import { verifyRfc3161TimestampToken } from "./solana-rfc3161-tsa-verifier.js";

const SHA256 = /^[a-f0-9]{64}$/;
const KEY_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const GENESIS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const AGAVE_COMMIT = /^[a-f0-9]{40}$/;
const MAX_REGISTRY_BYTES = 1024 * 1024;
const MAX_PUBLIC_KEY_PEM_BYTES = 1024;

function fail(reason) {
  return Object.freeze({
    ok: false,
    status: "trust-registry-unverified",
    reason,
    registrySignatureVerified: false,
    producerKeyPolicyMatched: false,
    trustedTimeVerified: false,
    antiRollbackStateVerified: false,
    producerAuthenticityVerified: false,
    historicalReplayVerified: false,
    execution: "not-authorized"
  });
}

function exactKeys(value, expected) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const keys = Reflect.ownKeys(value);
  return keys.length === expected.length &&
    keys.every(key => {
      if (typeof key !== "string" || !expected.includes(key)) return false;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return Boolean(descriptor && descriptor.enumerable &&
        Object.prototype.hasOwnProperty.call(descriptor, "value"));
    }) &&
    expected.every(key => Object.prototype.hasOwnProperty.call(value, key));
}

function validEd25519PublicKey(value) {
  try {
    if (typeof value === "string" && (value.length > MAX_PUBLIC_KEY_PEM_BYTES ||
        /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(value))) return false;
    if (value && typeof value === "object" &&
        (value.type === "private" || value.d !== undefined)) return false;
    const key = createPublicKey(value);
    return key.type === "public" && key.asymmetricKeyType === "ed25519";
  } catch {
    return false;
  }
}

/**
 * Verify a root-signed producer registry and evaluate one producer entry.
 *
 * This deliberately returns an UNTRUSTED policy match. The root public key is
 * injected by the caller and this module cannot prove its out-of-band custody,
 * pinning, or governance. Never promote this result to producer authenticity.
 */
function verifyAgaveProducerRegistryInternal({
  manifest,
  attestation,
  rootPublicKey,
  expected
} = {}) {
  if (!exactKeys(attestation, [
    "schemaVersion", "algorithm", "payloadSha256", "signatureBase64"
  ]) || attestation.schemaVersion !== 1 || attestation.algorithm !== "Ed25519" ||
      !SHA256.test(attestation.payloadSha256 || "") ||
      typeof attestation.signatureBase64 !== "string" ||
      attestation.signatureBase64.length !== 88 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(attestation.signatureBase64)) {
    return fail("Root registry attestation envelope is malformed");
  }

  if (!validEd25519PublicKey(rootPublicKey)) {
    return fail("An Ed25519 public root key is required; private keys are forbidden");
  }

  const manifestKeys = [
    "schemaVersion", "registryVersion", "issuedAt", "expiresAt", "entries"
  ];
  if (!exactKeys(manifest, manifestKeys) || manifest.schemaVersion !== 1 ||
      !Number.isSafeInteger(manifest.registryVersion) || manifest.registryVersion < 1 ||
      !Number.isSafeInteger(manifest.issuedAt) || manifest.issuedAt < 0 ||
      !Number.isSafeInteger(manifest.expiresAt) || manifest.expiresAt <= manifest.issuedAt ||
      !Array.isArray(manifest.entries) || manifest.entries.length < 1 ||
      manifest.entries.length > 256) {
    return fail("Registry manifest schema or bounds are invalid");
  }

  let bytes;
  try {
    bytes = Buffer.from(canonicalizeAgaveReplayPayload(manifest), "utf8");
  } catch {
    return fail("Registry manifest is not canonical JSON");
  }
  if (bytes.byteLength > MAX_REGISTRY_BYTES) {
    return fail("Registry manifest exceeds the canonical byte limit");
  }
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== attestation.payloadSha256) {
    return fail("Registry manifest digest mismatch");
  }

  const signature = Buffer.from(attestation.signatureBase64, "base64");
  if (signature.toString("base64") !== attestation.signatureBase64 || signature.length !== 64) {
    return fail("Registry root signature encoding is invalid");
  }
  try {
    const root = createPublicKey(rootPublicKey);
    if (!verifySignature(null, bytes, root, signature)) {
      return fail("Registry root signature verification failed");
    }
  } catch {
    return fail("Registry root public key could not verify the manifest");
  }

  if (!exactKeys(expected, [
        "minimumRegistryVersion", "nowUnixSeconds", "keyId", "role",
        "clusterGenesisHash", "artifactSchemaVersion", "agaveCommit", "binarySha256"
      ]) ||
      !Number.isSafeInteger(expected.minimumRegistryVersion) ||
      expected.minimumRegistryVersion < 1 ||
      !Number.isSafeInteger(expected.nowUnixSeconds) || expected.nowUnixSeconds < 0 ||
      typeof expected.keyId !== "string" || !KEY_ID.test(expected.keyId) ||
      expected.role !== "historical-replay-producer" ||
      typeof expected.clusterGenesisHash !== "string" || !GENESIS.test(expected.clusterGenesisHash) ||
      !isValidSolanaPublicKey(expected.clusterGenesisHash) ||
      expected.artifactSchemaVersion !== 2 ||
      typeof expected.agaveCommit !== "string" || !AGAVE_COMMIT.test(expected.agaveCommit) ||
      typeof expected.binarySha256 !== "string" || !SHA256.test(expected.binarySha256)) {
    return fail("Expected producer policy binding is malformed");
  }

  if (manifest.registryVersion < expected.minimumRegistryVersion) {
    return fail("Registry version is below the caller's minimum anti-rollback floor");
  }
  if (expected.nowUnixSeconds < manifest.issuedAt ||
      expected.nowUnixSeconds >= manifest.expiresAt) {
    return fail("Registry manifest is not currently valid");
  }

  const seen = new Set();
  for (const entry of manifest.entries) {
    if (!exactKeys(entry, [
      "keyId", "publicKeyPem", "role", "clusterGenesisHash",
      "artifactSchemaVersion", "agaveCommit", "binarySha256",
      "notBefore", "notAfter", "revoked"
    ]) || typeof entry.keyId !== "string" || !KEY_ID.test(entry.keyId) ||
        typeof entry.publicKeyPem !== "string" || entry.publicKeyPem.length > MAX_PUBLIC_KEY_PEM_BYTES ||
        entry.role !== "historical-replay-producer" ||
        typeof entry.clusterGenesisHash !== "string" || !GENESIS.test(entry.clusterGenesisHash) ||
        !isValidSolanaPublicKey(entry.clusterGenesisHash) ||
        entry.artifactSchemaVersion !== 2 ||
        typeof entry.agaveCommit !== "string" || !AGAVE_COMMIT.test(entry.agaveCommit) ||
        typeof entry.binarySha256 !== "string" || !SHA256.test(entry.binarySha256) ||
        !Number.isSafeInteger(entry.notBefore) || entry.notBefore < 0 ||
        !Number.isSafeInteger(entry.notAfter) || entry.notAfter <= entry.notBefore ||
        typeof entry.revoked !== "boolean" ||
        !validEd25519PublicKey(entry.publicKeyPem) || seen.has(entry.keyId)) {
      return fail("Registry contains a malformed, duplicate, or non-public producer entry");
    }
    seen.add(entry.keyId);
  }

  const selected = manifest.entries.find(entry => entry.keyId === expected.keyId);
  if (!selected) return fail("Producer key ID is absent from the signed registry");
  if (selected.revoked) return fail("Producer key is revoked");
  if (expected.nowUnixSeconds < selected.notBefore ||
      expected.nowUnixSeconds >= selected.notAfter) {
    return fail("Producer key is outside its validity interval");
  }
  if (selected.role !== expected.role ||
      selected.clusterGenesisHash !== expected.clusterGenesisHash ||
      selected.artifactSchemaVersion !== expected.artifactSchemaVersion ||
      selected.agaveCommit !== expected.agaveCommit ||
      selected.binarySha256 !== expected.binarySha256) {
    return fail("Producer key policy does not match the expected role, cluster, schema, or build");
  }

  return Object.freeze({
    ok: true,
    status: "registry-signature-valid-policy-match-untrusted",
    registryVersion: manifest.registryVersion,
    registryDigest: digest,
    keyId: selected.keyId,
    registrySignatureVerified: true,
    producerKeyPolicyMatched: true,
    // Caller-supplied time and minimum version do not establish trusted time or durable anti-rollback.
    trustedTimeVerified: false,
    antiRollbackStateVerified: false,
    // The injected root key and minimum version are caller inputs, not a governed trust anchor.
    producerAuthenticityVerified: false,
    historicalReplayVerified: false,
    execution: "not-authorized"
  });
}


/**
 * Treat hostile Proxy reflection traps and inspection failures as invalid registry input.
 * The verifier must fail closed instead of allowing untrusted object traps to escape.
 */
export function verifyAgaveProducerRegistry(input = {}) {
  try {
    return verifyAgaveProducerRegistryInternal(input);
  } catch {
    return fail("Trust registry inspection failed on an unsupported or hostile object");
  }
}


/**
 * Verify a producer registry using a nonce-bound RFC 3161 timestamp over the
 * exact canonical manifest bytes. This removes caller-selected wall-clock input
 * from this verification path. The TSA trust anchors are configuration inputs;
 * without independent bootstrap/governance evidence this remains untrusted and
 * can never authorize execution.
 */
export function verifyAgaveProducerRegistryWithRfc3161({
  manifest,
  attestation,
  rootPublicKey,
  expected,
  timestampToken,
  timestampNonce,
  tsaTrustAnchors
} = {}) {
  try {
    if (!exactKeys(expected, [
      "minimumRegistryVersion", "keyId", "role", "clusterGenesisHash",
      "artifactSchemaVersion", "agaveCommit", "binarySha256"
    ])) {
      return fail("Expected registry policy must not contain caller-supplied time");
    }
    const manifestBytes = Buffer.from(canonicalizeAgaveReplayPayload(manifest), "utf8");
    const timestamp = verifyRfc3161TimestampToken({
      token: timestampToken,
      expectedMessage: manifestBytes,
      expectedNonce: timestampNonce,
      trustAnchors: tsaTrustAnchors
    });
    if (!timestamp.ok) {
      return fail("RFC 3161 timestamp evidence failed: " + timestamp.reason);
    }
    const result = verifyAgaveProducerRegistry({
      manifest,
      attestation,
      rootPublicKey,
      expected: { ...expected, nowUnixSeconds: timestamp.genTimeUnixSeconds }
    });
    return Object.freeze({
      ...result,
      timestampTokenCryptographicallyVerified: true,
      timestampGenTimeUnixSeconds: timestamp.genTimeUnixSeconds,
      timestampNonceVerified: true,
      timestampManifestImprintVerified: true,
      trustedTimeVerified: false,
      tsaTrustAnchorGovernanceVerified: false,
      antiRollbackStateVerified: false,
      producerAuthenticityVerified: false,
      historicalReplayVerified: false,
      execution: "not-authorized"
    });
  } catch {
    return fail("RFC 3161 registry verification failed on malformed or hostile input");
  }
}
