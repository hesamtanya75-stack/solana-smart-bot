import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const {
  HISTORICAL_SLOT,
  POOL_ADDRESS,
  AMM_CONFIG_ADDRESS,
  fetchAndVerifyHistoricalRaydiumCpmmRawAccountEvidence,
  isVerifiedHistoricalRaydiumCpmmRawAccountEvidence
} = require("../raydium-cpmm-historical-account-evidence.js");

const PROGRAM_ID = "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C";
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const EXPECTED = {
  poolCreator: "5CEbueQnq1Ym2uSSx2xXds3jQAqT1BDnkA59RZobSPAG",
  token0Vault: "26QLF4guM2yBdTPrMwhgWQJwo39epbWC9BwSmGC19UP1",
  token1Vault: "7QJKkmssbZDMN9kyTiNyhSzoNTkD1YeAbfWk9zjzkoCZ",
  lpMint: "2HP36F4guM2yBdTPrMwhgWQJwo39epbWC9BwSmGC19UP1"
};

function decode58(value) {
  let n = 0n;
  for (const char of value) {
    const digit = B58.indexOf(char);
    if (digit < 0) throw new Error("invalid base58 fixture key");
    n = n * 58n + BigInt(digit);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? Buffer.alloc(0) : Buffer.from(hex, "hex");
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros++;
  const bytes = Buffer.concat([Buffer.alloc(zeros), body]);
  if (bytes.length !== 32) throw new Error("fixture key is not 32 bytes");
  return bytes;
}

function discriminator(name) {
  return createHash("sha256").update("account:" + name).digest().subarray(0, 8);
}

function account(owner, bytes) {
  return {
    owner,
    executable: false,
    lamports: 1_000_000,
    data: [bytes.toString("base64"), "base64"]
  };
}

function fixture() {
  const pool = Buffer.alloc(637);
  discriminator("PoolState").copy(pool);
  const poolKeys = [
    AMM_CONFIG_ADDRESS,
    "5CEbueQnq1Ym2uSSx2xXds3jQAqT1BDnkA59RZobSPAG",
    "26QLF4guM2yBdTPrMwhgWQJwo39epbWC9BwSmGC19UP1",
    "7QJKkmssbZDMN9kyTiNyhSzoNTkD1YeAbfWk9zjzkoCZ",
    "2HP36F4guM2yBdTPrMwhgWQJwo39epbWC9BwSmGC19UP1",
    "61ZExsqwkQdbSBDjkPYya4UFHGvCtDCTAzz34iYuf4A4",
    "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS",
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "6PZzXCQX33vAM8zD5ZdLapVTZyMMVHpiNDptpsTPSvAd"
  ];
  poolKeys.forEach((key, index) => decode58(key).copy(pool, 8 + index * 32));
  pool[328] = 253;
  pool[329] = 0;
  pool[330] = 9;
  pool[331] = 6;
  pool[332] = 8;
  pool[389] = 0;
  pool[390] = 1;

  const config = Buffer.alloc(236);
  discriminator("AmmConfig").copy(config);
  config[8] = 254;
  config[9] = 0;
  config.writeUInt16LE(11, 10);

  return {
    poolAccountInfo: account(PROGRAM_ID, pool),
    ammConfigAccountInfo: account(PROGRAM_ID, config)
  };
}

function rpcFixture({ slot = HISTORICAL_SLOT, poolAccountInfo, ammConfigAccountInfo } = {}) {
  const accounts = fixture();
  const pool = poolAccountInfo ?? accounts.poolAccountInfo;
  const config = ammConfigAccountInfo ?? accounts.ammConfigAccountInfo;
  const calls = [];
  const rpcRequest = async (method, params) => {
    calls.push({ method, params });
    const address = params[0];
    const value = address === POOL_ADDRESS ? pool : config;
    return { jsonrpc: "2.0", id: calls.length, result: { context: { slot }, value } };
  };
  return { rpcRequest, calls, ...accounts };
}

test("fetches and verifies historical PoolState and AmmConfig raw bytes at the exact finalized slot", async () => {
  const { rpcRequest, calls } = rpcFixture();
  const result = await fetchAndVerifyHistoricalRaydiumCpmmRawAccountEvidence({ rpcRequest });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.historicalSlot, HISTORICAL_SLOT);
  assert.equal(result.poolStateRaw.byteLength, 637);
  assert.equal(result.ammConfigRaw.byteLength, 236);
  assert.match(result.poolStateRaw.sha256, /^[a-f0-9]{64}$/);
  assert.match(result.ammConfigRaw.sha256, /^[a-f0-9]{64}$/);
  assert.equal(result.poolFields.ammConfig, AMM_CONFIG_ADDRESS);
  assert.equal(result.configFields.index, 11);
  assert.equal(result.historicalPoolStateVerified, true);
  assert.equal(result.historicalAmmConfigVerified, true);
  assert.equal(result.executionApproval, "BLOCKED");
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);
  assert.equal(isVerifiedHistoricalRaydiumCpmmRawAccountEvidence(result), true);
  assert.equal(isVerifiedHistoricalRaydiumCpmmRawAccountEvidence({ ...result }), false);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.method, "getAccountInfo");
    assert.deepEqual(call.params[1], {
      encoding: "base64",
      commitment: "finalized",
      slot: HISTORICAL_SLOT
    });
  }
});

test("rejects historical responses whose context slot differs from the requested slot", async () => {
  const { rpcRequest } = rpcFixture({ slot: HISTORICAL_SLOT + 1 });
  const result = await fetchAndVerifyHistoricalRaydiumCpmmRawAccountEvidence({ rpcRequest });
  assert.equal(result.ok, false);
  assert.match(result.reason, /context slot/);
  assert.equal(result.historicalPoolStateVerified, false);
  assert.equal(result.historicalAmmConfigVerified, false);
  assert.equal(result.executionApproval, "BLOCKED");
});

test("rejects missing historical accounts and archive RPC errors", async () => {
  const missing = await fetchAndVerifyHistoricalRaydiumCpmmRawAccountEvidence({
    rpcRequest: async () => ({ result: { context: { slot: HISTORICAL_SLOT }, value: null } })
  });
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /did not exist/);

  const failed = await fetchAndVerifyHistoricalRaydiumCpmmRawAccountEvidence({
    rpcRequest: async () => ({ error: { code: -32020, message: "out of archive coverage" } })
  });
  assert.equal(failed.ok, false);
  assert.match(failed.reason, /RPC request failed/);
});

test("rejects incorrect owner, discriminator, and PoolState-to-AmmConfig identity", async () => {
  const base = fixture();

  const wrongOwner = {
    ...base.poolAccountInfo,
    owner: "11111111111111111111111111111111"
  };
  const ownerResult = await fetchAndVerifyHistoricalRaydiumCpmmRawAccountEvidence({
    rpcRequest: rpcFixture({ poolAccountInfo: wrongOwner }).rpcRequest
  });
  assert.equal(ownerResult.ok, false);
  assert.match(ownerResult.reason, /owner/);

  const badBytes = Buffer.from(base.poolAccountInfo.data[0], "base64");
  badBytes[0] ^= 1;
  const badDiscriminator = account(PROGRAM_ID, badBytes);
  const discriminatorResult = await fetchAndVerifyHistoricalRaydiumCpmmRawAccountEvidence({
    rpcRequest: rpcFixture({ poolAccountInfo: badDiscriminator }).rpcRequest
  });
  assert.equal(discriminatorResult.ok, false);
  assert.match(discriminatorResult.reason, /discriminator/);

  const mismatchedBytes = Buffer.from(base.poolAccountInfo.data[0], "base64");
  decode58("11111111111111111111111111111111").copy(mismatchedBytes, 8);
  const mismatchResult = await fetchAndVerifyHistoricalRaydiumCpmmRawAccountEvidence({
    rpcRequest: rpcFixture({ poolAccountInfo: account(PROGRAM_ID, mismatchedBytes) }).rpcRequest
  });
  assert.equal(mismatchResult.ok, false);
  assert.match(mismatchResult.reason, /AmmConfig key/);
});
