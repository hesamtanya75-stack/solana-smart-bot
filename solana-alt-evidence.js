"use strict";

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const ALT_PROGRAM_ID = "AddressLookupTab1e1111111111111111111111111";
const U64_MAX = 0xffffffffffffffffn;

function decodeBase58(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) throw new Error("invalid address lookup table public key");
  let n = 0n;
  for (const c of value) {
    const d = BASE58.indexOf(c);
    if (d < 0) throw new Error("invalid address lookup table public key");
    n = n * 58n + BigInt(d);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? [] : hex.match(/.{2}/g).map(v => parseInt(v, 16));
  let zeroes = 0;
  while (zeroes < value.length && value[zeroes] === "1") zeroes++;
  const bytes = new Uint8Array(zeroes + body.length);
  bytes.set(body, zeroes);
  if (bytes.length !== 32) throw new Error("address lookup table key must decode to 32 bytes");
  return bytes;
}
function encodeBase58(bytes) {
  let zeroes = 0;
  while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes++;
  let n = 0n;
  for (const b of bytes) n = (n << 8n) + BigInt(b);
  let out = "";
  while (n > 0n) { const r = Number(n % 58n); out = BASE58[r] + out; n /= 58n; }
  return "1".repeat(zeroes) + out;
}
function readU64(bytes, offset) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(offset, true);
}
function decodeBase64(value) {
  if (typeof value !== "string" || value.length === 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("ALT account data must be canonical base64");
  }
  const binary = atob(value);
  if (btoa(binary) !== value) throw new Error("ALT account base64 padding is non-canonical");
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}

function decodeAddressLookupTableAccount(accountInfo, currentSlot, requestedIndexes = []) {
  try {
    if (!accountInfo || typeof accountInfo !== "object" || Array.isArray(accountInfo)) throw new Error("ALT account is missing");
    if (accountInfo.owner !== ALT_PROGRAM_ID) throw new Error("ALT account owner is not the Address Lookup Table Program");
    if (accountInfo.executable !== false || !Number.isSafeInteger(accountInfo.lamports) || accountInfo.lamports <= 0) {
      throw new Error("ALT account executable or lamports metadata is invalid");
    }
    if (!Number.isSafeInteger(currentSlot) || currentSlot <= 0) throw new Error("ALT RPC context slot is invalid");
    const dataField = accountInfo.data;
    if (!Array.isArray(dataField) || dataField.length !== 2 || dataField[1] !== "base64") throw new Error("ALT account data encoding is invalid");
    const bytes = decodeBase64(dataField[0]);
    if (bytes.length < 56 || (bytes.length - 56) % 32 !== 0) throw new Error("ALT account data length is invalid");
    const addressCount = (bytes.length - 56) / 32;
    if (addressCount > 256) throw new Error("ALT contains more than 256 addresses");

    const deactivationSlot = readU64(bytes, 0);
    const lastExtendedSlot = readU64(bytes, 8);
    const lastExtendedSlotStartIndex = bytes[16];
    const authorityOption = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(20, true);
    if (authorityOption !== 0 && authorityOption !== 1) throw new Error("ALT authority option tag is invalid");
    if (authorityOption === 0 && bytes.subarray(24, 56).some(v => v !== 0)) throw new Error("ALT absent authority contains nonzero bytes");
    if (authorityOption === 1) decodeBase58(encodeBase58(bytes.subarray(24, 56)));
    if (lastExtendedSlot > BigInt(currentSlot)) throw new Error("ALT extension slot is newer than RPC context");
    if (lastExtendedSlotStartIndex > addressCount) throw new Error("ALT extension start index exceeds address count");
    if (deactivationSlot !== U64_MAX) throw new Error("ALT is deactivated or deactivation is pending");

    const addresses = [];
    const seen = new Set();
    for (let i = 0; i < addressCount; i++) {
      const address = encodeBase58(bytes.subarray(56 + i * 32, 88 + i * 32));
      decodeBase58(address);
      if (seen.has(address)) throw new Error("ALT contains duplicate addresses");
      seen.add(address);
      addresses.push(address);
    }
    if (!Array.isArray(requestedIndexes)) throw new Error("ALT requested indexes must be an array");
    const indexes = [];
    const seenIndexes = new Set();
    for (const index of requestedIndexes) {
      if (!Number.isInteger(index) || index < 0 || index >= addressCount) throw new Error("ALT lookup index is out of range");
      if (seenIndexes.has(index)) throw new Error("ALT lookup indexes contain duplicates");
      seenIndexes.add(index);
      if (BigInt(currentSlot) <= lastExtendedSlot && index >= lastExtendedSlotStartIndex) {
        throw new Error("ALT lookup references an address not active until a later slot");
      }
      indexes.push(index);
    }
    return {
      ok: true,
      reason: "on-chain ALT account owner, metadata, slot, and requested indexes validated",
      tableAddressCount: addressCount,
      currentSlot,
      lastExtendedSlot: lastExtendedSlot.toString(),
      deactivationSlot: deactivationSlot.toString(),
      addresses,
      resolvedAddresses: indexes.map(index => addresses[index])
    };
  } catch (error) {
    return { ok: false, reason: error?.message || "ALT account evidence rejected" };
  }
}

async function fetchAndVerifyAddressLookupTable({ rpcRequest, tableAddress, indexes = [] } = {}) {
  try {
    if (typeof rpcRequest !== "function") throw new Error("read-only Solana RPC request function is required");
    decodeBase58(tableAddress);
    const response = await rpcRequest("getAccountInfo", [tableAddress, { encoding: "base64", commitment: "confirmed" }]);
    const result = response?.result;
    const slot = result?.context?.slot;
    if (!Number.isSafeInteger(slot) || slot <= 0) throw new Error("ALT RPC context slot is missing or invalid");
    if (!result?.value) throw new Error("ALT account was not found on-chain");
    const decoded = decodeAddressLookupTableAccount(result.value, slot, indexes);
    if (!decoded.ok) return decoded;
    return { ...decoded, tableAddress, slot, commitment: "confirmed", source: "solana-json-rpc" };
  } catch (error) {
    return { ok: false, reason: error?.message || "ALT RPC evidence rejected" };
  }
}

module.exports = { ALT_PROGRAM_ID, decodeAddressLookupTableAccount, fetchAndVerifyAddressLookupTable };
