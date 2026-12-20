"use strict";

/*
 * alt-snapshot-verifier.js
 * Pure fail-closed verifier for a caller-supplied Solana ALT account snapshot.
 * It does not fetch RPC data, authenticate an RPC provider, or enable v0 txs.
 */

const ALT_PROGRAM_ID = "AddressLookupTab1e1111111111111111111111111";
const U64_MAX = (1n << 64n) - 1n;

function fail(reason) {
  return { ok: false, reason: String(reason) };
}

function decodeCanonicalBase64(value) {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("ALT account data is not canonical base64");
  }
  const binary = atob(value);
  if (btoa(binary) !== value) throw new Error("ALT account data is not canonical base64");
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

function readU64LE(bytes, offset) {
  let value = 0n;
  for (let i = 7; i >= 0; i--) value = (value << 8n) | BigInt(bytes[offset + i]);
  return value;
}

function verifyAltSnapshot({
  accountOwner,
  accountDataBase64,
  contextSlot,
  evaluationSlot,
  slotHashes,
  maxSnapshotAgeSlots = 32,
  writableIndexes = [],
  readonlyIndexes = []
} = {}) {
  try {
    if (accountOwner !== ALT_PROGRAM_ID) throw new Error("ALT account owner is not the Address Lookup Table Program");
    if (!Number.isSafeInteger(contextSlot) || contextSlot < 0 ||
        !Number.isSafeInteger(evaluationSlot) || evaluationSlot < 0) {
      throw new Error("ALT context or evaluation slot is invalid");
    }
    if (!Number.isSafeInteger(maxSnapshotAgeSlots) || maxSnapshotAgeSlots < 0) {
      throw new Error("ALT maximum snapshot age is invalid");
    }
    if (evaluationSlot < contextSlot) throw new Error("ALT snapshot is newer than the evaluation slot");
    if (evaluationSlot - contextSlot > maxSnapshotAgeSlots) {
      throw new Error("ALT snapshot is stale for the evaluation slot");
    }
    if (!Array.isArray(slotHashes) || slotHashes.some(slot => !Number.isSafeInteger(slot) || slot < 0)) {
      throw new Error("trusted SlotHashes evidence is required");
    }

    const bytes = decodeCanonicalBase64(accountDataBase64);
    if (bytes.length < 56 || (bytes.length - 56) % 32 !== 0) {
      throw new Error("ALT account data length is invalid");
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) !== 1) throw new Error("ALT account is not initialized");
    const deactivationSlot = readU64LE(bytes, 4);
    const lastExtendedSlot = readU64LE(bytes, 12);
    const lastExtendedSlotStartIndex = bytes[20];
    const authorityTag = bytes[21];
    if (authorityTag !== 0 && authorityTag !== 1) throw new Error("ALT authority option tag is invalid");
    if (authorityTag === 0) {
      for (let i = 22; i < 54; i++) if (bytes[i] !== 0) throw new Error("ALT absent-authority bytes are not canonical");
    }
    if (bytes[54] !== 0 || bytes[55] !== 0) throw new Error("ALT metadata padding is not zero");

    const addressCount = (bytes.length - 56) / 32;
    if (addressCount > 256) throw new Error("ALT contains more than 256 addresses");
    if (lastExtendedSlotStartIndex > addressCount) {
      throw new Error("ALT last-extended start index exceeds address count");
    }
    if (lastExtendedSlot > BigInt(contextSlot)) {
      throw new Error("ALT snapshot context predates its last extension");
    }

    const isActive = deactivationSlot === U64_MAX;
    if (!isActive && deactivationSlot !== BigInt(evaluationSlot) &&
        !slotHashes.some(slot => BigInt(slot) === deactivationSlot)) {
      throw new Error("ALT is deactivated outside the recent SlotHashes window");
    }

    let visibleAddressCount = addressCount;
    if (BigInt(evaluationSlot) === lastExtendedSlot) {
      visibleAddressCount = lastExtendedSlotStartIndex;
    } else if (BigInt(evaluationSlot) < lastExtendedSlot) {
      throw new Error("ALT last extension is after the evaluation slot");
    }

    if (!Array.isArray(writableIndexes) || !Array.isArray(readonlyIndexes)) {
      throw new Error("ALT selected indexes must be arrays");
    }
    const selected = [...writableIndexes, ...readonlyIndexes];
    const seen = new Set();
    for (const index of selected) {
      if (!Number.isInteger(index) || index < 0 || index > 255 || index >= visibleAddressCount) {
        throw new Error("ALT selected address index is out of range or not warmed up");
      }
      if (seen.has(index)) throw new Error("ALT selected address index is duplicated");
      seen.add(index);
    }

    const addresses = [];
    for (let i = 0; i < addressCount; i++) {
      addresses.push(bytes.slice(56 + i * 32, 56 + (i + 1) * 32));
    }
    const toBase64 = value => {
      let binary = "";
      for (const byte of value) binary += String.fromCharCode(byte);
      return btoa(binary);
    };
    const resolve = index => Object.freeze({
      index,
      addressBytesBase64: toBase64(addresses[index]),
      source: "verified-alt-snapshot"
    });

    return Object.freeze({
      ok: true,
      reason: "ok",
      owner: accountOwner,
      contextSlot,
      evaluationSlot,
      snapshotAgeSlots: evaluationSlot - contextSlot,
      deactivationSlot: deactivationSlot.toString(),
      active: isActive,
      addressCount,
      visibleAddressCount,
      lastExtendedSlot: lastExtendedSlot.toString(),
      lastExtendedSlotStartIndex,
      writableAddresses: Object.freeze(writableIndexes.map(resolve)),
      readonlyAddresses: Object.freeze(readonlyIndexes.map(resolve))
    });
  } catch (error) {
    return fail(error?.message || error);
  }
}

module.exports = { ALT_PROGRAM_ID, verifyAltSnapshot };
