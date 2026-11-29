import test from "node:test";
import assert from "node:assert/strict";
import { decodeRaydiumCpmmObservationState } from "../raydium-cpmm-observation-state.mjs";
import { RAYDIUM_CPMM_PROGRAM_IDS } from "../raydium-cpmm-pool-state.mjs";

const POOL = "Vote111111111111111111111111111111111111111";
const DISCRIMINATOR = [0x7a, 0xae, 0xc5, 0x35, 0x81, 0x09, 0xa5, 0x84];

function decodeBase58(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const character of value) number = number * 58n + BigInt(alphabet.indexOf(character));
  const bytes = [];
  while (number > 0n) {
    bytes.unshift(Number(number & 255n));
    number >>= 8n;
  }
  const zeroes = value.match(/^1*/)[0].length;
  return Uint8Array.from([...new Array(zeroes).fill(0), ...bytes]);
}

function fixture({ initialized = 1, index = 99, poolId = POOL } = {}) {
  const data = new Uint8Array(4075);
  data.set(DISCRIMINATOR, 0);
  data[8] = initialized;
  new DataView(data.buffer).setUint16(9, index, true);
  data.set(decodeBase58(poolId), 11);
  if (index < 100) {
    const offset = 43 + index * 40;
    const view = new DataView(data.buffer);
    view.setBigUint64(offset, 1700000000n, true);
    view.setBigUint64(offset + 8, 123n, true);
    view.setBigUint64(offset + 16, 4n, true);
    view.setBigUint64(offset + 24, 456n, true);
    view.setBigUint64(offset + 32, 7n, true);
  }
  new DataView(data.buffer).setBigUint64(4043, 1700000001n, true);
  return Buffer.from(data).toString("base64");
}

function decode(dataBase64 = fixture(), overrides = {}) {
  const cluster = overrides.cluster ?? "mainnet-beta";
  return decodeRaydiumCpmmObservationState({
    cluster,
    accountOwnerProgramId: overrides.accountOwnerProgramId ?? RAYDIUM_CPMM_PROGRAM_IDS[cluster],
    dataBase64,
    expectedPoolId: overrides.expectedPoolId ?? POOL
  });
}

test("decodes Raydium CPMM ObservationState and current circular-buffer entry", () => {
  const result = decode();
  assert.equal(result.status, "raydium-cpmm-observation-state-decoded-unverified");
  assert.equal(result.accountDataLength, 4075);
  assert.equal(result.accountDiscriminator, "7aaec5358109a584");
  assert.equal(result.initialized, true);
  assert.equal(result.observationIndex, 99);
  assert.equal(result.observationsCount, 100);
  assert.equal(result.lastUpdateTimestamp, "1700000001");
  assert.equal(result.poolId, POOL);
  assert.equal(result.latestObservation.blockTimestamp, "1700000000");
  assert.equal(result.latestObservation.cumulativeToken0PriceX32, ((4n << 64n) + 123n).toString());
  assert.equal(result.latestObservation.cumulativeToken1PriceX32, ((7n << 64n) + 456n).toString());
  assert.equal(result.poolIdMatchesExpected, true);
  assert.equal(result.rpcProviderAuthenticated, false);
  assert.equal(result.priceFreshnessVerified, false);
  assert.equal(result.approved, false);
});

test("accepts an uninitialized but correctly linked ObservationState", () => {
  const result = decode(fixture({ initialized: 0, index: 0 }));
  assert.equal(result.initialized, false);
  assert.equal(result.observationIndex, 0);
});

test("rejects wrong cluster owner, pool ID, discriminator, and malformed lengths", () => {
  assert.throws(() => decode(fixture(), { accountOwnerProgramId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" }), /owner does not match/);
  assert.throws(() => decode(fixture(), { expectedPoolId: "SysvarRent111111111111111111111111111111111" }), /pool ID does not match/);
  const wrongDiscriminator = Buffer.from(fixture(), "base64");
  wrongDiscriminator[0] ^= 1;
  assert.throws(() => decode(wrongDiscriminator.toString("base64")), /discriminator is invalid/);
  assert.throws(() => decode(Buffer.from(new Uint8Array(4074)).toString("base64")), /exact account size/);
});

test("rejects invalid initialized flag, out-of-range index, accessors, and extra fields", () => {
  assert.throws(() => decode(fixture({ initialized: 2 })), /initialized flag is invalid/);
  assert.throws(() => decode(fixture({ index: 100 })), /index is out of range/);
  const input = {
    cluster: "mainnet-beta",
    accountOwnerProgramId: RAYDIUM_CPMM_PROGRAM_IDS["mainnet-beta"],
    dataBase64: fixture(),
    expectedPoolId: POOL
  };
  Object.defineProperty(input, "dataBase64", {
    enumerable: true,
    get() { throw new Error("must not execute"); }
  });
  assert.throws(() => decodeRaydiumCpmmObservationState(input), /accessors or hidden fields/);
  assert.throws(() => decodeRaydiumCpmmObservationState({
    cluster: "mainnet-beta",
    accountOwnerProgramId: RAYDIUM_CPMM_PROGRAM_IDS["mainnet-beta"],
    dataBase64: fixture(),
    expectedPoolId: POOL,
    approved: true
  }), /missing or unsupported fields/);
});
