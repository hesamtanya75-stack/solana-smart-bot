/**
 * Parse the Token-2022 mint extension TLV area.
 * A mint with extensions has 82 bytes of base state, zero padding through
 * byte 164, a Mint account-type byte at 165, then u16 type/u16 length TLVs.
 * Every structurally valid extension ID is returned for a fail-closed policy decision;
 * malformed TLV records and duplicate IDs fail closed.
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
  const seen = new Set();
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
    if (type === 0 || seen.has(type)) {
      throw new Error("Invalid or duplicate Token-2022 mint extension type");
    }
    if (offset + 4 + length > bytes.length) {
      throw new Error("Token-2022 extension value is truncated");
    }
    extensions.push(type);
    seen.add(type);
    offset += 4 + length;
  }
  return extensions;
}
