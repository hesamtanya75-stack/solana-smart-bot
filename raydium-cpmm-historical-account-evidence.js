"use strict";

const { createHash } = require("node:crypto");
const { verifyRaydiumCpmmRawAccountEvidence } = require("./raydium-cpmm-account-evidence.js");

const HISTORICAL_SLOT = 484262363;
const TRANSACTION_SIGNATURE = "4y9wM2cukoYRJnoS3vNNai9CJmrcdXWjaQNMuRx8rKrDyizFvWPmyBJtGSE8RWyMTgaZkrVD8EejaJwfPwjtFMEg";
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

function resolveTransactionIndex(response, slot) {
  if (!response || typeof response !== "object" || response.error) {
    throw new Error("historical transaction-index lookup via getTransactionsForAddress failed");
  }
  const data = response.result?.data;
  if (!Array.isArray(data)) {
    throw new Error("historical transaction-index response data is missing");
  }
  const matches = data.filter((entry) =>
    entry?.signature === TRANSACTION_SIGNATURE && entry?.slot === slot
  );
  if (matches.length !== 1) {
    throw new Error("historical transaction signature did not resolve to exactly one transaction index");
  }
  const match = matches[0];
  if (!Number.isSafeInteger(match.transactionIndex) || match.transactionIndex < 0) {
    throw new Error("historical transaction index is missing or invalid");
  }
  if (match.err !== null) {
    throw new Error("target historical transaction is not confirmed successful");
  }
  if (response.result.paginationToken) {
    throw new Error("historical transaction-index lookup is incomplete and requires pagination");
  }
  return match.transactionIndex;
}

function historicalAccount(response, label, slot, transactionIndex) {
  if (!response || typeof response !== "object" || response.error) {
    throw new Error(label + " historical getHistoricalAccountInfo request failed");
  }
  const result = response.result;
  // Helius context.slot is the latest indexed slot, not the requested historical slot.
  if (!result || !Number.isSafeInteger(result.context?.slot) || result.context.slot < slot) {
    throw new Error(label + " historical API has not indexed the requested slot");
  }
  if (!result.value || typeof result.value !== "object") {
    throw new Error(label + " account did not exist at the requested historical position");
  }

  const lastUpdatedAt = result.value.lastUpdatedAt;
  if (!lastUpdatedAt || !Number.isSafeInteger(lastUpdatedAt.slot) || lastUpdatedAt.slot > slot) {
    throw new Error(label + " lastUpdatedAt does not prove state at or before the requested slot");
  }
  if (lastUpdatedAt.slot === slot &&
      (!Number.isSafeInteger(lastUpdatedAt.transactionIndex) ||
       lastUpdatedAt.transactionIndex > transactionIndex)) {
    throw new Error(label + " lastUpdatedAt is after or cannot be ordered against the target transaction");
  }
  return result.value;
}

async function fetchAndVerifyHistoricalRaydiumCpmmRawAccountEvidence({
  rpcRequest,
  slot = HISTORICAL_SLOT
} = {}) {
  try {
    if (typeof rpcRequest !== "function") throw new Error("historical Helius RPC request function is required");
    if (!Number.isSafeInteger(slot) || slot <= 0) throw new Error("valid historical finalized slot is required");
    if (slot !== HISTORICAL_SLOT) throw new Error("this evidence adapter is pinned to the reviewed CPMM transaction slot");

    const transactionResponse = await rpcRequest("getTransactionsForAddress", [
      POOL_ADDRESS,
      {
        transactionDetails: "signatures",
        sortOrder: "asc",
        limit: 10,
        commitment: "finalized",
        filters: {
          slot: { gte: slot, lte: slot },
          signature: { gte: TRANSACTION_SIGNATURE, lte: TRANSACTION_SIGNATURE },
          status: "succeeded"
        }
      }
    ]);
    const transactionIndex = resolveTransactionIndex(transactionResponse, slot);
    const historicalQuery = { slot, transactionIndex };
    const historicalConfig = { encoding: "base64", commitment: "finalized" };

    const [poolResponse, configResponse] = await Promise.all([
      rpcRequest("getHistoricalAccountInfo", [POOL_ADDRESS, historicalQuery, historicalConfig]),
      rpcRequest("getHistoricalAccountInfo", [AMM_CONFIG_ADDRESS, historicalQuery, historicalConfig])
    ]);
    const poolAccountInfo = historicalAccount(poolResponse, "PoolState", slot, transactionIndex);
    const ammConfigAccountInfo = historicalAccount(configResponse, "AmmConfig", slot, transactionIndex);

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
      reason: "historical finalized PoolState and AmmConfig raw bytes verified immediately after the target transaction",
      source: "helius-getHistoricalAccountInfo",
      providerSemanticsRequired: "Helius historical state immediately after the exact successful transaction",
      historicalSlot: slot,
      transactionSignature: TRANSACTION_SIGNATURE,
      transactionIndex,
      historicalPosition: "immediately-after-transaction",
      commitment: "finalized",
      poolAddress: POOL_ADDRESS,
      ammConfigAddress: AMM_CONFIG_ADDRESS,
      programId: PROGRAM_ID,
      historicalContextSlot: poolResponse.result.context.slot,
      poolLastUpdatedAt: Object.freeze({ ...poolAccountInfo.lastUpdatedAt }),
      ammConfigLastUpdatedAt: Object.freeze({ ...ammConfigAccountInfo.lastUpdatedAt }),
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
  TRANSACTION_SIGNATURE,
  POOL_ADDRESS,
  AMM_CONFIG_ADDRESS,
  fetchAndVerifyHistoricalRaydiumCpmmRawAccountEvidence,
  isVerifiedHistoricalRaydiumCpmmRawAccountEvidence
};
