const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const NATIVE_MINT = "So11111111111111111111111111111111111111112";
const TOKEN_PROGRAMS = new Set([TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]);
const BASE_ACCOUNT_LENGTH = 165;
const MAX_TOKEN_ACCOUNT_BYTES = 4096;
// ExtensionType discriminants from spl-token-2022-interface 2.1.0.
// Only account-side variants are valid in a Token-2022 token-account TLV.
const TOKEN_ACCOUNT_EXTENSION_TYPES = new Set([2, 5, 7, 8, 11, 13, 15, 17, 27]);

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
  const decoded = [...new Array(leadingZeroes).fill(0), ...bytes];
  if (decoded.length !== 32) throw new Error(label + " must decode to exactly 32 bytes");
  return Uint8Array.from(decoded);
}

function encodePublicKey(bytes) {
  let number = 0n;
  for (const byte of bytes) number = (number << 8n) | BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    const remainder = Number(number % 58n);
    encoded = BASE58[remainder] + encoded;
    number /= 58n;
  }
  let leadingZeroes = 0;
  while (leadingZeroes < bytes.length && bytes[leadingZeroes] === 0) leadingZeroes++;
  return "1".repeat(leadingZeroes) + encoded;
}

function decodeCanonicalBase64(value) {
  if (typeof value !== "string" || value.length === 0 ||
      value.length > 4 * Math.ceil(MAX_TOKEN_ACCOUNT_BYTES / 3) ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("Vault account data must be canonical base64");
  }
  let binary;
  try {
    binary = atob(value);
  } catch {
    throw new Error("Vault account data is invalid base64");
  }
  if (btoa(binary) !== value) throw new Error("Vault account data is non-canonical base64");
  if (binary.length > MAX_TOKEN_ACCOUNT_BYTES) throw new Error("Vault account data exceeds the size limit");
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function readCOptionPublicKey(view, data, offset, label) {
  const tag = view.getUint32(offset, true);
  const bytes = data.slice(offset + 4, offset + 36);
  if (tag === 0) {
    if (bytes.some(byte => byte !== 0)) {
      throw new Error(label + " None COption must contain zero key bytes");
    }
    return null;
  }
  if (tag !== 1) throw new Error(label + " COption tag is invalid");
  const key = encodePublicKey(bytes);
  if (key === "11111111111111111111111111111111") {
    throw new Error(label + " Some COption cannot contain the default key");
  }
  return key;
}

function readCOptionU64(view, offset, label) {
  const tag = view.getUint32(offset, true);
  const value = view.getBigUint64(offset + 4, true);
  if (tag === 0) {
    if (value !== 0n) throw new Error(label + " None COption must contain zero value");
    return null;
  }
  if (tag !== 1) throw new Error(label + " COption tag is invalid");
  return value;
}

function parseToken2022ExtensionTlv(data) {
  const extensionTypes = [];
  const seen = new Set();
  let offset = BASE_ACCOUNT_LENGTH + 1;
  while (offset < data.length) {
    const remaining = data.length - offset;
    if (remaining < 4) {
      if (data.subarray(offset).every(byte => byte === 0)) break;
      throw new Error("Token-2022 extension TLV header is truncated");
    }
    const type = data[offset] | (data[offset + 1] << 8);
    const length = data[offset + 2] | (data[offset + 3] << 8);
    if (type === 0 && length === 0) {
      if (data.subarray(offset).some(byte => byte !== 0)) {
        throw new Error("Token-2022 extension padding contains nonzero bytes");
      }
      break;
    }
    if (type === 0 || seen.has(type)) {
      throw new Error("Token-2022 extension type is invalid or duplicated");
    }
    if (!TOKEN_ACCOUNT_EXTENSION_TYPES.has(type)) {
      throw new Error("Token-2022 vault extension type is unknown or not valid for Account data");
    }
    const end = offset + 4 + length;
    if (end > data.length) {
      throw new Error("Token-2022 extension value exceeds account data bounds");
    }
    seen.add(type);
    extensionTypes.push(type);
    offset = end;
  }
  return Object.freeze(extensionTypes);
}

/**
 * Decodes only the common SPL Token account base layout (165 bytes).
 * Token-2022 extension payloads are detected but deliberately not interpreted.
 * Expected mint/authority are caller inputs and must themselves come from a
 * separately verified pool-state decoder before this result can be trusted.
 */
export function decodeSplTokenVaultAccount({
  accountOwnerProgramId,
  dataBase64,
  expectedMint,
  expectedAuthority
}) {
  if (!TOKEN_PROGRAMS.has(accountOwnerProgramId)) {
    throw new Error("Vault account owner is not a supported SPL Token program");
  }
  const expectedMintBytes = decodePublicKey(expectedMint, "Expected mint");
  const expectedAuthorityBytes = decodePublicKey(expectedAuthority, "Expected authority");
  const data = decodeCanonicalBase64(dataBase64);
  if (data.length < BASE_ACCOUNT_LENGTH) {
    throw new Error("Vault account data is shorter than the SPL Token base layout");
  }
  if (accountOwnerProgramId === TOKEN_PROGRAM_ID && data.length !== BASE_ACCOUNT_LENGTH) {
    throw new Error("Classic SPL Token account data must be exactly 165 bytes");
  }
  const extensionsPresent = data.length > BASE_ACCOUNT_LENGTH;
  let extensionTypes = Object.freeze([]);
  if (accountOwnerProgramId === TOKEN_2022_PROGRAM_ID && extensionsPresent) {
    if (data[BASE_ACCOUNT_LENGTH] !== 2) {
      throw new Error("Token-2022 extended account is missing the Account type marker");
    }
    if (data.length < BASE_ACCOUNT_LENGTH + 5) {
      throw new Error("Token-2022 extension TLV header is truncated");
    }
    extensionTypes = parseToken2022ExtensionTlv(data);
  }

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const delegate = readCOptionPublicKey(view, data, 72, "Delegate");
  const nativeReserve = readCOptionU64(view, 109, "Native");
  const closeAuthority = readCOptionPublicKey(view, data, 129, "Close authority");
  const delegatedAmount = view.getBigUint64(121, true);
  if (delegate !== null) {
    throw new Error("Raydium pool vault must not have a delegate authority");
  }
  if (delegatedAmount !== 0n) {
    throw new Error("Raydium pool vault delegated amount must be zero");
  }
  if (closeAuthority !== null) {
    throw new Error("Raydium pool vault must not have a close authority");
  }

  const mint = encodePublicKey(data.slice(0, 32));
  const authority = encodePublicKey(data.slice(32, 64));
  if (mint !== expectedMint || expectedMintBytes.some((byte, index) => byte !== data[index])) {
    throw new Error("Vault mint does not match the expected mint");
  }
  if (authority !== expectedAuthority ||
      expectedAuthorityBytes.some((byte, index) => byte !== data[index + 32])) {
    throw new Error("Vault authority does not match the expected pool authority");
  }
  if (mint === NATIVE_MINT) {
    if (accountOwnerProgramId !== TOKEN_PROGRAM_ID ||
        nativeReserve === null || nativeReserve === 0n) {
      throw new Error("Wrapped SOL vault must use the classic token program and a positive native rent reserve");
    }
  } else if (nativeReserve !== null) {
    throw new Error("Non-native Raydium vault must not have a native rent reserve");
  }

  const state = data[108];
  if (state !== 1) {
    throw new Error("Vault token account must be initialized and not frozen");
  }

  return Object.freeze({
    status: "token-vault-layout-consistent-unverified",
    tokenProgramId: accountOwnerProgramId,
    mint,
    authority,
    amountAtomic: view.getBigUint64(64, true).toString(),
    delegateAuthority: delegate,
    delegatedAmount: delegatedAmount.toString(),
    closeAuthority,
    nativeRentReserveLamports: nativeReserve?.toString() ?? null,
    state: "initialized",
    dataLength: data.length,
    extensionsPresent,
    extensionStructureParsed: true,
    extensionTypes,
    extensionsParsed: false,
    transferFeeVerified: false,
    transferHookVerified: false,
    mintMatchesExpected: true,
    authorityMatchesExpected: true,
    poolStateLayoutVerified: false,
    authenticatedRpcProvenance: false,
    approved: false,
    cpiVerification: false,
    semanticInstructionVerification: false
  });
}
