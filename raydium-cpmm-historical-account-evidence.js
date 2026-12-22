"use strict";

const { createHash } = require("node:crypto");
const { verifyRaydiumCpmmRawAccountEvidence } = require("./raydium-cpmm-account-evidence.js");

const HISTORICAL_SLOT = 484262363;
const POOL_ADDRESS = "uQSejNKHSTUSxKz3a33G9ZT5F3YFN4HaUG1aYZMkFye";
const AMM_CONFIG_ADDRESS = "CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ";
const PROGRAM_ID = "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C";
const EXPECTED = Object.freeze({
  ammConfig: AMM_CONFIG_ADDRESS,
  poolCreator: "5CEbueQnq1Ym2uSSx2xXds3jQAqT1BDnkA59RZobSPAG",
  token0Vault: "26QLF4guM2yBdTPrMwhgWQJwo39epbWC9BwSmGC19UP1",
  token1Vault: "7QJKkmssbZDMN9kyTiNyhSzoNTkD1YeAbfWk9zjzkoCZ",
  lpMint: "2HP36ZxoXu2WysGmYJUVo7P9ZDNNoJgovxbcwVNmUf6h",
  token0Mint: "61ZExsqwkQdbSBDjkPYya4UFHGvCtDCTAzz34iYuf4A4",
  token1Mint: "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS",
  token0Program: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  token1Program: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  observation: "6PZzXCQX33vAM8zD5ZdLapVTZyMMVHpiNDptpsTPSvAd"
});
const verifiedHistoricalEvidence = new WeakSet();

function sha256Base64Account(accountInfo, label) {
  const encoded = accountInfo?.data?.[0];
  if (typeof encoded !== "string") throw new Error(label + " raw base64 account bytes are missing");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded) throw new Error(label + " raw base64 bytes are non-canonical");
  return {
    base64: encoded,
    byteLength: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex")
  };
}

function historicalAccount(response, label, slot) {
  if (!response || typeof response !== "object" || response.error) {
    throw new Error(label + " historical getAccountInfo RPC request failed");
  }
  const result = response.result;
  if (!result || !Number.isSafeInteger(result.context?.slot) || result.context.slot !== slot) {
    throw new Error(label + " historical RPC context slot does not equal the requested finalized slot");
  }
  if (!result.value || typeof result.value !== "object") {
    throw new Error(label + " account did not exist at the requested historical slot");
  }
  return result.value;
}

async function fetchAndVerifyHistoricalRaydiumCpmmRawAccountEvidence({
  rpcRequest,
  slot = HISTORICAL_SLOT
} = {}) {
  try {
    if (typeof rpcRequest !== "function") throw new Error("historical archive RPC request function is required");
    if (!Number.isSafeInteger(slot) || slot <= 0) throw new Error("valid historical finalized slot is required");

    const config = { encoding: "base64", commitment: "finalized", slot };
    const [poolResponse, configResponse] = await Promise.all([
      rpcRequest("getAccountInfo", [POOL_ADDRESS, config]),
      rpcRequest("getAccountInfo", [AMM_CONFIG_ADDRESS, config])
    ]);
    const poolAccountInfo = historicalAccount(poolResponse, "PoolState", slot);
    const ammConfigAccountInfo = historicalAccount(configResponse, "AmmConfig", slot);

    const decoded = verifyRaydiumCpmmRawAccountEvidence({
      programId: PROGRAM_ID,
      poolAddress: POOL_ADDRESS,
      ammConfigAddress: AMM_CONFIG_ADDRESS,
      poolAccountInfo,
      ammConfigAccountInfo,
      expected: EXPECTED
    });
    if (decoded.ok !== true) throw new Error("historical CPMM raw account validation failed: " + decoded.reason);

    const poolRaw = sha256Base64Account(poolAccountInfo, "PoolState");
    const configRaw = sha256Base64Account(ammConfigAccountInfo, "AmmConfig");
    if (poolRaw.byteLength !== 637 || configRaw.byteLength !== 236) {
      throw new Error("historical CPMM raw account byte lengths do not match the pinned layouts");
    }

    const evidence = Object.freeze({
      ok: true,
      reason: "historical finalized PoolState and AmmConfig raw bytes verified at the requested slot",
      source: "historical-getAccountInfo-slot",
      providerSemanticsRequired: "finalized account state as of requested slot",
      historicalSlot: slot,
      commitment: "finalized",
      poolAddress: POOL_ADDRESS,
      ammConfigAddress: AMM_CONFIG_ADDRESS,
      programId: PROGRAM_ID,
      poolStateRaw: Object.freeze(poolRaw),
      ammConfigRaw: Object.freeze(configRaw),
      poolFields: decoded.poolFields,
      configFields: decoded.configFields,
      historicalPoolStateVerified: true,
      historicalAmmConfigVerified: true,
      executionApproval: "BLOCKED",
      signingAllowed: false,
      submissionAllowed: false
    });
    verifiedHistoricalEvidence.add(evidence);
    return evidence;
  } catch (error) {
    return Object.freeze({
      ok: false,
      reason: error?.message || "historical CPMM raw account evidence rejected",
      historicalPoolStateVerified: false,
      historicalAmmConfigVerified: false,
      executionApproval: "BLOCKED",
      signingAllowed: false,
      submissionAllowed: false
    });
  }
}

function isVerifiedHistoricalRaydiumCpmmRawAccountEvidence(value) {
  return !!value && typeof value === "object" && verifiedHistoricalEvidence.has(value);
}

module.exports = {
  HISTORICAL_SLOT,
  POOL_ADDRESS,
  AMM_CONFIG_ADDRESS,
  fetchAndVerifyHistoricalRaydiumCpmmRawAccountEvidence,
  isVerifiedHistoricalRaydiumCpmmRawAccountEvidence
};
