"use strict";

const METEORA_DLMM_PROGRAM_ID = "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo";
const SOURCE_REPOSITORY = "MeteoraAg/dlmm-sdk";
const SOURCE_COMMIT = "d495a3238c740ad40cee668d126efde19a769b8c";
const IDL_VERSION = "0.13.1";
const ACCOUNT_LENGTH = 904;
const ACCOUNT_DISCRIMINATOR = Uint8Array.from([33, 11, 49, 98, 181, 101, 177, 13]);
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

// Absolute offsets include the 8-byte Anchor account discriminator.
// They are pinned to the IDL's bytemuck/repr(C) LbPair definition and
// cross-checked against the SDK's committed 904-byte binary fixture.
const OFFSETS = Object.freeze({
  pairType: 75,
  activeId: 76,
  binStep: 80,
  status: 82,
  requireBaseFactorSeed: 83,
  baseFactorSeed: 84,
  activationType: 86,
  creatorPoolOnOffControl: 87,
  tokenXMint: 88,
  tokenYMint: 120,
  reserveX: 152,
  reserveY: 184,
  protocolFee: 216,
  rewardInfos: 264,
  oracle: 552,
  binArrayBitmap: 584,
  lastUpdatedAt: 712,
  preActivationSwapAddress: 752,
  baseKey: 784,
  activationPoint: 816,
  preActivationDuration: 824,
  creator: 848,
  tokenMintXProgramFlag: 880,
  tokenMintYProgramFlag: 881,
  version: 882
});

function publicKeyString(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32) throw Error("Meteora public key bytes invalid");
  let zeroes = 0;
  while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes++;
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  let encoded = "";
  while (value > 0n) {
    const digit = Number(value % 58n);
    encoded = BASE58[digit] + encoded;
    value /= 58n;
  }
  return "1".repeat(zeroes) + encoded;
}

function readKey(bytes, offset) {
  return publicKeyString(bytes.subarray(offset, offset + 32));
}

function decodeBase64(data) {
  if (!Array.isArray(data) || data.length !== 2 || data[1] !== "base64" ||
      typeof data[0] !== "string" ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data[0])) {
    throw Error("Meteora LbPair account base64 data invalid");
  }
  const raw = atob(data[0]);
  if (btoa(raw) !== data[0]) throw Error("Meteora LbPair account base64 is non-canonical");
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}

function decodeMeteoraLbPairAccount({ accountAddress, accountInfo } = {}) {
  try {
    if (!accountInfo || accountInfo.owner !== METEORA_DLMM_PROGRAM_ID ||
        accountInfo.executable !== false ||
        !Number.isSafeInteger(accountInfo.lamports) || accountInfo.lamports <= 0) {
      throw Error("Meteora LbPair account owner or metadata invalid");
    }
    if (accountAddress !== undefined &&
        (typeof accountAddress !== "string" || accountAddress.length < 32 || accountAddress.length > 44)) {
      throw Error("Meteora LbPair account address invalid");
    }

    const bytes = decodeBase64(accountInfo.data);
    if (bytes.length !== ACCOUNT_LENGTH) throw Error("Meteora LbPair account length unsupported");
    for (let i = 0; i < ACCOUNT_DISCRIMINATOR.length; i++) {
      if (bytes[i] !== ACCOUNT_DISCRIMINATOR[i]) throw Error("Meteora LbPair discriminator mismatch");
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const pairType = bytes[OFFSETS.pairType];
    const status = bytes[OFFSETS.status];
    const tokenMintXProgramFlag = bytes[OFFSETS.tokenMintXProgramFlag];
    const tokenMintYProgramFlag = bytes[OFFSETS.tokenMintYProgramFlag];
    const version = bytes[OFFSETS.version];
    const tokenXMint = readKey(bytes, OFFSETS.tokenXMint);
    const tokenYMint = readKey(bytes, OFFSETS.tokenYMint);
    const reserveX = readKey(bytes, OFFSETS.reserveX);
    const reserveY = readKey(bytes, OFFSETS.reserveY);
    const oracle = readKey(bytes, OFFSETS.oracle);

    if (![0, 1, 2, 3].includes(pairType)) throw Error("Meteora LbPair pair type unsupported");
    if (![0, 1].includes(status)) throw Error("Meteora LbPair status unsupported");
    if (![0, 1].includes(tokenMintXProgramFlag) || ![0, 1].includes(tokenMintYProgramFlag)) {
      throw Error("Meteora LbPair token program flag unsupported");
    }
    if (version !== 1) throw Error("Meteora LbPair layout version unsupported");
    if (view.getUint16(OFFSETS.binStep, true) === 0) throw Error("Meteora LbPair bin step invalid");
    if (tokenXMint === "11111111111111111111111111111111" ||
        tokenYMint === "11111111111111111111111111111111" ||
        tokenXMint === tokenYMint) throw Error("Meteora LbPair mint pair invalid");
    if (reserveX === "11111111111111111111111111111111" ||
        reserveY === "11111111111111111111111111111111" ||
        reserveX === reserveY) throw Error("Meteora LbPair reserve pair invalid");

    return Object.freeze({
      ok: true,
      reason: "Pinned Meteora LbPair account owner, discriminator, fixed V1 layout, pair fields, mint keys, reserve keys, and token-program flags decoded; PDA and related-account verification are not implied",
      protocol: "meteora-dlmm",
      sourceRepository: SOURCE_REPOSITORY,
      sourceCommit: SOURCE_COMMIT,
      idlVersion: IDL_VERSION,
      accountAddress: accountAddress || null,
      programId: METEORA_DLMM_PROGRAM_ID,
      accountLength: bytes.length,
      accountOwnerVerified: true,
      discriminatorVerified: true,
      supportedLayoutVersion: version,
      pairType,
      activeId: view.getInt32(OFFSETS.activeId, true),
      binStep: view.getUint16(OFFSETS.binStep, true),
      status,
      requireBaseFactorSeed: bytes[OFFSETS.requireBaseFactorSeed] === 1,
      baseFactorSeed: view.getUint16(OFFSETS.baseFactorSeed, true),
      activationType: bytes[OFFSETS.activationType],
      tokenXMint,
      tokenYMint,
      reserveX,
      reserveY,
      oracle,
      tokenMintXProgramFlag,
      tokenMintYProgramFlag,
      poolPdaVerified: false,
      reservePdasVerified: false,
      mintAccountsVerified: false,
      reserveAccountsVerified: false,
      transactionTimeStateVerified: false,
      poolIdentityVerified: false,
      executionApproval: "BLOCKED"
    });
  } catch (error) {
    return Object.freeze({
      ok: false,
      reason: error?.message || "Meteora LbPair account rejected",
      poolIdentityVerified: false,
      executionApproval: "BLOCKED"
    });
  }
}

module.exports = Object.freeze({
  METEORA_DLMM_PROGRAM_ID,
  SOURCE_REPOSITORY,
  SOURCE_COMMIT,
  IDL_VERSION,
  ACCOUNT_LENGTH,
  ACCOUNT_DISCRIMINATOR,
  OFFSETS,
  decodeMeteoraLbPairAccount
});
