// Layout and cluster program IDs reviewed against upstream Raydium source at:
// https://github.com/raydium-io/raydium-cp-swap/tree/3d69122790e97cd6aff24e8ba95940793773f58c
//   programs/cp-swap/src/lib.rs (mainnet-beta/devnet declare_id!)
//   programs/cp-swap/src/states/pool.rs (PoolState fields and LEN = 637)
// The upstream Anchor account discriminator is sha256("account:PoolState")[0..8].
// Program address inventory: https://github.com/raydium-io/raydium-docs-v1/blob/main/reference/program-addresses.mdx
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export const RAYDIUM_CPMM_PROGRAM_IDS = Object.freeze({
  "mainnet-beta": "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C",
  devnet: "DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb"
});

const POOL_STATE_DISCRIMINATOR = Uint8Array.of(
  0xf7, 0xed, 0xe3, 0xf5, 0xd7, 0xc3, 0xde, 0x46
);
const POOL_STATE_LENGTH = 637;
const BASE_ACCOUNT_LENGTH = 8 + 10 * 32 + 5 + 7 * 8 + 2 + 6 + 2 * 8 + 28 * 8;
const MAX_ENCODED_LENGTH = 4 * Math.ceil(POOL_STATE_LENGTH / 3);

function readInput(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error("Raydium CPMM decoder input must be a plain object");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const allowed = new Set(["accountOwnerProgramId", "dataBase64", "cluster"]);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== "string" || !allowed.has(key)) ||
      ["accountOwnerProgramId", "dataBase64", "cluster"].some(key => !Object.hasOwn(descriptors, key))) {
    throw new Error("Raydium CPMM decoder input has missing or unsupported fields");
  }
  const result = Object.create(null);
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error("Raydium CPMM decoder input cannot contain accessors or hidden fields");
    }
    result[key] = descriptor.value;
  }
  return result;
}

function decodeCanonicalBase64(value) {
  if (typeof value !== "string" || value.length !== MAX_ENCODED_LENGTH ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("Raydium CPMM PoolState data must be canonical base64 of the exact account size");
  }
  let binary;
  try {
    binary = atob(value);
  } catch {
    throw new Error("Raydium CPMM PoolState data is invalid base64");
  }
  if (btoa(binary) !== value || binary.length !== POOL_STATE_LENGTH) {
    throw new Error("Raydium CPMM PoolState data has a non-canonical encoding or invalid length");
  }
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function encodePublicKey(bytes) {
  let number = 0n;
  for (const byte of bytes) number = (number << 8n) | BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    encoded = BASE58[Number(number % 58n)] + encoded;
    number /= 58n;
  }
  let leadingZeroes = 0;
  while (leadingZeroes < bytes.length && bytes[leadingZeroes] === 0) leadingZeroes++;
  const result = "1".repeat(leadingZeroes) + encoded;
  if (result.length < 32 || result.length > 44) {
    throw new Error("Raydium CPMM PoolState contains a malformed public key");
  }
  return result;
}

function readKey(data, offset, field) {
  const bytes = data.slice(offset, offset + 32);
  if (bytes.length !== 32 || bytes.every(byte => byte === 0)) {
    throw new Error("Raydium CPMM PoolState " + field + " is missing or invalid");
  }
  return encodePublicKey(bytes);
}

function compareBytes(left, right) {
  for (let index = 0; index < 32; index++) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

/**
 * Decodes the official Raydium CP-Swap PoolState zero-copy account layout.
 *
 * This is a local structural decoder only. It does not fetch RPC data,
 * authenticate a provider, derive PDAs, validate vault/mint account contents,
 * verify source-to-binary reproducibility, or approve a swap/CPI instruction.
 */
export function decodeRaydiumCpmmPoolState(input) {
  const value = readInput(input);
  if (value.cluster !== "mainnet-beta" && value.cluster !== "devnet") {
    throw new Error("Raydium CPMM cluster must be mainnet-beta or devnet");
  }
  const expectedProgramId = RAYDIUM_CPMM_PROGRAM_IDS[value.cluster];
  if (value.accountOwnerProgramId !== expectedProgramId) {
    throw new Error("Pool account owner does not match the official Raydium CPMM program ID for this cluster");
  }

  const data = decodeCanonicalBase64(value.dataBase64);
  if (BASE_ACCOUNT_LENGTH !== POOL_STATE_LENGTH || data.length !== POOL_STATE_LENGTH) {
    throw new Error("Raydium CPMM PoolState account length does not match the reviewed layout");
  }
  for (let index = 0; index < POOL_STATE_DISCRIMINATOR.length; index++) {
    if (data[index] !== POOL_STATE_DISCRIMINATOR[index]) {
      throw new Error("Raydium CPMM PoolState Anchor discriminator is invalid");
    }
  }

  const keys = {
    ammConfig: readKey(data, 8, "amm_config"),
    poolCreator: readKey(data, 40, "pool_creator"),
    token0Vault: readKey(data, 72, "token_0_vault"),
    token1Vault: readKey(data, 104, "token_1_vault"),
    lpMint: readKey(data, 136, "lp_mint"),
    token0Mint: readKey(data, 168, "token_0_mint"),
    token1Mint: readKey(data, 200, "token_1_mint"),
    token0Program: readKey(data, 232, "token_0_program"),
    token1Program: readKey(data, 264, "token_1_program"),
    observation: readKey(data, 296, "observation_key")
  };

  if (compareBytes(data.slice(168, 200), data.slice(200, 232)) >= 0) {
    throw new Error("Raydium CPMM token_0 mint must sort before token_1 mint");
  }
  for (const [field, programId] of [
    ["token_0_program", keys.token0Program],
    ["token_1_program", keys.token1Program]
  ]) {
    if (programId !== TOKEN_PROGRAM_ID && programId !== TOKEN_2022_PROGRAM_ID) {
      throw new Error("Raydium CPMM " + field + " is not a supported SPL Token program");
    }
  }

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const authBump = data[328];
  const status = data[329];
  const lpMintDecimals = data[330];
  const mint0Decimals = data[331];
  const mint1Decimals = data[332];
  const creatorFeeOn = data[389];
  const enableCreatorFee = data[390];

  if ((status & 0xf8) !== 0) {
    throw new Error("Raydium CPMM PoolState contains unsupported status bits");
  }
  if (creatorFeeOn > 2) {
    throw new Error("Raydium CPMM PoolState creator fee mode is invalid");
  }
  if (enableCreatorFee !== 0 && enableCreatorFee !== 1) {
    throw new Error("Raydium CPMM PoolState creator fee flag is invalid");
  }

  return Object.freeze({
    status: "raydium-cpmm-pool-state-decoded-unverified",
    cluster: value.cluster,
    programId: expectedProgramId,
    accountDataLength: data.length,
    accountDiscriminator: "f7ede3f5d7c3de46",
    layoutLength: POOL_STATE_LENGTH,
    authBump,
    poolStatus: status,
    depositEnabled: (status & 1) === 0,
    withdrawEnabled: (status & 2) === 0,
    swapEnabled: (status & 4) === 0,
    lpMintDecimals,
    mint0Decimals,
    mint1Decimals,
    lpSupply: view.getBigUint64(333, true).toString(),
    protocolFeesToken0: view.getBigUint64(341, true).toString(),
    protocolFeesToken1: view.getBigUint64(349, true).toString(),
    fundFeesToken0: view.getBigUint64(357, true).toString(),
    fundFeesToken1: view.getBigUint64(365, true).toString(),
    openTime: view.getBigUint64(373, true).toString(),
    recentEpoch: view.getBigUint64(381, true).toString(),
    creatorFeeOn,
    creatorFeeEnabled: enableCreatorFee === 1,
    creatorFeesToken0: view.getBigUint64(397, true).toString(),
    creatorFeesToken1: view.getBigUint64(405, true).toString(),
    ...keys,
    poolStateLayoutDecoded: true,
    // Raydium's initialize path permits either the deterministic pool PDA or
    // a signer-created pool account. Therefore pool-PDA matching is conditional,
    // while authority/vault/LP-mint/observation PDA checks are mandatory.
    poolAddressMayBeSignerCreated: true,
    poolPdaRequiredForAllPools: false,
    poolPdaVerified: false,
    authorityPdaVerified: false,
    vaultPdasVerified: false,
    lpMintPdaVerified: false,
    observationPdaVerified: false,
    vaultContentsVerified: false,
    authenticatedRpcProvenance: false,
    sourceBinaryReproducibilityVerified: false,
    approved: false,
    cpiVerification: false,
    semanticInstructionVerification: false
  });
}
