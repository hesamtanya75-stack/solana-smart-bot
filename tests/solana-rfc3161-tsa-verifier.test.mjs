import test from "node:test";
import assert from "node:assert/strict";
import { createRfc3161Nonce, verifyRfc3161TimestampToken } from "../solana-rfc3161-tsa-verifier.js";
import { verifyAgaveProducerRegistryWithRfc3161 } from "../solana-agave-trust-registry.js";
import { canonicalizeAgaveReplayPayload } from "../solana-agave-replay-attestation.js";
import { createHash, generateKeyPairSync, sign } from "node:crypto";

// OpenSSL-generated development fixture: a real CMS SignedData/TSTInfo token
// signed by a short-lived test TSA certificate chained to this test-only root.
// It validates parser and crypto behavior only; it is not a production trust root.
const rootPem = Buffer.from("LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSUJsVENDQVR1Z0F3SUJBZ0lVUXY4c3J6QkJHZEhzNUd6d1F6N29xMkFPSW9jd0NnWUlLb1pJemowRUF3SXcKR0RFV01CUUdBMVVFQXd3TlJtbDRkSFZ5WlZKdmIzUkZRekFlRncweU5qRXlNRGd5TWpBeE5UTmFGdzB6TmpFeQpNRFV5TWpBeE5UTmFNQmd4RmpBVUJnTlZCQU1NRFVacGVIUjFjbVZTYjI5MFJVTXdXVEFUQmdjcWhrak9QUUlCCkJnZ3Foa2pPUFFNQkJ3TkNBQVNGNHpPWkdNQ2p4UzNEVFFJQk91QUh0U0UvZkUxSXVaTlQ1TUxzSU80YjMrdTcKRGs1clNWM2NMUFF2dklmOU1NVys1ZHhaWjQ4cnF5a2NYY3o4WFMyZG8yTXdZVEFkQmdOVkhRNEVGZ1FVQmJlMwo5MWR6SWJwTkI3amtTMitYdzBLQUp4WXdId1lEVlIwakJCZ3dGb0FVQmJlMzkxZHpJYnBOQjdqa1MyK1h3MEtBCkp4WXdEd1lEVlIwVEFRSC9CQVV3QXdFQi96QU9CZ05WSFE4QkFmOEVCQU1DQVFZd0NnWUlLb1pJemowRUF3SUQKU0FBd1JRSWhBT0hxVlRFYmlLVkNYZ2hCYjdjOXhYMzF3R3RtVGQvbm9NT2hzbFdSaDZZSEFpQm5ZZVVNT1ZtVAo4c3NLOVlPU0RDMnZwclo3dEtxaUdiQ08ySW1PTnhIODRBPT0KLS0tLS1FTkQgQ0VSVElGSUNBVEUtLS0tLQo=", "base64");
const token = Buffer.from("MIIFKwYJKoZIhvcNAQcCoIIFHDCCBRgCAQMxDzANBglghkgBZQMEAgEFADBuBgsqhkiG9w0BCRABBKBfBF0wWwIBAQYEKgMEATAxMA0GCWCGSAFlAwQCAQUABCA8pXYR2yWbU1Cb/MZixxdOMmnrjes/cPD767MGHyaADwICEAEYDzIwMjYxMjA4MjIwMTUzWgIIDIXw/CclsCugggNHMIIBqjCCAU+gAwIBAgIURzWyyL8h7rO69RyEXTzwfBdeHMMwCgYIKoZIzj0EAwIwGDEWMBQGA1UEAwwNRml4dHVyZVJvb3RFQzAeFw0yNjEyMDgyMjAxNTNaFw0yNzEyMDgyMjAxNTNaMBcxFTATBgNVBAMMDEZpeHR1cmVUU0FFQzBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABEmDJN4TDfqRzHVO+3/RtH1wkGDjhTg/vM0cixKVrK7lKySnf4yyExIW5fiVaVLk1nBbrJekq6XIUsAL/tz1utSjeDB2MAwGA1UdEwEB/wQCMAAwDgYDVR0PAQH/BAQDAgeAMBYGA1UdJQEB/wQMMAoGCCsGAQUFBwMIMB0GA1UdDgQWBBSu0UUCSIsha1WNBHLbxE+jiF/f8jAfBgNVHSMEGDAWgBQFt7f3V3Mhuk0HuORLb5fDQoAnFjAKBggqhkjOPQQDAgNJADBGAiEA6xDeO2aAXaZrMuT8SW7L4upB9nQUNoeGWyohwyTDF/ECIQC1nsP81BI4u5IH20O7NcyRIn24boxglBbPoZR2OdIghTCCAZUwggE7oAMCAQICFEL/LK8wQRnR7ORs8EM+6KtgDiKHMAoGCCqGSM49BAMCMBgxFjAUBgNVBAMMDUZpeHR1cmVSb290RUMwHhcNMjYxMjA4MjIwMTUzWhcNMzYxMjA1MjIwMTUzWjAYMRYwFAYDVQQDDA1GaXh0dXJlUm9vdEVDMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEheMzmRjAo8Utw00CATrgB7UhP3xNSLmTU+TC7CDuG9/ruw5Oa0ld3Cz0L7yH/TDFvuXcWWePK6spHF3M/F0tnaNjMGEwHQYDVR0OBBYEFAW3t/dXcyG6TQe45Etvl8NCgCcWMB8GA1UdIwQYMBaAFAW3t/dXcyG6TQe45Etvl8NCgCcWMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMCA0gAMEUCIQDh6lUxG4ilQl4IQW+3PcV99cBrZk3f56DDobJVkYemBwIgZ2HlDDlZk/LLCvWDkgwtr6a2e7SqohmwjtiJjjcR/OAxggFFMIIBQQIBATAwMBgxFjAUBgNVBAMMDUZpeHR1cmVSb290RUMCFEc1ssi/Ie6zuvUchF088HwXXhzDMA0GCWCGSAFlAwQCAQUAoIGkMBoGCSqGSIb3DQEJAzENBgsqhkiG9w0BCRABBDAcBgkqhkiG9w0BCQUxDxcNMjYxMjA4MjIwMTUzWjAvBgkqhkiG9w0BCQQxIgQgZfULg6EFXAMltjC06aPNuxPecknsN8D+kEYKSLZrrzUwNwYLKoZIhvcNAQkQAi8xKDAmMCQwIgQgX4DhR+8+jkYnwIrnl4+M0p7MzVcJZtwgCj5bSrCRhqEwCgYIKoZIzj0EAwIESDBGAiEAzVm97DLxX5IvM+pjRWFVKpmPM/Nmitt4Dhl1qm/8x7QCIQDhOsD9UDBE60dhm8iDh3O6pBA4uIMR/YpnoElXZxBCwA==", "base64");
const payload = Buffer.from("timestamp fixture payload");
const nonce = "902392266136858667";

test("verifies RFC 3161 CMS signature, TSA chain/EKU, nonce, imprint, and genTime", () => {
  const result = verifyRfc3161TimestampToken({
    token,
    expectedMessage: payload,
    expectedNonce: nonce,
    trustAnchors: [rootPem]
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.cmsSignatureVerified, true);
  assert.equal(result.tsaCertificateChainVerified, true);
  assert.equal(result.tsaEkuVerified, true);
  assert.equal(result.nonceVerified, true);
  assert.equal(result.messageImprintVerified, true);
  assert.equal(result.trustedTimeVerified, false);
  assert.equal(result.freshnessVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("rejects altered message imprint and nonce", () => {
  const wrongMessage = verifyRfc3161TimestampToken({
    token, expectedMessage: Buffer.from("different payload"),
    expectedNonce: nonce, trustAnchors: [rootPem]
  });
  assert.equal(wrongMessage.ok, false);
  assert.match(wrongMessage.reason, /imprint/i);

  const wrongNonce = verifyRfc3161TimestampToken({
    token, expectedMessage: payload,
    expectedNonce: "902392266136858668", trustAnchors: [rootPem]
  });
  assert.equal(wrongNonce.ok, false);
  assert.match(wrongNonce.reason, /nonce/i);
});

test("rejects unpinned TSA chain and malformed DER", () => {
  const noAnchor = verifyRfc3161TimestampToken({
    token, expectedMessage: payload, expectedNonce: nonce, trustAnchors: []
  });
  assert.equal(noAnchor.ok, false);

  const malformed = verifyRfc3161TimestampToken({
    token: Buffer.from([48, 0]), expectedMessage: payload,
    expectedNonce: nonce, trustAnchors: [rootPem]
  });
  assert.equal(malformed.ok, false);
  assert.equal(malformed.execution, "not-authorized");
});

test("generates unpredictable canonical decimal nonces for timestamp requests", () => {
  const first = createRfc3161Nonce();
  const second = createRfc3161Nonce();
  assert.match(first, /^[1-9][0-9]{1,38}$/);
  assert.match(second, /^[1-9][0-9]{1,38}$/);
  assert.notEqual(first, second);
});

test("producer registry path derives its validity instant from nonce-bound RFC3161 evidence, not caller now", () => {
  const root = generateKeyPairSync("ed25519");
  const rootPublicKey = root.publicKey.export({ type: "spki", format: "pem" });
  const expected = {
    minimumRegistryVersion: 1,
    keyId: "tsa-bound-producer",
    role: "historical-replay-producer",
    clusterGenesisHash: "11111111111111111111111111111111",
    artifactSchemaVersion: 2,
    agaveCommit: "a".repeat(40),
    binarySha256: "b".repeat(64)
  };
  const manifest = {
    schemaVersion: 1,
    registryVersion: 1,
    issuedAt: 1796767000,
    expiresAt: 1796768000,
    entries: [{
      keyId: expected.keyId,
      publicKeyPem: rootPublicKey,
      role: expected.role,
      clusterGenesisHash: expected.clusterGenesisHash,
      artifactSchemaVersion: expected.artifactSchemaVersion,
      agaveCommit: expected.agaveCommit,
      binarySha256: expected.binarySha256,
      notBefore: 1796767000,
      notAfter: 1796768000,
      revoked: false
    }]
  };
  const manifestBytes = Buffer.from(canonicalizeAgaveReplayPayload(manifest), "utf8");
  const signature = sign(null, manifestBytes, root.privateKey);
  const attestation = {
    schemaVersion: 1,
    algorithm: "Ed25519",
    payloadSha256: createHash("sha256").update(manifestBytes).digest("hex"),
    signatureBase64: signature.toString("base64")
  };
  const result = verifyAgaveProducerRegistryWithRfc3161({
    manifest,
    attestation,
    rootPublicKey,
    expected,
    timestampToken: token,
    timestampNonce: nonce,
    tsaTrustAnchors: [rootPem]
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.timestampTokenCryptographicallyVerified, true);
  assert.equal(result.timestampNonceVerified, true);
  assert.equal(result.timestampManifestImprintVerified, true);
  assert.equal(result.trustedTimeVerified, false);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.execution, "not-authorized");

  const callerClock = verifyAgaveProducerRegistryWithRfc3161({
    manifest,
    attestation,
    rootPublicKey,
    expected: { ...expected, nowUnixSeconds: 1796767313 },
    timestampToken: token,
    timestampNonce: nonce,
    tsaTrustAnchors: [rootPem]
  });
  assert.equal(callerClock.ok, false);
  assert.match(callerClock.reason, /caller-supplied time/i);
});
