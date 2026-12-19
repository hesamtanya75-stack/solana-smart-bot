/**
 * Read-only finalized-signature reconciler.
 * Injects RPC URL/fetch for tests; never signs, sends, or retries transactions.
 */
const SIGNATURE_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const MAX_RPC_RESPONSE_BYTES = 64 * 1024;

async function readBoundedJson(response) {
  const declared = response.headers?.get?.("Content-Length") ?? null;
  let declaredLength = null;
  if (declared !== null) {
    if (!/^\d+$/.test(declared)) {
      throw new Error("Signature reconciliation RPC response length is malformed");
    }
    declaredLength = Number(declared);
    if (!Number.isSafeInteger(declaredLength) || declaredLength > MAX_RPC_RESPONSE_BYTES) {
      throw new Error("Signature reconciliation RPC response exceeds size limit");
    }
  }
  const reader = response.body?.getReader?.();
  if (!reader) throw new Error("Signature reconciliation RPC response body is missing");
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!(value instanceof Uint8Array)) {
      await reader.cancel().catch(() => {});
      throw new Error("Signature reconciliation RPC response body is malformed");
    }
    total += value.byteLength;
    if (total > MAX_RPC_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error("Signature reconciliation RPC response exceeds size limit");
    }
    chunks.push(value);
  }
  if (declaredLength !== null && total !== declaredLength) {
    throw new Error("Signature reconciliation RPC response length mismatch");
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let source;
  try { source = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new Error("Signature reconciliation RPC response is not valid UTF-8"); }
  try { return JSON.parse(source); }
  catch { throw new Error("Signature reconciliation RPC returned invalid JSON"); }
}

async function reconcileFinalizedSignatureSingle({
  signature, rpcUrl, fetchImpl = fetch, now = Date.now, timeoutMs = 7000
}) {
  if (typeof signature !== "string" || !SIGNATURE_PATTERN.test(signature)) {
    throw new TypeError("A valid Solana transaction signature is required");
  }
  if (typeof rpcUrl !== "string" || !/^https:\/\//i.test(rpcUrl) ||
      typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 100 || timeoutMs > 30000 || !Number.isSafeInteger(now()) || now() <= 0) {
    throw new TypeError("Reconciliation configuration is invalid");
  }
  let response;
  try {
    response = await fetchImpl(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: "signature-reconcile", method: "getSignatureStatuses",
        params: [[signature], { searchTransactionHistory: true }]
      }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
      cache: "no-store"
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
    if (/response exceeds size limit|response length|valid UTF-8|body is missing|body is malformed/.test(error.message)) throw error;
    throw new Error("Signature reconciliation RPC returned invalid JSON");
  }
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
    (typeof status.err === "object" && status.err !== null && !Array.isArray(status.err));
  if (!hasChainError || !validChainError) {
    throw new Error("Signature reconciliation status is malformed");
  }
  if (status.confirmationStatus !== "finalized") {
    return Object.freeze({ outcome: "pending", signature, observedAt: now(), slot: status.slot });
  }
  // A finalized status alone is not sufficient evidence of transaction
  // execution. Fetch the finalized transaction and verify its signature, slot,
  // and metadata before classifying the chain-level result.
  let transactionResponse;
  try {
    transactionResponse = await fetchImpl(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: "signature-transaction-reconcile", method: "getTransaction",
        params: [signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 }]
      }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
      cache: "no-store"
    });
  } catch {
    throw new Error("Finalized transaction reconciliation RPC request failed or timed out");
  }
  if (!transactionResponse?.ok) {
    throw new Error("Finalized transaction reconciliation RPC returned HTTP " +
      (Number.isInteger(transactionResponse?.status) ? transactionResponse.status : "unknown"));
  }
  let transactionPayload;
  try { transactionPayload = await readBoundedJson(transactionResponse); }
  catch (error) {
    if (/response exceeds size limit|response length|valid UTF-8|body is missing|body is malformed/.test(error.message)) throw error;
    throw new Error("Finalized transaction reconciliation RPC returned invalid JSON");
  }
  const transactionResult = transactionPayload?.result;
  const transactionSignatures = transactionResult?.transaction?.signatures;
  const transactionMeta = transactionResult?.meta;
  const validTransactionError = transactionMeta?.err === null ||
    (typeof transactionMeta?.err === "string" && transactionMeta.err.length > 0) ||
    (typeof transactionMeta?.err === "object" && transactionMeta.err !== null && !Array.isArray(transactionMeta.err));
  if (!transactionPayload || typeof transactionPayload !== "object" ||
      Array.isArray(transactionPayload) || transactionPayload.jsonrpc !== "2.0" ||
      transactionPayload.id !== "signature-transaction-reconcile" || transactionPayload.error ||
      !transactionResult || !Number.isSafeInteger(transactionResult.slot) ||
      transactionResult.slot !== status.slot ||
      !Array.isArray(transactionSignatures) || !transactionSignatures.includes(signature) ||
      !transactionMeta || typeof transactionMeta !== "object" || Array.isArray(transactionMeta) ||
      !Object.prototype.hasOwnProperty.call(transactionMeta, "err") || !validTransactionError) {
    throw new Error("Finalized transaction evidence is missing or inconsistent");
  }
  const transactionFailed = transactionMeta.err !== null;
  if (transactionFailed !== (status.err !== null)) {
    throw new Error("Finalized signature status and transaction metadata disagree");
  }
  return Object.freeze({
    outcome: transactionFailed ? "failed" : "confirmed",
    signature, observedAt: now(), slot: status.slot,
    transactionMetaVerified: true,
    transactionMeta,
    chainError: transactionFailed ? transactionMeta.err : null
  });
}


function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map(key =>
    JSON.stringify(key) + ":" + canonicalJson(value[key])
  ).join(",") + "}";
}

/**
 * Require independent RPC providers to agree before terminal reconciliation.
 * The single-provider helper remains available only as an internal primitive;
 * callers that finalize ledger orders must supply a distinct corroborating URL.
 */
export async function reconcileFinalizedSignatureWithIndependentProviders({
  signature, rpcUrl, corroboratingRpcUrl, fetchImpl = fetch, now = Date.now, timeoutMs = 7000
}) {
  let primary;
  let corroborating;
  try {
    primary = new URL(rpcUrl);
    corroborating = new URL(corroboratingRpcUrl);
  } catch {
    throw new TypeError("Two independent HTTPS RPC providers are required");
  }
  const primaryHost = primary.hostname.toLowerCase().replace(/\.+$/, "");
  const corroboratingHost = corroborating.hostname.toLowerCase().replace(/\.+$/, "");
  if (primary.protocol !== "https:" || corroborating.protocol !== "https:" ||
      !primaryHost || !corroboratingHost || primaryHost === corroboratingHost ||
      primary.username || primary.password || corroborating.username || corroborating.password ||
      primary.port || corroborating.port) {
    throw new TypeError("Two independent HTTPS RPC providers are required");
  }
  const [first, second] = await Promise.all([
    reconcileFinalizedSignatureSingle({ signature, rpcUrl: primary.href, fetchImpl, now, timeoutMs }),
    reconcileFinalizedSignatureSingle({ signature, rpcUrl: corroborating.href, fetchImpl, now, timeoutMs })
  ]);
  if (first.outcome !== second.outcome || first.slot !== second.slot ||
      (first.outcome !== "pending" &&
       canonicalJson(first.transactionMeta) !== canonicalJson(second.transactionMeta))) {
    throw new Error("Independent RPC providers disagree on finalized transaction evidence");
  }
  return Object.freeze({
    ...first,
    rpcProvidersVerified: 2,
    corroboratingProviderVerified: true
  });
}


// Single-provider primitive retained for isolated unit tests and read-only diagnostics.
// The production ledger object uses the independent-provider function above.
export const reconcileFinalizedSignature = reconcileFinalizedSignatureSingle;
