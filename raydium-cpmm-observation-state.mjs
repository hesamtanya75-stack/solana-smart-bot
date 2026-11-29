const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const OBSERVATION_PROGRAM_IDS = Object.freeze({
  "mainnet-beta": "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C",
  devnet: "DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb"
});
const DISCRIMINATOR = Uint8Array.of(0x7a, 0xae, 0xc5, 0x35, 0x81, 0x09, 0xa5, 0x84);
const OBSERVATION_COUNT = 100;
const OBSERVATION_LENGTH = 40;
const OBSERVATION_STATE_LENGTH = 8 + 1 + 2 + 32 +
  (OBSERVATION_LENGTH * OBSERVATION_COUNT) + (8 * 4);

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
  const zeroes = value.match(/^1*/)[0].length;
  const decoded = Uint8Array.from([...new Array(zeroes).fill(0), ...bytes]);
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
  const expectedEncodedLength = 4 * Math.ceil(OBSERVATION_STATE_LENGTH / 3);
  if (typeof value !== "string" || value.length !== expectedEncodedLength ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("Raydium ObservationState data must be canonical base64 of the exact account size");
  }
  let binary;
  try {
    binary = atob(value);
  } catch {
    throw new Error("Raydium ObservationState data is invalid base64");
  }
  if (btoa(binary) !== value || binary.length !== OBSERVATION_STATE_LENGTH) {
    throw new Error("Raydium ObservationState data has a non-canonical encoding or invalid length");
  }
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function readInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.getPrototypeOf(input) !== Object.prototype) {
    throw new Error("Raydium ObservationState decoder input must be a plain object");
  }
  const descriptors = Object.getOwnPropertyDescriptors(input);
  const allowed = ["cluster", "accountOwnerProgramId", "dataBase64", "expectedPoolId"];
  const keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== "string" || !allowed.includes(key)) ||
      allowed.some(key => !Object.hasOwn(descriptors, key))) {
    throw new Error("Raydium ObservationState decoder input has missing or unsupported fields");
  }
  const output = Object.create(null);
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error("Raydium ObservationState decoder input cannot contain accessors or hidden fields");
    }
    output[key] = descriptor.value;
  }
  return output;
}

/**
 * Decodes the pinned Raydium CP-Swap ObservationState account layout.
 * This is structural evidence only; it does not authenticate RPC provenance
 * or validate price freshness, market quality, or trading suitability.
 */
export function decodeRaydiumCpmmObservationState(input) {
  const value = readInput(input);
  if (value.cluster !== "mainnet-beta" && value.cluster !== "devnet") {
    throw new Error("Raydium ObservationState cluster must be mainnet-beta or devnet");
  }
  if (value.accountOwnerProgramId !== OBSERVATION_PROGRAM_IDS[value.cluster]) {
    throw new Error("ObservationState owner does not match the explicit Raydium CPMM cluster");
  }
  const expectedPoolBytes = decodePublicKey(value.expectedPoolId, "Expected pool ID");
  const data = decodeCanonicalBase64(value.dataBase64);
  for (let index = 0; index < DISCRIMINATOR.length; index++) {
    if (data[index] !== DISCRIMINATOR[index]) {
      throw new Error("Raydium ObservationState Anchor discriminator is invalid");
    }
  }
  const initializedByte = data[8];
  if (initializedByte !== 0 && initializedByte !== 1) {
    throw new Error("Raydium ObservationState initialized flag is invalid");
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const observationIndex = view.getUint16(9, true);
  if (observationIndex >= OBSERVATION_COUNT) {
    throw new Error("Raydium ObservationState observation index is out of range");
  }
  const poolIdBytes = data.slice(11, 43);
  if (poolIdBytes.some((byte, index) => byte !== expectedPoolBytes[index])) {
    throw new Error("Raydium ObservationState pool ID does not match the requested PoolState");
  }
  const poolId = encodePublicKey(poolIdBytes);
  const lastUpdateTimestamp = view.getBigUint64(43 + (OBSERVATION_LENGTH * OBSERVATION_COUNT), true).toString();
  const latestOffset = 43 + (observationIndex * OBSERVATION_LENGTH);
  const latestObservation = Object.freeze({
    blockTimestamp: view.getBigUint64(latestOffset, true).toString(),
    cumulativeToken0PriceX32: (
      view.getBigUint64(latestOffset + 8, true) +
      (view.getBigUint64(latestOffset + 16, true) << 64n)
    ).toString(),
    cumulativeToken1PriceX32: (
      view.getBigUint64(latestOffset + 24, true) +
      (view.getBigUint64(latestOffset + 32, true) << 64n)
    ).toString()
  });
  return Object.freeze({
    status: "raydium-cpmm-observation-state-decoded-unverified",
    cluster: value.cluster,
    programId: OBSERVATION_PROGRAM_IDS[value.cluster],
    accountDataLength: data.length,
    accountDiscriminator: "7aaec5358109a584",
    initialized: initializedByte === 1,
    observationIndex,
    observationsCount: OBSERVATION_COUNT,
    lastUpdateTimestamp,
    poolId,
    latestObservation,
    poolIdMatchesExpected: true,
    rpcProviderAuthenticated: false,
    finalizedCommitmentIndependentlyVerified: false,
    priceFreshnessVerified: false,
    marketSafetyVerified: false,
    approved: false
  });
}
