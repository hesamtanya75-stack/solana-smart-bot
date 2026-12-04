/**
 * Read-only Solana transaction simulation boundary.
 *
 * This module only calls simulateTransaction with signature verification disabled
 * and a replacement blockhash. It never signs, broadcasts, or retries a transaction.
 */
const MAX_TRANSACTION_BYTES = 1232;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function validateTransactionBase64(value) {
  if (typeof value !== "string" || value.length === 0 ||
      value.length > Math.ceil(MAX_TRANSACTION_BYTES / 3) * 4 ||
      !BASE64_PATTERN.test(value)) {
    throw new TypeError("Unsigned transaction must be canonical base64 within Solana packet limits");
  }
  let binary;
  try { binary = atob(value); }
  catch { throw new TypeError("Unsigned transaction base64 is invalid"); }
  if (btoa(binary) !== value || binary.length < 1 || binary.length > MAX_TRANSACTION_BYTES) {
    throw new TypeError("Unsigned transaction base64 is non-canonical or exceeds packet limits");
  }
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  // Solana wire format starts with a compact-u16 signature count followed by
  // 64-byte signature slots. An unsigned transaction must have at least one
  // required signer slot and every signature byte must still be zero.
  // At the 1232-byte packet ceiling, no valid Solana transaction can
  // contain enough 64-byte signatures to require a multi-byte shortvec.
  // Reject continuation bytes rather than accepting non-canonical encodings.
  const signatureCount = bytes[0];
  const cursor = 1;
  const maxSignatures = Math.floor((MAX_TRANSACTION_BYTES - 2) / 64);
  const signatureEnd = cursor + signatureCount * 64;
  if ((signatureCount & 0x80) !== 0 || signatureCount < 1 ||
      signatureCount > maxSignatures || signatureEnd >= bytes.length) {
    throw new TypeError("Unsigned transaction wire format is malformed");
  }
  for (let index = cursor; index < signatureEnd; index++) {
    if (bytes[index] !== 0) {
      throw new TypeError("Transaction must be unsigned with zeroed signature slots");
    }
  }
  return binary.length;
}

function validateRpcUrl(value) {
  if (typeof value !== "string") throw new TypeError("Solana simulation RPC URL is invalid");
  let url;
  try { url = new URL(value); }
  catch { throw new TypeError("Solana simulation RPC URL is invalid"); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new TypeError("Solana simulation requires an HTTPS RPC URL without credentials or fragment");
  }
}

const MAX_RPC_RESPONSE_BYTES = 256 * 1024;

async function readBoundedJsonResponse(response) {
  const contentLength = response.headers?.get?.("content-length");
  if (contentLength && /^\d+$/.test(contentLength) &&
      Number(contentLength) > MAX_RPC_RESPONSE_BYTES) {
    throw new Error("Solana simulation RPC response exceeds size limit");
  }
  const reader = response.body?.getReader?.();
  if (typeof reader?.read !== "function") {
    throw new Error("Solana simulation RPC returned invalid JSON");
  }
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        throw new Error("Solana simulation RPC returned invalid JSON");
      }
      totalBytes += value.byteLength;
      if (totalBytes > MAX_RPC_RESPONSE_BYTES) {
        try { await reader.cancel(); } catch {}
        throw new Error("Solana simulation RPC response exceeds size limit");
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

function safeSimulationError(value) {
  if (typeof value === "string") return value.slice(0, 1024);
  try { return JSON.stringify(value).slice(0, 1024); }
  catch { return "[unavailable]"; }
}

export async function simulateUnsignedSolanaTransaction({
  transactionBase64,
  rpcUrl,
  fetchImpl = fetch,
  timeoutMs = 10000,
  now = Date.now
}) {
  const transactionBytes = validateTransactionBase64(transactionBase64);
  validateRpcUrl(rpcUrl);
  if (typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 100 || timeoutMs > 30000 || typeof now !== "function") {
    throw new TypeError("Solana simulation configuration is invalid");
  }
  const observedAt = now();
  if (!Number.isSafeInteger(observedAt) || observedAt <= 0) {
    throw new TypeError("Solana simulation configuration is invalid");
  }

  let response;
  try {
    response = await fetchImpl(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "unsigned-transaction-simulation",
        method: "simulateTransaction",
        params: [transactionBase64, {
          encoding: "base64",
          commitment: "processed",
          sigVerify: false,
          replaceRecentBlockhash: true
        }]
      }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error"
    });
  } catch {
    throw new Error("Solana transaction simulation RPC request failed or timed out");
  }
  if (!response?.ok) {
    throw new Error("Solana transaction simulation RPC returned HTTP " +
      (Number.isInteger(response?.status) ? response.status : "unknown"));
  }

  let payload;
  try { payload = await readBoundedJsonResponse(response); }
  catch (error) {
    if (error instanceof Error &&
        error.message === "Solana simulation RPC response exceeds size limit") throw error;
    throw new Error("Solana transaction simulation RPC returned invalid JSON");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      payload.jsonrpc !== "2.0" || payload.id !== "unsigned-transaction-simulation" ||
      payload.error || !payload.result || typeof payload.result !== "object" ||
      Array.isArray(payload.result) || !payload.result.value ||
      typeof payload.result.value !== "object" || Array.isArray(payload.result.value) ||
      !payload.result.context || typeof payload.result.context !== "object" ||
      Array.isArray(payload.result.context) ||
      !Number.isSafeInteger(payload.result.context.slot) || payload.result.context.slot < 0) {
    throw new Error("Solana transaction simulation RPC response shape is invalid");
  }

  const value = payload.result.value;
  if (!Object.prototype.hasOwnProperty.call(value, "err") ||
      (value.err !== null && typeof value.err !== "string" &&
       (typeof value.err !== "object" || Array.isArray(value.err)))) {
    throw new Error("Solana transaction simulation result is malformed");
  }
  if (value.logs !== undefined &&
      (!Array.isArray(value.logs) || value.logs.length > 100 ||
       value.logs.some(line => typeof line !== "string"))) {
    throw new Error("Solana transaction simulation logs are malformed");
  }
  if (value.unitsConsumed !== undefined && value.unitsConsumed !== null &&
      (!Number.isSafeInteger(value.unitsConsumed) || value.unitsConsumed < 0)) {
    throw new Error("Solana transaction simulation compute units are malformed");
  }
  const slot = payload.result.context.slot;

  const succeeded = value.err === null;
  const logs = Object.freeze((value.logs || []).slice(0, 100).map(line => line.slice(0, 2048)));
  return Object.freeze({
    outcome: succeeded ? "simulated" : "rejected",
    transactionBytes,
    slot: slot ?? null,
    unitsConsumed: value.unitsConsumed ?? null,
    simulationError: succeeded ? null : safeSimulationError(value.err),
    logs,
    observedAt
  });
}
