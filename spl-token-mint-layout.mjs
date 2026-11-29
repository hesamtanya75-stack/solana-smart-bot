const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const TOKEN_PROGRAMS = new Set([TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]);
const BASE_MINT_LENGTH = 82;
const TOKEN_2022_ACCOUNT_TYPE_OFFSET = 165;
const TOKEN_2022_TLV_OFFSET = 166;
const MAX_MINT_ACCOUNT_BYTES = 4096;
// ExtensionType discriminants from spl-token-2022-interface 2.1.0.
// Only mint-side variants are valid in a Token-2022 mint TLV.
const TOKEN_MINT_EXTENSION_TYPES = new Set([
  1, 3, 4, 6, 9, 10, 12, 14, 16, 18, 19, 20, 21, 22, 23, 24, 25, 26, 28
]);

function decodePublicKey(value, label) {
  if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) {
    throw new Error(label + " must be a canonical 32-byte public key");
  }
  let number = 0n;
  for (const character of value) {
    const digit = BASE58.indexOf(character);
    if (digit < 0) throw new Error(label + " contains an invalid base58 character");
    number = number * 58n + BigInt(digit);
  }
  const bytes = [];
  while (number > 0n) {
    bytes.unshift(Number(number & 255n));
    number >>= 8n;
  }
  const leadingZeroes = value.match(/^1*/)[0].length;
  const decoded = Uint8Array.from([...new Array(leadingZeroes).fill(0), ...bytes]);
  if (decoded.length !== 32) throw new Error(label + " must decode to exactly 32 bytes");
  return decoded;
}

function encodePublicKey(bytes) {
  let number = 0n;
  for (const byte of bytes) number = (number << 8n) | BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    encoded = BASE58[Number(number % 58n)] + encoded;
    number /= 58n;
  }
  let zeroes = 0;
  while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes++;
  return "1".repeat(zeroes) + encoded;
}

function decodeCanonicalBase64(value) {
  if (typeof value !== "string" || value.length === 0 ||
      value.length > 4 * Math.ceil(MAX_MINT_ACCOUNT_BYTES / 3) ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("Mint account data must be canonical base64");
  }
  let binary;
  try {
    binary = atob(value);
  } catch {
    throw new Error("Mint account data is invalid base64");
  }
  if (btoa(binary) !== value) throw new Error("Mint account data is non-canonical base64");
  if (binary.length > MAX_MINT_ACCOUNT_BYTES) throw new Error("Mint account data exceeds the size limit");
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function readCOption(view, data, offset, label) {
  const tag = view.getUint32(offset, true);
  const bytes = data.slice(offset + 4, offset + 36);
  if (tag === 0) {
    if (bytes.some(byte => byte !== 0)) {
      throw new Error(label + " None COption must contain zero key bytes");
    }
    return null;
  }
  if (tag !== 1) throw new Error(label + " COption tag is invalid");
  if (bytes.every(byte => byte === 0)) throw new Error(label + " Some COption cannot contain the default key");
  return encodePublicKey(bytes);
}

function parseToken2022MintExtensions(data) {
  const extensionTypes = [];
  const seen = new Set();
  let offset = TOKEN_2022_TLV_OFFSET;
  while (offset < data.length) {
    const remaining = data.length - offset;
    if (remaining < 4) {
      if (data.subarray(offset).every(byte => byte === 0)) break;
      throw new Error("Token-2022 mint extension TLV header is truncated");
    }
    const type = data[offset] | (data[offset + 1] << 8);
    const length = data[offset + 2] | (data[offset + 3] << 8);
    if (type === 0 && length === 0) {
      if (data.subarray(offset).some(byte => byte !== 0)) {
        throw new Error("Token-2022 mint extension padding contains nonzero bytes");
      }
      break;
    }
    if (type === 0 || seen.has(type)) {
      throw new Error("Token-2022 mint extension type is invalid or duplicated");
    }
    if (!TOKEN_MINT_EXTENSION_TYPES.has(type)) {
      throw new Error("Token-2022 mint extension type is unknown or not valid for Mint data");
    }
    if (offset + 4 + length > data.length) {
      throw new Error("Token-2022 mint extension value exceeds account data bounds");
    }
    seen.add(type);
    extensionTypes.push(type);
    offset += 4 + length;
  }
  return Object.freeze(extensionTypes);
}

/**
 * Decodes the common SPL Mint base layout (82 bytes). Token-2022 extension
 * framing is recognized but extension semantics are deliberately not decoded.
 */
export function decodeSplTokenMintAccount({ accountOwnerProgramId, dataBase64 }) {
  if (!TOKEN_PROGRAMS.has(accountOwnerProgramId)) {
    throw new Error("Mint account owner is not a supported SPL Token program");
  }
  const data = decodeCanonicalBase64(dataBase64);
  if (data.length < BASE_MINT_LENGTH) {
    throw new Error("Mint account data is shorter than the SPL Mint base layout");
  }
  if (accountOwnerProgramId === TOKEN_PROGRAM_ID && data.length !== BASE_MINT_LENGTH) {
    throw new Error("Classic SPL Token mint account data must be exactly 82 bytes");
  }

  const extensionsPresent = data.length > BASE_MINT_LENGTH;
  let extensionTypes = Object.freeze([]);
  if (accountOwnerProgramId === TOKEN_2022_PROGRAM_ID && extensionsPresent) {
    if (data.length < TOKEN_2022_TLV_OFFSET) {
      throw new Error("Token-2022 extended mint is shorter than the padded account-type layout");
    }
    if (data.subarray(BASE_MINT_LENGTH, TOKEN_2022_ACCOUNT_TYPE_OFFSET).some(byte => byte !== 0)) {
      throw new Error("Token-2022 extended mint padding must be zero");
    }
    if (data[TOKEN_2022_ACCOUNT_TYPE_OFFSET] !== 1) {
      throw new Error("Token-2022 extended mint has an invalid Mint account type marker");
    }
    extensionTypes = parseToken2022MintExtensions(data);
  }

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const mintAuthority = readCOption(view, data, 0, "Mint authority");
  const supply = view.getBigUint64(36, true).toString();
  const decimals = data[44];
  const initializedByte = data[45];
  if (initializedByte !== 1) throw new Error("Mint account must be initialized");
  const freezeAuthority = readCOption(view, data, 46, "Freeze authority");

  return Object.freeze({
    status: "spl-token-mint-layout-consistent-unverified",
    tokenProgramId: accountOwnerProgramId,
    supplyAtomic: supply,
    decimals,
    initialized: true,
    mintAuthority,
    freezeAuthority,
    dataLength: data.length,
    extensionsPresent,
    extensionStructureParsed: true,
    extensionTypes,
    extensionsParsed: false,
    transferFeeSemanticsVerified: false,
    transferHookSemanticsVerified: false,
    metadataSemanticsVerified: false,
    authenticatedRpcProvenance: false,
    approved: false
  });
}
