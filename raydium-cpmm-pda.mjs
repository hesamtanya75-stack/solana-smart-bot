const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const PDA_MARKER = new TextEncoder().encode("ProgramDerivedAddress");
const SEED_AUTH = new TextEncoder().encode("vault_and_lp_mint_auth_seed");
const SEED_POOL = new TextEncoder().encode("pool");
const SEED_VAULT = new TextEncoder().encode("pool_vault");
const SEED_LP_MINT = new TextEncoder().encode("pool_lp_mint");
const SEED_OBSERVATION = new TextEncoder().encode("observation");

const PROGRAM_IDS = Object.freeze({
  "mainnet-beta": "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C",
  devnet: "DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb"
});

function decodeBase58(value, field, { allowZero = false } = {}) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) {
    throw new Error(field + " must be a base58-encoded 32-byte public key");
  }
  let number = 0n;
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit < 0) throw new Error(field + " contains an invalid base58 character");
    number = number * 58n + BigInt(digit);
  }
  const tail = [];
  while (number > 0n) {
    tail.unshift(Number(number & 255n));
    number >>= 8n;
  }
  let zeroes = 0;
  while (zeroes < value.length && value[zeroes] === "1") zeroes++;
  const bytes = Uint8Array.from([...new Array(zeroes).fill(0), ...tail]);
  if (bytes.length !== 32 || encodeBase58(bytes) !== value) {
    throw new Error(field + " is not a canonical 32-byte public key");
  }
  if (!allowZero && bytes.every(byte => byte === 0)) {
    throw new Error(field + " must not be the all-zero default public key");
  }
  return bytes;
}

function encodeBase58(bytes) {
  let number = 0n;
  for (const byte of bytes) number = (number << 8n) | BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    encoded = BASE58_ALPHABET[Number(number % 58n)] + encoded;
    number /= 58n;
  }
  let zeroes = 0;
  while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes++;
  return "1".repeat(zeroes) + encoded;
}

function concatBytes(parts) {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

const ED25519_FIELD = (1n << 255n) - 19n;
const ED25519_D = ((-121665n * modPow(121666n, ED25519_FIELD - 2n, ED25519_FIELD)) %
  ED25519_FIELD + ED25519_FIELD) % ED25519_FIELD;
const ED25519_SQRT_M1 = modPow(2n, (ED25519_FIELD - 1n) / 4n, ED25519_FIELD);

function modPow(base, exponent, modulus) {
  let value = base % modulus;
  let power = exponent;
  let result = 1n;
  while (power > 0n) {
    if (power & 1n) result = result * value % modulus;
    value = value * value % modulus;
    power >>= 1n;
  }
  return result;
}

function littleEndianInteger(bytes) {
  let value = 0n;
  for (let index = bytes.length - 1; index >= 0; index--) {
    value = (value << 8n) | BigInt(bytes[index]);
  }
  return value;
}

export function isSolanaEd25519CurvePoint(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32) {
    throw new Error("Solana Ed25519 curve check requires exactly 32 bytes");
  }
  // ZIP-215 follows curve25519-dalek's CompressedEdwardsY decompression:
  // ignore the sign bit when testing existence of x, and reduce non-canonical
  // y encodings modulo p. This intentionally differs from strict RFC8032 checks.
  const encodedY = Uint8Array.from(bytes);
  encodedY[31] &= 0x7f;
  const y = littleEndianInteger(encodedY) % ED25519_FIELD;
  const ySquared = y * y % ED25519_FIELD;
  const numerator = (ySquared - 1n + ED25519_FIELD) % ED25519_FIELD;
  const denominator = (ED25519_D * ySquared + 1n) % ED25519_FIELD;
  if (denominator === 0n) return false;
  const xSquared = numerator * modPow(
    denominator, ED25519_FIELD - 2n, ED25519_FIELD
  ) % ED25519_FIELD;
  let x = modPow(xSquared, (ED25519_FIELD + 3n) / 8n, ED25519_FIELD);
  if (x * x % ED25519_FIELD !== xSquared) {
    x = x * ED25519_SQRT_M1 % ED25519_FIELD;
  }
  return x * x % ED25519_FIELD === xSquared;
}

async function createProgramAddress(seeds, programIdBytes) {
  if (!Array.isArray(seeds) || seeds.length < 1 || seeds.length > 16) {
    throw new Error("Solana PDA derivation requires between 1 and 16 seeds");
  }
  for (const seed of seeds) {
    if (!(seed instanceof Uint8Array) || seed.length > 32) {
      throw new Error("Every Solana PDA seed must be a Uint8Array of at most 32 bytes");
    }
  }
  const message = concatBytes([...seeds, programIdBytes, PDA_MARKER]);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("WebCrypto SHA-256 is unavailable for Solana PDA derivation");
  const digest = new Uint8Array(await subtle.digest("SHA-256", message));
  if (isSolanaEd25519CurvePoint(digest)) {
    throw new Error("Derived Solana program address is on the Ed25519 curve");
  }
  return digest;
}

async function findProgramAddress(seeds, programIdBytes) {
  if (!Array.isArray(seeds) || seeds.length < 1 || seeds.length > 15) {
    throw new Error("Solana PDA search requires between 1 and 15 caller seeds");
  }
  for (const seed of seeds) {
    if (!(seed instanceof Uint8Array) || seed.length > 32) {
      throw new Error("Every Solana PDA seed must be a Uint8Array of at most 32 bytes");
    }
  }
  for (let bump = 255; bump >= 0; bump--) {
    try {
      const address = await createProgramAddress(
        [...seeds, Uint8Array.of(bump)],
        programIdBytes
      );
      return Object.freeze({ address: encodeBase58(address), bump });
    } catch (error) {
      if (error?.message !== "Derived Solana program address is on the Ed25519 curve") {
        throw error;
      }
    }
  }
  throw new Error("Unable to find a viable Solana PDA bump");
}

function comparePublicKeys(left, right, leftName, rightName) {
  const leftBytes = decodeBase58(left, leftName);
  const rightBytes = decodeBase58(right, rightName);
  for (let index = 0; index < 32; index++) {
    if (leftBytes[index] !== rightBytes[index]) return leftBytes[index] - rightBytes[index];
  }
  return 0;
}


/**
 * Finds the canonical Solana PDA and bump for supplied seeds and program ID.
 * Exported for deterministic, independent fixture construction and audits.
 */
export async function findSolanaProgramAddress(seeds, programId) {
  // The all-zero public key is the valid Solana System Program ID.
  const programIdBytes = decodeBase58(programId, "programId", { allowZero: true });
  const result = await findProgramAddress(seeds, programIdBytes);
  return Object.freeze({
    address: result.address,
    bump: result.bump
  });
}

/**
 * Computes a Solana program address for a supplied seed list. This low-level
 * primitive is exported so its output can be checked against independent
 * Solana SDK golden vectors; application callers should prefer the
 * Raydium-specific evidence function below.
 */
export async function createSolanaProgramAddress(seeds, programId) {
  // The all-zero public key is the valid Solana System Program ID.
  const programIdBytes = decodeBase58(programId, "programId", { allowZero: true });
  const address = await createProgramAddress(seeds, programIdBytes);
  return encodeBase58(address);
}

/**
 * Derives Raydium CP-Swap PDAs from the pinned upstream seed recipes.
 *
 * This checks address derivation only. It does not prove that the corresponding
 * accounts exist, are finalized, have the expected owner/data, or came from an
 * authenticated RPC response. A non-deterministic pool-state address is valid
 * only when its creation transaction independently proves the required signer.
 */
export async function deriveRaydiumCpmmPdaEvidence(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.getPrototypeOf(input) !== Object.prototype) {
    throw new Error("Raydium CPMM PDA input must be a plain object");
  }
  const allowed = new Set([
    "cluster", "poolStateAddress", "ammConfig", "token0Mint", "token1Mint",
    "token0Vault", "token1Vault", "lpMint", "observation", "authBump"
  ]);
  const descriptors = Object.getOwnPropertyDescriptors(input);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== "string" || !allowed.has(key)) ||
      [...allowed].some(key => !Object.hasOwn(descriptors, key))) {
    throw new Error("Raydium CPMM PDA input has missing or unsupported fields");
  }
  const values = Object.create(null);
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error("Raydium CPMM PDA input cannot contain accessors or hidden fields");
    }
    values[key] = descriptor.value;
  }
  if (values.cluster !== "mainnet-beta" && values.cluster !== "devnet") {
    throw new Error("Raydium CPMM PDA cluster must be mainnet-beta or devnet");
  }
  if (!Number.isInteger(values.authBump) || values.authBump < 0 || values.authBump > 255) {
    throw new Error("Raydium CPMM authBump must be an unsigned byte");
  }

  const programId = decodeBase58(PROGRAM_IDS[values.cluster], "programId");
  const poolState = decodeBase58(values.poolStateAddress, "poolStateAddress");
  const ammConfig = decodeBase58(values.ammConfig, "ammConfig");
  const token0Mint = decodeBase58(values.token0Mint, "token0Mint");
  const token1Mint = decodeBase58(values.token1Mint, "token1Mint");
  const token0Vault = decodeBase58(values.token0Vault, "token0Vault");
  const token1Vault = decodeBase58(values.token1Vault, "token1Vault");
  const lpMint = decodeBase58(values.lpMint, "lpMint");
  const observation = decodeBase58(values.observation, "observation");

  if (comparePublicKeys(values.token0Mint, values.token1Mint, "token0Mint", "token1Mint") >= 0) {
    throw new Error("Raydium CPMM token0Mint must sort before token1Mint");
  }

  const [authority, expectedPool, expectedToken0Vault, expectedToken1Vault,
    expectedLpMint, expectedObservation] = await Promise.all([
    findProgramAddress([SEED_AUTH], programId),
    findProgramAddress([SEED_POOL, ammConfig, token0Mint, token1Mint], programId),
    findProgramAddress([SEED_VAULT, poolState, token0Mint], programId),
    findProgramAddress([SEED_VAULT, poolState, token1Mint], programId),
    findProgramAddress([SEED_LP_MINT, poolState], programId),
    findProgramAddress([SEED_OBSERVATION, poolState], programId)
  ]);

  const deterministicPoolAddressMatches =
    expectedPool.address === values.poolStateAddress;
  return Object.freeze({
    cluster: values.cluster,
    programId: PROGRAM_IDS[values.cluster],
    authorityAddress: authority.address,
    expectedPoolAddress: expectedPool.address,
    deterministicPoolAddressMatches,
    poolAddressMayBeSignerCreated: true,
    authBumpMatchesDerivedAuthority: values.authBump === authority.bump,
    expectedToken0VaultAddress: expectedToken0Vault.address,
    token0VaultAddressMatches: expectedToken0Vault.address === values.token0Vault,
    expectedToken1VaultAddress: expectedToken1Vault.address,
    token1VaultAddressMatches: expectedToken1Vault.address === values.token1Vault,
    expectedLpMintAddress: expectedLpMint.address,
    lpMintAddressMatches: expectedLpMint.address === values.lpMint,
    expectedObservationAddress: expectedObservation.address,
    observationAddressMatches: expectedObservation.address === values.observation,
    bumps: Object.freeze({
      authority: authority.bump,
      deterministicPool: expectedPool.bump,
      token0Vault: expectedToken0Vault.bump,
      token1Vault: expectedToken1Vault.bump,
      lpMint: expectedLpMint.bump,
      observation: expectedObservation.bump
    }),
    accountExistenceVerified: false,
    finalizedRpcProvenanceVerified: false,
    accountOwnersVerified: false,
    accountContentsVerified: false,
    approved: false
  });
}
