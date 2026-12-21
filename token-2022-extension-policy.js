"use strict";

/*
 * Read-only Token-2022 TLV decoder for V29 evidence work.
 * This module is deliberately NOT wired to signing, submission, or approval.
 * Unknown extensions are surfaced as unsupported; callers must fail closed.
 */
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const BASE_MINT_LEN = 82;
const BASE_ACCOUNT_LEN = 165;
const ACCOUNT_TYPE_OFFSET = 165;
const TLV_OFFSET = 166;
const ACCOUNT_TYPE_MINT = 1;
const ACCOUNT_TYPE_TOKEN = 2;
const EXT_TRANSFER_FEE_CONFIG = 1;
const EXT_TRANSFER_FEE_AMOUNT = 2;
const verifiedTransferFeeConfigs = new WeakSet();

function fail(reason) {
  return Object.freeze({ ok: false, supported: false, reason: String(reason) });
}

function asBytes(data) {
  if (data instanceof Uint8Array) return Uint8Array.from(data);
  if (Buffer.isBuffer(data)) return Uint8Array.from(data);
  throw new Error("account data must be a Uint8Array");
}

function readU64LE(bytes, offset) {
  if (offset < 0 || offset + 8 > bytes.length) throw new Error("u64 field is truncated");
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(offset, true);
}

function readU16LE(bytes, offset) {
  if (offset < 0 || offset + 2 > bytes.length) throw new Error("u16 field is truncated");
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, true);
}

function parseTlv(bytes, kind) {
  const minimum = kind === "mint" ? BASE_MINT_LEN : BASE_ACCOUNT_LEN;
  const expectedType = kind === "mint" ? ACCOUNT_TYPE_MINT : ACCOUNT_TYPE_TOKEN;
  if (kind !== "mint" && kind !== "account") throw new Error("kind must be mint or account");
  if (bytes.length < minimum) throw new Error("account data is shorter than its base layout");
  if (bytes.length === minimum) return [];
  if (bytes.length < TLV_OFFSET) throw new Error("extended Token-2022 account data is shorter than the base/type header");
  if (kind === "mint") {
    for (let i = BASE_MINT_LEN; i < ACCOUNT_TYPE_OFFSET; i++) {
      if (bytes[i] !== 0) throw new Error("mint padding before AccountType is nonzero");
    }
  }
  if (bytes[ACCOUNT_TYPE_OFFSET] !== expectedType) throw new Error("Token-2022 AccountType does not match requested kind");

  const entries = [];
  let offset = TLV_OFFSET;
  while (offset < bytes.length) {
    const remaining = bytes.length - offset;
    if (remaining < 4) {
      if (bytes.slice(offset).every(value => value === 0)) break;
      throw new Error("truncated TLV header");
    }
    const type = readU16LE(bytes, offset);
    const length = readU16LE(bytes, offset + 2);
    if (type === 0) {
      if (!bytes.slice(offset).every(value => value === 0)) throw new Error("nonzero bytes follow TLV terminator");
      break;
    }
    const valueStart = offset + 4;
    const valueEnd = valueStart + length;
    if (valueEnd > bytes.length) throw new Error("TLV value exceeds account data length");
    if (entries.some(entry => entry.type === type)) throw new Error("duplicate Token-2022 extension type");
    entries.push(Object.freeze({ type, length, value: bytes.slice(valueStart, valueEnd) }));
    offset = valueEnd;
  }
  return entries;
}

function decodeTransferFeeConfig(value) {
  if (value.length !== 108) throw new Error("TransferFeeConfig must be exactly 108 bytes");
  const older = {
    epoch: readU64LE(value, 72).toString(),
    maximumFee: readU64LE(value, 80).toString(),
    basisPoints: readU16LE(value, 88)
  };
  const newer = {
    epoch: readU64LE(value, 90).toString(),
    maximumFee: readU64LE(value, 98).toString(),
    basisPoints: readU16LE(value, 106)
  };
  if (older.basisPoints > 10000 || newer.basisPoints > 10000) {
    throw new Error("TransferFeeConfig basis points exceed 10000");
  }
  const config = Object.freeze({
    configAuthorityHex: Buffer.from(value.slice(0, 32)).toString("hex"),
    withdrawAuthorityHex: Buffer.from(value.slice(32, 64)).toString("hex"),
    withheldAmount: readU64LE(value, 64).toString(),
    older: Object.freeze(older),
    newer: Object.freeze(newer)
  });
  verifiedTransferFeeConfigs.add(config);
  return config;
}

function decodeToken2022Account({ owner, data, kind } = {}) {
  try {
    if (owner !== TOKEN_2022_PROGRAM_ID) throw new Error("account owner is not the canonical Token-2022 program");
    const bytes = asBytes(data);
    const entries = parseTlv(bytes, kind);
    const extensions = [];
    let transferFeeConfig = null;
    let transferFeeAmount = null;
    const unsupported = [];

    for (const entry of entries) {
      if (kind === "mint" && entry.type === EXT_TRANSFER_FEE_CONFIG) {
        transferFeeConfig = decodeTransferFeeConfig(entry.value);
        extensions.push(Object.freeze({ type: entry.type, name: "TransferFeeConfig", length: entry.length }));
      } else if (kind === "account" && entry.type === EXT_TRANSFER_FEE_AMOUNT) {
        if (entry.length !== 8) throw new Error("TransferFeeAmount must be exactly 8 bytes");
        transferFeeAmount = readU64LE(entry.value, 0).toString();
        extensions.push(Object.freeze({ type: entry.type, name: "TransferFeeAmount", length: entry.length }));
      } else {
        unsupported.push(entry.type);
        extensions.push(Object.freeze({ type: entry.type, name: "Unsupported", length: entry.length }));
      }
    }

    return Object.freeze({
      ok: true,
      supported: unsupported.length === 0,
      reason: unsupported.length === 0 ? "Token-2022 TLV parsed; all present extensions are recognized by this evidence module" : "Token-2022 TLV parsed, but unsupported extension types are present",
      kind,
      accountDataLength: bytes.length,
      extensions: Object.freeze(extensions),
      unsupportedExtensionTypes: Object.freeze(unsupported),
      transferFeeConfig,
      transferFeeAmount
    });
  } catch (error) {
    return fail(error?.message || "Token-2022 account evidence rejected");
  }
}

function calculateTransferFee({ amount, epoch, config } = {}) {
  try {
    if (!config || typeof config !== "object" || !verifiedTransferFeeConfigs.has(config)) {
      throw new Error("verified TransferFeeConfig decoded from Token-2022 mint evidence is required");
    }
    if (typeof amount !== "string" || !/^(0|[1-9][0-9]*)$/.test(amount)) throw new Error("amount must be a canonical unsigned decimal string");
    if (typeof epoch !== "string" || !/^(0|[1-9][0-9]*)$/.test(epoch)) throw new Error("epoch must be a canonical unsigned decimal string");
    const gross = BigInt(amount);
    const currentEpoch = BigInt(epoch);
    if (gross > 0xffffffffffffffffn) throw new Error("amount exceeds u64");
    const schedule = currentEpoch >= BigInt(config.newer.epoch) ? config.newer : config.older;
    const bps = BigInt(schedule.basisPoints);
    const maximumFee = BigInt(schedule.maximumFee);
    if (bps > 10000n || maximumFee > 0xffffffffffffffffn) throw new Error("transfer fee configuration is out of range");
    const proportional = bps === 0n ? 0n : (gross * bps + 9999n) / 10000n;
    const fee = proportional > maximumFee ? maximumFee : proportional;
    return Object.freeze({
      ok: true,
      grossAmount: gross.toString(),
      feeAmount: fee.toString(),
      netAmount: (gross - fee).toString(),
      basisPoints: Number(bps),
      maximumFee: maximumFee.toString(),
      appliedEpoch: schedule.epoch
    });
  } catch (error) {
    return fail(error?.message || "transfer fee calculation rejected");
  }
}

module.exports = {
  TOKEN_2022_PROGRAM_ID,
  decodeToken2022Account,
  calculateTransferFee
};
