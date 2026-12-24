"use strict";

const ORCA_WHIRLPOOL_PROGRAM_ID = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SOURCE_REPOSITORY = "orca-so/whirlpools";
const SOURCE_COMMIT = "044d08286c12eff1948b78f8cb692bb9e05ebdcd";
const WHIRLPOOL_LEN = 653;
const CONFIG_LEN = 110;
const WHIRLPOOL_DISC = Uint8Array.from([63,149,209,12,225,128,99,9]);
const CONFIG_DISC = Uint8Array.from([157,20,49,224,217,87,193,254]);
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const MARKER = new TextEncoder().encode("ProgramDerivedAddress");
const FIELD_P = (1n << 255n) - 19n;
const modP = n => (n % FIELD_P + FIELD_P) % FIELD_P;
function powP(base, exponent) {
  let result = 1n, value = modP(base);
  while (exponent > 0n) {
    if (exponent & 1n) result = modP(result * value);
    value = modP(value * value);
    exponent >>= 1n;
  }
  return result;
}
const EDWARDS_D = modP(-121665n * powP(121666n, FIELD_P - 2n));
const SQRT_MINUS_ONE = powP(2n, (FIELD_P - 1n) / 4n);

function keyBytes(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) throw Error("Orca public key invalid");
  let number = 0n;
  for (const character of value) {
    const digit = B58.indexOf(character);
    if (digit < 0) throw Error("Orca public key invalid");
    number = number * 58n + BigInt(digit);
  }
  let hex = number.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? [] : hex.match(/.{2}/g).map(pair => parseInt(pair, 16));
  let zeroes = 0;
  while (zeroes < value.length && value[zeroes] === "1") zeroes++;
  const result = new Uint8Array(zeroes + body.length);
  result.set(body, zeroes);
  if (result.length !== 32) throw Error("Orca public key must decode to 32 bytes");
  return result;
}
function keyString(bytes) {
  let zeroes = 0;
  while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes++;
  let number = 0n;
  for (const byte of bytes) number = (number << 8n) | BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    const digit = Number(number % 58n);
    encoded = B58[digit] + encoded;
    number /= 58n;
  }
  return "1".repeat(zeroes) + encoded;
}
function isEd25519Point(bytes) {
  const encoded = Uint8Array.from(bytes);
  const sign = encoded[31] >>> 7;
  encoded[31] &= 127;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(encoded[i]);
  if (y >= FIELD_P) return false;
  const y2 = modP(y * y);
  const x2 = modP((y2 - 1n) * powP(EDWARDS_D * y2 + 1n, FIELD_P - 2n));
  let x = powP(x2, (FIELD_P + 3n) / 8n);
  if (modP(x * x - x2) !== 0n) x = modP(x * SQRT_MINUS_ONE);
  return modP(x * x - x2) === 0n && !(x === 0n && sign === 1);
}
async function createProgramAddress(seeds) {
  const program = keyBytes(ORCA_WHIRLPOOL_PROGRAM_ID);
  const size = seeds.reduce((total, seed) => total + seed.length, 0) + program.length + MARKER.length;
  const input = new Uint8Array(size);
  let offset = 0;
  for (const seed of seeds) {
    if (!(seed instanceof Uint8Array) || seed.length > 32) throw Error("Orca PDA seed invalid");
    input.set(seed, offset);
    offset += seed.length;
  }
  input.set(program, offset);
  offset += program.length;
  input.set(MARKER, offset);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  if (isEd25519Point(digest)) throw Error("PDA on curve");
  return keyString(digest);
}
async function findPda(seeds) {
  for (let bump = 255; bump >= 0; bump--) {
    try {
      return { address: await createProgramAddress([...seeds, Uint8Array.of(bump)]), bump };
    } catch (error) {
      if (error?.message !== "PDA on curve") throw error;
    }
  }
  throw Error("Orca Whirlpool PDA derivation failed");
}
function readKey(bytes, offset) {
  return keyString(bytes.subarray(offset, offset + 32));
}
function decodeBase64(data, label) {
  if (!Array.isArray(data) || data.length !== 2 || data[1] !== "base64" || typeof data[0] !== "string") {
    throw Error(label + " base64 account data invalid");
  }
  const normalized = data[0].replace(/\s+/g, "");
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(normalized)) {
    throw Error(label + " base64 account data invalid");
  }
  const raw = atob(normalized);
  if (btoa(raw) !== normalized) throw Error(label + " base64 is non-canonical");
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}
function accountBytes(account, owner, length, label) {
  if (!account || account.owner !== owner || account.executable !== false ||
      !Number.isSafeInteger(account.lamports) || account.lamports <= 0) {
    throw Error(label + " account owner or metadata invalid");
  }
  const bytes = decodeBase64(account.data, label);
  if (length !== undefined && bytes.length !== length) throw Error(label + " account length unsupported");
  return bytes;
}
function equalBytes(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}
function compareKeys(a, b) {
  const left = keyBytes(a), right = keyBytes(b);
  for (let i = 0; i < 32; i++) if (left[i] !== right[i]) return left[i] - right[i];
  return 0;
}
// The Whirlpool PDA seed is the stored fee_tier_index_seed (u16 LE), not a caller-inferred pool label.
// The pinned Rust state implementation exposes this exact seed order in Whirlpool::seeds().
async function deriveOrcaWhirlpoolPda({ whirlpoolsConfig, tokenMintA, tokenMintB, feeTierIndex } = {}) {
  if (!Number.isInteger(feeTierIndex) || feeTierIndex < 0 || feeTierIndex > 65535) {
    throw Error("Orca fee-tier index invalid");
  }
  if (compareKeys(tokenMintA, tokenMintB) >= 0) throw Error("Orca mint order must be canonical");
  const spacing = new Uint8Array(2);
  new DataView(spacing.buffer).setUint16(0, feeTierIndex, true);
  return findPda([
    new TextEncoder().encode("whirlpool"),
    keyBytes(whirlpoolsConfig),
    keyBytes(tokenMintA),
    keyBytes(tokenMintB),
    spacing
  ]);
}
function validateMint(account, label) {
  const bytes = accountBytes(account, TOKEN_PROGRAM_ID, 82, label);
  if (bytes[45] !== 1) throw Error(label + " mint is not initialized");
  return bytes[44];
}
function validateVault(account, expectedMint, whirlpoolAddress, label) {
  const bytes = accountBytes(account, TOKEN_PROGRAM_ID, 165, label);
  if (readKey(bytes, 0) !== expectedMint) throw Error(label + " mint mismatch");
  if (readKey(bytes, 32) !== whirlpoolAddress) throw Error(label + " authority mismatch");
  if (bytes[108] !== 1) throw Error(label + " token account is not initialized and unfrozen");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(72, true) !== 0) throw Error(label + " delegated token account unsupported");
  if (view.getUint32(129, true) !== 0) throw Error(label + " close-authority token account unsupported");
  return view.getBigUint64(64, true).toString();
}

async function verifyOrcaWhirlpoolPoolEvidence({
  poolAddress, accountInfo, rpcRequest, minimumContextSlot
} = {}) {
  try {
    if (typeof rpcRequest !== "function") throw Error("read-only Solana RPC request function required");
    if (minimumContextSlot !== undefined &&
        (!Number.isSafeInteger(minimumContextSlot) || minimumContextSlot <= 0)) {
      throw Error("minimum RPC context slot invalid");
    }
    const pool = accountBytes(accountInfo, ORCA_WHIRLPOOL_PROGRAM_ID, WHIRLPOOL_LEN, "Orca Whirlpool");
    if (!equalBytes(pool.subarray(0, 8), WHIRLPOOL_DISC)) throw Error("Orca Whirlpool discriminator mismatch");
    const config = readKey(pool, 8);
    const bump = pool[40];
    const tickSpacing = new DataView(pool.buffer, pool.byteOffset, pool.byteLength).getUint16(41, true);
    const feeTierIndexSeed = pool.slice(43, 45);
    const feeRate = new DataView(pool.buffer, pool.byteOffset, pool.byteLength).getUint16(45, true);
    const protocolFeeRate = new DataView(pool.buffer, pool.byteOffset, pool.byteLength).getUint16(47, true);
    const sqrtPrice = new DataView(pool.buffer, pool.byteOffset, pool.byteLength).getBigUint64(65, true) |
      (new DataView(pool.buffer, pool.byteOffset, pool.byteLength).getBigUint64(73, true) << 64n);
    const mintA = readKey(pool, 101), vaultA = readKey(pool, 133);
    const mintB = readKey(pool, 181), vaultB = readKey(pool, 213);
    if (!tickSpacing) throw Error("Orca Whirlpool tick spacing invalid");
    if (sqrtPrice === 0n) throw Error("Orca Whirlpool sqrt price is zero");
    if (compareKeys(mintA, mintB) >= 0) throw Error("Orca Whirlpool mint order invalid");
    if (!poolAddress || typeof poolAddress !== "string") throw Error("Orca Whirlpool address invalid");
    const spacingSeed = feeTierIndexSeed;
    const derived = await createProgramAddress([
      new TextEncoder().encode("whirlpool"),
      keyBytes(config), keyBytes(mintA), keyBytes(mintB), spacingSeed, Uint8Array.of(bump)
    ]);
    if (derived !== poolAddress) throw Error("Orca Whirlpool PDA mismatch");

    const rpcConfig = {
      encoding: "base64",
      commitment: "confirmed",
      ...(minimumContextSlot ? { minContextSlot: minimumContextSlot } : {})
    };
    const response = await rpcRequest("getMultipleAccounts", [[poolAddress, config, mintA, mintB, vaultA, vaultB], rpcConfig]);
    const result = response?.result, slot = result?.context?.slot;
    if (!Number.isSafeInteger(slot) || slot <= 0 || !Array.isArray(result.value) ||
        result.value.length !== 6 || result.value.some(value => !value)) {
      throw Error("Orca Whirlpool config, mint, or vault snapshot incomplete");
    }
    if (minimumContextSlot && slot < minimumContextSlot) {
      throw Error("Orca Whirlpool RPC context is older than the required transaction slot");
    }
    const [poolInfo, configInfo, mintAInfo, mintBInfo, vaultAInfo, vaultBInfo] = result.value;
    const poolSnapshot = accountBytes(poolInfo, ORCA_WHIRLPOOL_PROGRAM_ID, WHIRLPOOL_LEN, "Orca Whirlpool snapshot");
    if (!equalBytes(poolSnapshot, pool)) throw Error("Orca Whirlpool changed between reads; snapshot rejected");
    const configBytes = accountBytes(configInfo, ORCA_WHIRLPOOL_PROGRAM_ID, CONFIG_LEN, "Orca WhirlpoolsConfig");
    if (!equalBytes(configBytes.subarray(0, 8), CONFIG_DISC)) throw Error("Orca WhirlpoolsConfig discriminator mismatch");
    validateMint(mintAInfo, "Orca token mint A");
    validateMint(mintBInfo, "Orca token mint B");
    const amountA = validateVault(vaultAInfo, mintA, poolAddress, "Orca token vault A");
    const amountB = validateVault(vaultBInfo, mintB, poolAddress, "Orca token vault B");
    return Object.freeze({
      ok: true,
      reason: "Pinned Orca Whirlpool state, config, canonical mint pair, stored-bump PDA, classic SPL mint initialization, and both vault mint/authority bindings validated from one confirmed RPC snapshot; Token-2022 remains unsupported",
      protocol: "orca-whirlpool",
      sourceRepository: SOURCE_REPOSITORY,
      sourceCommit: SOURCE_COMMIT,
      poolAddress,
      programId: ORCA_WHIRLPOOL_PROGRAM_ID,
      poolStateDecoded: true,
      poolPdaVerified: true,
      configAccountOwnerVerified: true,
      configDiscriminatorVerified: true,
      mintPairVerified: true,
      vaultRelationshipVerified: true,
      vaultAuthorityVerified: true,
      mintA, mintB, vaultA, vaultB,
      vaultAmountA: amountA,
      vaultAmountB: amountB,
      tickSpacing,
      feeTierIndex: new DataView(feeTierIndexSeed.buffer, feeTierIndexSeed.byteOffset, 2).getUint16(0, true),
      feeRate,
      protocolFeeRate,
      poolRpcContextSlot: slot,
      accountCommitment: "confirmed",
      transactionTimeStateVerified: false,
      poolIdentityVerified: false,
      executionApproval: "BLOCKED"
    });
  } catch (error) {
    return Object.freeze({
      ok: false,
      reason: error?.message || "Orca Whirlpool pool evidence rejected",
      poolIdentityVerified: false,
      executionApproval: "BLOCKED"
    });
  }
}

async function verifyOrcaWhirlpoolRouteHopEvidence({ routeBinding, hopIndex, accountInfo, rpcRequest } = {}) {
  try {
    const route = require("./solana-stage16-route-binding.js");
    if (!route.isVerifiedRouteBinding(routeBinding)) throw Error("opaque verified Stage 16 route binding required");
    if (!Number.isInteger(hopIndex) || hopIndex < 0 ||
        !Array.isArray(routeBinding.boundHops) || hopIndex >= routeBinding.boundHops.length) {
      throw Error("Orca Whirlpool route hop index invalid");
    }
    const hop = routeBinding.boundHops[hopIndex];
    if (String(hop.protocolVariant).toLowerCase().replace(/[^a-z0-9]/g, "") !== "whirlpool" ||
        hop.poolCpiProgramId !== ORCA_WHIRLPOOL_PROGRAM_ID ||
        hop.poolCpiAssociationVerified !== true || hop.poolCpiInvocationCount !== 1 ||
        typeof hop.poolAddress !== "string") {
      throw Error("route hop is not uniquely bound to the Orca Whirlpool program and pool");
    }
    const proof = await verifyOrcaWhirlpoolPoolEvidence({
      poolAddress: hop.poolAddress,
      accountInfo,
      rpcRequest,
      minimumContextSlot: routeBinding.transactionSlot
    });
    if (!proof.ok) return proof;
    const pairMatches =
      (hop.inputMint === proof.mintA && hop.outputMint === proof.mintB) ||
      (hop.inputMint === proof.mintB && hop.outputMint === proof.mintA);
    if (!pairMatches) throw Error("Orca Whirlpool mint pair does not match the bound route hop");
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
      reason: error?.message || "Orca Whirlpool route-hop evidence rejected",
      routeHopBound: false,
      poolIdentityVerified: false,
      executionApproval: "BLOCKED"
    });
  }
}

module.exports = Object.freeze({
  ORCA_WHIRLPOOL_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  SOURCE_REPOSITORY,
  SOURCE_COMMIT,
  WHIRLPOOL_LEN,
  CONFIG_LEN,
  WHIRLPOOL_DISC,
  CONFIG_DISC,
  deriveOrcaWhirlpoolPda,
  verifyOrcaWhirlpoolPoolEvidence,
  verifyOrcaWhirlpoolRouteHopEvidence
});
