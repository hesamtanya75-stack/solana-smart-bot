"use strict";

const { createHash } = require("node:crypto");

const RAYDIUM_CPMM_PROGRAM_ID = "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C";
const POOL_STATE_LEN = 637;
const AMM_CONFIG_LEN = 236;
const POOL_STATE_DISCRIMINATOR = createHash("sha256").update("account:PoolState").digest().subarray(0, 8);
const AMM_CONFIG_DISCRIMINATOR = createHash("sha256").update("account:AmmConfig").digest().subarray(0, 8);
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58Encode(bytes) {
  let n = BigInt("0x" + Buffer.from(bytes).toString("hex") || "0");
  if (bytes.length === 0) return "";
  let out = "";
  while (n > 0n) { const r = Number(n % 58n); n /= 58n; out = B58[r] + out; }
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  return "1".repeat(zeros) + out;
}

function decodeAccount(info, label, expectedOwner, expectedLength, discriminator) {
  if (!info || typeof info !== "object" || Array.isArray(info)) throw new Error(label + " RPC account is missing");
  if (info.owner !== expectedOwner) throw new Error(label + " owner does not match canonical Raydium CPMM program");
  if (info.executable !== false) throw new Error(label + " executable flag is invalid");
  if (!Array.isArray(info.data) || info.data.length !== 2 || info.data[1] !== "base64" ||
      typeof info.data[0] !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(info.data[0])) {
    throw new Error(label + " data must be canonical base64");
  }
  const data = Buffer.from(info.data[0], "base64");
  if (data.toString("base64") !== info.data[0]) throw new Error(label + " base64 encoding is non-canonical");
  if (data.length !== expectedLength) throw new Error(label + " account data length mismatch");
  if (!data.subarray(0, 8).equals(discriminator)) throw new Error(label + " Anchor discriminator mismatch");
  return data;
}

function isCanonicalPubkey(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44 || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) return false;
  let n = 0n;
  for (const char of value) n = n * 58n + BigInt(B58.indexOf(char));
  let hex = n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = n === 0n ? Buffer.alloc(0) : Buffer.from(hex, "hex");
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros++;
  const decoded = Buffer.concat([Buffer.alloc(zeros), body]);
  return decoded.length === 32 && base58Encode(decoded) === value;
}

function readPubkey(data, offset) { return base58Encode(data.subarray(offset, offset + 32)); }
function readU64(data, offset) { return data.readBigUInt64LE(offset).toString(); }

function verifyRaydiumCpmmRawAccountEvidence(input) {
  try {
    if (!input || typeof input !== "object") throw new Error("CPMM evidence input is required");
    const { programId = RAYDIUM_CPMM_PROGRAM_ID, poolAddress, ammConfigAddress, poolAccountInfo, ammConfigAccountInfo, expected } = input;
    if (programId !== RAYDIUM_CPMM_PROGRAM_ID) throw new Error("unexpected CPMM program ID");
    if (!poolAddress || !ammConfigAddress || !expected || typeof expected !== "object") throw new Error("pool, AmmConfig, and expected identity fields are required");
    if (!isCanonicalPubkey(poolAddress) || !isCanonicalPubkey(ammConfigAddress)) throw new Error("pool or AmmConfig address is not a canonical 32-byte public key");

    const pool = decodeAccount(poolAccountInfo, "PoolState", programId, POOL_STATE_LEN, POOL_STATE_DISCRIMINATOR);
    const config = decodeAccount(ammConfigAccountInfo, "AmmConfig", programId, AMM_CONFIG_LEN, AMM_CONFIG_DISCRIMINATOR);

    const poolFields = {
      ammConfig: readPubkey(pool, 8),
      poolCreator: readPubkey(pool, 40),
      token0Vault: readPubkey(pool, 72),
      token1Vault: readPubkey(pool, 104),
      lpMint: readPubkey(pool, 136),
      token0Mint: readPubkey(pool, 168),
      token1Mint: readPubkey(pool, 200),
      token0Program: readPubkey(pool, 232),
      token1Program: readPubkey(pool, 264),
      observation: readPubkey(pool, 296),
      authBump: pool[328],
      status: pool[329],
      lpMintDecimals: pool[330],
      token0Decimals: pool[331],
      token1Decimals: pool[332],
      lpSupply: readU64(pool, 333),
      protocolFeesToken0: readU64(pool, 341),
      protocolFeesToken1: readU64(pool, 349),
      fundFeesToken0: readU64(pool, 357),
      fundFeesToken1: readU64(pool, 365),
      openTime: readU64(pool, 373),
      recentEpoch: readU64(pool, 381),
      creatorFeeOn: pool[389],
      enableCreatorFee: pool[390] === 1
    };
    if (poolFields.ammConfig !== ammConfigAddress) throw new Error("PoolState AmmConfig key does not match requested AmmConfig account");
    if (poolFields.creatorFeeOn > 2 || pool[390] > 1) throw new Error("PoolState creator fee enum or boolean is invalid");

    const configFields = {
      bump: config[8],
      disableCreatePool: config[9] === 1,
      index: config.readUInt16LE(10),
      tradeFeeRate: readU64(config, 12),
      protocolFeeRate: readU64(config, 20),
      fundFeeRate: readU64(config, 28),
      createPoolFee: readU64(config, 36),
      protocolOwner: readPubkey(config, 44),
      fundOwner: readPubkey(config, 76),
      creatorFeeRate: readU64(config, 108),
      creatorFeeShareRate: readU64(config, 116)
    };
    if (config[9] > 1) throw new Error("AmmConfig disable_create_pool boolean is invalid");

    const fieldMap = {
      ammConfig: ammConfigAddress,
      poolCreator: poolFields.poolCreator,
      token0Vault: poolFields.token0Vault,
      token1Vault: poolFields.token1Vault,
      lpMint: poolFields.lpMint,
      token0Mint: poolFields.token0Mint,
      token1Mint: poolFields.token1Mint,
      token0Program: poolFields.token0Program,
      token1Program: poolFields.token1Program,
      observation: poolFields.observation
    };
    for (const [key, actual] of Object.entries(fieldMap)) {
      if (!isCanonicalPubkey(expected[key])) throw new Error("CPMM expected " + key + " is not a canonical 32-byte public key");
      if (expected[key] !== actual) throw new Error("CPMM " + key + " does not match independently expected identity");
    }

    return Object.freeze({
      ok: true,
      reason: "raw CPMM PoolState and AmmConfig owners, lengths, discriminators, fields, and expected identities validated",
      source: "solana-json-rpc-account-bytes",
      programId,
      poolAddress,
      ammConfigAddress,
      poolStateLength: pool.length,
      ammConfigLength: config.length,
      poolFields: Object.freeze(poolFields),
      configFields: Object.freeze(configFields),
      executionApproved: false
    });
  } catch (error) {
    return { ok: false, reason: error?.message || "CPMM raw account evidence rejected", executionApproved: false };
  }
}

module.exports = {
  RAYDIUM_CPMM_PROGRAM_ID,
  POOL_STATE_LEN,
  AMM_CONFIG_LEN,
  verifyRaydiumCpmmRawAccountEvidence
};
