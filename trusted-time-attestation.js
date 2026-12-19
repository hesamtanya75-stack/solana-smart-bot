// Signed trusted-time attestation contract for the Paper-only safety gate.
// The Worker does not trust HTTPS or the provider response by itself: it verifies
// an Ed25519 signature over a one-time nonce and timestamp using a pinned key.
const DOMAIN = "solana-smart-bot-trusted-time-v1";
const NONCE_BYTES = 32;
const MAX_PUBLIC_KEY_BYTES = 32;
const MAX_SIGNATURE_BYTES = 64;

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

function createNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export function trustedTimeSigningPayload(nonce, timestampMs) {
  return DOMAIN + "\n" + nonce + "\n" + String(timestampMs);
}


export async function verifyTrustedTimeAttestationProof({
  nonce, timestampMs, signature: signatureBase64, publicKeyBase64
} = {}) {
  if (typeof nonce !== "string" || !/^[a-f0-9]{64}$/.test(nonce) ||
      !Number.isSafeInteger(timestampMs) || timestampMs <= 0) {
    return { ok: false, reason: "Trusted time proof fields are invalid" };
  }
  const publicKeyBytes = decodeBase64(publicKeyBase64, MAX_PUBLIC_KEY_BYTES);
  const signature = decodeBase64(signatureBase64, MAX_SIGNATURE_BYTES);
  if (!publicKeyBytes || !signature) {
    return { ok: false, reason: "Trusted time proof key or signature encoding is invalid" };
  }
  try {
    const key = await crypto.subtle.importKey(
      "raw", publicKeyBytes, { name: "Ed25519" }, false, ["verify"]
    );
    const verified = await crypto.subtle.verify(
      { name: "Ed25519" }, key, signature,
      new TextEncoder().encode(trustedTimeSigningPayload(nonce, timestampMs))
    );
    return verified
      ? { ok: true, nonce, timestampMs, signature: signatureBase64 }
      : { ok: false, reason: "Trusted time attestation signature verification failed" };
  } catch {
    return { ok: false, reason: "Trusted time attestation signature verification failed" };
  }
}

async function readBoundedResponseText(response, maxBytes) {
  if (response?.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!(value instanceof Uint8Array)) {
          await reader.cancel();
          return { ok: false };
        }
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          return { ok: false, tooLarge: true };
        }
        chunks.push(value);
      }
    } catch {
      try { await reader.cancel(); } catch {}
      return { ok: false };
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    try {
      return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), byteLength: total };
    } catch {
      return { ok: false };
    }
  }

  // Lightweight injected test doubles may expose text() without a stream.
  if (typeof response?.text !== "function") return { ok: false };
  try {
    const text = await response.text();
    const byteLength = new TextEncoder().encode(text).byteLength;
    return byteLength <= maxBytes
      ? { ok: true, text, byteLength }
      : { ok: false, tooLarge: true };
  } catch {
    return { ok: false };
  }
}

export async function fetchTrustedTimeAttestation({
  url,
  publicKeyBase64,
  fetchImpl = fetch,
  now = () => Date.now(),
  maxAgeMs = 15000,
  maxClockSkewMs = 30000,
  timeoutMs = 5000
} = {}) {
  if (typeof url !== "string" || !url || typeof publicKeyBase64 !== "string" ||
      typeof fetchImpl !== "function" || !(typeof now === "function" || Number.isSafeInteger(now)) ||
      !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1000 || maxAgeMs > 60000 ||
      !Number.isSafeInteger(maxClockSkewMs) || maxClockSkewMs < 1000 || maxClockSkewMs > 120000 ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 15000) {
    return { ok: false, reason: "Trusted time provider is not configured or its configuration is invalid" };
  }

  let endpoint;
  try {
    endpoint = new URL(url);
  } catch {
    return { ok: false, reason: "Trusted time endpoint URL is invalid" };
  }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash) {
    return { ok: false, reason: "Trusted time endpoint must be an HTTPS URL without credentials, query, or fragment" };
  }

  const publicKeyBytes = decodeBase64(publicKeyBase64, MAX_PUBLIC_KEY_BYTES);
  if (!publicKeyBytes) {
    return { ok: false, reason: "Trusted time Ed25519 public key is invalid" };
  }

  const nonce = createNonce();
  let response;
  try {
    response = await fetchImpl(endpoint.toString(), {
      method: "POST",
      headers: { "Accept": "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ nonce }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
      cache: "no-store"
    });
  } catch {
    return { ok: false, reason: "Trusted time gateway request failed or timed out" };
  }
  if (!response?.ok) {
    return { ok: false, reason: "Trusted time gateway returned an unsuccessful response" };
  }
  const contentType = String(response.headers?.get?.("content-type") || "").split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return { ok: false, reason: "Trusted time gateway response content type is invalid" };
  }

  const declaredLength = response.headers?.get?.("content-length");
  if (declaredLength !== null && declaredLength !== undefined &&
      (!/^\d+$/.test(declaredLength) || !Number.isSafeInteger(Number(declaredLength)) ||
       Number(declaredLength) > 1024)) {
    return { ok: false, reason: "Trusted time gateway response is too large or has an invalid length" };
  }

  const boundedBody = await readBoundedResponseText(response, 1024);
  if (!boundedBody.ok) {
    return {
      ok: false,
      reason: boundedBody.tooLarge
        ? "Trusted time gateway response is too large or has a mismatched length"
        : "Trusted time gateway response body could not be read"
    };
  }
  const rawBody = boundedBody.text;
  const actualLength = boundedBody.byteLength;
  if (declaredLength !== null && declaredLength !== undefined && Number(declaredLength) !== actualLength) {
    return { ok: false, reason: "Trusted time gateway response is too large or has a mismatched length" };
  }

  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return { ok: false, reason: "Trusted time gateway response is not valid JSON" };
  }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).sort().join(",") !== "nonce,signature,timestampMs" ||
      body.nonce !== nonce || !Number.isSafeInteger(body.timestampMs) || body.timestampMs <= 0) {
    return { ok: false, reason: "Trusted time gateway response shape or nonce is invalid" };
  }

  const proof = await verifyTrustedTimeAttestationProof({
    nonce: body.nonce,
    timestampMs: body.timestampMs,
    signature: body.signature,
    publicKeyBase64
  });
  if (!proof.ok) return proof;

  const verificationNow = typeof now === "function" ? now() : now;
  if (!Number.isSafeInteger(verificationNow)) {
    return { ok: false, reason: "Trusted time verification clock is invalid" };
  }
  const ageMs = verificationNow - body.timestampMs;
  if (ageMs > maxAgeMs || ageMs < -maxClockSkewMs) {
    return { ok: false, reason: "Trusted time attestation is stale or outside the allowed clock-skew window" };
  }

  return {
    ok: true,
    timestampMs: body.timestampMs,
    nonce,
    signature: body.signature,
    evidenceClass: "ed25519-signed-trusted-time"
  };
}
