// RFC 10049 TCP stream transport for a trusted-time gateway runtime.
// The caller supplies the runtime's TCP connector (for example, Cloudflare
// Workers' connect() from cloudflare:sockets). This module never resolves
// endpoints from untrusted request data and never treats transport as trust:
// every returned packet must still pass verifyRoughtimeV1Response().

import {
  createRoughtimeV1Request,
  deriveRoughtimeV1ChainedNonce,
  verifyRoughtimeV1Response,
  verifyRoughtimeV1TwoRoundSequence
} from "./roughtime-rfc10049-v1.js";

const MAGIC = new Uint8Array([0x52, 0x4f, 0x55, 0x47, 0x48, 0x54, 0x49, 0x4d]);
const HEADER_BYTES = 12;
const MAX_PACKET_BYTES = 65_507;
const DEFAULT_TIMEOUT_MS = 5_000;

function bytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

function validEndpoint(hostname, port) {
  if (typeof hostname !== "string" || hostname.length < 1 || hostname.length > 253 ||
      hostname.trim() !== hostname || /[\s/@?#]/.test(hostname) ||
      hostname.startsWith("[") || hostname.endsWith("]") ||
      !Number.isInteger(port) || port < 1 || port > 65535) return false;
  // Permit DNS names and literal IPv4/IPv6 values; connector performs actual
  // resolution. Endpoint identity and root-key pinning are provisioned out of band.
  if (hostname.includes(":")) {
    return /^[0-9a-fA-F:.]+$/.test(hostname);
  }
  if (/^\d+(?:\.\d+){3}$/.test(hostname)) {
    return hostname.split(".").every(part => Number(part) <= 255);
  }
  return hostname.length <= 253 &&
    hostname.split(".").every(label =>
      label.length >= 1 && label.length <= 63 &&
      /^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/.test(label)
    );
}

function packetLengthFromHeader(header) {
  if (header.byteLength !== HEADER_BYTES) throw new TypeError("Roughtime TCP header is truncated");
  for (let i = 0; i < MAGIC.length; i++) {
    if (header[i] !== MAGIC[i]) throw new TypeError("Roughtime TCP magic is invalid");
  }
  const messageLength = new DataView(
    header.buffer, header.byteOffset, header.byteLength
  ).getUint32(8, true);
  const packetLength = HEADER_BYTES + messageLength;
  if (messageLength < 1 || packetLength > MAX_PACKET_BYTES) {
    throw new TypeError("Roughtime TCP response length is invalid");
  }
  return packetLength;
}

function createExactReader(reader) {
  let pending = new Uint8Array(0);
  return {
    async readExact(length) {
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_PACKET_BYTES) {
        throw new TypeError("Roughtime TCP read length is invalid");
      }
      while (pending.byteLength < length) {
        const result = await reader.read();
        if (result.done) throw new TypeError("Roughtime TCP stream ended before the complete packet arrived");
        const chunk = bytes(result.value);
        if (!chunk || chunk.byteLength === 0) continue;
        if (chunk.byteLength > MAX_PACKET_BYTES - pending.byteLength) {
          throw new TypeError("Roughtime TCP stream chunk exceeds the maximum packet bound");
        }
        const combined = new Uint8Array(pending.byteLength + chunk.byteLength);
        combined.set(pending);
        combined.set(chunk, pending.byteLength);
        pending = combined;
      }
      const output = pending.slice(0, length);
      pending = pending.slice(length);
      return output;
    },
    hasUnexpectedBufferedBytes() {
      return pending.byteLength !== 0;
    }
  };
}

function timeoutPromise(timeoutMs, onTimeout) {
  let timer;
  const promise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try { onTimeout?.(); } catch {}
      reject(new Error("Roughtime TCP transport timed out"));
    }, timeoutMs);
  });
  return { promise, clear: () => clearTimeout(timer) };
}

/**
 * Send exactly one RFC 10049 request packet over one TCP connection and read
 * exactly one framed response. The response is not trusted until the separate
 * RFC verifier authenticates it.
 */
export async function exchangeRoughtimeV1Tcp({
  hostname,
  port = 5319,
  requestPacket,
  connect,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = MAX_PACKET_BYTES
} = {}) {
  const request = bytes(requestPacket);
  if (!validEndpoint(hostname, port) || typeof connect !== "function" ||
      !request || request.byteLength < HEADER_BYTES ||
      request.byteLength > MAX_PACKET_BYTES ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 15_000 ||
      !Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < HEADER_BYTES ||
      maxResponseBytes > MAX_PACKET_BYTES) {
    return { ok: false, reason: "Roughtime TCP transport configuration is invalid" };
  }

  let socket;
  let reader;
  let writer;
  let timedOut = false;
  const timeout = timeoutPromise(timeoutMs, () => {
    timedOut = true;
    try { socket?.close(); } catch {}
  });
  try {
    const exchange = (async () => {
      const connectedSocket = await connect({ hostname, port });
      if (timedOut) {
        try { connectedSocket?.close?.(); } catch {}
        throw new Error("Roughtime TCP transport timed out");
      }
      socket = connectedSocket;
      if (!socket || !socket.readable || !socket.writable ||
          typeof socket.close !== "function") {
        throw new TypeError("Roughtime TCP connector returned an invalid socket");
      }
      reader = socket.readable.getReader();
      writer = socket.writable.getWriter();
      await writer.write(request);

      const exact = createExactReader(reader);
      const header = await exact.readExact(HEADER_BYTES);
      const packetLength = packetLengthFromHeader(header);
      if (packetLength > maxResponseBytes || packetLength > request.byteLength) {
        throw new TypeError("Roughtime TCP response exceeds the configured or RFC request-size bound");
      }
      const body = await exact.readExact(packetLength - HEADER_BYTES);
      if (exact.hasUnexpectedBufferedBytes()) {
        throw new TypeError("Roughtime TCP response contains trailing bytes");
      }
      const responsePacket = new Uint8Array(packetLength);
      responsePacket.set(header, 0);
      responsePacket.set(body, HEADER_BYTES);
      return { ok: true, responsePacket };
    })();
    return await Promise.race([exchange, timeout.promise]);
  } catch (error) {
    return {
      ok: false,
      reason: String(error?.message || "Roughtime TCP exchange failed")
    };
  } finally {
    timeout.clear();
    try { await reader?.cancel(); } catch {}
    try { writer?.releaseLock(); } catch {}
    try { reader?.releaseLock(); } catch {}
    try { socket?.close(); } catch {}
  }
}

const RETRYABLE_TRANSPORT_FAILURE =
  /timed out|connection refused|connection reset|connection closed|network error|stream ended before|broken pipe|socket hang up/i;

/**
 * Retry only transient connection/stream failures. Malformed framing,
 * invalid configuration, and cryptographic verification failures are never
 * retried. The same nonce-bound request is reused only for transport retries;
 * each attempt opens a fresh TCP connection.
 */
export async function exchangeRoughtimeV1TcpWithRetry({
  maxAttempts = 3,
  baseDelayMs = 1_000,
  maxDelayMs = 86_400_000,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  random = Math.random,
  ...exchangeOptions
} = {}) {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 3 ||
      !Number.isInteger(baseDelayMs) || baseDelayMs < 1_000 || baseDelayMs > 86_400_000 ||
      !Number.isInteger(maxDelayMs) || maxDelayMs < baseDelayMs || maxDelayMs > 86_400_000 ||
      typeof sleep !== "function" || typeof random !== "function") {
    return { ok: false, reason: "Roughtime TCP retry configuration is invalid", attempts: 0 };
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const result = await exchangeRoughtimeV1Tcp(exchangeOptions);
    if (result.ok) return { ...result, attempts: attempt };
    if (attempt === maxAttempts || !RETRYABLE_TRANSPORT_FAILURE.test(result.reason)) {
      return { ...result, attempts: attempt };
    }
    const minimumDelay = Math.min(maxDelayMs, baseDelayMs * (1.5 ** (attempt - 1)));
    let sample;
    try { sample = random(); } catch {
      return { ok: false, reason: "Roughtime TCP retry jitter source failed", attempts: attempt };
    }
    if (typeof sample !== "number" || !Number.isFinite(sample) || sample < 0 || sample >= 1) {
      return { ok: false, reason: "Roughtime TCP retry jitter value is invalid", attempts: attempt };
    }
    // RFC 10049 requires at least the exponential interval; jitter is positive-only.
    const delayMs = Math.min(maxDelayMs, Math.ceil(minimumDelay * (1 + sample * 0.25)));
    try { await sleep(delayMs); } catch {
      return { ok: false, reason: "Roughtime TCP retry delay failed", attempts: attempt };
    }
  }
  return { ok: false, reason: "Roughtime TCP retry attempts exhausted", attempts: maxAttempts };
}

/**
 * Create a fresh nonce-bound request, exchange it over TCP, and immediately
 * verify the response against the caller's independently pinned root key.
 * This is still only one operator sample; it does not establish quorum or
 * operator independence.
 */
export async function queryAndVerifyRoughtimeV1Tcp({
  hostname,
  port = 5319,
  rootPublicKey,
  connect,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxUncertaintyMs = 10_000,
  retry = {}
} = {}) {
  const root = bytes(rootPublicKey);
  if (!root || root.byteLength !== 32 || !globalThis.crypto?.getRandomValues) {
    return { ok: false, reason: "Roughtime TCP verifier configuration is invalid" };
  }
  try {
    const nonce = crypto.getRandomValues(new Uint8Array(32));
    const requestPacket = await createRoughtimeV1Request({
      nonce,
      rootPublicKey: root
    });
    const exchange = await exchangeRoughtimeV1TcpWithRetry({
      hostname,
      port,
      requestPacket,
      connect,
      timeoutMs,
      maxResponseBytes: requestPacket.byteLength,
      maxAttempts: retry.maxAttempts,
      baseDelayMs: retry.baseDelayMs,
      maxDelayMs: retry.maxDelayMs,
      sleep: retry.sleep,
      random: retry.random
    });
    if (!exchange.ok) return exchange;
    const verified = await verifyRoughtimeV1Response({
      requestPacket,
      responsePacket: exchange.responsePacket,
      expectedNonce: nonce,
      rootPublicKey: root,
      maxUncertaintyMs
    });
    if (!verified.ok) {
      return { ok: false, reason: "Roughtime TCP response verification failed: " + verified.reason };
    }
    return { ...verified, transport: "tcp", requestPacket, responsePacket: exchange.responsePacket };
  } catch (error) {
    return { ok: false, reason: String(error?.message || "Roughtime TCP query failed") };
  }
}


/**
 * Query the same three pinned operators twice in RFC 10049 measurement order,
 * chaining each fresh nonce from the complete preceding response. The
 * sequence verifier re-checks all six packets, delegations, signatures,
 * Merkle proofs, root-key identity, nonce chain, and causal ordering.
 *
 * Operator IDs, endpoints, and root keys must come from reviewed trusted
 * configuration. Distinct labels/keys alone do not prove real-world operator
 * or upstream independence.
 */
export async function collectAndVerifyRoughtimeV1TcpTwoRoundSequence({
  operators,
  connect,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxUncertaintyMs = 10_000,
  firstNonce,
  retry = {}
} = {}) {
  const initialNonce = firstNonce === undefined
    ? (globalThis.crypto?.getRandomValues
        ? crypto.getRandomValues(new Uint8Array(32))
        : null)
    : bytes(firstNonce);
  if (!Array.isArray(operators) || operators.length !== 3 ||
      typeof connect !== "function" || !initialNonce || initialNonce.byteLength !== 32 ||
      !Number.isSafeInteger(maxUncertaintyMs) || maxUncertaintyMs < 1) {
    return { ok: false, reason: "Roughtime TCP quorum configuration is invalid" };
  }

  const normalized = operators.map(operator => ({
    operatorId: operator?.operatorId,
    hostname: operator?.hostname,
    port: operator?.port ?? 5319,
    rootPublicKey: bytes(operator?.rootPublicKey)
  }));
  if (!normalized.every(operator =>
        typeof operator.operatorId === "string" &&
        /^[a-z0-9][a-z0-9.-]{2,127}$/.test(operator.operatorId) &&
        validEndpoint(operator.hostname, operator.port) &&
        operator.rootPublicKey?.byteLength === 32) ||
      new Set(normalized.map(operator => operator.operatorId)).size !== 3 ||
      new Set(normalized.map(operator => Array.from(operator.rootPublicKey).join(","))).size !== 3) {
    return { ok: false, reason: "Roughtime TCP quorum requires three distinct configured operators and pinned root keys" };
  }

  const samples = [];
  let expectedNonce = initialNonce;
  try {
    for (let index = 0; index < 6; index++) {
      const operator = normalized[index % 3];
      const requestPacket = await createRoughtimeV1Request({
        nonce: expectedNonce,
        rootPublicKey: operator.rootPublicKey
      });
      const exchange = await exchangeRoughtimeV1TcpWithRetry({
        hostname: operator.hostname,
        port: operator.port,
        requestPacket,
        connect,
        timeoutMs,
        maxResponseBytes: requestPacket.byteLength,
        maxAttempts: retry.maxAttempts,
        baseDelayMs: retry.baseDelayMs,
        maxDelayMs: retry.maxDelayMs,
        sleep: retry.sleep,
        random: retry.random
      });
      if (!exchange.ok) {
        return {
          ok: false,
          reason: "Roughtime TCP sample " + (index + 1) + " (" +
            operator.operatorId + ") failed: " + exchange.reason
        };
      }
      // A response must be cryptographically valid before it can influence the
      // next nonce or reset the RFC 10049 retry interval.
      const sampleVerification = await verifyRoughtimeV1Response({
        requestPacket,
        responsePacket: exchange.responsePacket,
        expectedNonce,
        rootPublicKey: operator.rootPublicKey,
        maxUncertaintyMs
      });
      if (!sampleVerification.ok) {
        return {
          ok: false,
          reason: "Roughtime TCP sample " + (index + 1) + " (" +
            operator.operatorId + ") failed verification: " + sampleVerification.reason
        };
      }
      const randomBytes = index < 5
        ? crypto.getRandomValues(new Uint8Array(32))
        : undefined;
      samples.push({
        operatorId: operator.operatorId,
        rootPublicKey: operator.rootPublicKey,
        requestPacket,
        responsePacket: exchange.responsePacket,
        randomBytes
      });
      if (index < 5) {
        expectedNonce = await deriveRoughtimeV1ChainedNonce({
          previousResponsePacket: exchange.responsePacket,
          randomBytes
        });
      }
    }

    const verified = await verifyRoughtimeV1TwoRoundSequence({
      firstNonce: initialNonce,
      samples,
      maxUncertaintyMs
    });
    if (!verified.ok) return verified;
    return {
      ok: true,
      version: verified.version,
      transport: "tcp",
      operatorIds: verified.operatorIds,
      samples: verified.samples
    };
  } catch (error) {
    return {
      ok: false,
      reason: String(error?.message || "Roughtime TCP quorum verification failed")
    };
  }
}
