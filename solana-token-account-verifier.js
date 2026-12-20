import { deriveAssociatedTokenAddress, ATA_SUPPORTED_TOKEN_PROGRAM_IDS } from "./solana-associated-token-address.js";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const TOKEN_ACCOUNT_BASE_LENGTH = 165;
const TOKEN_2022_ACCOUNT_TYPE_OFFSET = 165;
const TOKEN_2022_ACCOUNT_TYPE = 2;
const TOKEN_2022_TLV_OFFSET = 166;
const TOKEN_2022_IMMUTABLE_OWNER_EXTENSION = 7;
const TOKEN_ACCOUNT_INITIALIZED = 1;

function decodeBase58(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return null;
  let number = 0n;
  for (const char of value) {
    const digit = BASE58_ALPHABET.indexOf(char);
    if (digit < 0) return null;
    number = number * 58n + BigInt(digit);
  }
  const tail = [];
  while (number > 0n) {
    tail.push(Number(number & 0xffn));
    number >>= 8n;
  }
  tail.reverse();
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros += 1;
  const bytes = Buffer.from([...new Array(zeros).fill(0), ...tail]);
  if (bytes.length !== 32) return null;
  return bytes;
}

function encodeBase58(bytes) {
  let number = 0n;
  for (const byte of bytes) number = (number << 8n) | BigInt(byte);
  let result = "";
  while (number > 0n) {
    const digit = Number(number % 58n);
    result = BASE58_ALPHABET[digit] + result;
    number /= 58n;
  }
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  return "1".repeat(zeros) + result;
}

function readCOptionTag(data, offset) {
  const tag = data.readUInt32LE(offset);
  return tag === 0 || tag === 1 ? tag : null;
}

function isZeroRange(data, start, end) {
  for (let index = start; index < end; index += 1) {
    if (data[index] !== 0) return false;
  }
  return true;
}

function fail(reason) {
  return Object.freeze({
    ok: false,
    reason,
    accountStateVerified: false,
    authorization: false
  });
}

/**
 * Validate an already-fetched, raw token-account record without network access.
 *
 * Classic Token support is limited to the exact 165-byte base account layout.
 * Token-2022 support is intentionally limited to the exact 170-byte ATA
 * base-plus-zero-length-ImmutableOwner layout; all other extension layouts
 * are rejected until a complete, reviewed TLV parser is implemented.
 */
export function verifyRawTokenAccountBinding({ accountInfo, wallet, mint, tokenProgramId } = {}) {
  try {
    if (!accountInfo || typeof accountInfo !== "object" ||
        typeof accountInfo.address !== "string" ||
        typeof accountInfo.programOwner !== "string" ||
        !(accountInfo.data instanceof Uint8Array) ||
        typeof wallet !== "string" || typeof mint !== "string" ||
        !ATA_SUPPORTED_TOKEN_PROGRAM_IDS.includes(tokenProgramId)) {
      return fail("Token account evidence or expected binding is malformed");
    }

    const expectedAta = deriveAssociatedTokenAddress({ owner: wallet, mint, tokenProgramId });
    if (!expectedAta.ok) return fail("Expected ATA could not be derived");

    if (accountInfo.address !== expectedAta.address) {
      return fail("Fetched account address does not match the derived ATA");
    }
    if (accountInfo.programOwner !== tokenProgramId) {
      return fail("Account program owner does not match the selected token program");
    }

    const data = Buffer.from(accountInfo.data);
    let layout = "spl-token-base-165-byte";
    let immutableOwnerExtensionVerified = false;

    if (tokenProgramId === ATA_SUPPORTED_TOKEN_PROGRAM_IDS[1]) {
      // ATA Program initializes Token-2022 ATAs with the zero-length
      // ImmutableOwner extension. Accept only that exact 170-byte layout.
      if (data.length !== 170 ||
          data[TOKEN_2022_ACCOUNT_TYPE_OFFSET] !== TOKEN_2022_ACCOUNT_TYPE ||
          data.readUInt16LE(TOKEN_2022_TLV_OFFSET) !== TOKEN_2022_IMMUTABLE_OWNER_EXTENSION ||
          data.readUInt16LE(TOKEN_2022_TLV_OFFSET + 2) !== 0) {
        return fail("Unsupported Token-2022 account type or TLV extension layout");
      }
      layout = "token-2022-base-165-plus-immutable-owner";
      immutableOwnerExtensionVerified = true;
    } else if (data.length !== TOKEN_ACCOUNT_BASE_LENGTH) {
      return fail("Unsupported token account data length or extension layout");
    }

    const storedMint = encodeBase58(data.subarray(0, 32));
    const tokenAccountOwner = encodeBase58(data.subarray(32, 64));
    const amountAtomic = data.readBigUInt64LE(64).toString();
    const delegateTag = readCOptionTag(data, 72);
    const state = data[108];
    const nativeTag = readCOptionTag(data, 109);
    const delegatedAmountAtomic = data.readBigUInt64LE(121).toString();
    const closeAuthorityTag = readCOptionTag(data, 129);

    if (delegateTag === null || nativeTag === null || closeAuthorityTag === null) {
      return fail("Token account contains an invalid COption tag");
    }
    if ((delegateTag === 0 && !isZeroRange(data, 76, 108)) ||
        (nativeTag === 0 && !isZeroRange(data, 113, 121)) ||
        (closeAuthorityTag === 0 && !isZeroRange(data, 133, 165))) {
      return fail("Token account contains non-canonical payload bytes for an absent COption value");
    }
    if (state !== TOKEN_ACCOUNT_INITIALIZED) {
      return fail("Token account is not in the initialized, transferable base state");
    }
    if (storedMint !== mint) {
      return fail("Token account internal mint does not match the expected mint");
    }
    if (tokenAccountOwner !== wallet) {
      return fail("Token account internal owner does not match the expected wallet");
    }

    return Object.freeze({
      ok: true,
      accountAddress: accountInfo.address,
      accountProgramOwner: accountInfo.programOwner,
      tokenAccountOwner,
      mint: storedMint,
      amountAtomic,
      delegatedAmountAtomic,
      hasDelegate: delegateTag === 1,
      isNative: nativeTag === 1,
      hasCloseAuthority: closeAuthorityTag === 1,
      state: "initialized",
      layout,
      immutableOwnerExtensionVerified,
      associatedTokenAddressVerified: true,
      programOwnerVerified: true,
      mintBindingVerified: true,
      tokenAccountOwnerVerified: true,
      extensionStateVerified: false,
      accountStateVerified: true,
      authorization: false
    });
  } catch {
    return fail("Token account binding verification failed closed");
  }
}
