"use strict";

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";
const token2022Policy = require("./token-2022-extension-policy.js");
const TOKEN_2022_PROGRAM_ID = token2022Policy.TOKEN_2022_PROGRAM_ID;
const verifiedToken2022AtaEvidence = new WeakSet();
const verifiedToken2022EpochEvidence = new WeakSet();
const verifiedWalletAtaEvidence = new WeakSet();
const verifiedWrappedSolAtaEvidence = new WeakSet();
const verifiedDestinationVaultEvidence = new WeakSet();
const verifiedWalletRouteTokenEvidence = new WeakSet();
const ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const PDA_MARKER = new TextEncoder().encode("ProgramDerivedAddress");
const P = (1n << 255n) - 19n;
const mod = n => ((n % P) + P) % P;
function powMod(base, exponent) {
  let x = mod(base), n = exponent, out = 1n;
  while (n > 0n) { if (n & 1n) out = mod(out * x); x = mod(x * x); n >>= 1n; }
  return out;
}
const D = mod(-121665n * powMod(121666n, P - 2n));
const SQRT_M1 = powMod(2n, (P - 1n) / 4n);
function decodeBase58(s) {
  if (typeof s !== "string" || s.length < 32 || s.length > 44) throw new Error("invalid public key");
  let n = 0n;
  for (const c of s) { const d = BASE58.indexOf(c); if (d < 0) throw new Error("invalid public key"); n = n * 58n + BigInt(d); }
  let hex = n.toString(16); if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? [] : hex.match(/.{2}/g).map(v => parseInt(v, 16));
  let zeroes = 0; while (zeroes < s.length && s[zeroes] === "1") zeroes++;
  const bytes = new Uint8Array(zeroes + body.length); bytes.set(body, zeroes);
  if (bytes.length !== 32) throw new Error("public key must decode to 32 bytes");
  return bytes;
}
function encodeBase58(bytes) {
  let zeroes = 0; while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes++;
  let n = 0n; for (const b of bytes) n = (n << 8n) + BigInt(b);
  let out = ""; while (n > 0n) { const r = Number(n % 58n); out = BASE58[r] + out; n /= 58n; }
  return "1".repeat(zeroes) + out;
}
function isEd25519Point(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32) return false;
  const copy = Uint8Array.from(bytes); const sign = copy[31] >>> 7; copy[31] &= 0x7f;
  let y = 0n; for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(copy[i]);
  if (y >= P) return false;
  const y2 = mod(y * y);
  const x2 = mod((y2 - 1n) * powMod(D * y2 + 1n, P - 2n));
  let x = powMod(x2, (P + 3n) / 8n);
  if (mod(x * x - x2) !== 0n) x = mod(x * SQRT_M1);
  if (mod(x * x - x2) !== 0n) return false;
  if (x === 0n && sign === 1) return false;
  return true;
}
async function createProgramAddress(seeds, programId) {
  if (!Array.isArray(seeds) || seeds.length > 16) throw new Error("invalid PDA seeds");
  const normalized = seeds.map(seed => {
    if (!(seed instanceof Uint8Array) || seed.length > 32) throw new Error("invalid PDA seed");
    return seed;
  });
  const program = decodeBase58(programId);
  const total = normalized.reduce((n, s) => n + s.length, 0) + 32 + PDA_MARKER.length;
  const bytes = new Uint8Array(total); let offset = 0;
  for (const seed of normalized) { bytes.set(seed, offset); offset += seed.length; }
  bytes.set(program, offset); offset += 32; bytes.set(PDA_MARKER, offset);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (isEd25519Point(digest)) throw new Error("derived address is on curve");
  return encodeBase58(digest);
}
async function findProgramAddress(seeds, programId) {
  if (seeds.length >= 16) throw new Error("too many PDA seeds for bump");
  for (let bump = 255; bump >= 0; bump--) {
    try { return { address: await createProgramAddress([...seeds, Uint8Array.of(bump)], programId), bump }; }
    catch (error) { if (error.message !== "derived address is on curve") throw error; }
  }
  throw new Error("unable to derive program address");
}
async function deriveAssociatedTokenAddress(wallet, mint, tokenProgramId = TOKEN_PROGRAM_ID) {
  const walletBytes = decodeBase58(wallet), mintBytes = decodeBase58(mint);
  if (tokenProgramId !== TOKEN_PROGRAM_ID && tokenProgramId !== TOKEN_2022_PROGRAM_ID) {
    throw new Error("only the classic SPL Token Program or canonical Token-2022 Program is supported");
  }
  const result = await findProgramAddress([walletBytes, decodeBase58(tokenProgramId), mintBytes], ASSOCIATED_TOKEN_PROGRAM_ID);
  return result.address;
}
function decodeAccountData(accountInfo, expectedLength, label) {
  if (!accountInfo || typeof accountInfo !== "object" || Array.isArray(accountInfo)) throw new Error(label + " RPC account is missing");
  if (accountInfo.executable !== false) throw new Error(label + " account executable flag is invalid");
  if (!Number.isSafeInteger(accountInfo.lamports) || accountInfo.lamports <= 0) throw new Error(label + " account lamports are invalid");
  const data = accountInfo.data;
  if (!Array.isArray(data) || data.length !== 2 || data[1] !== "base64" || typeof data[0] !== "string" || data[0].length === 0) {
    throw new Error(label + " account must contain raw base64 data");
  }
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data[0])) throw new Error(label + " account base64 is invalid");
  const binary = atob(data[0]); if (btoa(binary) !== data[0]) throw new Error(label + " account base64 is non-canonical");
  const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
  if (bytes.length !== expectedLength) throw new Error(label + " account data length is unsupported");
  return bytes;
}
function readU32(bytes, offset) { return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true); }
function readU64(bytes, offset) { return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(offset, true); }
function sameKey(bytes, key) { const expected = decodeBase58(key); return bytes.every((b, i) => b === expected[i]); }
function validateCOption(bytes, offset, label, payloadLength = 32) {
  const option = readU32(bytes, offset);
  if (option !== 0 && option !== 1) throw new Error(label + " option tag is invalid");
  if (option === 0 && bytes.subarray(offset + 4, offset + 4 + payloadLength).some(value => value !== 0)) {
    throw new Error(label + " absent option contains nonzero bytes");
  }
  return option;
}

/**
 * Creates a read-only JSON-RPC transport for a caller-supplied HTTPS endpoint.
 * The endpoint is never inferred, logged, or persisted by this module.
 */
function createSolanaRpcRequest({ endpoint, fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  let url;
  try { url = new URL(endpoint); } catch { throw new Error("Solana RPC endpoint must be a valid HTTPS URL"); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new Error("Solana RPC endpoint must use HTTPS without embedded credentials or fragments");
  }
  if (typeof fetchImpl !== "function") throw new Error("Solana RPC fetch implementation is required");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30000) {
    throw new Error("Solana RPC timeout must be between 1000 and 30000 milliseconds");
  }
  let requestId = 0;
  return async function rpcRequest(method, params) {
    if (typeof method !== "string" || !/^[A-Za-z][A-Za-z0-9]+$/.test(method) || !Array.isArray(params)) {
      throw new Error("invalid Solana JSON-RPC request");
    }
    const id = ++requestId;
    const response = await fetchImpl(url.toString(), {
      method: "POST",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response || response.ok !== true) {
      throw new Error("Solana RPC HTTP request failed" + (Number.isInteger(response?.status) ? " with status " + response.status : ""));
    }
    let payload;
    try { payload = await response.json(); } catch { throw new Error("Solana RPC returned invalid JSON"); }
    if (!payload || typeof payload !== "object" || payload.jsonrpc !== "2.0" || payload.id !== id) {
      throw new Error("Solana RPC response envelope or request ID is invalid");
    }
    if (payload.error) throw new Error("Solana RPC returned a JSON-RPC error");
    if (!Object.prototype.hasOwnProperty.call(payload, "result")) {
      throw new Error("Solana RPC response is missing result");
    }
    return payload;
  };
}

/**
 * Builds the evidence transport from the existing Cloudflare Worker RPC
 * environment without reading or mutating Worker state. A configured
 * SOLANA_RPC_URL wins; otherwise the existing ALCHEMY_API_KEY convention is
 * honored, with Solana's public mainnet RPC as a read-only fallback.
 */
function createSolanaRpcRequestFromEnv({ env = {}, fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const configuredUrl = String(env?.SOLANA_RPC_URL || "").trim();
  const alchemyConfig = String(env?.ALCHEMY_API_KEY || "").trim();
  let endpoint;
  if (configuredUrl) {
    endpoint = configuredUrl;
  } else if (alchemyConfig) {
    if (/^https:\/\//i.test(alchemyConfig)) {
      const parsed = new URL(alchemyConfig);
      if (parsed.hostname !== "solana-mainnet.g.alchemy.com" || !parsed.pathname.startsWith("/v2/")) {
        throw new Error("ALCHEMY_API_KEY URL must be an Alchemy Solana Mainnet HTTPS endpoint");
      }
      endpoint = alchemyConfig;
    } else {
      endpoint = "https://solana-mainnet.g.alchemy.com/v2/" + alchemyConfig;
    }
  } else {
    endpoint = "https://api.mainnet-beta.solana.com";
  }
  return createSolanaRpcRequest({ endpoint, fetchImpl, timeoutMs });
}

async function verifyWrappedSolAtaEvidence(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("WSOL evidence input must be an object");
    const { wallet, tokenAccountAddress, tokenAccountInfo, mintAccountInfo } = input;
    const mint = WRAPPED_SOL_MINT;
    decodeBase58(wallet); decodeBase58(tokenAccountAddress);
    const derivedAta = await deriveAssociatedTokenAddress(wallet, mint, TOKEN_PROGRAM_ID);
    if (tokenAccountAddress !== derivedAta) throw new Error("WSOL account is not the derived wallet associated token address");
    if (tokenAccountInfo?.owner !== TOKEN_PROGRAM_ID) throw new Error("WSOL account program owner is not the classic SPL Token Program");
    if (mintAccountInfo?.owner !== TOKEN_PROGRAM_ID) throw new Error("WSOL mint program owner is not the classic SPL Token Program");
    const token = decodeAccountData(tokenAccountInfo, 165, "WSOL token");
    const mintBytes = decodeAccountData(mintAccountInfo, 82, "WSOL mint");
    if (!sameKey(token.subarray(0, 32), mint)) throw new Error("WSOL account mint does not match the canonical wrapped SOL mint");
    if (!sameKey(token.subarray(32, 64), wallet)) throw new Error("WSOL account authority does not match the bot wallet");
    if (token[108] !== 1) throw new Error("WSOL account is not initialized and unfrozen");
    if (validateCOption(token, 72, "WSOL delegate") !== 0) throw new Error("delegated WSOL accounts are not supported");
    if (validateCOption(token, 109, "WSOL native token", 8) !== 1) {
      throw new Error("WSOL account is not marked native by the SPL Token Program");
    }
    if (validateCOption(token, 129, "WSOL close authority") !== 0) throw new Error("WSOL close authority is not supported");
    if (mintBytes[45] !== 1 || mintBytes[44] !== 9) throw new Error("canonical WSOL mint is not initialized with 9 decimals");
    const rentExemptReserve = readU64(token, 113);
    if (rentExemptReserve <= 0n) throw new Error("WSOL native rent-exempt reserve is missing or invalid");
    const lamports = BigInt(tokenAccountInfo.lamports);
    if (lamports < rentExemptReserve) throw new Error("WSOL account lamports are below its native rent-exempt reserve");
    const amount = readU64(token, 64);
    if (amount !== lamports - rentExemptReserve) {
      throw new Error("WSOL token amount does not equal account lamports minus native rent-exempt reserve");
    }
    return {
      ok: true,
      reason: "WSOL ATA, wallet, canonical mint, classic token owner, native reserve, lamports, and token amount validated",
      derivedAta, wallet, mint, amount: amount.toString(), lamports: lamports.toString(),
      rentExemptReserveLamports: rentExemptReserve.toString(), tokenProgramId: TOKEN_PROGRAM_ID
    };
  } catch (error) {
    return { ok: false, reason: error?.message || "WSOL account evidence rejected" };
  }
}

async function fetchAndVerifyWrappedSolAtaEvidence(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("WSOL RPC evidence input is required");
    let rpcRequest = input.rpcRequest;
    if (rpcRequest === undefined && typeof input.rpcUrl === "string") {
      rpcRequest = createSolanaRpcRequest({ endpoint: input.rpcUrl, fetchImpl: input.fetchImpl, timeoutMs: input.timeoutMs });
    }
    if (rpcRequest === undefined && input.env && typeof input.env === "object") {
      rpcRequest = createSolanaRpcRequestFromEnv({ env: input.env, fetchImpl: input.fetchImpl, timeoutMs: input.timeoutMs });
    }
    if (typeof rpcRequest !== "function") throw new Error("a read-only Solana RPC request function, HTTPS rpcUrl, or Worker env is required");
    const wallet = input.wallet;
    const ata = await deriveAssociatedTokenAddress(wallet, WRAPPED_SOL_MINT, TOKEN_PROGRAM_ID);
    const response = await rpcRequest("getMultipleAccounts", [[ata, WRAPPED_SOL_MINT], { encoding: "base64", commitment: "confirmed" }]);
    const result = response?.result, slot = result?.context?.slot;
    if (!Number.isSafeInteger(slot) || slot <= 0) throw new Error("WSOL RPC context slot is missing or invalid");
    if (!Array.isArray(result?.value) || result.value.length !== 2) {
      throw new Error("RPC did not return the WSOL ATA and canonical mint account slots");
    }
    if (!result.value[1]) {
      throw new Error("RPC did not return the canonical WSOL mint account");
    }
    if (!result.value[0]) {
      const mintInfo = result.value[1];
      if (mintInfo.owner !== TOKEN_PROGRAM_ID) {
        throw new Error("WSOL mint program owner is not the classic SPL Token Program");
      }
      const mintBytes = decodeAccountData(mintInfo, 82, "WSOL mint");
      if (mintBytes[45] !== 1 || mintBytes[44] !== 9) {
        throw new Error("canonical WSOL mint is not initialized with 9 decimals");
      }
      return Object.freeze({
        ok: false,
        status: "ABSENT",
        reason: "WSOL associated token account is absent at the confirmed RPC snapshot",
        derivedAta: ata,
        wallet,
        mint: WRAPPED_SOL_MINT,
        slot,
        commitment: "confirmed",
        source: "solana-json-rpc"
      });
    }
    const verified = await verifyWrappedSolAtaEvidence({
      wallet, tokenAccountAddress: ata, tokenAccountInfo: result.value[0], mintAccountInfo: result.value[1]
    });
    if (!verified.ok) return verified;
    const rpcEvidence = Object.freeze({ ...verified, slot, commitment: "confirmed", source: "solana-json-rpc" });
    verifiedWrappedSolAtaEvidence.add(rpcEvidence);
    verifiedWalletAtaEvidence.add(rpcEvidence);
    return rpcEvidence;
  } catch (error) {
    return { ok: false, reason: error?.message || "WSOL RPC account evidence rejected" };
  }
}

function isVerifiedWrappedSolAtaEvidence(evidence) {
  return Boolean(evidence && verifiedWrappedSolAtaEvidence.has(evidence));
}

async function verifyClassicSplAtaEvidence(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("evidence input must be an object");
    const { wallet, mint, tokenAccountAddress, tokenAccountInfo, mintAccountInfo, expectedAmount } = input;
    decodeBase58(wallet); decodeBase58(mint); decodeBase58(tokenAccountAddress);
    if (typeof expectedAmount !== "string" || !/^(0|[1-9][0-9]*)$/.test(expectedAmount) || BigInt(expectedAmount) > 0xffffffffffffffffn) {
      throw new Error("expectedAmount must be a canonical u64 decimal string");
    }
    const derivedAta = await deriveAssociatedTokenAddress(wallet, mint, input.tokenProgramId || TOKEN_PROGRAM_ID);
    if (tokenAccountAddress !== derivedAta) throw new Error("token account address is not the wallet/mint associated token address");
    if (tokenAccountInfo?.owner !== TOKEN_PROGRAM_ID) throw new Error("token account program owner is not the classic SPL Token Program");
    if (mintAccountInfo?.owner !== TOKEN_PROGRAM_ID) throw new Error("mint program owner is not the classic SPL Token Program");
    const token = decodeAccountData(tokenAccountInfo, 165, "token");
    const mintBytes = decodeAccountData(mintAccountInfo, 82, "mint");
    if (!sameKey(token.subarray(0, 32), mint)) throw new Error("token account mint does not match requested mint");
    if (!sameKey(token.subarray(32, 64), wallet)) throw new Error("token account authority does not match wallet");
    const amount = readU64(token, 64);
    if (amount !== BigInt(expectedAmount)) throw new Error("token account amount does not match expected amount");
    if (token[108] !== 1) throw new Error("token account is not initialized and unfrozen");
    if (validateCOption(token, 72, "delegate") !== 0) {
      throw new Error("delegated token accounts are not supported");
    }
    validateCOption(token, 109, "native token", 8);
    if (validateCOption(token, 129, "close authority") !== 0) {
      throw new Error("token account close authority is not supported");
    }
    if (validateCOption(mintBytes, 0, "mint authority") !== 0) {
      throw new Error("mint authority must be disabled");
    }
    if (validateCOption(mintBytes, 46, "freeze authority") !== 0) {
      throw new Error("freeze authority must be disabled");
    }
    if (mintBytes[45] !== 1) throw new Error("mint is not initialized");
    return { ok: true, reason: "classic SPL ATA, wallet, mint, owner, and amount evidence validated", derivedAta, amount: amount.toString(), tokenProgramId: TOKEN_PROGRAM_ID };
  } catch (error) {
    return { ok: false, reason: typeof error?.message === "string" && error.message ? error.message : "account evidence rejected" };
  }
}

async function verifyClassicSplTokenVaultEvidence(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("vault evidence input must be an object");
    const { tokenAccountAddress, expectedAuthority, expectedMint, tokenAccountInfo, mintAccountInfo } = input;
    decodeBase58(tokenAccountAddress); decodeBase58(expectedAuthority); decodeBase58(expectedMint);
    if (tokenAccountInfo?.owner !== TOKEN_PROGRAM_ID) throw new Error("vault token account program owner is not the classic SPL Token Program");
    if (mintAccountInfo?.owner !== TOKEN_PROGRAM_ID) throw new Error("vault mint program owner is not the classic SPL Token Program");
    const token = decodeAccountData(tokenAccountInfo, 165, "vault token");
    const mint = decodeAccountData(mintAccountInfo, 82, "vault mint");
    if (!sameKey(token.subarray(0, 32), expectedMint)) throw new Error("vault token account mint does not match the expected output mint");
    if (!sameKey(token.subarray(32, 64), expectedAuthority)) throw new Error("vault token account authority does not match the independently expected vault authority");
    if (token[108] !== 1) throw new Error("vault token account is not initialized and unfrozen");
    if (validateCOption(token, 72, "vault delegate") !== 0) throw new Error("vault delegated token accounts are not supported");
    validateCOption(token, 109, "vault native token", 8);
    if (validateCOption(token, 129, "vault close authority") !== 0) throw new Error("vault close authority is not supported");
    if (validateCOption(mint, 0, "vault mint authority") !== 0) throw new Error("vault mint authority must be disabled");
    if (validateCOption(mint, 46, "vault freeze authority") !== 0) throw new Error("vault freeze authority must be disabled");
    if (mint[45] !== 1) throw new Error("vault mint is not initialized");
    return {
      ok: true,
      reason: "classic SPL destination vault token account, authority, mint, and state validated",
      tokenAccountAddress,
      authority: expectedAuthority,
      mint: expectedMint,
      amount: readU64(token, 64).toString(),
      tokenProgramId: TOKEN_PROGRAM_ID
    };
  } catch (error) {
    return { ok: false, reason: error?.message || "destination vault evidence rejected" };
  }
}

async function fetchAndVerifyClassicSplTokenVaultEvidence(input) {
  try {
    if (!input || typeof input !== "object") throw new Error("vault RPC evidence input is required");
    let rpcRequest = input.rpcRequest;
    if (rpcRequest === undefined && typeof input.rpcUrl === "string") {
      rpcRequest = createSolanaRpcRequest({ endpoint: input.rpcUrl, fetchImpl: input.fetchImpl, timeoutMs: input.timeoutMs });
    }
    if (rpcRequest === undefined && input.env && typeof input.env === "object") {
      rpcRequest = createSolanaRpcRequestFromEnv({ env: input.env, fetchImpl: input.fetchImpl, timeoutMs: input.timeoutMs });
    }
    if (typeof rpcRequest !== "function") throw new Error("a read-only Solana RPC request function, HTTPS rpcUrl, or Worker env is required");
    const { tokenAccountAddress, expectedAuthority, expectedMint } = input;
    const response = await rpcRequest("getMultipleAccounts", [[tokenAccountAddress, expectedMint], { encoding: "base64", commitment: "confirmed" }]);
    const result = response?.result;
    const slot = result?.context?.slot;
    if (!Number.isSafeInteger(slot) || slot <= 0) throw new Error("vault RPC context slot is missing or invalid");
    if (!Array.isArray(result?.value) || result.value.length !== 2 || !result.value[0] || !result.value[1]) {
      throw new Error("RPC did not return both destination vault and mint accounts");
    }
    const verified = await verifyClassicSplTokenVaultEvidence({
      tokenAccountAddress, expectedAuthority, expectedMint,
      tokenAccountInfo: result.value[0], mintAccountInfo: result.value[1]
    });
    if (!verified.ok) return verified;
    const rpcEvidence = { ...verified, slot, commitment: "confirmed", source: "solana-json-rpc" };
    verifiedDestinationVaultEvidence.add(rpcEvidence);
    return Object.freeze(rpcEvidence);
  } catch (error) {
    return { ok: false, reason: error?.message || "destination vault RPC evidence rejected" };
  }
}

async function fetchAndVerifyClassicSplAtaEvidence(input) {
  try {
    if (!input || typeof input !== "object") throw new Error("evidence input must be an object");
    let rpcRequest = input.rpcRequest;
    if (rpcRequest === undefined && typeof input.rpcUrl === "string") {
      rpcRequest = createSolanaRpcRequest({ endpoint: input.rpcUrl, fetchImpl: input.fetchImpl, timeoutMs: input.timeoutMs });
    }
    if (rpcRequest === undefined && input.env && typeof input.env === "object") {
      rpcRequest = createSolanaRpcRequestFromEnv({ env: input.env, fetchImpl: input.fetchImpl, timeoutMs: input.timeoutMs });
    }
    if (typeof rpcRequest !== "function") throw new Error("a read-only Solana RPC request function, HTTPS rpcUrl, or Worker env is required");
    const { wallet, mint, expectedAmount } = input;
    const ata = await deriveAssociatedTokenAddress(wallet, mint, input.tokenProgramId || TOKEN_PROGRAM_ID);
    const response = await rpcRequest("getMultipleAccounts", [[ata, mint], { encoding: "base64", commitment: "confirmed" }]);
    const result = response?.result;
    const slot = result?.context?.slot;
    if (!Number.isSafeInteger(slot) || slot <= 0) throw new Error("RPC context slot is missing or invalid");
    if (!Array.isArray(result?.value) || result.value.length !== 2 || !result.value[0] || !result.value[1]) {
      throw new Error("RPC did not return both ATA and mint accounts");
    }
    const verified = await verifyClassicSplAtaEvidence({
      wallet, mint, tokenAccountAddress: ata,
      tokenAccountInfo: result.value[0], mintAccountInfo: result.value[1],
      expectedAmount, tokenProgramId: input.tokenProgramId || TOKEN_PROGRAM_ID
    });
    if (!verified.ok) return verified;
    const rpcEvidence = { ...verified, wallet, mint, slot, commitment: "confirmed", source: "solana-json-rpc" };
    verifiedWalletAtaEvidence.add(rpcEvidence);
    return Object.freeze(rpcEvidence);
  } catch (error) {
    return { ok: false, reason: typeof error?.message === "string" && error.message ? error.message : "RPC account evidence rejected" };
  }
}


function decodeRpcBase64Account(accountInfo, label) {
  if (!accountInfo || typeof accountInfo !== "object" || Array.isArray(accountInfo)) throw new Error(label + " RPC account is missing");
  if (accountInfo.executable !== false) throw new Error(label + " account executable flag is invalid");
  if (!Number.isSafeInteger(accountInfo.lamports) || accountInfo.lamports <= 0) throw new Error(label + " account lamports are invalid");
  const data = accountInfo.data;
  if (!Array.isArray(data) || data.length !== 2 || data[1] !== "base64" ||
      typeof data[0] !== "string" || data[0].length === 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data[0])) {
    throw new Error(label + " account must contain canonical base64 data");
  }
  const binary = atob(data[0]);
  if (btoa(binary) !== data[0]) throw new Error(label + " account base64 is non-canonical");
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}

function verifyToken2022AtaEvidence(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Token-2022 evidence input must be an object");
    const { wallet, mint, tokenAccountAddress, tokenAccountInfo, mintAccountInfo, expectedAmount } = input;
    decodeBase58(wallet); decodeBase58(mint); decodeBase58(tokenAccountAddress);
    if (typeof expectedAmount !== "string" || !/^(0|[1-9][0-9]*)$/.test(expectedAmount) ||
        BigInt(expectedAmount) > 0xffffffffffffffffn) throw new Error("expectedAmount must be a canonical u64 decimal string");
    if (tokenAccountAddress !== input.derivedAta) throw new Error("Token-2022 ATA address does not match the derived wallet/mint address");
    if (tokenAccountInfo?.owner !== TOKEN_2022_PROGRAM_ID || mintAccountInfo?.owner !== TOKEN_2022_PROGRAM_ID) {
      throw new Error("Token-2022 ATA and mint must both be owned by the canonical Token-2022 program");
    }
    const token = decodeRpcBase64Account(tokenAccountInfo, "Token-2022 token");
    const mintBytes = decodeRpcBase64Account(mintAccountInfo, "Token-2022 mint");
    if (!sameKey(token.subarray(0, 32), mint)) throw new Error("Token-2022 account mint does not match requested mint");
    if (!sameKey(token.subarray(32, 64), wallet)) throw new Error("Token-2022 account authority does not match wallet");
    const amount = readU64(token, 64);
    if (amount !== BigInt(expectedAmount)) throw new Error("Token-2022 account amount does not match expected amount");
    if (token[108] !== 1) throw new Error("Token-2022 account is not initialized and unfrozen");
    if (validateCOption(token, 72, "Token-2022 delegate") !== 0) throw new Error("delegated Token-2022 accounts are not supported");
    validateCOption(token, 109, "Token-2022 native token", 8);
    if (validateCOption(token, 129, "Token-2022 close authority") !== 0) throw new Error("Token-2022 close authority is not supported");
    if (validateCOption(mintBytes, 0, "Token-2022 mint authority") !== 0) throw new Error("Token-2022 mint authority must be disabled");
    if (validateCOption(mintBytes, 46, "Token-2022 freeze authority") !== 0) throw new Error("Token-2022 freeze authority must be disabled");
    if (mintBytes[45] !== 1) throw new Error("Token-2022 mint is not initialized");
    const decodedMint = token2022Policy.decodeToken2022Account({ owner: mintAccountInfo.owner, data: mintBytes, kind: "mint", mintAddressHex: Buffer.from(decodeBase58(mint)).toString("hex") });
    if (decodedMint.ok !== true || decodedMint.supported !== true) throw new Error(decodedMint.reason || "Token-2022 mint extensions are unsupported");
    const decodedAccount = token2022Policy.decodeToken2022Account({ owner: tokenAccountInfo.owner, data: token, kind: "account" });
    if (decodedAccount.ok !== true || decodedAccount.supported !== true) throw new Error(decodedAccount.reason || "Token-2022 account extensions are unsupported");
    // A transfer-fee mint requires TransferFeeAmount on every token account, and only then.
    if ((decodedMint.transferFeeConfig !== null) !== (decodedAccount.transferFeeAmount !== null)) {
      throw new Error("Token-2022 TransferFeeConfig mint and TransferFeeAmount account extensions are inconsistent");
    }
    return {
      ok: true, reason: "raw Token-2022 RPC ATA, wallet, mint, owner, amount, and supported TLV evidence validated",
      derivedAta: tokenAccountAddress, wallet, mint, amount: amount.toString(), tokenProgramId: TOKEN_2022_PROGRAM_ID,
      transferFeeConfig: decodedMint.transferFeeConfig, transferFeeAmount: decodedAccount.transferFeeAmount,
      mintExtensions: decodedMint.extensions, accountExtensions: decodedAccount.extensions
    };
  } catch (error) {
    return { ok: false, reason: error?.message || "Token-2022 ATA evidence rejected" };
  }
}

async function fetchAndVerifyToken2022AtaEvidence(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Token-2022 RPC evidence input is required");
    let rpcRequest = input.rpcRequest;
    if (rpcRequest === undefined && typeof input.rpcUrl === "string") {
      rpcRequest = createSolanaRpcRequest({ endpoint: input.rpcUrl, fetchImpl: input.fetchImpl, timeoutMs: input.timeoutMs });
    }
    if (rpcRequest === undefined && input.env && typeof input.env === "object") {
      rpcRequest = createSolanaRpcRequestFromEnv({ env: input.env, fetchImpl: input.fetchImpl, timeoutMs: input.timeoutMs });
    }
    if (typeof rpcRequest !== "function") throw new Error("a read-only Solana RPC request function, HTTPS rpcUrl, or Worker env is required");
    const { wallet, mint, expectedAmount } = input;
    let epochSnapshot = null;
    if (input.requireEpochEvidence === true) {
      const epochResponse = await rpcRequest("getEpochInfo", [{ commitment: "confirmed" }]);
      const info = epochResponse?.result;
      if (!info || !Number.isSafeInteger(info.epoch) || info.epoch < 0 ||
          !Number.isSafeInteger(info.absoluteSlot) || info.absoluteSlot <= 0 ||
          !Number.isSafeInteger(info.slotIndex) || info.slotIndex < 0 ||
          !Number.isSafeInteger(info.slotsInEpoch) || info.slotsInEpoch <= 0 ||
          info.slotIndex >= info.slotsInEpoch) {
        throw new Error("confirmed RPC epoch information is missing or invalid");
      }
      epochSnapshot = Object.freeze({
        epoch: String(info.epoch), absoluteSlot: info.absoluteSlot,
        slotIndex: info.slotIndex, slotsInEpoch: info.slotsInEpoch,
        commitment: "confirmed", source: "solana-json-rpc"
      });
    }
    const ata = await deriveAssociatedTokenAddress(wallet, mint, TOKEN_2022_PROGRAM_ID);
    const response = await rpcRequest("getMultipleAccounts", [[ata, mint], { encoding: "base64", commitment: "confirmed" }]);
    const result = response?.result, slot = result?.context?.slot;
    if (!Number.isSafeInteger(slot) || slot <= 0) throw new Error("Token-2022 RPC context slot is missing or invalid");
    if (epochSnapshot) {
      const delta = slot - epochSnapshot.absoluteSlot;
      const slotsUntilEpochBoundary = epochSnapshot.slotsInEpoch - epochSnapshot.slotIndex;
      if (delta < 0 || delta >= slotsUntilEpochBoundary) {
        throw new Error("Token-2022 account snapshot cannot be bound to the fetched epoch without crossing an epoch boundary");
      }
    }
    if (!Array.isArray(result?.value) || result.value.length !== 2 || !result.value[0] || !result.value[1]) {
      throw new Error("RPC did not return both Token-2022 ATA and mint accounts");
    }
    const verified = verifyToken2022AtaEvidence({
      wallet, mint, tokenAccountAddress: ata, derivedAta: ata,
      tokenAccountInfo: result.value[0], mintAccountInfo: result.value[1], expectedAmount
    });
    if (!verified.ok) return verified;
    const rpcEvidence = Object.freeze({
      ...verified, slot, commitment: "confirmed", source: "solana-json-rpc",
      ...(epochSnapshot ? { epochEvidence: epochSnapshot } : {})
    });
    verifiedToken2022AtaEvidence.add(rpcEvidence);
    if (epochSnapshot) verifiedToken2022EpochEvidence.add(rpcEvidence);
    return rpcEvidence;
  } catch (error) {
    return { ok: false, reason: error?.message || "Token-2022 RPC account evidence rejected" };
  }
}

function isVerifiedWalletAtaEvidence(evidence) {
  return Boolean(evidence && verifiedWalletAtaEvidence.has(evidence));
}

function isVerifiedToken2022AtaEvidence(evidence) {
  return Boolean(evidence && verifiedToken2022AtaEvidence.has(evidence));
}

function isVerifiedToken2022EpochEvidence(evidence) {
  return Boolean(evidence && verifiedToken2022EpochEvidence.has(evidence) && evidence.epochEvidence?.commitment === "confirmed");
}

function bindJupiterRouteDestinationVaultEvidence({ routeBinding, expectedOutputMint, expectedVaultAuthority, vaultEvidence, walletTokenEvidence } = {}) {
  try {
    // The expected authority is currently caller-supplied. No independent
    // AMM pool-state/PDA provenance verifier is implemented, so it cannot be
    // promoted into route-bound vault authority evidence.
    throw new Error("independent AMM vault-authority provenance is unavailable; caller-supplied expectedVaultAuthority is not proof");
    if (!routeBinding || routeBinding.ok !== true || routeBinding.accountBindingsVerified !== true ||
        !Array.isArray(routeBinding.resolvedAccounts) || routeBinding.resolvedAccounts.length !== 9 ||
        routeBinding.decodedInstruction?.instruction !== "route") {
      throw new Error("verified legacy Jupiter route account binding is required");
    }
    decodeBase58(expectedOutputMint); decodeBase58(expectedVaultAuthority);
    const vaultAddress = routeBinding.resolvedAccounts[4];
    if (routeBinding.resolvedAccounts[5] !== expectedOutputMint) {
      throw new Error("Jupiter route destination mint does not match the expected output mint");
    }
    if (!vaultEvidence || !verifiedDestinationVaultEvidence.has(vaultEvidence) || vaultEvidence.ok !== true || vaultEvidence.source !== "solana-json-rpc" ||
        vaultEvidence.commitment !== "confirmed" || !Number.isSafeInteger(vaultEvidence.slot) ||
        vaultEvidence.slot <= 0 || vaultEvidence.tokenAccountAddress !== vaultAddress ||
        vaultEvidence.authority !== expectedVaultAuthority || vaultEvidence.mint !== expectedOutputMint ||
        vaultEvidence.tokenProgramId !== TOKEN_PROGRAM_ID ||
        typeof vaultEvidence.amount !== "string" || !/^(0|[1-9][0-9]*)$/.test(vaultEvidence.amount)) {
      throw new Error("destination vault evidence does not match the compiled Jupiter route account, expected authority, and output mint");
    }
    if (!walletTokenEvidence || !verifiedWalletRouteTokenEvidence.has(walletTokenEvidence) ||
        walletTokenEvidence.ok !== true || walletTokenEvidence.walletTokenEvidenceBound !== true ||
        walletTokenEvidence.sharedRpcContextSlot !== vaultEvidence.slot) {
      throw new Error("destination vault and wallet ATA evidence must share one confirmed RPC context slot");
    }
    return {
      ok: true,
      reason: "Jupiter destination vault address, authority, output mint, token program, and RPC slot are bound",
      destinationVaultEvidenceBound: true,
      destinationVaultBalance: vaultEvidence.amount,
      sharedRpcContextSlot: vaultEvidence.slot,
      executionApproved: false
    };
  } catch (error) {
    return { ok: false, reason: error?.message || "Jupiter destination vault binding rejected" };
  }
}

function bindJupiterRouteWalletTokenEvidence({ routeBinding, walletPublicKey, expectedInputMint, expectedOutputMint, sourceEvidence, userDestinationEvidence } = {}) {
  try {
    if (!routeBinding || routeBinding.ok !== true ||
        routeBinding.accountBindingsVerified !== true ||
        !Array.isArray(routeBinding.resolvedAccounts) ||
        routeBinding.resolvedAccounts.length !== 9 ||
        !routeBinding.decodedInstruction ||
        routeBinding.decodedInstruction.instruction !== "route") {
      throw new Error("verified legacy Jupiter route account binding is required");
    }
    for (const [name, value] of [
      ["walletPublicKey", walletPublicKey],
      ["expectedInputMint", expectedInputMint],
      ["expectedOutputMint", expectedOutputMint]
    ]) {
      decodeBase58(value);
    }
    const accounts = routeBinding.resolvedAccounts;
    if (accounts[1] !== walletPublicKey || accounts[5] !== expectedOutputMint) {
      throw new Error("Jupiter route wallet or destination mint does not match the expected swap");
    }
    const validateEvidence = (evidence, name, expectedAta, expectedMint) => {
      if (!evidence || !verifiedWalletAtaEvidence.has(evidence) ||
          (expectedMint === WRAPPED_SOL_MINT && !verifiedWrappedSolAtaEvidence.has(evidence)) || evidence.ok !== true || evidence.source !== "solana-json-rpc" ||
          evidence.commitment !== "confirmed" || !Number.isSafeInteger(evidence.slot) ||
          evidence.slot <= 0 || evidence.wallet !== walletPublicKey ||
          evidence.mint !== expectedMint || evidence.derivedAta !== expectedAta ||
          evidence.tokenProgramId !== TOKEN_PROGRAM_ID ||
          typeof evidence.amount !== "string" || !/^(0|[1-9][0-9]*)$/.test(evidence.amount)) {
        throw new Error(name + " is not verified confirmed classic SPL ATA evidence for the bound wallet/mint");
      }
      return BigInt(evidence.amount);
    };
    const sourceAmount = validateEvidence(
      sourceEvidence, "source token account", accounts[2], expectedInputMint
    );
    validateEvidence(
      userDestinationEvidence, "user destination token account", accounts[3], expectedOutputMint
    );
    if (sourceEvidence.slot !== userDestinationEvidence.slot) {
      throw new Error("source and destination ATA evidence must share the same RPC context slot");
    }
    const inputAmount = routeBinding.decodedInstruction.inAmount;
    if (typeof inputAmount !== "string" || !/^[1-9][0-9]*$/.test(inputAmount)) {
      throw new Error("decoded Jupiter input amount is missing or invalid");
    }
    if (sourceAmount < BigInt(inputAmount)) {
      throw new Error("verified source token balance is below the Jupiter input amount");
    }
    const boundEvidence = {
      ok: true,
      reason: "Jupiter route wallet, source/destination ATAs, mints, input amount, and RPC slot are bound",
      walletTokenEvidenceBound: true,
      sourceBalanceCoversInput: true,
      sharedRpcContextSlot: sourceEvidence.slot,
      inputAmount,
      wsolAccountStateVerified: expectedInputMint === WRAPPED_SOL_MINT &&
        verifiedWrappedSolAtaEvidence.has(sourceEvidence),
      wsolLamports: expectedInputMint === WRAPPED_SOL_MINT ? sourceEvidence.lamports : null,
      wsolRentExemptReserveLamports: expectedInputMint === WRAPPED_SOL_MINT
        ? sourceEvidence.rentExemptReserveLamports : null,
      executionApproved: false
    };
    verifiedWalletRouteTokenEvidence.add(boundEvidence);
    return Object.freeze(boundEvidence);
  } catch (error) {
    return { ok: false, reason: error?.message || "Jupiter route token evidence binding rejected" };
  }
}

module.exports = { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, WRAPPED_SOL_MINT, deriveAssociatedTokenAddress, createSolanaRpcRequest, createSolanaRpcRequestFromEnv, verifyWrappedSolAtaEvidence, fetchAndVerifyWrappedSolAtaEvidence, isVerifiedWrappedSolAtaEvidence, isVerifiedWalletAtaEvidence, verifyClassicSplAtaEvidence, fetchAndVerifyClassicSplAtaEvidence, verifyToken2022AtaEvidence, fetchAndVerifyToken2022AtaEvidence, isVerifiedToken2022AtaEvidence, isVerifiedToken2022EpochEvidence, verifyClassicSplTokenVaultEvidence, fetchAndVerifyClassicSplTokenVaultEvidence, bindJupiterRouteWalletTokenEvidence, bindJupiterRouteDestinationVaultEvidence };
