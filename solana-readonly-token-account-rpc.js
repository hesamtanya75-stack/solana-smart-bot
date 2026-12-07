import { PublicKey } from "@solana/web3.js";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const MAX_ACCOUNTS = 64;
const MAX_RESPONSE_BYTES = 256 * 1024;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function validateRpcUrl(value) {
  let url;
  try { url = new URL(value); } catch {
    throw new TypeError("Solana RPC URL must be a valid HTTPS URL");
  }
  if (url.protocol !== "https:" || url.username || url.password ||
      url.href.length > 2048 || url.hash) {
    throw new TypeError("Solana RPC URL must use HTTPS without credentials or fragments");
  }
  return url.toString();
}

function readU64LE(bytes, offset) {
  let value = 0n;
  for (let i = 7; i >= 0; i--) value = (value << 8n) | BigInt(bytes[offset + i]);
  return value.toString();
}

function decodeAccount(account, descriptor, slot) {
  if (!account || account.executable !== false ||
      account.owner !== descriptor.tokenProgram ||
      !Array.isArray(account.data) || account.data.length !== 2 ||
      account.data[1] !== "base64" || typeof account.data[0] !== "string" ||
      account.data[0].length > 2048 || !BASE64.test(account.data[0])) {
    throw new Error("Token account is missing, executable, wrongly owned, or malformed");
  }
  const bytes = Buffer.from(account.data[0], "base64");
  if (bytes.toString("base64") !== account.data[0]) {
    throw new Error("Token account data is not canonical base64");
  }

  if (descriptor.kind === "token-account") {
    // Deliberately accept only the base SPL Account layout. Token-2022
    // extension-bearing accounts require an extension-aware decoder.
    if (bytes.length !== 165 || bytes[108] !== 1) {
      throw new Error("Token account is uninitialized or uses an unsupported extension layout");
    }
    return Object.freeze({
      address: descriptor.address,
      kind: descriptor.kind,
      tokenProgram: descriptor.tokenProgram,
      mint: new PublicKey(bytes.subarray(0, 32)).toBase58(),
      owner: new PublicKey(bytes.subarray(32, 64)).toBase58(),
      amountAtomic: readU64LE(bytes, 64),
      state: "initialized",
      slot
    });
  }

  if (descriptor.kind === "mint") {
    // Extended Token-2022 mint layouts are intentionally rejected until
    // their extension TLV data is explicitly decoded and allowlisted.
    if (bytes.length !== 82 || bytes[45] !== 1) {
      throw new Error("Mint is uninitialized or uses an unsupported extension layout");
    }
    return Object.freeze({
      address: descriptor.address,
      kind: descriptor.kind,
      tokenProgram: descriptor.tokenProgram,
      decimals: bytes[44],
      supplyAtomic: readU64LE(bytes, 36),
      initialized: true,
      slot
    });
  }
  throw new TypeError("Unsupported token account descriptor kind");
}

function validateDescriptors(descriptors) {
  if (!Array.isArray(descriptors) || descriptors.length < 1 ||
      descriptors.length > MAX_ACCOUNTS) {
    throw new TypeError("Token account request count is outside supported bounds");
  }
  const seen = new Set();
  return descriptors.map(item => {
    if (!item || !["token-account", "mint"].includes(item.kind) ||
        ![TOKEN_PROGRAM, TOKEN_2022_PROGRAM].includes(item.tokenProgram)) {
      throw new TypeError("Token account descriptor is malformed");
    }
    const key = new PublicKey(item.address);
    const address = key.toBase58();
    if (seen.has(address)) throw new TypeError("Duplicate token account requested");
    seen.add(address);
    return Object.freeze({ address, kind: item.kind, tokenProgram: item.tokenProgram });
  });
}

async function readBoundedText(response) {
  const declaredLength = response.headers?.get?.("Content-Length");
  if (declaredLength !== null && declaredLength !== undefined) {
    if (!/^\\d+$/.test(declaredLength) || BigInt(declaredLength) > BigInt(MAX_RESPONSE_BYTES)) {
      throw new Error("Solana RPC response exceeds the configured size limit");
    }
  }

  const reader = response.body?.getReader?.();
  if (!reader) throw new Error("Solana RPC response body is not a readable stream");

  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        throw new Error("Solana RPC response stream yielded an invalid chunk");
      }
      totalBytes += value.byteLength;
      if (totalBytes > MAX_RESPONSE_BYTES) {
        try { await reader.cancel(); } catch {}
        throw new Error("Solana RPC response exceeds the configured size limit");
      }
      chunks.push(value);
    }
  } catch (error) {
    try { await reader.cancel(); } catch {}
    throw error;
  } finally {
    try { reader.releaseLock(); } catch {}
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Solana RPC response is not valid UTF-8");
  }
}

/**
 * Resolve only explicitly described SPL Token / Token-2022 mint and account
 * records using getMultipleAccounts at finalized commitment. This adapter
 * never accepts an RPC URL from transaction/request data and never writes.
 *
 * Token-2022 extension layouts are rejected until extension semantics are
 * explicitly implemented and tested.
 */
export function createReadOnlyTokenAccountResolver({
  rpcUrl,
  fetchImpl = fetch,
  timeoutMs = 5000
} = {}) {
  const endpoint = validateRpcUrl(rpcUrl);
  if (typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 100 || timeoutMs > 15000) {
    throw new TypeError("Read-only Solana RPC adapter configuration is invalid");
  }

  return async function resolveTokenAccounts(input) {
    const descriptors = validateDescriptors(input);
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getMultipleAccounts",
          params: [
            descriptors.map(item => item.address),
            { commitment: "finalized", encoding: "base64" }
          ]
        }),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch {
      throw new Error("Read-only Solana token account RPC request failed");
    }
    if (!response?.ok) {
      throw new Error("Read-only Solana token account RPC returned an unsuccessful status");
    }

    let payload;
    try {
      payload = JSON.parse(await readBoundedText(response));
    } catch {
      throw new Error("Read-only Solana token account RPC returned malformed JSON");
    }
    if (payload?.jsonrpc !== "2.0" || payload.id !== 1 || payload.error ||
        !Number.isSafeInteger(payload.result?.context?.slot) ||
        !Array.isArray(payload.result?.value) ||
        payload.result.value.length !== descriptors.length) {
      throw new Error("Read-only Solana token account RPC response shape is invalid");
    }
    const slot = payload.result.context.slot;
    return descriptors.map((descriptor, index) =>
      decodeAccount(payload.result.value[index], descriptor, slot));
  };
}
