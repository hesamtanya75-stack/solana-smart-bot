// V2 signed trusted-time proof verifier. This is a contract primitive only;
// it does not fetch or cryptographically verify upstream Roughtime packets.
// The gateway must authenticate all three operators against separately pinned roots
// before it can issue this nonce-bound, uncertainty-bearing attestation.
const DOMAIN = "solana-smart-bot-trusted-time-v2";
const NONCE_PATTERN = /^[a-f0-9]{64}$/;
const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const OPERATOR_PATTERN = /^[a-z0-9][a-z0-9.-]{2,127}$/;
const MAX_UNCERTAINTY_MS = 10_000;

function decodeBase64(value, expectedLength) {
  if (typeof value !== "string" || value.length > 256) return null;
  try {
    const binary = atob(value);
    if (btoa(binary) !== value) return null;
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    return bytes.length === expectedLength ? bytes : null;
  } catch {
    return null;
  }
}

function validOperatorIds(value) {
  return Array.isArray(value) && value.length === 3 &&
    value.every(id => typeof id === "string" && OPERATOR_PATTERN.test(id)) &&
    new Set(value).size === 3 &&
    value[0] < value[1] &&
    value[1] < value[2];
}

/** Canonical V2 payload. Operator IDs must be distinct and sorted. */
export function trustedTimeV2SigningPayload({
  keyId, nonce, timestampMs, uncertaintyMs, sourceOperatorIds
} = {}) {
  if (typeof keyId !== "string" || !KEY_ID_PATTERN.test(keyId) ||
      typeof nonce !== "string" || !NONCE_PATTERN.test(nonce) ||
      !Number.isSafeInteger(timestampMs) || timestampMs <= 0 ||
      !Number.isSafeInteger(uncertaintyMs) || uncertaintyMs < 0 ||
      uncertaintyMs > MAX_UNCERTAINTY_MS ||
      !validOperatorIds(sourceOperatorIds)) {
    throw new TypeError("Trusted time V2 payload fields are invalid");
  }
  return [
    DOMAIN,
    keyId,
    nonce,
    String(timestampMs),
    String(uncertaintyMs),
    sourceOperatorIds[0],
    sourceOperatorIds[1],
    sourceOperatorIds[2]
  ].join("\n");
}

/**
 * Verify the gateway's Ed25519 signature over the complete V2 evidence.
 * This does not establish that the gateway actually verified upstream roots;
 * that remains a separate provisioning, implementation, and audit gate.
 */
export async function verifyTrustedTimeV2AttestationProof({
  keyId, expectedKeyId, nonce, timestampMs, uncertaintyMs, sourceOperatorIds,
  signature: signatureBase64, pinnedPublicKeyBase64
} = {}) {
  let payload;
  try {
    payload = trustedTimeV2SigningPayload({
      keyId, nonce, timestampMs, uncertaintyMs, sourceOperatorIds
    });
  } catch {
    return { ok: false, reason: "Trusted time V2 proof fields are invalid" };
  }

  // A valid signature is not an identity guarantee unless the verifier obtains
  // the public key from trusted, out-of-band configuration and pins its key ID.
  if (typeof expectedKeyId !== "string" || !KEY_ID_PATTERN.test(expectedKeyId) ||
      keyId !== expectedKeyId) {
    return { ok: false, reason: "Trusted time V2 key ID is not pinned or does not match" };
  }
  const publicKeyBytes = decodeBase64(pinnedPublicKeyBase64, 32);
  const signature = decodeBase64(signatureBase64, 64);
  if (!publicKeyBytes || !signature) {
    return { ok: false, reason: "Trusted time V2 pinned key or signature encoding is invalid" };
  }

  try {
    const key = await crypto.subtle.importKey(
      "raw", publicKeyBytes, { name: "Ed25519" }, false, ["verify"]
    );
    const verified = await crypto.subtle.verify(
      { name: "Ed25519" }, key, signature, new TextEncoder().encode(payload)
    );
    return verified
      ? {
          ok: true, version: 2, keyId, nonce, timestampMs, uncertaintyMs,
          sourceOperatorIds: [...sourceOperatorIds],
          evidenceClass: "ed25519-signed-three-source-trusted-time-v2"
        }
      : { ok: false, reason: "Trusted time V2 signature verification failed" };
  } catch {
    return { ok: false, reason: "Trusted time V2 signature verification failed" };
  }
}
