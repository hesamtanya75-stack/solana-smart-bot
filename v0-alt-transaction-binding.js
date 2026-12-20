"use strict";

const { verifyTrustedRpcEvidence } = require("./trusted-rpc-evidence-verifier.js");
const { ALT_PROGRAM_ID, verifyAltSnapshot } = require("./alt-snapshot-verifier.js");
const { verifySlotHashesEvidence } = require("./slot-hashes-evidence-verifier.js");

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const MAX_V0_TRANSACTION_BYTES = 1232;
const MAX_V0_SIGNATURES = 12;
const MAX_V0_ACCOUNT_KEYS = 64;
const MAX_V0_INSTRUCTIONS = 64;

function fail(reason) {
  return Object.freeze({ ok: false, reason: String(reason || "V0 ALT binding rejected") });
}

function readShortVec(bytes, state) {
  let value = 0;
  let shift = 0;
  for (let i = 0; i < 3; i++) {
    if (state.offset >= bytes.length) throw new Error("truncated V0 compact length");
    const byte = bytes[state.offset++];
    value += (byte & 0x7f) * (2 ** shift);
    if ((byte & 0x80) === 0) {
      if (i > 0 && (byte & 0x7f) === 0) throw new Error("non-canonical V0 compact length");
      if (value > 65535) throw new Error("V0 compact length exceeds u16");
      return value;
    }
    shift += 7;
  }
  throw new Error("invalid V0 compact length");
}

function readBytes(bytes, state, length) {
  if (!Number.isSafeInteger(length) || length < 0 || state.offset + length > bytes.length) {
    throw new Error("truncated V0 transaction");
  }
  const result = bytes.subarray(state.offset, state.offset + length);
  state.offset += length;
  return result;
}

function decodeBase64(value) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("V0 transaction must be canonical base64");
  }
  if (value.length > Math.ceil(MAX_V0_TRANSACTION_BYTES / 3) * 4) {
    throw new Error("V0 transaction exceeds the 1232-byte maximum");
  }
  if (value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("V0 transaction must be canonical base64");
  }
  const binary = atob(value);
  if (binary.length > MAX_V0_TRANSACTION_BYTES) throw new Error("V0 transaction exceeds the 1232-byte maximum");
  if (btoa(binary) !== value) throw new Error("V0 transaction base64 is not canonical");
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

function encodeBase58(bytes) {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  let number = 0n;
  for (const byte of bytes) number = (number << 8n) + BigInt(byte);
  let output = "";
  while (number > 0n) {
    const remainder = Number(number % 58n);
    output = BASE58[remainder] + output;
    number /= 58n;
  }
  return "1".repeat(zeros) + output;
}

function parseV0Transaction(transactionBase64) {
  const bytes = decodeBase64(transactionBase64);
  const state = { offset: 0 };
  const signatureCount = readShortVec(bytes, state);
  if (signatureCount < 1 || signatureCount > MAX_V0_SIGNATURES) throw new Error("V0 signature count exceeds the runtime limit of 12");
  const signatureSlots = readBytes(bytes, state, signatureCount * 64);
  if (signatureSlots.some(byte => byte !== 0)) {
    throw new Error("V0 transaction signature slots must be empty before signing");
  }

  const messageStart = state.offset;
  const prefix = readBytes(bytes, state, 1)[0];
  if (prefix !== 0x80) throw new Error("transaction is not a version-0 message");
  const header = readBytes(bytes, state, 3);
  if (header[0] !== signatureCount || header[0] < 1 ||
      header[1] > header[0]) {
    throw new Error("V0 message header does not match signature slots");
  }

  const staticKeyCount = readShortVec(bytes, state);
  if (staticKeyCount < header[0] || staticKeyCount > MAX_V0_ACCOUNT_KEYS ||
      header[2] > staticKeyCount - header[0]) {
    throw new Error("invalid V0 static account key count");
  }
  const staticKeys = [];
  const staticKeySet = new Set();
  for (let i = 0; i < staticKeyCount; i++) {
    const key = encodeBase58(readBytes(bytes, state, 32));
    if (staticKeySet.has(key)) throw new Error("duplicate static account key in V0 message");
    staticKeySet.add(key);
    staticKeys.push(key);
  }
  readBytes(bytes, state, 32); // recent blockhash

  const instructionCount = readShortVec(bytes, state);
  if (instructionCount < 1 || instructionCount > MAX_V0_INSTRUCTIONS) {
    throw new Error("V0 message must contain between 1 and 64 compiled instructions");
  }
  const instructions = [];
  for (let i = 0; i < instructionCount; i++) {
    const programIdIndex = readBytes(bytes, state, 1)[0];
    const accountCount = readShortVec(bytes, state);
    if (accountCount > 256) throw new Error("too many V0 instruction account indexes");
    const accountIndexes = Array.from(readBytes(bytes, state, accountCount));
    const dataLength = readShortVec(bytes, state);
    const data = readBytes(bytes, state, dataLength);
    instructions.push(Object.freeze({
      programIdIndex,
      accountIndexes: Object.freeze(accountIndexes),
      dataBase64: btoa(String.fromCharCode(...data))
    }));
  }

  const lookupCount = readShortVec(bytes, state);
  if (lookupCount < 1 || lookupCount > 64) throw new Error("V0 message must contain between 1 and 64 ALT lookups");
  const lookups = [];
  const seenTables = new Set();
  for (let i = 0; i < lookupCount; i++) {
    const tableKey = encodeBase58(readBytes(bytes, state, 32));
    if (seenTables.has(tableKey)) throw new Error("duplicate ALT table descriptor in V0 message");
    seenTables.add(tableKey);
    const writableCount = readShortVec(bytes, state);
    const writableIndexes = Array.from(readBytes(bytes, state, writableCount));
    const readonlyCount = readShortVec(bytes, state);
    const readonlyIndexes = Array.from(readBytes(bytes, state, readonlyCount));
    const selected = writableIndexes.concat(readonlyIndexes);
    if (new Set(selected).size !== selected.length) {
      throw new Error("duplicate writable or readonly index in ALT descriptor");
    }
    lookups.push(Object.freeze({
      tableKey,
      writableIndexes: Object.freeze(writableIndexes),
      readonlyIndexes: Object.freeze(readonlyIndexes)
    }));
  }

  if (state.offset !== bytes.length) throw new Error("trailing bytes after V0 message");
  const messageBytes = bytes.slice(messageStart);
  if (!globalThis.crypto?.subtle) throw new Error("WebCrypto SHA-256 is unavailable");
  return { messageBytes, lookups, staticKeys, instructions, signatureCount, header };
}

async function bindV0TransactionAltSnapshots({
  transactionBase64,
  altEvidenceByPubkey,
  slotHashesEvidence,
  rpcPolicy,
  evaluationSlot,
  nowMs,
  maxSnapshotAgeSlots = 32,
  maxObservedAgeMs = 60_000,
  maxSlotSkew = 2
} = {}) {
  try {
    if (!Number.isSafeInteger(evaluationSlot) || evaluationSlot < 0) {
      throw new Error("V0 ALT evaluation slot is invalid");
    }
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
      throw new Error("V0 ALT evidence clock is invalid");
    }
    if (!altEvidenceByPubkey || typeof altEvidenceByPubkey !== "object" ||
        Array.isArray(altEvidenceByPubkey)) {
      throw new Error("ALT RPC evidence map is required");
    }

    const parsed = parseV0Transaction(transactionBase64);
    for (const lookup of parsed.lookups) {
      if (!Array.isArray(altEvidenceByPubkey[lookup.tableKey])) {
        throw new Error("missing Trusted RPC evidence for ALT table " + lookup.tableKey);
      }
    }
    const messageHash = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", parsed.messageBytes));
    const messageHashBase64 = btoa(String.fromCharCode(...messageHash));
    const bindings = [];
    const verifiedAltAccounts = [];

    for (const lookup of parsed.lookups) {
      const evidence = altEvidenceByPubkey[lookup.tableKey];
      if (!Array.isArray(evidence)) {
        throw new Error("missing Trusted RPC evidence for ALT table " + lookup.tableKey);
      }
      const trusted = await verifyTrustedRpcEvidence({
        evidence,
        policy: rpcPolicy,
        expectedRequest: {
          method: "getAccountInfo",
          params: {
            pubkey: lookup.tableKey,
            encoding: "base64",
            commitment: "finalized"
          },
          minContextSlot: evaluationSlot
        },
        nowMs,
        maxObservedAgeMs,
        maxSlotSkew
      });
      if (!trusted.ok) throw new Error("ALT RPC evidence rejected: " + trusted.reason);
      if (trusted.accountPubkey !== lookup.tableKey) {
        throw new Error("ALT evidence account does not match the transaction lookup key");
      }
      if (trusted.minContextSlot !== evaluationSlot || trusted.maxContextSlot !== evaluationSlot) {
        throw new Error("ALT RPC quorum context does not exactly match the evaluation slot");
      }

      verifiedAltAccounts.push({ lookup, trusted });

    }

    const verifiedSlotHashes = await verifySlotHashesEvidence({
      evidence: slotHashesEvidence,
      policy: rpcPolicy,
      nowMs,
      minContextSlot: evaluationSlot,
      maxObservedAgeMs,
      maxSlotSkew
    });
    if (!verifiedSlotHashes.ok) throw new Error("SlotHashes evidence rejected: " + verifiedSlotHashes.reason);

    const loadedWritableKeys = [];
    const loadedReadonlyKeys = [];
    for (const { lookup, trusted } of verifiedAltAccounts) {
      const snapshot = verifyAltSnapshot({
        accountOwner: trusted.accountOwner,
        accountDataBase64: trusted.accountDataBase64,
        contextSlot: trusted.maxContextSlot,
        evaluationSlot,
        slotHashes: verifiedSlotHashes.slots,
        maxSnapshotAgeSlots,
        writableIndexes: lookup.writableIndexes,
        readonlyIndexes: lookup.readonlyIndexes
      });
      if (!snapshot.ok) throw new Error("ALT snapshot rejected: " + snapshot.reason);
      if (snapshot.owner !== ALT_PROGRAM_ID) throw new Error("ALT snapshot owner mismatch");
      const resolvedWritable = snapshot.writableAddresses.map(item =>
        encodeBase58(decodeBase64(item.addressBytesBase64))
      );
      const resolvedReadonly = snapshot.readonlyAddresses.map(item =>
        encodeBase58(decodeBase64(item.addressBytesBase64))
      );
      loadedWritableKeys.push(...resolvedWritable);
      loadedReadonlyKeys.push(...resolvedReadonly);
      bindings.push(Object.freeze({
        tableKey: lookup.tableKey,
        messageHashBase64,
        contextSlot: snapshot.contextSlot,
        evaluationSlot: snapshot.evaluationSlot,
        active: snapshot.active,
        writableIndexes: lookup.writableIndexes,
        readonlyIndexes: lookup.readonlyIndexes,
        writableAddresses: snapshot.writableAddresses,
        readonlyAddresses: snapshot.readonlyAddresses
      }));
    }

    const resolvedAccountKeys = parsed.staticKeys.concat(loadedWritableKeys, loadedReadonlyKeys);
    if (resolvedAccountKeys.length > MAX_V0_ACCOUNT_KEYS) throw new Error("resolved V0 account key count exceeds the runtime limit of 64");
    if (new Set(resolvedAccountKeys).size !== resolvedAccountKeys.length) {
      throw new Error("duplicate account key after V0 ALT resolution");
    }
    for (const instruction of parsed.instructions) {
      if (instruction.programIdIndex >= resolvedAccountKeys.length ||
          instruction.accountIndexes.some(index => index >= resolvedAccountKeys.length)) {
        throw new Error("V0 compiled instruction account index is out of range");
      }
    }

    return Object.freeze({
      ok: true,
      reason: "ok",
      transactionVersion: 0,
      messageHashBase64,
      accountKeyCount: resolvedAccountKeys.length,
      resolvedAccountKeys: Object.freeze(resolvedAccountKeys),
      instructions: Object.freeze(parsed.instructions),
      lookupCount: bindings.length,
      slotHashesContextSlot: verifiedSlotHashes.minContextSlot,
      slotHashesEntryCount: verifiedSlotHashes.entryCount,
      bindings: Object.freeze(bindings)
    });
  } catch (error) {
    return fail(error?.message || error);
  }
}

module.exports = { parseV0Transaction, bindV0TransactionAltSnapshots };
