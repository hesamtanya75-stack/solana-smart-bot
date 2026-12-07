import {
  AddressLookupTableAccount,
  PublicKey
} from "@solana/web3.js";

const ADDRESS_LOOKUP_TABLE_PROGRAM = "AddressLookupTab1e1111111111111111111111111";
const U64_MAX = 0xffffffffffffffffn;
const MAX_LOOKUPS = 8;
const MAX_RESPONSE_BYTES = 256 * 1024;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function validateRpcUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError("Solana RPC URL must be a valid HTTPS URL");
  }
  if (url.protocol !== "https:" || url.username || url.password ||
      url.href.length > 2048 || url.hash) {
    throw new TypeError("Solana RPC URL must use HTTPS without embedded credentials or fragments");
  }
  return url.toString();
}

function validateLookupDescriptors(lookups) {
  if (!Array.isArray(lookups) || lookups.length < 1 || lookups.length > MAX_LOOKUPS) {
    throw new TypeError("Address lookup table request count is outside supported bounds");
  }
  const seen = new Set();
  return lookups.map(lookup => {
    if (!lookup || typeof lookup.accountKey !== "string" ||
        !Array.isArray(lookup.writableIndexes) || !Array.isArray(lookup.readonlyIndexes) ||
        lookup.writableIndexes.length + lookup.readonlyIndexes.length < 1 ||
        lookup.writableIndexes.length + lookup.readonlyIndexes.length > 256) {
      throw new TypeError("Address lookup table descriptor is malformed");
    }
    const key = new PublicKey(lookup.accountKey);
    const address = key.toBase58();
    if (seen.has(address)) throw new TypeError("Duplicate address lookup table requested");
    seen.add(address);
    for (const index of [...lookup.writableIndexes, ...lookup.readonlyIndexes]) {
      if (!Number.isInteger(index) || index < 0 || index > 255) {
        throw new TypeError("Address lookup table index is invalid");
      }
    }
    return {
      key,
      address,
      writableIndexes: [...lookup.writableIndexes],
      readonlyIndexes: [...lookup.readonlyIndexes]
    };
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
 * Build a read-only, finalized-commitment Address Lookup Table resolver.
 * The RPC endpoint is supplied by trusted server configuration, never by a
 * transaction or request payload. This adapter only calls getMultipleAccounts.
 */
export function createReadOnlyAddressLookupTableResolver({
  rpcUrl,
  fetchImpl = fetch,
  timeoutMs = 5000
} = {}) {
  const endpoint = validateRpcUrl(rpcUrl);
  if (typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 100 || timeoutMs > 15000) {
    throw new TypeError("Read-only Solana RPC adapter configuration is invalid");
  }

  return async function resolveAddressLookupTables(lookups) {
    const descriptors = validateLookupDescriptors(lookups);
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
      throw new Error("Read-only Solana address lookup RPC request failed");
    }
    if (!response?.ok) {
      throw new Error("Read-only Solana address lookup RPC returned an unsuccessful status");
    }

    let payload;
    try {
      payload = JSON.parse(await readBoundedText(response));
    } catch {
      throw new Error("Read-only Solana address lookup RPC returned malformed JSON");
    }
    if (payload?.jsonrpc !== "2.0" || payload.id !== 1 || payload.error ||
        !Number.isSafeInteger(payload.result?.context?.slot) ||
        !Array.isArray(payload.result?.value) ||
        payload.result.value.length !== descriptors.length) {
      throw new Error("Read-only Solana address lookup RPC response shape is invalid");
    }

    const observedSlot = BigInt(payload.result.context.slot);
    return descriptors.map((descriptor, index) => {
      const account = payload.result.value[index];
      if (!account || account.executable !== false ||
          account.owner !== ADDRESS_LOOKUP_TABLE_PROGRAM ||
          !Array.isArray(account.data) || account.data.length !== 2 ||
          account.data[1] !== "base64" || typeof account.data[0] !== "string" ||
          !BASE64.test(account.data[0]) || account.data[0].length > 22000) {
        throw new Error("Address lookup table account is missing, executable, wrongly owned, or malformed");
      }
      const bytes = Buffer.from(account.data[0], "base64");
      if (bytes.length < 56 || bytes.toString("base64") !== account.data[0]) {
        throw new Error("Address lookup table account data is not canonical");
      }

      let state;
      try {
        state = AddressLookupTableAccount.deserialize(bytes);
      } catch {
        throw new Error("Solana SDK rejected address lookup table account data");
      }
      if (state.deactivationSlot !== U64_MAX ||
          state.lastExtendedSlot > observedSlot ||
          !Array.isArray(state.addresses) || state.addresses.length < 1 ||
          state.addresses.length > 256) {
        throw new Error("Address lookup table is inactive or has invalid slot/address state");
      }
      if (state.lastExtendedSlot === observedSlot) {
        const newlyExtendedStart = state.lastExtendedSlotStartIndex;
        const requestedIndexes = [...descriptor.writableIndexes, ...descriptor.readonlyIndexes];
        if (requestedIndexes.some(index => index >= newlyExtendedStart)) {
          throw new Error("Address lookup table contains same-slot addresses that are not yet usable");
        }
      }
      const requestedIndexes = [...descriptor.writableIndexes, ...descriptor.readonlyIndexes];
      if (requestedIndexes.some(index => index >= state.addresses.length)) {
        throw new Error("Address lookup table index exceeds the decoded address list");
      }

      return new AddressLookupTableAccount({
        key: descriptor.key,
        state: Object.freeze({
          ...state,
          addresses: Object.freeze([...state.addresses])
        })
      });
    });
  };
}
