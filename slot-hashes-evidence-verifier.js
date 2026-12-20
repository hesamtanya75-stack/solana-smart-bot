"use strict";

const { verifyTrustedRpcEvidence } = require("./trusted-rpc-evidence-verifier.js");

const SLOT_HASHES_SYSVAR_ID = "SysvarS1otHashes111111111111111111111111111";
const SYSVAR_PROGRAM_ID = "Sysvar1111111111111111111111111111111111111";
const MAX_SLOT_HASH_ENTRIES = 512;

function fail(reason) {
  return Object.freeze({ ok: false, reason: String(reason || "SlotHashes evidence rejected") });
}

function decodeCanonicalBase64(value) {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("SlotHashes account data is not canonical base64");
  }
  const binary = atob(value);
  if (btoa(binary) !== value) throw new Error("SlotHashes account data is not canonical base64");
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

function readU64LE(bytes, offset) {
  let value = 0n;
  for (let i = 7; i >= 0; i--) value = (value << 8n) | BigInt(bytes[offset + i]);
  return value;
}

function parseSlotHashesAccount(accountDataBase64) {
  const bytes = decodeCanonicalBase64(accountDataBase64);
  if (bytes.length < 8) throw new Error("SlotHashes account is shorter than its vector header");
  const countBig = readU64LE(bytes, 0);
  if (countBig > BigInt(MAX_SLOT_HASH_ENTRIES)) {
    throw new Error("SlotHashes entry count exceeds protocol maximum");
  }
  const count = Number(countBig);
  if (bytes.length !== 8 + count * 40) {
    throw new Error("SlotHashes serialized vector length is invalid");
  }
  if (count === 0) throw new Error("SlotHashes account contains no recent entries");

  const slots = [];
  let previous = null;
  for (let i = 0; i < count; i++) {
    const offset = 8 + i * 40;
    const slotBig = readU64LE(bytes, offset);
    if (slotBig > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error("SlotHashes slot exceeds safe integer range");
    }
    const slot = Number(slotBig);
    if (previous !== null && slot >= previous) {
      throw new Error("SlotHashes slots are not strictly descending");
    }
    // Each entry includes a 32-byte bank hash. Retain no mutable view into input.
    const hashBase64 = btoa(String.fromCharCode(...bytes.slice(offset + 8, offset + 40)));
    slots.push(Object.freeze({ slot, hashBase64 }));
    previous = slot;
  }
  return Object.freeze(slots);
}

async function verifySlotHashesEvidence({
  evidence,
  policy,
  nowMs,
  minContextSlot,
  maxObservedAgeMs = 60_000,
  maxSlotSkew = 2
} = {}) {
  try {
    if (!Number.isSafeInteger(minContextSlot) || minContextSlot < 0) {
      throw new Error("SlotHashes minimum context slot is invalid");
    }
    const trusted = await verifyTrustedRpcEvidence({
      evidence,
      policy,
      expectedRequest: {
        method: "getAccountInfo",
        params: {
          pubkey: SLOT_HASHES_SYSVAR_ID,
          encoding: "base64",
          commitment: "finalized"
        },
        minContextSlot
      },
      nowMs,
      maxObservedAgeMs,
      maxSlotSkew
    });
    if (!trusted.ok) throw new Error("SlotHashes Trusted RPC quorum rejected: " + trusted.reason);
    if (trusted.accountPubkey !== SLOT_HASHES_SYSVAR_ID) {
      throw new Error("SlotHashes evidence public key mismatch");
    }
    if (trusted.accountOwner !== SYSVAR_PROGRAM_ID) {
      throw new Error("SlotHashes account owner is not the Sysvar Program");
    }
    if (trusted.minContextSlot !== minContextSlot || trusted.maxContextSlot !== minContextSlot) {
      throw new Error("SlotHashes quorum context does not exactly match the evaluation slot");
    }
    const entries = parseSlotHashesAccount(trusted.accountDataBase64);
    const slots = entries.map(entry => entry.slot);
    return Object.freeze({
      ok: true,
      reason: "ok",
      accountPubkey: SLOT_HASHES_SYSVAR_ID,
      accountOwner: SYSVAR_PROGRAM_ID,
      minContextSlot: trusted.minContextSlot,
      maxContextSlot: trusted.maxContextSlot,
      entryCount: entries.length,
      slots: Object.freeze(slots),
      entries
    });
  } catch (error) {
    return fail(error?.message || error);
  }
}

module.exports = {
  SLOT_HASHES_SYSVAR_ID,
  SYSVAR_PROGRAM_ID,
  parseSlotHashesAccount,
  verifySlotHashesEvidence
};
