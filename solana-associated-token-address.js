import { createHash } from "node:crypto";

export const ASSOCIATED_TOKEN_PROGRAM_ID =
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

export const ATA_SUPPORTED_TOKEN_PROGRAM_IDS = Object.freeze([
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
]);

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const PDA_MARKER = Buffer.from("ProgramDerivedAddress");
const FIELD_P = (1n << 255n) - 19n;
const CURVE_D = mod(-121665n * modPow(121666n, FIELD_P - 2n));
const SQRT_M1 = modPow(2n, (FIELD_P - 1n) / 4n);

function mod(value) {
  const result = value % FIELD_P;
  return result < 0n ? result + FIELD_P : result;
}

function modPow(base, exponent) {
  let value = mod(base);
  let power = exponent;
  let result = 1n;
  while (power > 0n) {
    if (power & 1n) result = mod(result * value);
    value = mod(value * value);
    power >>= 1n;
  }
  return result;
}

function littleEndianInteger(bytes) {
  let value = 0n;
  for (let i = bytes.length - 1; i >= 0; i -= 1) {
    value = (value << 8n) | BigInt(bytes[i]);
  }
  return value;
}

// Ed25519 compressed-point decompression check, matching the PDA rule that
// an address must not decode as a valid curve point.
function isEd25519Point(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length !== 32) return false;
  const encoded = Buffer.from(bytes);
  const sign = encoded[31] >>> 7;
  encoded[31] &= 0x7f;
  const y = littleEndianInteger(encoded);
  if (y >= FIELD_P) return false;

  const y2 = mod(y * y);
  const u = mod(y2 - 1n);
  const v = mod(CURVE_D * y2 + 1n);
  const x2 = mod(u * modPow(v, FIELD_P - 2n));
  let x = modPow(x2, (FIELD_P + 3n) / 8n);

  if (mod(x * x - x2) !== 0n) x = mod(x * SQRT_M1);
  if (mod(x * x - x2) !== 0n) return false;
  if (x === 0n && sign === 1) return false;
  return true;
}

function decodeBase58(value) {
  if (typeof value !== "string" || value.length === 0) return null;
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
  let leadingZeros = 0;
  while (leadingZeros < value.length && value[leadingZeros] === "1") leadingZeros += 1;
  return Buffer.from([...new Array(leadingZeros).fill(0), ...tail]);
}

function encodeBase58(bytes) {
  let number = littleEndianInteger(Buffer.from(bytes).reverse());
  let encoded = "";
  while (number > 0n) {
    const remainder = Number(number % 58n);
    encoded = BASE58_ALPHABET[remainder] + encoded;
    number /= 58n;
  }
  let leadingZeros = 0;
  while (leadingZeros < bytes.length && bytes[leadingZeros] === 0) leadingZeros += 1;
  return "1".repeat(leadingZeros) + encoded;
}

function canonicalPublicKey(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return null;
  const bytes = decodeBase58(value);
  if (!bytes || bytes.length !== 32 || encodeBase58(bytes) !== value) return null;
  return bytes;
}

function createProgramAddress(seeds, programIdBytes) {
  if (!Array.isArray(seeds) || seeds.some(seed => !Buffer.isBuffer(seed) || seed.length > 32)) {
    throw new TypeError("Invalid PDA seeds");
  }
  const digest = createHash("sha256")
    .update(Buffer.concat([...seeds, programIdBytes, PDA_MARKER]))
    .digest();
  if (isEd25519Point(digest)) throw new Error("Derived address is on curve");
  return digest;
}

function findProgramAddress(seeds, programIdBytes) {
  for (let bump = 255; bump >= 0; bump -= 1) {
    try {
      return { address: createProgramAddress([...seeds, Buffer.from([bump])], programIdBytes), bump };
    } catch (error) {
      if (error?.message !== "Derived address is on curve") throw error;
    }
  }
  throw new Error("Unable to find a viable PDA bump");
}

/**
 * Offline ATA PDA derivation. No network access, account-state validation,
 * mint-owner verification, or transaction authorization is performed.
 */
export function deriveAssociatedTokenAddress({ owner, mint, tokenProgramId } = {}) {
  const ownerBytes = canonicalPublicKey(owner);
  const mintBytes = canonicalPublicKey(mint);
  const tokenProgramBytes = canonicalPublicKey(tokenProgramId);
  const associatedProgramBytes = canonicalPublicKey(ASSOCIATED_TOKEN_PROGRAM_ID);

  if (!ownerBytes || !mintBytes || !tokenProgramBytes || !associatedProgramBytes ||
      !ATA_SUPPORTED_TOKEN_PROGRAM_IDS.includes(tokenProgramId)) {
    return Object.freeze({
      ok: false,
      reason: "ATA derivation inputs are malformed or use an unsupported token program",
      verified: false,
      authorization: false
    });
  }

  try {
    const { address, bump } = findProgramAddress(
      [ownerBytes, tokenProgramBytes, mintBytes],
      associatedProgramBytes
    );
    return Object.freeze({
      ok: true,
      address: encodeBase58(address),
      bump,
      owner,
      mint,
      tokenProgramId,
      associatedTokenProgramId: ASSOCIATED_TOKEN_PROGRAM_ID,
      derivation: "owner-token-program-mint",
      accountExistenceVerified: false,
      mintProgramOwnershipVerified: false,
      accountStateVerified: false,
      authorization: false
    });
  } catch {
    return Object.freeze({
      ok: false,
      reason: "ATA PDA derivation failed closed",
      verified: false,
      authorization: false
    });
  }
}
