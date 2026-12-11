import test from "node:test";
import assert from "node:assert/strict";
import { createRfc3161Nonce, verifyRfc3161TimestampToken } from "../solana-rfc3161-tsa-verifier.js";
import { verifyAgaveProducerRegistryWithRfc3161 } from "../solana-agave-trust-registry.js";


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
  const manifest = JSON.parse(Buffer.from(
    "eyJlbnRyaWVzIjpbeyJhZ2F2ZUNvbW1pdCI6ImFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWEiLCJhcnRpZmFjdFNjaGVtYVZlcnNpb24iOjIsImJpbmFyeVNoYTI1NiI6ImJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmIiLCJjbHVzdGVyR2VuZXNpc0hhc2giOiIxMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMSIsImtleUlkIjoidHNhLWJvdW5kLXByb2R1Y2VyIiwibm90QWZ0ZXIiOjE3OTY3NjgwMDAsIm5vdEJlZm9yZSI6MTc5Njc2NzAwMCwicHVibGljS2V5UGVtIjoiLS0tLS1CRUdJTiBQVUJMSUMgS0VZLS0tLS1cbk1Db3dCUVlESzJWd0F5RUFlM0hEazl3SldxSGc4RFNzcnQxTkhSa2xtWldjemNOMjNUaTFOb29KaXdjPVxuLS0tLS1FTkQgUFVCTElDIEtFWS0tLS0tXG4iLCJyZXZva2VkIjpmYWxzZSwicm9sZSI6Imhpc3RvcmljYWwtcmVwbGF5LXByb2R1Y2VyIn1dLCJleHBpcmVzQXQiOjE3OTY3NjgwMDAsImlzc3VlZEF0IjoxNzk2NzY3MDAwLCJyZWdpc3RyeVZlcnNpb24iOjEsInNjaGVtYVZlcnNpb24iOjF9",
    "base64"
  ).toString("utf8"));
  const rootPublicKey = Buffer.from(
    "LS0tLS1CRUdJTiBQVUJMSUMgS0VZLS0tLS0KTUNvd0JRWURLMlZ3QXlFQWUzSERrOXdKV3FIZzhEU3NydDFOSFJrbG1aV2N6Y04yM1RpMU5vb0ppd2M9Ci0tLS0tRU5EIFBVQkxJQyBLRVktLS0tLQo=",
    "base64"
  ).toString("utf8");
  const attestation = JSON.parse(Buffer.from(
    "eyJzY2hlbWFWZXJzaW9uIjoxLCJhbGdvcml0aG0iOiJFZDI1NTE5IiwicGF5bG9hZFNoYTI1NiI6IjA0NDQ5NWM4YTcxY2NlNGEyMWJjMzJjYWQ0NGRmNmRhNjhiN2M2NDE0OWFhMTFjMWYyMDU3NTEzYWMzODA1ZDkiLCJzaWduYXR1cmVCYXNlNjQiOiJYNzByZlpxRjVrcVhrSEt6QUtHcHV3cnZ6S1hhMXRzNmR0U3ZRcnpYUXFvSWkxeENCTVZmWUNXTzcwV1NobWNpR2luUjNvbVQ2SHdmbFdOWDlidVJBZz09In0=",
    "base64"
  ).toString("utf8"));
  const tsaRoot = Buffer.from(
    "LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSUJtRENDQVQyZ0F3SUJBZ0lVRDVqWU1DR1hnNmNSWHcxTmRNcHQ5TTUxSEkwd0NnWUlLb1pJemowRUF3SXcKR1RFWE1CVUdBMVVFQXd3T1JtbDRkSFZ5WlZKdmIzUkZRek13SGhjTk1qWXhNakE0TWpJd05qSTFXaGNOTXpZeApNakExTWpJd05qSTFXakFaTVJjd0ZRWURWUVFEREE1R2FYaDBkWEpsVW05dmRFVkRNekJaTUJNR0J5cUdTTTQ5CkFnRUdDQ3FHU000OUF3RUhBMElBQk9zeDA2MGNVNEQrQVM2Tkh0WGpJSFlyOGFLNE1yUzc3VmphR3MzazdQV1EKdzM0SUE4U1E0Q3N3L25veEN0RUlVR0RrSTNWMTliaktra0ZFN0EyMWZYU2pZekJoTUIwR0ExVWREZ1FXQkJRWQo0d1djTis0SFcwUzNDUFc4SDQvMllBbm8zVEFmQmdOVkhTTUVHREFXZ0JRWTR3V2NOKzRIVzBTM0NQVzhINC8yCllBbm8zVEFQQmdOVkhSTUJBZjhFQlRBREFRSC9NQTRHQTFVZER3RUIvd1FFQXdJQkJqQUtCZ2dxaGtqT1BRUUQKQWdOSkFEQkdBaUVBMVl6NzVxbDA2VjJwZjNobGFVZGpmS0FMVUloeU5RemN4MEhTUXN6QVdiVUNJUURkN04vTwpTVitVQUl3eXhpd1JUaGNDRHM2YjhSQ2dGYlVWT0swVXpKd25vdz09Ci0tLS0tRU5EIENFUlRJRklDQVRFLS0tLS0K",
    "base64"
  );
  const timestampToken = Buffer.from(
    "MIIFLwYJKoZIhvcNAQcCoIIFIDCCBRwCAQMxDzANBglghkgBZQMEAgEFADBuBgsqhkiG9w0BCRABBKBfBF0wWwIBAQYEKgMEATAxMA0GCWCGSAFlAwQCAQUABCAERJXIpxzOSiG8MsrUTfbaaLfGQUmqEcHyBXUTrDgF2QICEAEYDzIwMjYxMjA4MjIwNjI2WgIICPSfgyVr/GugggNLMIIBqzCCAVGgAwIBAgIUUawXz3/AAW2vdYjHrinjfg2am4YwCgYIKoZIzj0EAwIwGTEXMBUGA1UEAwwORml4dHVyZVJvb3RFQzMwHhcNMjYxMjA4MjIwNjI1WhcNMjcxMjA4MjIwNjI1WjAYMRYwFAYDVQQDDA1GaXh0dXJlVFNBRUMzMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEh1+XG4pkD+jGJPNZCPXBrey9WdrIq0XplZcBTvj3AfO4QOXiA4OVfwppdhimu070GBFPMTKLKrE8PnF6fX1hb6N4MHYwDAYDVR0TAQH/BAIwADAOBgNVHQ8BAf8EBAMCB4AwFgYDVR0lAQH/BAwwCgYIKwYBBQUHAwgwHQYDVR0OBBYEFNIBG6CEmJ1RzGM/w5TYXA1u8s6ZMB8GA1UdIwQYMBaAFBjjBZw37gdbRLcI9bwfj/ZgCejdMAoGCCqGSM49BAMCA0gAMEUCIDG+dgH/id176xZyIhMG0bU0YHmlNs1aKG5uAz/YCG4pAiEAi+pRyuLl/D/Qw6tr9PDBwcoZK2ZE8kX3fJb2EB/JFWYwggGYMIIBPaADAgECAhQPmNgwIZeDpxFfDU10ym30znUcjTAKBggqhkjOPQQDAjAZMRcwFQYDVQQDDA5GaXh0dXJlUm9vdEVDMzAeFw0yNjEyMDgyMjA2MjVaFw0zNjEyMDUyMjA2MjVaMBkxFzAVBgNVBAMMDkZpeHR1cmVSb290RUMzMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE6zHTrRxTgP4BLo0e1eMgdivxorgytLvtWNoazeTs9ZDDfggDxJDgKzD+ejEK0QhQYOQjdXX1uMqSQUTsDbV9dKNjMGEwHQYDVR0OBBYEFBjjBZw37gdbRLcI9bwfj/ZgCejdMB8GA1UdIwQYMBaAFBjjBZw37gdbRLcI9bwfj/ZgCejdMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMCA0kAMEYCIQDVjPvmqXTpXal/eGVpR2N8oAtQiHI1DNzHQdJCzMBZtQIhAN3s385JX5QAjDLGLBFOFwIOzpvxEKAVtRU4rRTMnCejMYIBRTCCAUECAQEwMTAZMRcwFQYDVQQDDA5GaXh0dXJlUm9vdEVDMwIUUawXz3/AAW2vdYjHrinjfg2am4YwDQYJYIZIAWUDBAIBBQCggaQwGgYJKoZIhvcNAQkDMQ0GCyqGSIb3DQEJEAEEMBwGCSqGSIb3DQEJBTEPFw0yNjEyMDgyMjA2MjZaMC8GCSqGSIb3DQEJBDEiBCBw2kT0EdyJvFeU/Ab8ofw+WECE7LqoRKZA3v9pIejrMjA3BgsqhkiG9w0BCRACLzEoMCYwJDAiBCAlNvhZ1Fig8dg42Px76zdIaLqlZdVTpOVNzEvHyJRiuDAKBggqhkjOPQQDAgRHMEUCIEg4m6qCW3w+JnufFKRAaj8K0NFpJxOe6CQAV+HgdFNpAiEAxMqhC6RuHpv1TmTfcpXnz6fT6RHpwO9oR3Fcl+w2A78=",
    "base64"
  );
  const expected = {
    minimumRegistryVersion: 1,
    keyId: "tsa-bound-producer",
    role: "historical-replay-producer",
    clusterGenesisHash: "11111111111111111111111111111111",
    artifactSchemaVersion: 2,
    agaveCommit: "a".repeat(40),
    binarySha256: "b".repeat(64)
  };
  const timestampNonce = "645316032238189675";
  const result = verifyAgaveProducerRegistryWithRfc3161({
    manifest,
    attestation,
    rootPublicKey,
    expected,
    timestampToken,
    timestampNonce,
    tsaTrustAnchors: [tsaRoot]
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
    expected: { ...expected, nowUnixSeconds: 1796767586 },
    timestampToken,
    timestampNonce,
    tsaTrustAnchors: [tsaRoot]
  });
  assert.equal(callerClock.ok, false);
  assert.match(callerClock.reason, /caller-supplied time/i);
});


function derChildren(buffer, node) {
  const result = [];
  let offset = node.headerEnd;
  while (offset < node.end) {
    const start = offset;
    const tag = buffer[offset++];
    let length = buffer[offset++];
    if (length & 128) {
      const count = length & 127;
      length = 0;
      for (let i = 0; i < count; i++) length = length * 256 + buffer[offset++];
    }
    const headerEnd = offset;
    const end = offset + length;
    if (end > node.end) throw new Error("invalid test DER");
    result.push({ tag, start, headerEnd, end, length });
    offset = end;
  }
  return result;
}

function derRoot(buffer) {
  const node = { start: 0, end: buffer.length, headerEnd: 0 };
  const roots = derChildren(buffer, node);
  assert.equal(roots.length, 1);
  return roots[0];
}

function walkDer(buffer, node, visit) {
  visit(node);
  if (node.tag & 32) {
    for (const child of derChildren(buffer, node)) walkDer(buffer, child, visit);
  }
}

function oidBytes(node, buffer) {
  return buffer.subarray(node.headerEnd, node.end);
}

function signerInfoNode(buffer) {
  const contentInfo = derChildren(buffer, derRoot(buffer));
  const signedDataWrapper = derChildren(buffer, contentInfo[1])[0];
  const signedData = derChildren(buffer, signedDataWrapper);
  const signerSet = signedData.filter(node => node.tag === 49).at(-1);
  return derChildren(buffer, signerSet)[0];
}

const SIGNING_CERTIFICATE_V2_OID = Buffer.from([
  0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x09, 0x10, 0x02, 0x2f
]);

const SIGNING_CERTIFICATE_V1_OID = Buffer.from([
  0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x09, 0x10, 0x02, 0x0c
]);

function signingCertificateV1Attribute(buffer) {
  let found = null;
  walkDer(buffer, derRoot(buffer), node => {
    if (found || node.tag !== 48) return;
    const fields = derChildren(buffer, node);
    if (fields.length === 2 && fields[0].tag === 6 &&
        oidBytes(fields[0], buffer).equals(SIGNING_CERTIFICATE_V1_OID)) {
      found = node;
    }
  });
  return found;
}


function signingCertificateV2Attribute(buffer) {
  let found = null;
  walkDer(buffer, derRoot(buffer), node => {
    if (found || node.tag !== 48) return;
    const fields = derChildren(buffer, node);
    if (fields.length === 2 && fields[0].tag === 6 &&
        oidBytes(fields[0], buffer).equals(SIGNING_CERTIFICATE_V2_OID)) {
      found = node;
    }
  });
  return found;
}

test("rejects CMS SignerInfo without signedAttrs", () => {
  const altered = Buffer.from(token);
  const signer = signerInfoNode(altered);
  const fields = derChildren(altered, signer);
  assert.equal(fields[3].tag, 160);
  altered[fields[3].start] = 161;
  const result = verifyRfc3161TimestampToken({
    token: altered, expectedMessage: payload, expectedNonce: nonce,
    trustAnchors: [rootPem]
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /must contain signedAttrs/i);
  assert.equal(result.trustedTimeVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("rejects a CMS signer without SigningCertificate or SigningCertificateV2", () => {
  const altered = Buffer.from(token);
  const attribute = signingCertificateV2Attribute(altered);
  assert.ok(attribute, "positive fixture must carry SigningCertificateV2");
  const oid = derChildren(altered, attribute)[0];
  altered[oid.end - 1] = 0x2e;
  const result = verifyRfc3161TimestampToken({
    token: altered, expectedMessage: payload, expectedNonce: nonce,
    trustAnchors: [rootPem]
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /SigningCertificate/i);
});

test("rejects a SigningCertificateV2 certHash that does not identify the CMS signer", () => {
  const altered = Buffer.from(token);
  const attribute = signingCertificateV2Attribute(altered);
  assert.ok(attribute, "positive fixture must carry SigningCertificateV2");
  const valueSet = derChildren(altered, attribute)[1];
  const signingCertificate = derChildren(altered, valueSet)[0];
  const certs = derChildren(altered, signingCertificate)[0];
  const signerCertId = derChildren(altered, certs)[0];
  const certHash = derChildren(altered, signerCertId).find(node => node.tag === 4);
  assert.ok(certHash, "ESSCertIDv2 must contain certHash");
  altered[certHash.headerEnd] ^= 0x01;
  const result = verifyRfc3161TimestampToken({
    token: altered, expectedMessage: payload, expectedNonce: nonce,
    trustAnchors: [rootPem]
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /certificate hash identifier/i);
  assert.equal(result.execution, "not-authorized");
});


// Independent OpenSSL TSA fixture using the legacy RFC 2634 SigningCertificate
// attribute (SHA-1 ESSCertID). The fixture key is test-only and never trusted
// outside this deterministic parser/crypto regression.
const rootPemV1 = Buffer.from(
  "LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSUJwRENDQVVtZ0F3SUJBZ0lVRmdDOTUwYkZyYTNZVm54QTRQVitQQjUrLy9nd0NnWUlLb1pJemowRUF3SXcKSHpFZE1Cc0dBMVVFQXd3VVJtbDRkSFZ5WlNCU1JrTXpNVFl4SUZKdmIzUXdIaGNOTWpZeE1qRXhNVGt4TmpFNQpXaGNOTXpZeE1qQTRNVGt4TmpFNVdqQWZNUjB3R3dZRFZRUUREQlJHYVhoMGRYSmxJRkpHUXpNeE5qRWdVbTl2CmREQlpNQk1HQnlxR1NNNDlBZ0VHQ0NxR1NNNDlBd0VIQTBJQUJEczE5NmpjVUlXWWNNVFdkVjdJTEg3ZU5nTlQKcE4zWU50K2RPN0UvSnJSaFVwVURSUGpDdEo4UDB0SCtDMFN4cW96aU15MVF2aVpxM1hKaFpMWmJNcDZqWXpCaApNQThHQTFVZEV3RUIvd1FGTUFNQkFmOHdEZ1lEVlIwUEFRSC9CQVFEQWdFR01CMEdBMVVkRGdRV0JCVC83cUIxCmVhWmxvY2YvajBpZVZSdFpjSXlOa2pBZkJnTlZIU01FR0RBV2dCVC83cUIxZWFabG9jZi9qMGllVlJ0WmNJeU4Ka2pBS0JnZ3Foa2pPUFFRREFnTkpBREJHQWlFQXFYWVoyZFFzdmNDcW9BRjZlTFJETTNMVmlDTXQ2dlFTMjdXOApsSUFaalc0Q0lRRFA3Qy9xSFZqaVpVN2NNUDFGRVRpOVRUc09Gb1RubDB6OE5iUmM3SmdSVFE9PQotLS0tLUVORCBDRVJUSUZJQ0FURS0tLS0tCg==",
  "base64"
);
const tokenV1 = Buffer.from(
  "MIIFcAYJKoZIhvcNAQcCoIIFYTCCBV0CAQMxDzANBglghkgBZQMEAgEFADCBnAYLKoZIhvcNAQkQAQSggYwEgYkwgYYCAQEGBCoDBAEwMTANBglghkgBZQMEAgEFAAQgPKV2Edslm1NQm/zGYscXTjJp643rP3Dw++uzBh8mgA8CAQMYDzIwMjYxMjExMTkxNzU4WjADAgEBAQH/AghQmzqT4GH7C6AipCAwHjEcMBoGA1UEAwwTRml4dHVyZSBSRkMzMTYxIFRTQaCCA2IwggG2MIIBXaADAgECAhRGyAscYpU6pf+6KgJ/cqpbPXbEuDAKBggqhkjOPQQDAjAfMR0wGwYDVQQDDBRGaXh0dXJlIFJGQzMxNjEgUm9vdDAeFw0yNjEyMTExOTE2MTlaFw0yNzEyMTExOTE2MTlaMB4xHDAaBgNVBAMME0ZpeHR1cmUgUkZDMzE2MSBUU0EwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAARW9Z8Q9yTgnDVp8Vj5DM5RVJLmzoVc+7YjWNJdAurz18jVsJS10A2VdHtEzFz7LuHlVJjoj14zIG4feuBW4LR9o3gwdjAMBgNVHRMBAf8EAjAAMA4GA1UdDwEB/wQEAwIHgDAWBgNVHSUBAf8EDDAKBggrBgEFBQcDCDAdBgNVHQ4EFgQU6xyKSrddD9Nw1hxXIpT42i2lgQwwHwYDVR0jBBgwFoAU/+6gdXmmZaHH/49InlUbWXCMjZIwCgYIKoZIzj0EAwIDRwAwRAIgChJRIeWLGkogE0M+g/nhEKv5pI8V9X/QmCvE+svtH/8CIHt9YdtaW4FAl6bn966V8wyQIiiVwvxSJT995vuUMJ/GMIIBpDCCAUmgAwIBAgIUFgC950bFra3YVnxA4PV+PB5+//gwCgYIKoZIzj0EAwIwHzEdMBsGA1UEAwwURml4dHVyZSBSRkMzMTYxIFJvb3QwHhcNMjYxMjExMTkxNjE5WhcNMzYxMjA4MTkxNjE5WjAfMR0wGwYDVQQDDBRGaXh0dXJlIFJGQzMxNjEgUm9vdDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABDs196jcUIWYcMTWdV7ILH7eNgNTpN3YNt+dO7E/JrRhUpUDRPjCtJ8P0tH+C0SxqoziMy1QviZq3XJhZLZbMp6jYzBhMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMB0GA1UdDgQWBBT/7qB1eaZlocf/j0ieVRtZcIyNkjAfBgNVHSMEGDAWgBT/7qB1eaZlocf/j0ieVRtZcIyNkjAKBggqhkjOPQQDAgNJADBGAiEAqXYZ2dQsvcCqoAF6eLRDM3LViCMt6vQS27W8lIAZjW4CIQDP7C/qHVjiZU7cMP1FETi9TTsOFoTnl0z8NbRc7JgRTTGCAUAwggE8AgEBMDcwHzEdMBsGA1UEAwwURml4dHVyZSBSRkMzMTYxIFJvb3QCFEbICxxilTql/7oqAn9yqls9dsS4MA0GCWCGSAFlAwQCAQUAoIGYMBoGCSqGSIb3DQEJAzENBgsqhkiG9w0BCRABBDAcBgkqhkiG9w0BCQUxDxcNMjYxMjExMTkxNzU4WjArBgsqhkiG9w0BCRACDDEcMBowGDAWBBTXI4vDh3Zowa0FfK6QHpDuAkpbTjAvBgkqhkiG9w0BCQQxIgQgGPSZh3owNHErN9UO2NqqQB7cOBOVGVvzwbqNfLPWlu0wCgYIKoZIzj0EAwIESDBGAiEAmAeGHP1aAhS7cYJVLotpf5ZVOfpsE0aIWaoQuq/ZdEQCIQCLiUYMSRN69oVH809FUcIPIQGNK0F09SbgqQvlFE4izQ==",
  "base64"
);

test("verifies the legacy RFC 2634 SigningCertificate ESSCertID fixture", () => {
  const result = verifyRfc3161TimestampToken({
    token: tokenV1, expectedMessage: payload, expectedNonce: "5808300551223507723",
    trustAnchors: [rootPemV1]
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.cmsSignatureVerified, true);
  assert.equal(result.tsaCertificateChainVerified, true);
  assert.equal(result.trustedTimeVerified, false);
  assert.equal(result.execution, "not-authorized");
});


test("rejects a SigningCertificate ESSCertID hash that does not identify the legacy CMS signer", () => {
  const altered = Buffer.from(tokenV1);
  const attribute = signingCertificateV1Attribute(altered);
  assert.ok(attribute, "legacy positive fixture must carry SigningCertificate");
  const valueSet = derChildren(altered, attribute)[1];
  const signingCertificate = derChildren(altered, valueSet)[0];
  const certs = derChildren(altered, signingCertificate)[0];
  const signerCertId = derChildren(altered, certs)[0];
  const certHash = derChildren(altered, signerCertId).find(node => node.tag === 4);
  assert.ok(certHash, "ESSCertID must contain certHash");
  altered[certHash.headerEnd] ^= 0x01;
  const result = verifyRfc3161TimestampToken({
    token: altered, expectedMessage: payload, expectedNonce: "5808300551223507723",
    trustAnchors: [rootPemV1]
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /certificate hash identifier/i);
  assert.equal(result.trustedTimeVerified, false);
  assert.equal(result.execution, "not-authorized");
});


function encodeTestDer(tag, content) {
  if (content.length < 128) return Buffer.concat([Buffer.from([tag, content.length]), content]);
  const bytes = [];
  let length = content.length;
  while (length) { bytes.unshift(length & 255); length >>>= 8; }
  return Buffer.concat([Buffer.from([tag, 0x80 | bytes.length, ...bytes]), content]);
}

function rebuildTestDer(buffer, node, target, replacement) {
  if (node.start === target.start && node.end === target.end) return replacement;
  if (!(node.tag & 32)) return buffer.subarray(node.start, node.end);
  const parts = derChildren(buffer, node);
  const rebuilt = parts.map(part => rebuildTestDer(buffer, part, target, replacement));
  if (rebuilt.every((part, index) =>
    part.equals(buffer.subarray(parts[index].start, parts[index].end)))) {
    return buffer.subarray(node.start, node.end);
  }
  return encodeTestDer(node.tag, Buffer.concat(rebuilt));
}

test("rejects duplicate CMS signed attribute types", () => {
  const altered = Buffer.from(token);
  const signer = signerInfoNode(altered);
  const fields = derChildren(altered, signer);
  const signedAttrs = fields[3];
  const attrs = derChildren(altered, signedAttrs);
  const messageDigestOid = Buffer.from([
    0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x09, 0x04
  ]);
  const messageDigestAttribute = attrs.find(attribute => {
    const parts = derChildren(altered, attribute);
    return parts[0]?.tag === 6 && oidBytes(parts[0], altered).equals(messageDigestOid);
  });
  assert.ok(messageDigestAttribute, "fixture must contain messageDigest signed attribute");
  const duplicate = altered.subarray(messageDigestAttribute.start, messageDigestAttribute.end);
  const sortedAttributes = [
    ...attrs.map(attribute => altered.subarray(attribute.start, attribute.end)),
    duplicate
  ].sort(Buffer.compare);
  const replacement = encodeTestDer(160, Buffer.concat(sortedAttributes));
  const root = derRoot(altered);
  const rebuilt = rebuildTestDer(altered, root, signedAttrs, replacement);
  const result = verifyRfc3161TimestampToken({
    token: rebuilt, expectedMessage: payload, expectedNonce: nonce,
    trustAnchors: [rootPem]
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /duplicate CMS signed attribute type/i);
  assert.equal(result.trustedTimeVerified, false);
  assert.equal(result.execution, "not-authorized");
});
