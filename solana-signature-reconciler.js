/**
 * Read-only finalized-signature reconciler.
 * Injects RPC URL/fetch for tests; never signs, sends, or retries transactions.
 */
const SIGNATURE_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

async function readBoundedResponseText(response, maxBytes) {
  const reader = response?.body?.getReader?.();
  // Text-only adapters are used by injected unit-test fetch doubles. Native fetch
  // Responses always expose a body stream, which is the production code path.
  if (!reader) {
    if (response?.body !== undefined || typeof response?.text !== "function") {
      throw new Error("Signature reconciliation RPC response body is unavailable");
    }
    const raw = await response.text();
    if (new TextEncoder().encode(raw).byteLength > maxBytes) {
      throw new Error("Signature reconciliation RPC response exceeds the safe size limit");
    }
    return raw;
  }
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) throw new Error("Invalid RPC response stream");
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Signature reconciliation RPC response exceeds the safe size limit");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (String(error?.message || error).includes("safe size limit")) throw error;
    throw new Error("Signature reconciliation RPC response could not be read");
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new Error("Signature reconciliation RPC response was not valid UTF-8"); }
}

export async function reconcileFinalizedSignature({
  signature, rpcUrl, fetchImpl = fetch, now = Date.now, timeoutMs = 7000
}) {
  if (typeof signature !== "string" || !SIGNATURE_PATTERN.test(signature)) {
    throw new TypeError("A valid Solana transaction signature is required");
  }
  if (typeof rpcUrl !== "string" || typeof fetchImpl !== "function" ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000 ||
      !Number.isSafeInteger(now()) || now() <= 0) {
    throw new TypeError("Reconciliation configuration is invalid");
  }
  let endpoint;
  try { endpoint = new URL(rpcUrl); } catch {
    throw new TypeError("Reconciliation RPC URL is invalid");
  }
  const host = endpoint.hostname.toLowerCase();
  const labels = host.split(".");
  const isIpv4Literal = labels.length === 4 && labels.every(label => /^[0-9]+$/.test(label));
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
      endpoint.hash || endpoint.port || !host.includes(".") || isIpv4Literal ||
      host.startsWith("[") || host === "localhost" || host.endsWith(".localhost") ||
      host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan") ||
      host.endsWith(".test") || host.endsWith(".invalid")) {
    throw new TypeError("Reconciliation RPC URL must be a public HTTPS endpoint");
  }
  const safeRpcUrl = endpoint.toString();
  let response;
  try {
    response = await fetchImpl(safeRpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: "signature-reconcile", method: "getSignatureStatuses",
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
  const declaredLength = response.headers?.get?.("Content-Length");
  if (declaredLength !== null && declaredLength !== undefined &&
      (!/^\d+$/.test(declaredLength) || Number(declaredLength) > 65536)) {
    throw new Error("Signature reconciliation RPC response exceeds the safe size limit");
  }
  const raw = await readBoundedResponseText(response, 65536);
  let payload;
  try { payload = JSON.parse(raw); }
  catch { throw new Error("Signature reconciliation RPC returned invalid JSON"); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      payload.jsonrpc !== "2.0" || payload.id !== "signature-reconcile" ||
      payload.error || !payload.result || !Array.isArray(payload.result.value) ||
      payload.result.value.length !== 1) {
    throw new Error("Signature reconciliation RPC response shape is invalid");
  }
  const status = payload.result.value[0];
  if (status === null) {
    return Object.freeze({ outcome: "pending", signature, observedAt: now(), slot: null });
  }
  if (!status || !Number.isSafeInteger(status.slot) || status.slot < 1 ||
      !["processed", "confirmed", "finalized", null].includes(status.confirmationStatus)) {
    throw new Error("Signature reconciliation status is malformed");
  }
  // Solana's status.err is authoritative: null means success, a structured/string
  // transaction error means failure. Missing or malformed err must never be
  // interpreted as a failed on-chain transaction.
  const hasChainError = Object.prototype.hasOwnProperty.call(status, "err");
  const validChainError = status.err === null ||
    (typeof status.err === "string" && status.err.length > 0) ||
    (typeof status.err === "object" && status.err !== null && !Array.isArray(status.err) &&
      Object.keys(status.err).length > 0);
  if (!hasChainError || !validChainError) {
    throw new Error("Signature reconciliation status is malformed");
  }
  if (status.confirmationStatus !== "finalized") {
    return Object.freeze({ outcome: "pending", signature, observedAt: now(), slot: status.slot });
  }
  return Object.freeze({
    outcome: status.err === null ? "confirmed" : "failed",
    signature, observedAt: now(), slot: status.slot,
    chainError: status.err === null ? null : status.err
  });
}
