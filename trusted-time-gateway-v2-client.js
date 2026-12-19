import { verifyTrustedTimeV2AttestationProof } from "./trusted-time-attestation-v2.js";

const MAX_RESPONSE_BYTES = 4096;
const NONCE_BYTES = 32;

function createNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function readBoundedJson(response) {
  const declaredLength = response.headers?.get?.("content-length");
  if (declaredLength !== null && declaredLength !== undefined &&
      (!/^[0-9]+$/.test(declaredLength) ||
       !Number.isSafeInteger(Number(declaredLength)) ||
       Number(declaredLength) > MAX_RESPONSE_BYTES)) {
    return null;
  }

  const body = response.body;
  if (!body || typeof body.getReader !== "function") return null;
  let reader;
  try {
    reader = body.getReader();
    const chunks = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        try { await reader.cancel(); } catch {}
        return null;
      }
      totalBytes += value.byteLength;
      if (totalBytes > MAX_RESPONSE_BYTES) {
        try { await reader.cancel(); } catch {}
        return null;
      }
      chunks.push(value);
    }

    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  } catch {
    try { await reader?.cancel(); } catch {}
    return null;
  } finally {
    try { reader?.releaseLock(); } catch {}
  }
}

/**
 * Fetch and verify a nonce-bound V2 gateway attestation.
 * This verifies the gateway signature and evidence shape, not the upstream
 * Roughtime packet/root/delegation chain; that remains an independent gate.
 */
export async function fetchTrustedTimeV2Attestation({
  url,
  expectedKeyId,
  pinnedPublicKeyBase64,
  fetchImpl = fetch,
  timeoutMs = 5000
} = {}) {
  if (typeof url !== "string" || !url ||
      typeof expectedKeyId !== "string" || !expectedKeyId ||
      typeof pinnedPublicKeyBase64 !== "string" || !pinnedPublicKeyBase64 ||
      typeof fetchImpl !== "function" ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 15000) {
    return { ok: false, reason: "Trusted time V2 gateway configuration is missing or invalid" };
  }

  let endpoint;
  try {
    endpoint = new URL(url);
  } catch {
    return { ok: false, reason: "Trusted time V2 gateway URL is invalid" };
  }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash) {
    return { ok: false, reason: "Trusted time V2 gateway must be HTTPS without credentials, query, or fragment" };
  }

  const nonce = createNonce();
  let response;
  try {
    response = await fetchImpl(endpoint.toString(), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ nonce }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
      cache: "no-store"
    });
  } catch {
    return { ok: false, reason: "Trusted time V2 gateway request failed or timed out" };
  }
  if (!response?.ok) {
    return { ok: false, reason: "Trusted time V2 gateway returned an unsuccessful response" };
  }
  const contentType = String(response.headers?.get?.("content-type") || "")
    .split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return { ok: false, reason: "Trusted time V2 gateway response content type is invalid" };
  }

  const body = await readBoundedJson(response);
  const attestation = body?.attestation ?? body;
  if (!attestation || typeof attestation !== "object" || Array.isArray(attestation) ||
      attestation.nonce !== nonce) {
    return { ok: false, reason: "Trusted time V2 gateway response is malformed or nonce-mismatched" };
  }
  const verified = await verifyTrustedTimeV2AttestationProof({
    ...attestation,
    expectedKeyId,
    pinnedPublicKeyBase64
  });
  if (!verified.ok) return verified;
  return {
    ok: true,
    keyId: verified.keyId,
    nonce: verified.nonce,
    timestampMs: verified.timestampMs,
    uncertaintyMs: verified.uncertaintyMs,
    sourceOperatorIds: verified.sourceOperatorIds,
    signature: attestation.signature
  };
}
