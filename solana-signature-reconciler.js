/**
 * Read-only finalized-signature reconciler.
 * Injects RPC URL/fetch for tests; never signs, sends, or retries transactions.
 */
const SIGNATURE_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const MAX_RPC_RESPONSE_BYTES = 64 * 1024;
const REQUEST_ID = "signature-reconcile";

function validateRpcUrl(value) {
  if (typeof value !== "string") throw new TypeError("Reconciliation RPC URL is invalid");
  let url;
  try { url = new URL(value); }
  catch { throw new TypeError("Reconciliation RPC URL is invalid"); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new TypeError("Reconciliation requires HTTPS without credentials or URL fragment");
  }
}

async function readBoundedJson(response) {
  const contentLength = response.headers?.get?.("content-length");
  if (contentLength && /^\d+$/.test(contentLength) &&
      Number(contentLength) > MAX_RPC_RESPONSE_BYTES) {
    throw new Error("Signature reconciliation RPC response exceeds size limit");
  }
  const reader = response.body?.getReader?.();
  if (typeof reader?.read !== "function") {
    throw new Error("Signature reconciliation RPC returned invalid JSON");
  }
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        throw new Error("Signature reconciliation RPC returned invalid JSON");
      }
      total += value.byteLength;
      if (total > MAX_RPC_RESPONSE_BYTES) {
        try { await reader.cancel(); } catch {}
        throw new Error("Signature reconciliation RPC response exceeds size limit");
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("Signature reconciliation RPC returned invalid JSON");
  }
}

export async function reconcileFinalizedSignature({
  signature, rpcUrl, fetchImpl = fetch, now = Date.now, timeoutMs = 7000
}) {
  if (typeof signature !== "string" || !SIGNATURE_PATTERN.test(signature)) {
    throw new TypeError("A valid Solana transaction signature is required");
  }
  validateRpcUrl(rpcUrl);
  if (typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 100 || timeoutMs > 30000 || typeof now !== "function") {
    throw new TypeError("Reconciliation configuration is invalid");
  }
  const observedAt = now();
  if (!Number.isSafeInteger(observedAt) || observedAt <= 0) {
    throw new TypeError("Reconciliation configuration is invalid");
  }

  let response;
  try {
    response = await fetchImpl(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: REQUEST_ID, method: "getSignatureStatuses",
        params: [[signature], { searchTransactionHistory: true }]
      }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error"
    });
  } catch {
    throw new Error("Signature reconciliation RPC request failed or timed out");
  }
  if (!response?.ok) {
    throw new Error("Signature reconciliation RPC returned HTTP " +
      (Number.isInteger(response?.status) ? response.status : "unknown"));
  }

  let payload;
  try { payload = await readBoundedJson(response); }
  catch (error) {
    if (error instanceof Error &&
        error.message === "Signature reconciliation RPC response exceeds size limit") throw error;
    throw new Error("Signature reconciliation RPC returned invalid JSON");
  }
  const contextSlot = payload?.result?.context?.slot;
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      payload.jsonrpc !== "2.0" || payload.id !== REQUEST_ID || payload.error ||
      !payload.result || typeof payload.result !== "object" || Array.isArray(payload.result) ||
      !payload.result.context || typeof payload.result.context !== "object" ||
      Array.isArray(payload.result.context) ||
      !Number.isSafeInteger(contextSlot) || contextSlot < 0 ||
      !Array.isArray(payload.result.value) || payload.result.value.length !== 1) {
    throw new Error("Signature reconciliation RPC response shape is invalid");
  }

  const status = payload.result.value[0];
  if (status === null) {
    return Object.freeze({ outcome: "pending", signature, observedAt, contextSlot, slot: null });
  }
  if (!status || !Number.isSafeInteger(status.slot) || status.slot < 1 ||
      status.slot > contextSlot ||
      !["processed", "confirmed", "finalized", null].includes(status.confirmationStatus)) {
    throw new Error("Signature reconciliation status is malformed");
  }
  // Solana's status.err is authoritative: null means success, a structured/string
  // transaction error means failure. Missing or malformed err must never be
  // interpreted as a failed on-chain transaction.
  const hasChainError = Object.prototype.hasOwnProperty.call(status, "err");
  const validChainError = status.err === null ||
    (typeof status.err === "string" && status.err.length > 0) ||
    (typeof status.err === "object" && status.err !== null && !Array.isArray(status.err));
  if (!hasChainError || !validChainError) {
    throw new Error("Signature reconciliation status is malformed");
  }
  if (status.confirmationStatus !== "finalized") {
    return Object.freeze({ outcome: "pending", signature, observedAt, contextSlot, slot: status.slot });
  }
  return Object.freeze({
    outcome: status.err === null ? "confirmed" : "failed",
    signature, observedAt, contextSlot, slot: status.slot,
    chainError: status.err === null ? null : status.err
  });
}
