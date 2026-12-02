function snapshotRecord(value, label, required, optional = []) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(label + " must be a plain record");
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new Error(label + " must be a plain record");
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const result = Object.create(null);
  for (const key of [...required, ...optional]) {
    const descriptor = descriptors[key];
    if (!descriptor) {
      if (required.includes(key)) throw new Error(label + " is missing " + key);
      continue;
    }
    if (!("value" in descriptor) || descriptor.enumerable !== true) throw new Error(label + " contains an accessor or non-enumerable " + key);
    result[key] = descriptor.value;
  }
  return result;
}

function snapshotDenseArray(value, label, exactLength, maximumLength = exactLength) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) throw new Error(label + " must be a plain array");
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const length = descriptors.length?.value;
  if (!Number.isSafeInteger(length) || length < 0 || length > maximumLength ||
      (exactLength !== null && length !== exactLength)) throw new Error(label + " has an invalid length");
  const keys = Reflect.ownKeys(descriptors);
  if (keys.length !== length + 1 || keys.some(key => key !== "length" &&
      (typeof key !== "string" || !/^(?:0|[1-9][0-9]*)$/.test(key) || Number(key) >= length))) {
    throw new Error(label + " must be dense and undecorated");
  }
  const result = new Array(length);
  for (let index = 0; index < length; index++) {
    const descriptor = descriptors[String(index)];
    if (!descriptor || !("value" in descriptor) || descriptor.enumerable !== true) throw new Error(label + " contains a hole or accessor");
    result[index] = descriptor.value;
  }
  return result;
}

const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const MAX_TOKEN_ACCOUNTS = 4096;
const U64_MAX = (1n << 64n) - 1n;

function canonicalPublicKey(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const char of value) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) return false;
    number = number * 58n + BigInt(digit);
  }
  let bytes = 0;
  for (let current = number; current > 0n; current >>= 8n) bytes++;
  return (value.match(/^1*/)?.[0].length ?? 0) + bytes === 32;
}

function decodeCanonicalBase64(value, expectedLength, label) {
  if (typeof value !== "string" ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error(label + " is not canonical base64");
  }
  let decoded;
  try {
    const binary = atob(value);
    decoded = Uint8Array.from(binary, character => character.charCodeAt(0));
  } catch {
    throw new Error(label + " could not be decoded");
  }
  if (decoded.length !== expectedLength || btoa(String.fromCharCode(...decoded)) !== value) {
    throw new Error(label + " has an unsupported byte length or non-canonical encoding");
  }
  return decoded;
}

function readU64LE(bytes, offset) {
  let value = 0n;
  for (let index = 7; index >= 0; index--) {
    value = (value << 8n) | BigInt(bytes[offset + index]);
  }
  return value;
}

function readU32LE(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";

function validateTokenAccountOptions(bytes, mint) {
  const readPublicKeyOption = (offset, label) => {
    const option = readU32LE(bytes, offset);
    const payload = bytes.slice(offset + 4, offset + 36);
    if (option > 1) throw new Error("Token account has an invalid " + label + " option");
    if (option === 0) {
      if (payload.some(byte => byte !== 0)) {
        throw new Error("Token account has a non-canonical empty " + label);
      }
      return null;
    }
    const authority = encodeBase58(payload);
    if (!canonicalPublicKey(authority)) {
      throw new Error("Token account has an invalid " + label);
    }
    return authority;
  };

  const delegate = readPublicKeyOption(72, "delegate");
  const nativeOption = readU32LE(bytes, 109);
  const nativeReserve = readU64LE(bytes, 113);
  if (nativeOption > 1 ||
      (nativeOption === 0 && nativeReserve !== 0n) ||
      (nativeOption === 1 && nativeReserve === 0n) ||
      (mint === WRAPPED_SOL_MINT ? nativeOption !== 1 : nativeOption !== 0)) {
    throw new Error("Token account has an invalid native-token option for its mint");
  }
  readPublicKeyOption(129, "close authority");
  if (delegate === null && readU64LE(bytes, 121) !== 0n) {
    throw new Error("Token account has delegated amount without a delegate");
  }
}

function validateContextSlot(context, label) {
  const slot = snapshotRecord(context, label + " context", ["slot"], ["apiVersion"]).slot;
  if (!Number.isSafeInteger(slot) || slot < 1) {
    throw new Error(label + " is missing a valid RPC context slot");
  }
  return slot;
}

/**
 * Strict parser for a single finalized legacy SPL Token holder census.
 * The production risk layer may consume this result only for holder
 * concentration. It does not enable overall production trust, CPI semantics,
 * or live trading. Token-2022 layouts remain unsupported and fail closed.
 */
export function validateFinalizedHolderCensusSnapshot({
  mint,
  tokenProgramId,
  programAccountsResult,
  mintAccountResult,
  tokenSupplyResult
}) {
  if (!canonicalPublicKey(mint) || tokenProgramId !== TOKEN_PROGRAM_ID) {
    throw new Error("Only a canonical mint owned by the legacy SPL Token program is supported");
  }

  const programResult = snapshotRecord(programAccountsResult, "getProgramAccounts response", ["context", "value"]);
  const mintResult = snapshotRecord(mintAccountResult, "getAccountInfo response", ["context", "value"]);
  const supplyResult = snapshotRecord(tokenSupplyResult, "getTokenSupply response", ["context", "value"]);
  const censusSlot = validateContextSlot(programResult.context, "getProgramAccounts");
  const mintSlot = validateContextSlot(mintResult.context, "getAccountInfo");
  const supplySlot = validateContextSlot(supplyResult.context, "getTokenSupply");
  if (censusSlot !== mintSlot || censusSlot !== supplySlot) {
    throw new Error("Holder census, mint account, and token supply context slots do not match exactly");
  }

  const mintAccount = snapshotRecord(mintResult.value, "Mint account", ["owner", "executable", "lamports", "data"], ["space"]);
  if (!mintAccount || typeof mintAccount !== "object" || Array.isArray(mintAccount) ||
      mintAccount.owner !== TOKEN_PROGRAM_ID || mintAccount.executable !== false ||
      !Number.isSafeInteger(mintAccount.lamports) || mintAccount.lamports < 0 ||
      (mintAccount.space !== undefined && mintAccount.space !== 82) ||
      !Array.isArray(mintAccount.data) || mintAccount.data.length !== 2 ||
      mintAccount.data[1] !== "base64") {
    throw new Error("Mint account envelope is malformed or not owned by the legacy Token program");
  }
  const mintData = snapshotDenseArray(mintAccount.data, "Mint account data tuple", 2);
  if (mintData[1] !== "base64") throw new Error("Mint account data encoding is unsupported");
  const mintBytes = decodeCanonicalBase64(mintData[0], 82, "Mint account data");
  const mintSupply = readU64LE(mintBytes, 36);
  const mintDecimals = mintBytes[44];
  const mintAuthorityOption = readU32LE(mintBytes, 0);
  const freezeAuthorityOption = readU32LE(mintBytes, 46);
  if (mintBytes[45] !== 1 || mintSupply === 0n) {
    throw new Error("Mint account is uninitialized or has zero supply");
  }
  if (mintAuthorityOption > 1 || freezeAuthorityOption > 1) {
    throw new Error("Mint account has invalid authority options");
  }
  const readAuthority = (option, offset, label) => {
    const bytes = mintBytes.slice(offset, offset + 32);
    if (option === 0) {
      if (bytes.some(byte => byte !== 0)) {
        throw new Error("Mint account has a non-canonical empty " + label);
      }
      return null;
    }
    const authority = encodeBase58(bytes);
    if (!canonicalPublicKey(authority)) {
      throw new Error("Mint account has an invalid " + label);
    }
    return authority;
  };
  const mintAuthority = readAuthority(mintAuthorityOption, 4, "mint authority");
  const freezeAuthority = readAuthority(freezeAuthorityOption, 50, "freeze authority");

  const supplyValue = snapshotRecord(supplyResult.value, "getTokenSupply value", ["amount", "decimals"]);
  if (!supplyValue || typeof supplyValue !== "object" || Array.isArray(supplyValue) ||
      typeof supplyValue.amount !== "string" || !/^(?:0|[1-9][0-9]*)$/.test(supplyValue.amount) ||
      !Number.isInteger(supplyValue.decimals) || supplyValue.decimals < 0 ||
      supplyValue.decimals > 255) {
    throw new Error("getTokenSupply value is malformed");
  }
  const supply = BigInt(supplyValue.amount);
  if (supply <= 0n || supply > U64_MAX || supply !== mintSupply ||
      supplyValue.decimals !== mintDecimals) {
    throw new Error("Mint account supply/decimals do not reconcile to getTokenSupply at the shared slot");
  }

  const rows = snapshotDenseArray(programResult.value, "getProgramAccounts rows", null, MAX_TOKEN_ACCOUNTS);
  if (rows.length < 1 || rows.length > MAX_TOKEN_ACCOUNTS) {
    throw new Error("getProgramAccounts holder response is empty or exceeds the bounded account limit");
  }
  const seen = new Set();
  const ownerBalances = new Map();
  let total = 0n;
  const expectedMint = decodeBase58Bytes(mint);
  for (const rawRow of rows) {
    const row = snapshotRecord(rawRow, "Holder census row", ["pubkey", "account"]);
    if (!canonicalPublicKey(row.pubkey) || seen.has(row.pubkey)) {
      throw new Error("Holder census contains a malformed or duplicate account address");
    }
    seen.add(row.pubkey);
    const account = snapshotRecord(row.account, "Holder token account", ["owner", "executable", "lamports", "data"], ["space"]);
    if (!account || typeof account !== "object" || Array.isArray(account) ||
        account.owner !== TOKEN_PROGRAM_ID || account.executable !== false ||
        !Number.isSafeInteger(account.lamports) || account.lamports < 0 ||
        (account.space !== undefined && account.space !== 165) ||
        !Array.isArray(account.data) || account.data.length !== 2 ||
        account.data[1] !== "base64") {
      throw new Error("Holder census contains an unsupported token-account envelope");
    }
    const accountData = snapshotDenseArray(account.data, "Token account data tuple", 2);
    if (accountData[1] !== "base64") throw new Error("Token account data encoding is unsupported");
    const bytes = decodeCanonicalBase64(accountData[0], 165, "Token account data");
    if (bytes[108] !== 1 && bytes[108] !== 2) {
      throw new Error("Holder census contains an uninitialized or invalid token account");
    }
    if (!equalBytes(bytes.slice(0, 32), expectedMint)) {
      throw new Error("Holder census contains an account for a different mint");
    }
    const owner = encodeBase58(bytes.slice(32, 64));
    if (!canonicalPublicKey(owner)) {
      throw new Error("Holder census contains an invalid token authority");
    }
    validateTokenAccountOptions(bytes, mint);
    const amount = readU64LE(bytes, 64);
    total += amount;
    if (amount > 0n) ownerBalances.set(owner, (ownerBalances.get(owner) ?? 0n) + amount);
  }
  if (total !== supply || ownerBalances.size === 0) {
    throw new Error("Holder account amounts do not reconcile exactly to mint supply");
  }
  const topTen = [...ownerBalances.values()].sort((a, b) => a > b ? -1 : a < b ? 1 : 0)
    .slice(0, 10).reduce((sum, amount) => sum + amount, 0n);
  const concentrationScaled = (topTen * 1_000_000n) / supply;
  return Object.freeze({
    status: "validated-finalized-rpc-observation",
    snapshotCoherent: true,
    holderConcentrationEvidenceUsable: true,
    productionTrustEnabled: false,
    contextSlot: censusSlot,
    mint,
    tokenProgramId: TOKEN_PROGRAM_ID,
    tokenAccountCount: rows.length,
    positiveBalanceOwnerCount: ownerBalances.size,
    totalSupplyRaw: supply.toString(),
    decimals: mintDecimals,
    mintAuthority,
    freezeAuthority,
    mintAuthoritySafe: mintAuthority === null,
    freezeAuthoritySafe: freezeAuthority === null,
    totalAccountBalanceRaw: total.toString(),
    topTenOwnerConcentrationPct: Number(concentrationScaled) / 10_000
  });
}

function decodeBase58Bytes(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const char of value) number = number * 58n + BigInt(alphabet.indexOf(char));
  const bytes = [];
  while (number > 0n) {
    bytes.unshift(Number(number & 255n));
    number >>= 8n;
  }
  let zeros = 0;
  while (value[zeros] === "1") zeros++;
  return Uint8Array.from([...new Array(zeros).fill(0), ...bytes]);
}

function encodeBase58(bytes) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const byte of bytes) number = (number << 8n) | BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    encoded = alphabet[Number(number % 58n)] + encoded;
    number /= 58n;
  }
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  return "1".repeat(zeros) + encoded;
}

function equalBytes(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
