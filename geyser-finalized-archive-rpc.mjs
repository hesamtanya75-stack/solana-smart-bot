import { createPinnedArchiveHttpsTransport } from "./geyser-archive-pinned-https-transport.mjs";

const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const MAX_REQUEST_TIMEOUT_MS = 120_000;
const MAX_SLOT = Number.MAX_SAFE_INTEGER;

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function validateBase58Bytes(value, label, expectedBytes) {
  const maxEncodedLength = expectedBytes === 64 ? 88 : 44;
  if (typeof value !== "string" || value.length < 1 || value.length > maxEncodedLength) {
    throw new TypeError(label + " must be a bounded base58 value");
  }
  let decoded = 0n;
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit < 0) throw new TypeError(label + " contains a non-base58 character");
    decoded = decoded * 58n + BigInt(digit);
  }
  let byteLength = 0;
  while (decoded > 0n) { byteLength++; decoded >>= 8n; }
  let leadingZeroes = 0;
  while (leadingZeroes < value.length && value[leadingZeroes] === "1") leadingZeroes++;
  if (leadingZeroes + byteLength !== expectedBytes) {
    throw new TypeError(label + " must decode to exactly " + expectedBytes + " bytes");
  }
  return value;
}

function validateSignature(value, label) {
  return validateBase58Bytes(value, label, 64);
}

function boundedText(value, label, max = 256) {
  if (typeof value !== "string" || value.length < 1 || value.length > max ||
      value.trim() !== value) {
    throw new TypeError(label + " must be a non-empty bounded string");
  }
  return value;
}

function validateEndpoint(endpoint, allowedHostnames) {
  if (typeof endpoint !== "string" || endpoint.length > 2048) {
    throw new TypeError("archive RPC endpoint must be a bounded HTTPS URL");
  }
  let url;
  try { url = new URL(endpoint); } catch {
    throw new TypeError("archive RPC endpoint must be a valid HTTPS URL");
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  const isIpLiteral = hostname.startsWith("[") || /^\d+(?:\.\d+){3}$/.test(hostname);
  const isLocalName = hostname === "localhost" || hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") || hostname.endsWith(".internal") ||
    hostname.endsWith(".home.arpa") || hostname.endsWith(".test") ||
    hostname.endsWith(".invalid") || !hostname.includes(".");
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      hostname.length === 0 || url.port && url.port !== "443" || isIpLiteral || isLocalName ||
      hostname === "helius-rpc.com" || hostname.endsWith(".helius-rpc.com")) {
    throw new TypeError("archive RPC endpoint must be HTTPS, credential-free, publicly named, and not a Helius endpoint");
  }
  if (!Array.isArray(allowedHostnames) || allowedHostnames.length === 0 ||
      !allowedHostnames.every(host => typeof host === "string" && host.length > 0 && host.trim() === host)) {
    throw new TypeError("an explicit archive RPC hostname allowlist is required");
  }
  const allowed = allowedHostnames.map(host => host.toLowerCase().replace(/\.$/, ""));
  if (!allowed.includes(hostname)) {
    throw new Error("archive RPC hostname is not in the explicit allowlist");
  }
  return url.toString();
}

function safeSlot(slot) {
  if (!Number.isSafeInteger(slot) || slot < 0 || slot > MAX_SLOT) {
    throw new TypeError("slot must be a non-negative safe integer");
  }
  return slot;
}

async function readBoundedResponseText(response, maxResponseBytes) {
  const reader = response.body?.getReader?.();
  if (!reader || typeof reader.read !== "function") {
    throw new Error("archive RPC response must provide a readable streaming body");
  }

  const decoder = new TextDecoder();
  let receivedBytes = 0;
  const textChunks = [];
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      if (!(part.value instanceof Uint8Array)) {
        throw new Error("archive RPC response stream returned an invalid byte chunk");
      }
      receivedBytes += part.value.byteLength;
      if (receivedBytes > maxResponseBytes) {
        throw new Error("archive RPC response exceeds the configured size limit");
      }
      textChunks.push(decoder.decode(part.value, { stream: true }));
    }
    textChunks.push(decoder.decode());
    return textChunks.join("");
  } catch (error) {
    try { await reader.cancel(error); } catch {}
    throw error;
  } finally {
    try { reader.releaseLock?.(); } catch {}
  }
}

function readJsonRpcResult(parsed, expectedId) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
      parsed.jsonrpc !== "2.0" || parsed.id !== expectedId) {
    throw new Error("archive RPC returned an invalid JSON-RPC envelope");
  }
  if (parsed.error !== undefined && parsed.error !== null) {
    const rpcError = parsed.error;
    if (!rpcError || typeof rpcError !== "object" || Array.isArray(rpcError) ||
        !Number.isSafeInteger(rpcError.code) ||
        typeof rpcError.message !== "string" || rpcError.message.length === 0 ||
        rpcError.message.length > 1024) {
      throw new Error("archive RPC returned a malformed JSON-RPC error object");
    }
    throw new Error("archive RPC error " + rpcError.code);
  }
  if (!Object.hasOwn(parsed, "result")) {
    throw new Error("archive RPC response is missing result");
  }
  return parsed.result;
}

/**
 * Dependency-injected, read-only Solana JSON-RPC client for finalized block
 * evidence. No network request occurs until a method is explicitly called.
 *
 * Hostname allowlisting is mandatory. The caller must separately establish
 * that the chosen operator and data lineage are independent of the stream
 * provider; this module cannot prove that fact.
 */
export function createFinalizedArchiveRpcClient({
  endpoint,
  allowedHostnames,
  sourceId,
  expectedGenesisHash,
  fetchImpl,
  resolveHost,
  httpsRequestImpl,
  dnsTimeoutMs = 5_000,
  connectTimeoutMs = 5_000,
  maxResponseBytes = MAX_RESPONSE_BYTES,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS
}) {
  const safeEndpoint = validateEndpoint(endpoint, allowedHostnames);
  const safeSourceId = boundedText(sourceId, "sourceId");
  const safeGenesisHash = validateBase58Bytes(expectedGenesisHash, "expectedGenesisHash", 32);
  if (fetchImpl !== undefined && typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function");
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1024 ||
      maxResponseBytes > MAX_RESPONSE_BYTES) {
    throw new RangeError("maxResponseBytes is outside the supported range");
  }
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 100 ||
      requestTimeoutMs > MAX_REQUEST_TIMEOUT_MS) {
    throw new RangeError("requestTimeoutMs is outside the supported range");
  }

  const pinnedTransport = createPinnedArchiveHttpsTransport({
    resolver: resolveHost,
    requestImpl: httpsRequestImpl,
    dnsTimeoutMs,
    connectTimeoutMs,
    maxResponseBytes
  });

  let requestId = 0;
  let observedGenesisHash = null;

  async function rpc(method, params) {
    const id = ++requestId;
    const requestBody = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    let raw;
    if (fetchImpl) {
      // Explicitly injected test transport only. Production defaults to the
      // pinned Node HTTPS transport below and never falls back to global fetch.
      const response = await fetchImpl(safeEndpoint, {
        method: "POST",
        redirect: "error",
        headers: Object.freeze({
          "content-type": "application/json",
          accept: "application/json"
        }),
        signal: AbortSignal.timeout(requestTimeoutMs),
        body: requestBody
      });
      if (!response || response.ok !== true) {
        throw new Error("archive RPC HTTP request failed");
      }
      raw = await readBoundedResponseText(response, maxResponseBytes);
    } else {
      raw = await pinnedTransport(safeEndpoint, requestBody, { requestTimeoutMs });
    }
    let parsed;
    try { parsed = JSON.parse(raw); } catch {
      throw new Error("archive RPC returned malformed JSON");
    }
    return readJsonRpcResult(parsed, id);
  }

  async function getFirstAvailableBlock() {
    if (observedGenesisHash !== safeGenesisHash) {
      throw new Error("archive cluster identity must be verified before checking retention");
    }
    const firstAvailableBlock = safeSlot(
      await rpc("getFirstAvailableBlock", []),
    );
    return Object.freeze({
      firstAvailableBlock,
      sourceId: safeSourceId,
      independentSourceVerified: false,
      verified: false
    });
  }

  async function getFinalizedBlock(slot) {
    safeSlot(slot);
    if (observedGenesisHash !== safeGenesisHash) {
      throw new Error("archive cluster identity must be verified before fetching a block");
    }
    const retention = await getFirstAvailableBlock();
    if (slot < retention.firstAvailableBlock) {
      throw new Error("requested finalized slot is below the archive's first available block");
    }
    const block = await rpc("getBlock", [slot, {
      commitment: "finalized",
      encoding: "json",
      transactionDetails: "full",
      rewards: false,
      maxSupportedTransactionVersion: 1
    }]);
    if (block === null) throw new Error("finalized archive block is unavailable for the requested slot");
    if (!block || typeof block !== "object" || Array.isArray(block) ||
        block.parentSlot === undefined || block.blockhash === undefined ||
        block.previousBlockhash === undefined || !Array.isArray(block.transactions) ||
        block.transactions.length > 100_000) {
      throw new Error("archive RPC returned an incomplete finalized block");
    }
    const parentSlot = safeSlot(block.parentSlot);
    if (parentSlot >= slot) throw new Error("archive block parent slot is not lower than its slot");
    const transactions = block.transactions.map((entry, index) => {
      if (!entry || typeof entry !== "object" || !entry.transaction ||
          !Array.isArray(entry.transaction.signatures) ||
          entry.transaction.signatures.length < 1) {
        throw new Error("archive block transaction " + index + " has no signature list");
      }
      return validateSignature(
        entry.transaction.signatures[0],
        "archive block transaction " + index + " signature"
      );
    });
    return Object.freeze({
      slot,
      parentSlot,
      firstAvailableBlock: retention.firstAvailableBlock,
      blockhash: validateBase58Bytes(block.blockhash, "archive blockhash", 32),
      previousBlockhash: validateBase58Bytes(block.previousBlockhash, "archive previous blockhash", 32),
      transactions: Object.freeze(transactions),
      sourceId: safeSourceId,
      commitment: "finalized",
      independentSourceVerified: false,
      verified: false
    });
  }

  return Object.freeze({
    get status() {
      return Object.freeze({
        sourceId: safeSourceId,
        endpointHost: new URL(safeEndpoint).hostname,
        genesisChecked: observedGenesisHash !== null,
        genesisMatchesExpected: observedGenesisHash === safeGenesisHash,
        independentSourceVerified: false,
        verified: false
      });
    },

    async verifyClusterIdentity() {
      const result = await rpc("getGenesisHash", []);
      const observed = boundedText(result, "archive genesis hash");
      observedGenesisHash = observed;
      if (observed !== safeGenesisHash) {
        throw new Error("archive RPC cluster genesis hash does not match the pinned cluster");
      }
      return Object.freeze({
        expectedGenesisHash: safeGenesisHash,
        observedGenesisHash: observed,
        matched: true,
        independentSourceVerified: false,
        verified: false
      });
    },

    getFirstAvailableBlock,
    getFinalizedBlock
  });
}
