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
      typeof data[0] !== "string") {
    throw Error("Meteora LbPair account base64 data invalid");
  }
  // RPC fixtures may wrap base64 across lines; normalize whitespace before
  // enforcing canonical base64 bytes.
  const normalized = data[0].replace(/\s+/g, "");
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(normalized)) {
    throw Error("Meteora LbPair account base64 data invalid");
  }
  const raw = atob(normalized);
  if (btoa(raw) !== normalized) throw Error("Meteora LbPair account base64 is non-canonical");
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}

function decodeMeteoraLbPairAccount(input = {}) {
  try {
    const { accountAddress, accountInfo } = input && typeof input === "object" ? input : {};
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


function publicKeyBytes(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) throw Error("Meteora public key string invalid");
  let number = 0n;
  for (const character of value) {
    const digit = BASE58.indexOf(character);
    if (digit < 0) throw Error("Meteora public key string invalid");
    number = number * 58n + BigInt(digit);
  }
  let hex = number.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? [] : hex.match(/.{2}/g).map(pair => parseInt(pair, 16));
  let zeroes = 0;
  while (zeroes < value.length && value[zeroes] === "1") zeroes++;
  const result = new Uint8Array(zeroes + body.length);
  result.set(body, zeroes);
  if (result.length !== 32) throw Error("Meteora public key must decode to 32 bytes");
  return result;
}

const FIELD_P = (1n << 255n) - 19n;
const modP = value => (value % FIELD_P + FIELD_P) % FIELD_P;
function powP(base, exponent) {
  let result = 1n;
  let value = modP(base);
  while (exponent > 0n) {
    if (exponent & 1n) result = modP(result * value);
    value = modP(value * value);
    exponent >>= 1n;
  }
  return result;
}
const EDWARDS_D = modP(-121665n * powP(121666n, FIELD_P - 2n));
const SQRT_MINUS_ONE = powP(2n, (FIELD_P - 1n) / 4n);

function isEd25519Point(bytes) {
  const encoded = Uint8Array.from(bytes);
  const sign = encoded[31] >>> 7;
  encoded[31] &= 127;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(encoded[i]);
  if (y >= FIELD_P) return false;
  const ySquared = modP(y * y);
  const xSquared = modP((ySquared - 1n) * powP(EDWARDS_D * ySquared + 1n, FIELD_P - 2n));
  let x = powP(xSquared, (FIELD_P + 3n) / 8n);
  if (modP(x * x - xSquared) !== 0n) x = modP(x * SQRT_MINUS_ONE);
  return modP(x * x - xSquared) === 0n && !(x === 0n && sign === 1);
}

async function createProgramAddress(seeds) {
  const programBytes = publicKeyBytes(METEORA_DLMM_PROGRAM_ID);
  const marker = new TextEncoder().encode("ProgramDerivedAddress");
  const total = seeds.reduce((length, seed) => length + seed.length, 0) + programBytes.length + marker.length;
  const input = new Uint8Array(total);
  let offset = 0;
  for (const seed of seeds) {
    if (!(seed instanceof Uint8Array) || seed.length > 32) throw Error("Meteora PDA seed invalid");
    input.set(seed, offset);
    offset += seed.length;
  }
  input.set(programBytes, offset);
  offset += programBytes.length;
  input.set(marker, offset);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  if (isEd25519Point(digest)) throw Error("Meteora PDA candidate is on curve");
  return publicKeyString(digest);
}

async function findProgramAddress(seeds) {
  for (let bump = 255; bump >= 0; bump--) {
    try {
      return Object.freeze({ address: await createProgramAddress([...seeds, Uint8Array.of(bump)]), bump });
    } catch (error) {
      if (error?.message !== "Meteora PDA candidate is on curve") throw error;
    }
  }
  throw Error("Meteora PDA derivation failed");
}

async function verifyMeteoraReservePdas(input = {}) {
  try {
    const { accountAddress, accountInfo } = input && typeof input === "object" ? input : {};
    const decoded = decodeMeteoraLbPairAccount({ accountAddress, accountInfo });
    if (!decoded.ok) throw Error(decoded.reason);
    const poolBytes = publicKeyBytes(accountAddress);
    const reserveX = await findProgramAddress([poolBytes, publicKeyBytes(decoded.tokenXMint)]);
    const reserveY = await findProgramAddress([poolBytes, publicKeyBytes(decoded.tokenYMint)]);
    if (reserveX.address !== decoded.reserveX || reserveY.address !== decoded.reserveY) {
      throw Error("Meteora reserve PDA does not match the LbPair stored reserve address");
    }
    return Object.freeze({
      ...decoded,
      reason: "Pinned Meteora LbPair decoded and both reserve PDA addresses independently re-derived from [lb_pair, mint] seeds",
      reservePdasVerified: true,
      reserveXBump: reserveX.bump,
      reserveYBump: reserveY.bump,
      poolPdaVerified: false,
      mintAccountsVerified: false,
      reserveAccountsVerified: false,
      poolIdentityVerified: false,
      executionApproval: "BLOCKED"
    });
  } catch (error) {
    return Object.freeze({
      ok: false,
      reason: error?.message || "Meteora reserve PDA evidence rejected",
      reservePdasVerified: false,
      poolIdentityVerified: false,
      executionApproval: "BLOCKED"
    });
  }
}

const METEORA_ILM_BASE = "MFGQxwAmB91SwuYX36okv2Qmdc9aMuHTwWGUrp4AtB1";

function comparePublicKeys(left, right) {
  const a = publicKeyBytes(left);
  const b = publicKeyBytes(right);
  for (let i = 0; i < 32; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

async function verifyMeteoraPoolPda(input = {}) {
  try {
    const { accountAddress, accountInfo } = input && typeof input === "object" ? input : {};
    const decoded = decodeMeteoraLbPairAccount({ accountAddress, accountInfo });
    if (!decoded.ok) throw Error(decoded.reason);

    // The pinned SDK maps PairType=2 to customizable-permissionless LB pairs.
    // Other pair types use distinct seed schemes and remain explicitly blocked.
    if (decoded.pairType !== 2) {
      throw Error("Meteora pool PDA pair type is not yet supported by the pinned verifier");
    }

    const left = comparePublicKeys(decoded.tokenXMint, decoded.tokenYMint) <= 0
      ? decoded.tokenXMint : decoded.tokenYMint;
    const right = left === decoded.tokenXMint ? decoded.tokenYMint : decoded.tokenXMint;
    const derived = await findProgramAddress([
      publicKeyBytes(METEORA_ILM_BASE),
      publicKeyBytes(left),
      publicKeyBytes(right)
    ]);
    if (derived.address !== accountAddress) {
      throw Error("Meteora LbPair address does not match the independently re-derived pool PDA");
    }

    return Object.freeze({
      ...decoded,
      reason: "Meteora PairType=2 pool PDA independently re-derived from pinned SDK ILM_BASE and sorted mint seeds",
      poolPdaVerified: true,
      poolPdaBump: derived.bump,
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
      reason: error?.message || "Meteora pool PDA evidence rejected",
      poolPdaVerified: false,
      poolIdentityVerified: false,
      executionApproval: "BLOCKED"
    });
  }
}

async function verifyMeteoraPoolAndReservePdas(input = {}) {
  try {
    const [pool, reserves] = await Promise.all([
      verifyMeteoraPoolPda(input),
      verifyMeteoraReservePdas(input)
    ]);
    if (!pool.ok) throw Error("Meteora pool PDA evidence rejected: " + pool.reason);
    if (!reserves.ok) throw Error("Meteora reserve PDA evidence rejected: " + reserves.reason);
    if (pool.accountAddress !== reserves.accountAddress ||
        pool.tokenXMint !== reserves.tokenXMint ||
        pool.tokenYMint !== reserves.tokenYMint ||
        pool.reserveX !== reserves.reserveX ||
        pool.reserveY !== reserves.reserveY) {
      throw Error("Meteora pool and reserve PDA proofs do not describe the same immutable LbPair snapshot");
    }
    return Object.freeze({
      ...pool,
      reason: "Pinned Meteora PairType=2 LbPair snapshot with pool PDA and both reserve PDAs independently re-derived",
      poolPdaVerified: true,
      poolPdaBump: pool.poolPdaBump,
      reservePdasVerified: true,
      reserveXBump: reserves.reserveXBump,
      reserveYBump: reserves.reserveYBump,
      mintAccountsVerified: false,
      reserveAccountsVerified: false,
      transactionTimeStateVerified: false,
      poolIdentityVerified: false,
      executionApproval: "BLOCKED"
    });
  } catch (error) {
    return Object.freeze({
      ok: false,
      reason: error?.message || "Meteora combined pool/reserve PDA evidence rejected",
      poolPdaVerified: false,
      reservePdasVerified: false,
      poolIdentityVerified: false,
      executionApproval: "BLOCKED"
    });
  }
}


const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

function decodeClassicTokenAccount(accountInfo, label, expectedLength) {
  if (!accountInfo || accountInfo.owner !== TOKEN_PROGRAM_ID ||
      accountInfo.executable !== false ||
      !Number.isSafeInteger(accountInfo.lamports) || accountInfo.lamports <= 0) {
    throw Error(label + " classic Token Program owner or metadata invalid");
  }
  const bytes = decodeBase64(accountInfo.data);
  if (bytes.length !== expectedLength) throw Error(label + " account length unsupported");
  return bytes;
}

async function verifyMeteoraMintAndReserveAccounts({
  accountAddress, accountInfo, rpcRequest, minimumContextSlot
} = {}) {
  try {
    if (typeof rpcRequest !== "function") throw Error("read-only Solana RPC request function required");
    if (minimumContextSlot !== undefined &&
        (!Number.isSafeInteger(minimumContextSlot) || minimumContextSlot <= 0)) {
      throw Error("minimum RPC context slot invalid");
    }

    const pdaEvidence = await verifyMeteoraPoolAndReservePdas({ accountAddress, accountInfo });
    if (!pdaEvidence.ok || !pdaEvidence.poolPdaVerified || !pdaEvidence.reservePdasVerified) {
      throw Error("Meteora pool/reserve PDA evidence required: " + (pdaEvidence.reason || "incomplete"));
    }

    // The pinned LbPair token-program flags are not yet mapped to a verified
    // Token-2022 extension policy. Only flag 0 (classic SPL Token) is accepted.
    if (pdaEvidence.tokenMintXProgramFlag !== 0 || pdaEvidence.tokenMintYProgramFlag !== 0) {
      throw Error("Meteora Token-2022 mint program flag unsupported; fail-closed");
    }

    const config = {
      encoding: "base64",
      commitment: "confirmed",
      ...(minimumContextSlot ? { minContextSlot: minimumContextSlot } : {})
    };
    const response = await rpcRequest("getMultipleAccounts", [[
      accountAddress, pdaEvidence.tokenXMint, pdaEvidence.tokenYMint,
      pdaEvidence.reserveX, pdaEvidence.reserveY
    ], config]);
    const result = response?.result;
    const slot = result?.context?.slot;
    if (!Number.isSafeInteger(slot) || slot <= 0 ||
        !Array.isArray(result.value) || result.value.length !== 5 ||
        result.value.some(value => !value)) {
      throw Error("Meteora pool, mint, or reserve account snapshot incomplete");
    }
    if (minimumContextSlot && slot < minimumContextSlot) {
      throw Error("Meteora account RPC context is older than the required transaction slot");
    }

    const [poolSnapshot, mintXInfo, mintYInfo, reserveXInfo, reserveYInfo] = result.value;
    const pinnedPool = decodeBase64(accountInfo.data);
    if (!poolSnapshot || poolSnapshot.owner !== METEORA_DLMM_PROGRAM_ID ||
        poolSnapshot.executable !== false ||
        !Number.isSafeInteger(poolSnapshot.lamports) || poolSnapshot.lamports <= 0) {
      throw Error("Meteora LbPair snapshot owner or metadata invalid");
    }
    const fetchedPoolBytes = decodeBase64(poolSnapshot.data);
    if (fetchedPoolBytes.length !== pinnedPool.length ||
        fetchedPoolBytes.some((byte, index) => byte !== pinnedPool[index])) {
      throw Error("Meteora LbPair changed between PDA and token-account reads; snapshot rejected");
    }

    const mintXBytes = decodeClassicTokenAccount(mintXInfo, "Meteora token X mint", 82);
    const mintYBytes = decodeClassicTokenAccount(mintYInfo, "Meteora token Y mint", 82);
    if (mintXBytes[45] !== 1 || mintYBytes[45] !== 1) {
      throw Error("Meteora mint account is not initialized");
    }

    function validateReserve(info, expectedMint, label) {
      const bytes = decodeClassicTokenAccount(info, label, 165);
      if (readKey(bytes, 0) !== expectedMint) throw Error(label + " mint mismatch");
      if (readKey(bytes, 32) !== accountAddress) throw Error(label + " authority is not the LbPair");
      if (bytes[108] !== 1) throw Error(label + " token account is not initialized and unfrozen");
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (view.getUint32(72, true) !== 0) throw Error(label + " delegated token account unsupported");
      if (view.getUint32(129, true) !== 0) throw Error(label + " close-authority token account unsupported");
      return view.getBigUint64(64, true).toString();
    }

    const reserveAmountX = validateReserve(reserveXInfo, pdaEvidence.tokenXMint, "Meteora reserve X");
    const reserveAmountY = validateReserve(reserveYInfo, pdaEvidence.tokenYMint, "Meteora reserve Y");
    return Object.freeze({
      ...pdaEvidence,
      reason: "Meteora PairType=2 pool/reserve PDAs plus classic SPL mint owners, initialized mint layouts, reserve mint bindings, LbPair authority, and one confirmed RPC snapshot validated; Token-2022 remains fail-closed",
      mintAccountsVerified: true,
      reserveAccountsVerified: true,
      reserveAmountX,
      reserveAmountY,
      accountRpcContextSlot: slot,
      accountCommitment: "confirmed",
      poolAndMintAndReserveSameSnapshotVerified: true,
      transactionTimeStateVerified: false,
      poolIdentityVerified: false,
      executionApproval: "BLOCKED"
    });
  } catch (error) {
    return Object.freeze({
      ok: false,
      reason: error?.message || "Meteora mint/reserve account evidence rejected",
      mintAccountsVerified: false,
      reserveAccountsVerified: false,
      poolIdentityVerified: false,
      executionApproval: "BLOCKED"
    });
  }
}


async function verifyMeteoraDlmmRouteHopEvidence({ routeBinding, hopIndex, accountInfo, rpcRequest } = {}) {
  try {
    const route = require("./solana-stage16-route-binding.js");
    if (!route.isVerifiedRouteBinding(routeBinding)) {
      throw Error("opaque verified Stage 16 route binding required");
    }
    if (!Number.isInteger(hopIndex) || hopIndex < 0 ||
        !Array.isArray(routeBinding.boundHops) || hopIndex >= routeBinding.boundHops.length) {
      throw Error("Meteora route hop index invalid");
    }
    const hop = routeBinding.boundHops[hopIndex];
    if (String(hop.protocolVariant).toLowerCase().replace(/[^a-z0-9]/g, "") !== "meteoradlmm" ||
        hop.poolCpiProgramId !== METEORA_DLMM_PROGRAM_ID ||
        hop.poolCpiAssociationVerified !== true || hop.poolCpiInvocationCount !== 1 ||
        typeof hop.poolAddress !== "string") {
      throw Error("route hop is not uniquely bound to the Meteora DLMM program and pool");
    }
    const proof = await verifyMeteoraMintAndReserveAccounts({
      accountAddress: hop.poolAddress,
      accountInfo,
      rpcRequest,
      minimumContextSlot: routeBinding.transactionSlot
    });
    if (!proof.ok) return proof;
    const pairMatches =
      (hop.inputMint === proof.tokenXMint && hop.outputMint === proof.tokenYMint) ||
      (hop.inputMint === proof.tokenYMint && hop.outputMint === proof.tokenXMint);
    if (!pairMatches) throw Error("Meteora decoded pool mint pair does not match the bound route hop");
    return Object.freeze({
      ...proof,
      routeHopBound: true,
      routeMintPairConsistent: true,
      routeSignature: routeBinding.signature,
      routeTransactionSlot: routeBinding.transactionSlot,
      routeHopIndex: hopIndex,
      transactionTimeStateVerified: false,
      poolIdentityVerified: false,
      executionApproval: "BLOCKED"
    });
  } catch (error) {
    return Object.freeze({
      ok: false,
      reason: error?.message || "Meteora DLMM route-hop evidence rejected",
      routeHopBound: false,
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
  decodeMeteoraLbPairAccount,
  verifyMeteoraReservePdas,
  verifyMeteoraPoolPda,
  verifyMeteoraPoolAndReservePdas,
  verifyMeteoraMintAndReserveAccounts,
  verifyMeteoraDlmmRouteHopEvidence
});
