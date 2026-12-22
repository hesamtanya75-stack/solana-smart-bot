"use strict";

const { createHash } = require("node:crypto");
const { verifyRaydiumCpmmRawAccountEvidence } = require("./raydium-cpmm-account-evidence.js");
const { findPda } = require("./raydium-cpmm-pda-evidence.js");
const CPMM_VAULT_AUTHORITY = findPda([Buffer.from("vault_and_lp_mint_auth_seed")]);

const HISTORICAL_SLOT = 484262363;
const TRANSACTION_SIGNATURE = "4y9wM2cukoYRJnoS3vNNai9CJmrcdXWjaQNMuRx8rKrDyizFvWPmyBJtGSE8RWyMTgaZkrVD8EejaJwfPwjtFMEg";
const POOL_ADDRESS = "uQSejNKHSTUSxKz3a33G9ZT5F3YFN4HaUG1aYZMkFye";
const AMM_CONFIG_ADDRESS = "CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ";
const PROGRAM_ID = "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const SPL_TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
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

function decodeBase58(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const ch of value) {
    const digit = alphabet.indexOf(ch);
    if (digit < 0) throw new Error("invalid base58 public key");
    n = n * 58n + BigInt(digit);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = n === 0n ? Buffer.alloc(0) : Buffer.from(hex, "hex");
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros++;
  const out = Buffer.concat([Buffer.alloc(zeros), body]);
  if (out.length !== 32) throw new Error("public key is not 32 bytes");
  return out;
}

function verifyHistoricalVault(info, label, expectedOwner, expectedMint, expectedAuthority, expectedLength) {
  if (!info || info.owner !== expectedOwner) throw new Error(label + " owner does not match its canonical token program");
  if (info.executable !== false || !Array.isArray(info.data) || info.data[1] !== "base64" ||
      typeof info.data[0] !== "string") throw new Error(label + " raw token account data is invalid");
  const bytes = Buffer.from(info.data[0], "base64");
  if (bytes.toString("base64") !== info.data[0] || bytes.length !== expectedLength) {
    throw new Error(label + " raw token account bytes or pinned length are invalid");
  }
  if (!bytes.subarray(0, 32).equals(decodeBase58(expectedMint))) throw new Error(label + " mint does not match PoolState token mint");
  if (!bytes.subarray(32, 64).equals(decodeBase58(expectedAuthority))) throw new Error(label + " authority does not match the independently derived CPMM vault authority PDA");
  if (bytes[108] !== 1) throw new Error(label + " token account is not initialized");
  if (bytes.readUInt32LE(72) !== 0) throw new Error(label + " delegate is unsupported");
  const nativeOption = bytes.readUInt32LE(109);
  if (nativeOption !== 0 && nativeOption !== 1) throw new Error(label + " native option tag is invalid");
  if (nativeOption === 0 && bytes.subarray(113, 121).some((value) => value !== 0)) {
    throw new Error(label + " absent native option contains nonzero bytes");
  }
  if (bytes.readUInt32LE(129) !== 0) throw new Error(label + " close authority is unsupported");

  let transferFeeAmount = null;
  if (expectedOwner === TOKEN_2022_PROGRAM_ID) {
    // Token-2022 extended accounts: base Account[0..165], AccountType at 165,
    // then TLV entries at 166. TransferFeeAmount is extension type 2 with u64 value.
    if (bytes[165] !== 2) throw new Error(label + " Token-2022 account type is not Account (2)");
    const extensionType = bytes.readUInt16LE(166);
    const extensionLength = bytes.readUInt16LE(168);
    if (extensionType !== 2) throw new Error(label + " Token-2022 TransferFeeAmount extension (type 2) is missing or unsupported");
    if (extensionLength !== 8 || bytes.length !== 170 + extensionLength) {
      throw new Error(label + " Token-2022 TransferFeeAmount TLV length or trailing extensions are invalid");
    }
    transferFeeAmount = Object.freeze({
      extensionType,
      withheldAmount: bytes.readBigUInt64LE(170).toString()
    });
  }

  return Object.freeze({
    mint: expectedMint,
    authority: expectedAuthority,
    tokenProgram: expectedOwner,
    state: bytes[108],
    amount: bytes.readBigUInt64LE(64).toString(),
    byteLength: bytes.length,
    transferFeeAmount
  });
}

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

    const [poolResponse, configResponse, vault0Response, vault1Response] = await Promise.all([
      rpcRequest("getHistoricalAccountInfo", [POOL_ADDRESS, historicalQuery, historicalConfig]),
      rpcRequest("getHistoricalAccountInfo", [AMM_CONFIG_ADDRESS, historicalQuery, historicalConfig]),
      rpcRequest("getHistoricalAccountInfo", [EXPECTED.token0Vault, historicalQuery, historicalConfig]),
      rpcRequest("getHistoricalAccountInfo", [EXPECTED.token1Vault, historicalQuery, historicalConfig])
    ]);
    const poolAccountInfo = historicalAccount(poolResponse, "PoolState", slot, transactionIndex);
    const ammConfigAccountInfo = historicalAccount(configResponse, "AmmConfig", slot, transactionIndex);
    const vault0AccountInfo = historicalAccount(vault0Response, "Vault0", slot, transactionIndex);
    const vault1AccountInfo = historicalAccount(vault1Response, "Vault1", slot, transactionIndex);

    const decoded = verifyRaydiumCpmmRawAccountEvidence({
      programId: PROGRAM_ID,
      poolAddress: POOL_ADDRESS,
      ammConfigAddress: AMM_CONFIG_ADDRESS,
      poolAccountInfo,
      ammConfigAccountInfo,
      expected: EXPECTED
    });
    if (decoded.ok !== true) throw new Error("historical CPMM raw account validation failed: " + decoded.reason);

    if (decoded.poolFields.authBump !== CPMM_VAULT_AUTHORITY.bump) {
      throw new Error("historical PoolState vault authority bump does not match the independently derived CPMM authority PDA");
    }
    const vault0Fields = verifyHistoricalVault(
      vault0AccountInfo, "Vault0", TOKEN_2022_PROGRAM_ID, EXPECTED.token0Mint, CPMM_VAULT_AUTHORITY.address, 178
    );
    const vault1Fields = verifyHistoricalVault(
      vault1AccountInfo, "Vault1", SPL_TOKEN_PROGRAM_ID, EXPECTED.token1Mint, CPMM_VAULT_AUTHORITY.address, 165
    );
    const poolRaw = sha256Base64Account(poolAccountInfo, "PoolState");
    const configRaw = sha256Base64Account(ammConfigAccountInfo, "AmmConfig");
    const vault0Raw = sha256Base64Account(vault0AccountInfo, "Vault0");
    const vault1Raw = sha256Base64Account(vault1AccountInfo, "Vault1");
    if (poolRaw.byteLength !== 637 || configRaw.byteLength !== 236 ||
        vault0Raw.byteLength !== 178 || vault1Raw.byteLength !== 165) {
      throw new Error("historical CPMM raw account byte lengths do not match the pinned layouts");
    }

    const evidence = Object.freeze({
      ok: true,
      reason: "historical finalized PoolState, AmmConfig, Vault0, and Vault1 raw bytes verified at the target transaction position",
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
      vault0LastUpdatedAt: Object.freeze({ ...vault0AccountInfo.lastUpdatedAt }),
      vault1LastUpdatedAt: Object.freeze({ ...vault1AccountInfo.lastUpdatedAt }),
      poolStateRaw: Object.freeze(poolRaw),
      ammConfigRaw: Object.freeze(configRaw),
      vault0Raw: Object.freeze(vault0Raw),
      vault1Raw: Object.freeze(vault1Raw),
      vault0Fields,
      vault1Fields,
      poolFields: decoded.poolFields,
      configFields: decoded.configFields,
      historicalPoolStateVerified: true,
      historicalAmmConfigVerified: true,
      historicalVault0Verified: true,
      historicalVault1Verified: true,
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
      historicalVault0Verified: false,
      historicalVault1Verified: false,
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
