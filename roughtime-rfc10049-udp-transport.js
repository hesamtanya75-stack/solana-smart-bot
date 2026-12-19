// RFC 10049 UDP datagram transport. A datagram carries exactly one complete
// Roughtime packet (the same 12-byte magic/length envelope used by TCP).
// Transport success is never trust: callers must verify nonce, delegation,
// signature, Merkle proof, and uncertainty with the independent RFC verifier.
import { createRoughtimeV1Request, verifyRoughtimeV1Response } from "./roughtime-rfc10049-v1.js";
import { createSocket } from "node:dgram";

const MAGIC = new Uint8Array([0x52, 0x4f, 0x55, 0x47, 0x48, 0x54, 0x49, 0x4d]);
const HEADER_BYTES = 12;
const MAX_PACKET_BYTES = 65_507;

function asBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

function validEndpoint(hostname, port) {
  return typeof hostname === "string" && hostname.length >= 1 &&
    hostname.length <= 253 && hostname.trim() === hostname &&
    !/[\\s/@?#]/.test(hostname) && !hostname.startsWith("[") &&
    !hostname.endsWith("]") && Number.isInteger(port) &&
    port >= 1 && port <= 65535;
}

function validateDatagram(packet, maxBytes) {
  if (packet.byteLength < HEADER_BYTES || packet.byteLength > maxBytes) {
    throw new TypeError("Roughtime UDP datagram length is invalid");
  }
  for (let i = 0; i < MAGIC.length; i++) {
    if (packet[i] !== MAGIC[i]) throw new TypeError("Roughtime UDP magic is invalid");
  }
  const messageLength = new DataView(
    packet.buffer, packet.byteOffset, packet.byteLength
  ).getUint32(8, true);
  if (messageLength < 1 || HEADER_BYTES + messageLength !== packet.byteLength) {
    throw new TypeError("Roughtime UDP datagram framing is invalid");
  }
  return packet;
}

/** Exchange exactly one complete RFC 10049 request/response UDP datagram. */
export async function exchangeRoughtimeV1Udp({
  hostname,
  port = 5319,
  requestPacket,
  timeoutMs = 5_000
} = {}) {
  const request = asBytes(requestPacket);
  if (!validEndpoint(hostname, port) || !request ||
      request.byteLength < HEADER_BYTES || request.byteLength > MAX_PACKET_BYTES ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 15_000) {
    return { ok: false, reason: "Roughtime UDP transport configuration is invalid" };
  }
  try { validateDatagram(request, MAX_PACKET_BYTES); } catch (error) {
    return { ok: false, reason: String(error?.message || "Roughtime UDP request is malformed") };
  }

  return await new Promise(resolve => {
    const socket = createSocket("udp4");
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeAllListeners();
      try { socket.close(); } catch {}
      resolve(result);
    };
    const timer = setTimeout(
      () => finish({ ok: false, reason: "Roughtime UDP transport timed out" }),
      timeoutMs
    );
    socket.once("error", error => finish({
      ok: false,
      reason: String(error?.message || "Roughtime UDP socket failed")
    }));
    socket.once("message", message => {
      try {
        if (message.byteLength > request.byteLength) {
          throw new TypeError("Roughtime UDP response exceeds request size");
        }
        const responsePacket = validateDatagram(
          new Uint8Array(message.buffer, message.byteOffset, message.byteLength),
          request.byteLength
        ).slice();
        finish({ ok: true, responsePacket });
      } catch (error) {
        finish({ ok: false, reason: String(error?.message || "Roughtime UDP response is malformed") });
      }
    });
    socket.connect(port, hostname, () => {
      socket.send(Buffer.from(request), error => {
        if (error) finish({
          ok: false,
          reason: String(error?.message || "Roughtime UDP send failed")
        });
      });
    });
  });
}

/** RFC 10049 exponential retry; reset only after a cryptographically valid response. */
export async function queryAndVerifyRoughtimeV1Udp({
  hostname,
  port = 5319,
  rootPublicKey,
  timeoutMs = 5_000,
  maxUncertaintyMs = 10_000,
  maxAttempts = 2,
  baseDelayMs = 1_000,
  maxDelayMs = 5_000,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  random = Math.random
} = {}) {
  const root = asBytes(rootPublicKey);
  if (!root || root.byteLength !== 32 || !globalThis.crypto?.getRandomValues ||
      !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 3 ||
      !Number.isInteger(baseDelayMs) || baseDelayMs < 1_000 ||
      !Number.isInteger(maxDelayMs) || maxDelayMs < baseDelayMs ||
      typeof sleep !== "function" || typeof random !== "function") {
    return { ok: false, reason: "Roughtime UDP verifier configuration is invalid", attempts: 0 };
  }
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const nonce = crypto.getRandomValues(new Uint8Array(32));
      const requestPacket = await createRoughtimeV1Request({
        nonce,
        rootPublicKey: root
      });
      const exchange = await exchangeRoughtimeV1Udp({
        hostname, port, requestPacket, timeoutMs
      });
      if (exchange.ok) {
        const verified = await verifyRoughtimeV1Response({
          requestPacket,
          responsePacket: exchange.responsePacket,
          expectedNonce: nonce,
          rootPublicKey: root,
          maxUncertaintyMs
        });
        if (!verified.ok) {
          return { ok: false, reason: "Roughtime UDP response verification failed: " + verified.reason, attempts: attempt };
        }
        return {
          ...verified,
          transport: "udp",
          attempts: attempt,
          requestPacket,
          responsePacket: exchange.responsePacket
        };
      }
      if (attempt === maxAttempts ||
          !/timed out|temporarily unavailable|network unreachable|host unreachable|connection refused/i.test(exchange.reason)) {
        return { ...exchange, attempts: attempt };
      }
      const sample = random();
      if (typeof sample !== "number" || !Number.isFinite(sample) || sample < 0 || sample >= 1) {
        return { ok: false, reason: "Roughtime UDP retry jitter is invalid", attempts: attempt };
      }
      const delayMs = Math.min(maxDelayMs,
        Math.ceil(baseDelayMs * (1.5 ** (attempt - 1)) * (1 + sample * 0.25)));
      await sleep(delayMs);
    } catch (error) {
      return { ok: false, reason: String(error?.message || "Roughtime UDP query failed"), attempts: attempt };
    }
  }
  return { ok: false, reason: "Roughtime UDP retry attempts exhausted", attempts: maxAttempts };
}
