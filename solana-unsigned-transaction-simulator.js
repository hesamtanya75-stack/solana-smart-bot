const MAX_TRANSACTION_BYTES = 1232;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_LOGS = 128;
const MAX_LOG_LENGTH = 2048;

function failure(reason) {
  return Object.freeze({
    ok: false,
    mode: "unsigned-simulation-only",
    execution: "not-authorized",
    signed: false,
    submitted: false,
    reason
  });
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function decodeCanonicalBase64(value) {
  if (typeof value !== "string" || value.length === 0 ||
      value.length > Math.ceil(MAX_TRANSACTION_BYTES / 3) * 4 ||
      value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    return null;
  }
  let binary;
  try {
    binary = atob(value);
  } catch {
    return null;
  }
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  if (bytes.length < 1 || bytes.length > MAX_TRANSACTION_BYTES ||
      btoa(binary) !== value) return null;
  return bytes;
}

async function readBoundedJson(response, maxBytes) {
  if (!response?.body || typeof response.body.getReader !== "function") {
    return { ok: false };
  }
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
    return { ok: true, value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) };
  } catch {
    return { ok: false };
  }
}

/**
 * Read-only simulation boundary for an already-built unsigned Solana
 * transaction. Requires an explicitly injected fetch implementation; there
 * is no default network client, signer, wallet, or transaction submission path.
 */
export async function simulateUnsignedTransaction({
  rpcUrl,
  transactionBase64,
  fetchImpl,
  timeoutMs = 5000,
  maxResponseBytes = MAX_RESPONSE_BYTES
} = {}) {
  try {
    const transactionBytes = decodeCanonicalBase64(transactionBase64);
    if (!transactionBytes) return failure("Unsigned transaction encoding is invalid or exceeds the packet bound");
    if (typeof rpcUrl !== "string") return failure("An explicit RPC URL is required");
    const url = new URL(rpcUrl);
    if (url.protocol !== "https:" || url.username || url.password ||
        !url.hostname || url.port || url.hash) {
      return failure("Simulation RPC URL must be HTTPS without credentials, custom ports, or fragments");
    }
    if (typeof fetchImpl !== "function") {
      return failure("An explicitly injected RPC transport is required; no network default is available");
    }
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 10000 ||
        !Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 256 ||
        maxResponseBytes > MAX_RESPONSE_BYTES) {
      return failure("Simulation timeout or response bound is invalid");
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    let bounded;
    try {
      response = await fetchImpl(url.toString(), {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "simulateTransaction",
          params: [
            transactionBase64,
            {
              encoding: "base64",
              commitment: "processed",
              sigVerify: false,
              replaceRecentBlockhash: false,
              innerInstructions: false
            }
          ]
        }),
        signal: controller.signal
      });

      if (!response?.ok) {
        return failure("Simulation RPC returned an unsuccessful HTTP response");
      }
      const contentType = response.headers?.get?.("content-type") || "";
      if (!/^application\/(?:json|[a-z0-9.+-]+\+json)(?:\s*;|$)/i.test(contentType)) {
        return failure("Simulation RPC response content type is invalid");
      }
      bounded = await readBoundedJson(response, maxResponseBytes);
    } catch {
      return failure("Simulation RPC request failed or timed out");
    } finally {
      clearTimeout(timeout);
    }

    if (!bounded.ok) {
      return failure(bounded.tooLarge
        ? "Simulation RPC response exceeds the configured byte bound"
        : "Simulation RPC response is malformed or unreadable");
    }
    const envelope = bounded.value;
    if (!isRecord(envelope) || envelope.jsonrpc !== "2.0" || envelope.id !== 1 ||
        Object.prototype.hasOwnProperty.call(envelope, "error") ||
        !isRecord(envelope.result) || !isRecord(envelope.result.context) ||
        !Number.isSafeInteger(envelope.result.context.slot) || envelope.result.context.slot < 0 ||
        !isRecord(envelope.result.value)) {
      return failure("Simulation RPC JSON-RPC envelope or result is invalid");
    }

    const value = envelope.result.value;
    if (value.err !== null) {
      return Object.freeze({
        ...failure("Unsigned transaction simulation reported an execution error"),
        simulationPassed: false,
        slot: envelope.result.context.slot,
        simulationError: value.err
      });
    }
    if (!Array.isArray(value.logs) || value.logs.length > MAX_LOGS ||
        value.logs.some(line => typeof line !== "string" || line.length > MAX_LOG_LENGTH) ||
        (value.unitsConsumed !== null && value.unitsConsumed !== undefined &&
          (!Number.isSafeInteger(value.unitsConsumed) || value.unitsConsumed < 0))) {
      return failure("Simulation logs or compute-unit metadata are malformed");
    }

    return Object.freeze({
      ok: true,
      mode: "unsigned-simulation-only",
      execution: "not-authorized",
      simulationPassed: true,
      slot: envelope.result.context.slot,
      unitsConsumed: value.unitsConsumed ?? null,
      logs: Object.freeze([...value.logs]),
      signed: false,
      submitted: false
    });
  } catch {
    return failure("Unsigned transaction simulation failed closed");
  }
}
