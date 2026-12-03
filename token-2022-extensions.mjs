const KNOWN_MINT_EXTENSIONS = new Set([
  1, 3, 4, 6, 9, 10, 12, 14, 16, 18, 19, 20, 21, 22, 23, 24, 25, 26, 28
]);
const ACCOUNT_ONLY_EXTENSIONS = new Set([2, 5, 7, 8, 11, 13, 15, 17, 27]);

/**
 * Parse the Token-2022 mint extension TLV area.
 * A mint with extensions has 82 bytes of base state, zero padding through
 * byte 164, a Mint account-type byte at 165, then u16 type/u16 length TLVs.
 * Unknown, account-only, truncated, or malformed records fail closed.
 */
export function parseToken2022MintExtensions(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new Error("Token-2022 mint data must be decoded bytes");
  }
  if (bytes.length === 82) return [];
  if (bytes.length < 166) {
    throw new Error("Token-2022 mint extension header is truncated");
  }
  for (let i = 82; i < 165; i++) {
    if (bytes[i] !== 0) throw new Error("Token-2022 mint padding is malformed");
  }
  if (bytes[165] !== 1) {
    throw new Error("Token-2022 account type is not Mint");
  }

  const extensions = [];
  let offset = 166;
  while (offset < bytes.length) {
    const remaining = bytes.length - offset;
    if (remaining < 4) {
      if (bytes.subarray(offset).every(byte => byte === 0)) break;
      throw new Error("Token-2022 extension TLV header is truncated");
    }
    const type = bytes[offset] | (bytes[offset + 1] << 8);
    const length = bytes[offset + 2] | (bytes[offset + 3] << 8);
    if (type === 0 && length === 0) {
      if (!bytes.subarray(offset).every(byte => byte === 0)) {
        throw new Error("Token-2022 extension padding is malformed");
      }
      break;
    }
    if (type === 0 || !KNOWN_MINT_EXTENSIONS.has(type) || ACCOUNT_ONLY_EXTENSIONS.has(type)) {
      throw new Error("Unknown or invalid Token-2022 mint extension type");
    }
    if (offset + 4 + length > bytes.length) {
      throw new Error("Token-2022 extension value is truncated");
    }
    extensions.push(type);
    offset += 4 + length;
  }
  return extensions;
}
