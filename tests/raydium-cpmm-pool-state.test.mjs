import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeRaydiumCpmmPoolState,
  RAYDIUM_CPMM_PROGRAM_IDS
} from "../raydium-cpmm-pool-state.mjs";

const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const DISCRIMINATOR = [0xf7, 0xed, 0xe3, 0xf5, 0xd7, 0xc3, 0xde, 0x46];

function decodeBase58(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const character of value) number = number * 58n + BigInt(alphabet.indexOf(character));
  const bytes = [];
  while (number > 0n) {
    bytes.unshift(Number(number & 255n));
    number >>= 8n;
  }
  const leadingZeroes = value.match(/^1*/)[0].length;
  return Uint8Array.from([...new Array(leadingZeroes).fill(0), ...bytes]);
}

function fixture({ cluster = "mainnet-beta", status = 0, creatorFeeOn = 0,
  creatorFeeEnabled = 1, reverseMints = false, badTokenProgram = false } = {}) {
  const data = new Uint8Array(637);
  data.set(DISCRIMINATOR, 0);
  const key = (offset, bytes) => data.set(bytes, offset);
  for (const [offset, value] of [
    [8, 1], [40, 2], [72, 3], [104, 4], [136, 5],
    [168, reverseMints ? 7 : 6], [200, reverseMints ? 6 : 7]
  ]) {
    key(offset, new Uint8Array(32).fill(value));
  }
  key(232, decodeBase58(TOKEN));
  key(264, decodeBase58(badTokenProgram ? RAYDIUM_CPMM_PROGRAM_IDS["mainnet-beta"] : TOKEN_2022));
  key(296, new Uint8Array(32).fill(8));
  data[328] = 254;
  data[329] = status;
  data[330] = 9;
  data[331] = 6;
  data[332] = 6;
  const view = new DataView(data.buffer);
  for (const [offset, value] of [
    [333, 123456n], [341, 11n], [349, 12n], [357, 13n],
    [365, 14n], [373, 1700000000n], [381, 900n],
    [397, 15n], [405, 16n]
  ]) view.setBigUint64(offset, value, true);
  data[389] = creatorFeeOn;
  data[390] = creatorFeeEnabled;
  return {
    cluster,
    accountOwnerProgramId: RAYDIUM_CPMM_PROGRAM_IDS[cluster],
    dataBase64: Buffer.from(data).toString("base64")
  };
}

test("decodes official Raydium CPMM PoolState fields and preserves unverified safety boundary", () => {
  const result = decodeRaydiumCpmmPoolState(fixture());
  assert.equal(result.status, "raydium-cpmm-pool-state-decoded-unverified");
  assert.equal(result.cluster, "mainnet-beta");
  assert.equal(result.layoutLength, 637);
  assert.equal(result.accountDiscriminator, "f7ede3f5d7c3de46");
  assert.equal(result.authBump, 254);
  assert.equal(result.poolStatus, 0);
  assert.equal(result.depositEnabled, true);
  assert.equal(result.withdrawEnabled, true);
  assert.equal(result.swapEnabled, true);
  assert.equal(result.lpMintDecimals, 9);
  assert.equal(result.mint0Decimals, 6);
  assert.equal(result.mint1Decimals, 6);
  assert.equal(result.lpSupply, "123456");
  assert.equal(result.protocolFeesToken0, "11");
  assert.equal(result.protocolFeesToken1, "12");
  assert.equal(result.fundFeesToken0, "13");
  assert.equal(result.fundFeesToken1, "14");
  assert.equal(result.openTime, "1700000000");
  assert.equal(result.recentEpoch, "900");
  assert.equal(result.creatorFeeOn, 0);
  assert.equal(result.creatorFeeEnabled, true);
  assert.equal(result.creatorFeesToken0, "15");
  assert.equal(result.creatorFeesToken1, "16");
  assert.equal(result.poolStateLayoutDecoded, true);
  assert.equal(result.poolAddressMayBeSignerCreated, true);
  assert.equal(result.poolPdaRequiredForAllPools, false);
  assert.equal(result.poolPdaVerified, false);
  assert.equal(result.authorityPdaVerified, false);
  assert.equal(result.vaultPdasVerified, false);
  assert.equal(result.lpMintPdaVerified, false);
  assert.equal(result.observationPdaVerified, false);
  assert.equal(result.vaultContentsVerified, false);
  assert.equal(result.authenticatedRpcProvenance, false);
  assert.equal(result.sourceBinaryReproducibilityVerified, false);
  assert.equal(result.approved, false);
  assert.equal(result.cpiVerification, false);
  assert.equal(result.semanticInstructionVerification, false);
});

test("decodes the official Devnet program ID only when the Devnet cluster is explicit", () => {
  const result = decodeRaydiumCpmmPoolState(fixture({ cluster: "devnet" }));
  assert.equal(result.cluster, "devnet");
  assert.equal(result.programId, RAYDIUM_CPMM_PROGRAM_IDS.devnet);
});

test("reports disabled pool operations from the documented status bits", () => {
  const result = decodeRaydiumCpmmPoolState(fixture({ status: 0b101 }));
  assert.equal(result.depositEnabled, false);
  assert.equal(result.withdrawEnabled, true);
  assert.equal(result.swapEnabled, false);
});

test("rejects an owner/program mismatch and unknown cluster instead of guessing", () => {
  const wrongOwner = fixture();
  wrongOwner.accountOwnerProgramId = TOKEN;
  assert.throws(() => decodeRaydiumCpmmPoolState(wrongOwner), /owner does not match/);
  const unknownCluster = fixture();
  unknownCluster.cluster = "testnet";
  assert.throws(() => decodeRaydiumCpmmPoolState(unknownCluster), /cluster must be/);
});

test("rejects malformed size, base64, and Anchor discriminator", () => {
  const short = fixture();
  short.dataBase64 = Buffer.from(new Uint8Array(636)).toString("base64");
  assert.throws(() => decodeRaydiumCpmmPoolState(short), /canonical base64.*exact account size/);

  const malformed = fixture();
  malformed.dataBase64 = "%%%";
  assert.throws(() => decodeRaydiumCpmmPoolState(malformed), /canonical base64/);

  const badDiscriminator = fixture();
  const bytes = Buffer.from(badDiscriminator.dataBase64, "base64");
  bytes[0] ^= 0xff;
  badDiscriminator.dataBase64 = bytes.toString("base64");
  assert.throws(() => decodeRaydiumCpmmPoolState(badDiscriminator), /discriminator is invalid/);
});

test("rejects unsorted mints, unsupported token programs, and invalid state flags", () => {
  assert.throws(() => decodeRaydiumCpmmPoolState(fixture({ reverseMints: true })), /token_0 mint must sort/);
  assert.throws(() => decodeRaydiumCpmmPoolState(fixture({ badTokenProgram: true })), /not a supported SPL Token program/);
  assert.throws(() => decodeRaydiumCpmmPoolState(fixture({ status: 8 })), /unsupported status bits/);
  assert.throws(() => decodeRaydiumCpmmPoolState(fixture({ creatorFeeOn: 3 })), /creator fee mode is invalid/);
  assert.throws(() => decodeRaydiumCpmmPoolState(fixture({ creatorFeeEnabled: 2 })), /creator fee flag is invalid/);
});

test("rejects accessors and extra input fields without invoking getters", () => {
  const accessor = fixture();
  let invoked = false;
  Object.defineProperty(accessor, "dataBase64", {
    enumerable: true,
    get() { invoked = true; throw new Error("must not execute"); }
  });
  assert.throws(() => decodeRaydiumCpmmPoolState(accessor), /accessors or hidden fields/);
  assert.equal(invoked, false);

  const extra = fixture();
  extra.approved = true;
  assert.throws(() => decodeRaydiumCpmmPoolState(extra), /missing or unsupported fields/);
});
