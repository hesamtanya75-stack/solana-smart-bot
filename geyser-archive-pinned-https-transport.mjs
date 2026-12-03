import { lookup as systemLookup } from "node:dns/promises";
import { request as systemHttpsRequest } from "node:https";
import { checkServerIdentity } from "node:tls";
import ipaddr from "ipaddr.js";

const DEFAULT_DNS_TIMEOUT_MS = 5_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 120_000;

function timeoutPromise(promise, timeoutMs, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      timer.unref?.();
    })
  ]).finally(() => clearTimeout(timer));
}

export function isPublicUnicastAddress(address, family) {
  if (typeof address !== "string" || (family !== 4 && family !== 6)) return false;
  try {
    if (family === 4) {
      if (!ipaddr.IPv4.isValidFourPartDecimal(address)) return false;
      const parsed = ipaddr.IPv4.parse(address);
      return parsed.toString() === address && parsed.range() === "unicast";
    }
    if (!ipaddr.IPv6.isValid(address)) return false;
    const parsed = ipaddr.IPv6.parse(address);
    if (parsed.zoneId || parsed.isIPv4MappedAddress() || parsed.range() !== "unicast") return false;
    return parsed.match(ipaddr.IPv6.parse("2000::"), 3);
  } catch {
    return false;
  }
}

function validateAnswers(answers, addressValidatorForTests = isPublicUnicastAddress) {
  if (!Array.isArray(answers) || answers.length === 0 || answers.length > 64) {
    throw new Error("archive RPC DNS returned no usable addresses");
  }
  const validated = answers.map(answer => {
    if (!answer || typeof answer !== "object" ||
        typeof answer.address !== "string" ||
        (answer.family !== 4 && answer.family !== 6) ||
        !addressValidatorForTests(answer.address, answer.family)) {
      throw new Error("archive RPC DNS answer set contains a non-public or malformed address");
    }
    return Object.freeze({
      address: answer.family === 4
        ? ipaddr.IPv4.parse(answer.address).toString()
        : ipaddr.IPv6.parse(answer.address).toString(),
      family: answer.family
    });
  });
  return Object.freeze(validated);
}

/**
 * Creates a bounded HTTPS JSON-RPC POST transport. DNS is resolved afresh for
 * every request; every answer must be globally routable; the chosen validated
 * address is closed over by the socket lookup callback. TLS still authenticates
 * the original DNS hostname. No I/O occurs until the returned function is called.
 */
export function createPinnedArchiveHttpsTransport({
  resolver = systemLookup,
  requestImpl = systemHttpsRequest,
  addressValidatorForTests = isPublicUnicastAddress,
  dnsTimeoutMs = DEFAULT_DNS_TIMEOUT_MS,
  connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
  maxResponseBytes = 20 * 1024 * 1024
} = {}) {
  if (typeof resolver !== "function" || typeof requestImpl !== "function" ||
      typeof addressValidatorForTests !== "function") {
    throw new TypeError("archive resolver and HTTPS request implementation are required");
  }
  for (const [name, value] of [["dnsTimeoutMs", dnsTimeoutMs], ["connectTimeoutMs", connectTimeoutMs]]) {
    if (!Number.isSafeInteger(value) || value < 100 || value > MAX_TIMEOUT_MS) {
      throw new RangeError(name + " is outside the supported range");
    }
  }
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1024 ||
      maxResponseBytes > 20 * 1024 * 1024) {
    throw new RangeError("maxResponseBytes is outside the supported range");
  }

  return async function postJsonRpc(endpoint, body, { requestTimeoutMs = 15_000 } = {}) {
    if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 100 ||
        requestTimeoutMs > MAX_TIMEOUT_MS) {
      throw new RangeError("requestTimeoutMs is outside the supported range");
    }
    const url = endpoint instanceof URL ? endpoint : new URL(endpoint);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
        !url.hostname || (url.port && url.port !== "443")) {
      throw new TypeError("pinned archive transport requires a credential-free HTTPS endpoint");
    }
    const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
    const requestStartedAt = Date.now();
    // DNS resolution is part of the request's total deadline, not an
    // additional timeout that may extend beyond requestTimeoutMs.
    const dnsBudgetMs = Math.min(dnsTimeoutMs, requestTimeoutMs);
    const answers = await timeoutPromise(
      resolver(hostname, { all: true, verbatim: true }),
      dnsBudgetMs,
      dnsBudgetMs < dnsTimeoutMs
        ? "archive RPC total request timed out during DNS lookup"
        : "archive RPC DNS lookup timed out"
    );
    const validated = validateAnswers(answers, addressValidatorForTests);
    // A fixed, validated address is used for this one connection. A later RPC
    // call performs a new resolution and repeats the full validation.
    const pinned = validated[0];
    const bodyBytes = Buffer.from(body, "utf8");

    return await new Promise((resolve, reject) => {
      let settled = false;
      let connectTimer = null;
      let totalTimer = null;
      let request;
      const clearTimers = () => {
        if (connectTimer !== null) clearTimeout(connectTimer);
        if (totalTimer !== null) clearTimeout(totalTimer);
      };
      const finish = (error, result) => {
        if (settled) return;
        settled = true;
        clearTimers();
        if (error) reject(error);
        else resolve(result);
      };

      const lookupPinned = (requestedHost, options, callback) => {
        if (String(requestedHost).toLowerCase().replace(/\.$/, "") !== hostname) {
          callback(new Error("archive RPC socket attempted an unexpected DNS hostname"));
          return;
        }
        if (options?.all) {
          callback(null, [{ address: pinned.address, family: pinned.family }]);
        } else {
          callback(null, pinned.address, pinned.family);
        }
      };

      const remainingTotalMs = requestTimeoutMs - (Date.now() - requestStartedAt);
      if (remainingTotalMs <= 0) {
        finish(new Error("archive RPC request timed out before connect"));
        return;
      }
      totalTimer = setTimeout(() => {
        const error = new Error("archive RPC total request timed out");
        request?.destroy(error);
        finish(error);
      }, remainingTotalMs);

      try {
        request = requestImpl({
          protocol: "https:",
          hostname,
          port: url.port ? Number(url.port) : 443,
          path: url.pathname || "/",
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            "content-length": String(bodyBytes.byteLength)
          },
          agent: false,
          lookup: lookupPinned,
          servername: hostname,
          rejectUnauthorized: true,
          checkServerIdentity
        }, response => {
          const statusCode = Number(response.statusCode);
          if (statusCode >= 300 && statusCode < 400) {
            response.destroy?.();
            finish(new Error("archive RPC redirects are not permitted"));
            request?.destroy();
            return;
          }
          if (statusCode !== 200) {
            response.destroy?.();
            request?.destroy();
            finish(new Error("archive RPC HTTP request failed"));
            return;
          }
          let receivedBytes = 0;
          const chunks = [];
          response.on("data", chunk => {
            if (settled) return;
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            receivedBytes += bytes.byteLength;
            if (receivedBytes > maxResponseBytes) {
              const error = new Error("archive RPC response exceeds the configured size limit");
              response.destroy?.(error);
              request?.destroy(error);
              finish(error);
              return;
            }
            chunks.push(bytes);
          });
          response.once("end", () => {
            finish(null, Buffer.concat(chunks, receivedBytes).toString("utf8"));
          });
          response.once("error", error => finish(error));
        });
        request.once("error", error => finish(error));
        request.once("socket", socket => {
          connectTimer = setTimeout(() => {
            const error = new Error("archive RPC connect or TLS handshake timed out");
            request?.destroy(error);
            finish(error);
          }, Math.min(connectTimeoutMs, Math.max(1, remainingTotalMs)));
          socket.once("secureConnect", () => {
            if (connectTimer !== null) clearTimeout(connectTimer);
            connectTimer = null;
          });
          socket.once("error", error => finish(error));
        });
        request.end(bodyBytes);
      } catch (error) {
        finish(error);
      }
    });
  };
}
