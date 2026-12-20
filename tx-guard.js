"use strict";

/*
 * tx-guard.js
 * Standalone, fail-closed guard for an unsigned Solana transaction immediately
 * before a caller's signing operation. No signing, RPC, network, KV or Worker
 * state access occurs here.
 */

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function fail(reason) {
  return { ok: false, reason: String(reason || "transaction rejected") };
}

function deepFreeze(value, seen = new Set()) {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) {
    const child = value[key];
    deepFreeze(child, seen);
  }
  return Object.freeze(value);
}

function decodeBase58(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) throw new Error("invalid public key");
  let number = 0n;
  for (const char of value) {
    const digit = BASE58_ALPHABET.indexOf(char);
    if (digit < 0) throw new Error("invalid public key");
    number = number * 58n + BigInt(digit);
  }
  let hex = number.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? [] : hex.match(/.{2}/g).map(part => parseInt(part, 16));
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros++;
  const bytes = new Uint8Array(zeros + body.length);
  bytes.set(body, zeros);
  if (bytes.length !== 32) throw new Error("public key must decode to 32 bytes");
  return bytes;
}

function encodeBase58(bytes) {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  let number = 0n;
  for (const byte of bytes) number = (number << 8n) + BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    const remainder = Number(number % 58n);
    encoded = BASE58_ALPHABET[remainder] + encoded;
    number /= 58n;
  }
  return "1".repeat(zeros) + encoded;
}

function cloneAndFreezeConfig(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("config must be an object");
  const walletPublicKey = String(input.walletPublicKey || "");
  decodeBase58(walletPublicKey);
  const systemProgramId = String(input.systemProgramId || "");
  decodeBase58(systemProgramId);

  if (!Array.isArray(input.allowedProgramIds) || input.allowedProgramIds.length === 0) {
    throw new Error("allowedProgramIds must be a non-empty configured array");
  }
  if (!Array.isArray(input.expectedSwapAccounts)) throw new Error("expectedSwapAccounts must be an array");

  const allowedProgramIds = [...new Set(input.allowedProgramIds.map(value => {
    const key = String(value);
    decodeBase58(key);
    return key;
  }))];
  const expectedSwapAccounts = [...new Set(input.expectedSwapAccounts.map(value => {
    const key = String(value);
    decodeBase58(key);
    return key;
  }))];

  const maxInstructions = input.maxInstructions === undefined ? 32 : input.maxInstructions;
  if (!Number.isInteger(maxInstructions) || maxInstructions < 1 || maxInstructions > 256) {
    throw new Error("maxInstructions must be an integer from 1 to 256");
  }
  const maxTransactionBytes = input.maxTransactionBytes === undefined ? 1232 : input.maxTransactionBytes;
  if (!Number.isInteger(maxTransactionBytes) || maxTransactionBytes < 1 || maxTransactionBytes > 1232) {
    throw new Error("maxTransactionBytes must be an integer from 1 to 1232");
  }

  const addressLookupTables = {};
  if (input.addressLookupTables !== undefined) {
    if (!input.addressLookupTables || typeof input.addressLookupTables !== "object" || Array.isArray(input.addressLookupTables)) {
      throw new Error("addressLookupTables must be an object");
    }
    for (const [tableKey, entry] of Object.entries(input.addressLookupTables)) {
      decodeBase58(tableKey);
      if (!entry || typeof entry !== "object") throw new Error("invalid address lookup table config");
      const writableAddresses = entry.writableAddresses || [];
      const readonlyAddresses = entry.readonlyAddresses || [];
      if (!Array.isArray(writableAddresses) || !Array.isArray(readonlyAddresses)) {
        throw new Error("lookup table addresses must be arrays");
      }
      addressLookupTables[tableKey] = {
        writableAddresses: writableAddresses.map(key => { const s = String(key); decodeBase58(s); return s; }),
        readonlyAddresses: readonlyAddresses.map(key => { const s = String(key); decodeBase58(s); return s; })
      };
    }
  }

  return deepFreeze({
    walletPublicKey,
    systemProgramId,
    allowedProgramIds,
    expectedSwapAccounts,
    maxInstructions,
    maxTransactionBytes,
    addressLookupTables
  });
}

function readShortVec(bytes, state) {
  let value = 0;
  let shift = 0;
  for (let i = 0; i < 3; i++) {
    if (state.offset >= bytes.length) throw new Error("truncated compact length");
    const byte = bytes[state.offset++];
    value += (byte & 0x7f) * (2 ** shift);
    if ((byte & 0x80) === 0) {
      if (i > 0 && (byte & 0x7f) === 0) throw new Error("non-canonical compact length");
      if (value > 65535) throw new Error("compact length exceeds u16");
      return value;
    }
    shift += 7;
  }
  throw new Error("invalid compact length");
}

function readBytes(bytes, state, count) {
  if (!Number.isSafeInteger(count) || count < 0 || state.offset + count > bytes.length) {
    throw new Error("truncated transaction");
  }
  const result = bytes.subarray(state.offset, state.offset + count);
  state.offset += count;
  return result;
}

function decodeBase64(value) {
  if (typeof value !== "string" || value.length === 0 ||
      value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("transaction must be canonical base64");
  }
  const binary = atob(value);
  if (btoa(binary) !== value) throw new Error("transaction base64 is not canonical");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function parseTransaction(bytes, config) {
  const state = { offset: 0 };
  const signatureCount = readShortVec(bytes, state);
  if (signatureCount < 1 || signatureCount > 64) throw new Error("invalid signature count");
  const signatureSlots = readBytes(bytes, state, signatureCount * 64);
  // The guard is called before the wallet signs. Reject partially signed or
  // pre-signed payloads so the signer cannot silently endorse another party's
  // signature context.
  if (signatureSlots.some(byte => byte !== 0)) {
    throw new Error("transaction signature slots must be empty before signing");
  }

  const firstMessageByte = readBytes(bytes, state, 1)[0];
  let version = "legacy";
  let numRequiredSignatures;
  let numReadonlySignedAccounts;
  let numReadonlyUnsignedAccounts;

  if ((firstMessageByte & 0x80) !== 0) {
    const messageVersion = firstMessageByte & 0x7f;
    if (messageVersion !== 0) throw new Error("unsupported message version");
    // V0 messages require canonical, freshness-checked on-chain ALT snapshots.
    // The current config shape cannot prove table ownership, slot freshness,
    // deactivation state, or the single canonical address-index mapping.
    // Fail closed rather than trusting caller-supplied writable/readonly arrays.
    throw new Error("versioned transactions are disabled until verified ALT snapshot validation is implemented");
    /* istanbul ignore next */
    version = 0;
    const header = readBytes(bytes, state, 3);
    numRequiredSignatures = header[0];
    numReadonlySignedAccounts = header[1];
    numReadonlyUnsignedAccounts = header[2];
  } else {
    const header = new Uint8Array(3);
    header[0] = firstMessageByte;
    header.set(readBytes(bytes, state, 2), 1);
    numRequiredSignatures = header[0];
    numReadonlySignedAccounts = header[1];
    numReadonlyUnsignedAccounts = header[2];
  }

  if (numRequiredSignatures !== signatureCount || numRequiredSignatures !== 1 ||
      numReadonlySignedAccounts !== 0) {
    throw new Error("transaction must require only the dedicated writable fee-payer signature");
  }

  const staticKeyCount = readShortVec(bytes, state);
  if (staticKeyCount < numRequiredSignatures || staticKeyCount > 256 ||
      numReadonlyUnsignedAccounts > staticKeyCount - numRequiredSignatures) {
    throw new Error("invalid static account count or readonly unsigned account count");
  }
  const staticKeys = [];
  for (let i = 0; i < staticKeyCount; i++) staticKeys.push(encodeBase58(readBytes(bytes, state, 32)));
  const feePayer = staticKeys[0];
  const staticWritableKeys = staticKeys.filter((_, index) =>
    index < staticKeyCount - numReadonlyUnsignedAccounts
  );

  readBytes(bytes, state, 32); // recent blockhash
  const instructionCount = readShortVec(bytes, state);
  if (instructionCount < 1) throw new Error("transaction must contain at least one instruction");
  if (instructionCount > config.maxInstructions) throw new Error("instruction count exceeds configured maximum");

  const instructions = [];
  for (let i = 0; i < instructionCount; i++) {
    const programIdIndex = readBytes(bytes, state, 1)[0];
    const accountCount = readShortVec(bytes, state);
    if (accountCount > 256) throw new Error("instruction account count is invalid");
    const accountIndexes = Array.from(readBytes(bytes, state, accountCount));
    const dataLength = readShortVec(bytes, state);
    const data = new Uint8Array(readBytes(bytes, state, dataLength));
    instructions.push({ programIdIndex, accountIndexes, data });
  }

  const loadedWritable = [];
  const loadedReadonly = [];
  if (version === 0) {
    const lookupCount = readShortVec(bytes, state);
    if (lookupCount > 64) throw new Error("too many address table lookups");
    for (let i = 0; i < lookupCount; i++) {
      const tableKey = encodeBase58(readBytes(bytes, state, 32));
      const writableIndexes = Array.from(readBytes(bytes, state, readShortVec(bytes, state)));
      const readonlyIndexes = Array.from(readBytes(bytes, state, readShortVec(bytes, state)));
      const table = config.addressLookupTables[tableKey];
      if (!table) throw new Error("address lookup table is not resolved by trusted config");
      for (const index of writableIndexes) {
        if (!table.writableAddresses[index]) throw new Error("writable lookup index is out of range");
        loadedWritable.push(table.writableAddresses[index]);
      }
      for (const index of readonlyIndexes) {
        if (!table.readonlyAddresses[index]) throw new Error("readonly lookup index is out of range");
        loadedReadonly.push(table.readonlyAddresses[index]);
      }
    }
  }

  if (state.offset !== bytes.length) throw new Error("trailing transaction bytes");
  const accountKeys = staticKeys.concat(loadedWritable, loadedReadonly);
  for (const instruction of instructions) {
    if (instruction.programIdIndex >= accountKeys.length ||
        instruction.accountIndexes.some(index => index >= accountKeys.length)) {
      throw new Error("instruction account index is out of range");
    }
  }

  const writableAccounts = new Set(staticWritableKeys);
  return { feePayer, accountKeys, instructions, writableAccounts };
}

function readU32LE(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function inspectSystemInstruction(instruction, keys, writableAccounts, config) {
  const programId = keys[instruction.programIdIndex];
  if (programId !== config.systemProgramId) return null;
  const data = instruction.data;
  if (data.length < 4) throw new Error("malformed System Program instruction");
  const discriminator = readU32LE(data, 0);
  let sourceIndex;
  let destinationIndex;

  if (discriminator === 2) {
    if (data.length !== 12 || instruction.accountIndexes.length !== 2) {
      throw new Error("malformed System Program transfer");
    }
    sourceIndex = instruction.accountIndexes[0];
    destinationIndex = instruction.accountIndexes[1];
  } else if (discriminator === 11) {
    if (instruction.accountIndexes.length !== 3 || data.length < 52) {
      throw new Error("malformed System Program transfer-with-seed");
    }
    let seedLength = 0n;
    for (let i = 0; i < 8; i++) seedLength |= BigInt(data[12 + i]) << (8n * BigInt(i));
    if (seedLength > 32n) throw new Error("malformed transfer-with-seed data");
    const expectedLength = 4 + 8 + 8 + Number(seedLength) + 32;
    if (expectedLength !== data.length) throw new Error("malformed transfer-with-seed data");
    sourceIndex = instruction.accountIndexes[0];
    destinationIndex = instruction.accountIndexes[2];
  } else {
    if (instruction.accountIndexes.some(index => keys[index] === config.walletPublicKey)) {
      throw new Error("unrecognized System Program instruction references the wallet");
    }
    return null;
  }

  const source = keys[sourceIndex];
  const destination = keys[destinationIndex];
  if (source !== config.walletPublicKey) {
    throw new Error("System Program SOL transfer source must be the configured wallet");
  }
  if (!writableAccounts.has(source) || !writableAccounts.has(destination)) {
    throw new Error("System Program transfer source and destination must be writable");
  }
  if (!config.expectedSwapAccounts.includes(destination)) {
    throw new Error("wallet SOL transfer destination is not an expected swap account");
  }
  return null;
}

function createTxGuardConfig(input) {
  return cloneAndFreezeConfig(input);
}

function guardJupiterTransaction(input) {
  try {
    const transactionBase64 = input?.transactionBase64;
    const config = input?.config;
    const safeConfig = cloneAndFreezeConfig(config);
    const bytes = decodeBase64(transactionBase64);
    if (bytes.length > safeConfig.maxTransactionBytes) throw new Error("transaction exceeds configured byte limit");
    const parsed = parseTransaction(bytes, safeConfig);

    if (parsed.feePayer !== safeConfig.walletPublicKey) throw new Error("fee payer does not match configured wallet");

    for (const instruction of parsed.instructions) {
      const programId = parsed.accountKeys[instruction.programIdIndex];
      if (parsed.writableAccounts.has(programId)) {
        throw new Error("instruction program account must be readonly");
      }
      if (!safeConfig.allowedProgramIds.includes(programId)) {
        throw new Error("unknown program is not in the configured allowlist");
      }
      // The account allowlist is independent from the program allowlist.
      // Only the wallet, an explicitly allowed program ID, or an account
      // pinned in trusted config may be referenced by an instruction.
      for (const index of instruction.accountIndexes) {
        const account = parsed.accountKeys[index];
        if (account !== safeConfig.walletPublicKey &&
            !safeConfig.allowedProgramIds.includes(account) &&
            !safeConfig.expectedSwapAccounts.includes(account)) {
          throw new Error("instruction references an account outside the configured account allowlist");
        }
      }
      inspectSystemInstruction(instruction, parsed.accountKeys, parsed.writableAccounts, safeConfig);
    }

    return { ok: true, reason: "ok" };
  } catch (error) {
    let reason = "transaction rejected";
    try {
      if (typeof error?.message === "string" && error.message) reason = error.message;
    } catch {}
    return { ok: false, reason };
  }
}

module.exports = {
  createTxGuardConfig,
  guardJupiterTransaction
};
