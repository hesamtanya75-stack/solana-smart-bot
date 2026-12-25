"use strict";

/*
 * V29 free/public-RPC transaction evidence.
 * Extracts confirmed transaction metadata only. It never represents transaction
 * metadata as historical account bytes or transaction-time PoolState proof.
 */
const verified = new WeakSet();

function fail(reason) {
  return Object.freeze({
    ok: false,
    reason: String(reason || "Free RPC transaction evidence rejected"),
    source: "solana-json-rpc",
    historicalAccountBytesAvailable: false,
    transactionTimeStateVerified: false,
    executionApproved: false
  });
}

function keyString(value) {
  if (typeof value === "string" && value.length > 0) return value;
  if (value && typeof value.pubkey === "string" && value.pubkey.length > 0) return value.pubkey;
  throw new Error("transaction account key is malformed");
}

function safeBalances(value, label) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(label + " must be an array");
  return value.map((item, index) => {
    if (!item || typeof item !== "object" ||
        !Number.isInteger(item.accountIndex) || item.accountIndex < 0 ||
        typeof item.mint !== "string" ||
        (item.owner !== undefined && item.owner !== null && typeof item.owner !== "string") ||
        (item.programId !== undefined && item.programId !== null && typeof item.programId !== "string") ||
        !item.uiTokenAmount || typeof item.uiTokenAmount.amount !== "string" ||
        !/^(0|[1-9][0-9]*)$/.test(item.uiTokenAmount.amount)) {
      throw new Error(label + " entry " + index + " is incomplete");
    }
    return Object.freeze({
      accountIndex: item.accountIndex,
      mint: item.mint,
      owner: typeof item.owner === "string" ? item.owner : null,
      programId: typeof item.programId === "string" ? item.programId : null,
      amount: item.uiTokenAmount.amount,
      decimals: item.uiTokenAmount.decimals
    });
  });
}

function verifyFreeRpcTransaction({ transaction, signature } = {}) {
  try {
    if (typeof signature !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) {
      throw new Error("transaction signature is invalid");
    }
    if (!transaction || typeof transaction !== "object" ||
        !Number.isSafeInteger(transaction.slot) || transaction.slot <= 0) {
      throw new Error("confirmed transaction and slot are required");
    }
    if (!Array.isArray(transaction.transaction?.signatures) ||
        !transaction.transaction.signatures.includes(signature)) {
      throw new Error("RPC transaction signature does not match request");
    }
    if (!transaction.meta || transaction.meta.err !== null) {
      throw new Error("transaction metadata is missing or transaction failed");
    }
    const message = transaction.transaction.message;
    if (!message || !Array.isArray(message.accountKeys) ||
        !Array.isArray(message.instructions)) {
      throw new Error("transaction message is incomplete");
    }
    const loaded = transaction.meta.loadedAddresses || { writable: [], readonly: [] };
    if (!Array.isArray(loaded.writable) || !Array.isArray(loaded.readonly)) {
      throw new Error("loaded address metadata is malformed");
    }
    const accountKeys = [
      ...message.accountKeys.map(keyString),
      ...loaded.writable.map(keyString),
      ...loaded.readonly.map(keyString)
    ];
    if (new Set(accountKeys).size !== accountKeys.length) {
      throw new Error("resolved transaction account keys contain duplicates");
    }
    const inner = transaction.meta.innerInstructions ?? [];
    if (!Array.isArray(inner)) throw new Error("inner instruction metadata is malformed");
    const cpi = [];
    for (const group of inner) {
      if (!group || !Number.isInteger(group.index) || group.index < 0 ||
          group.index >= message.instructions.length || !Array.isArray(group.instructions)) {
        throw new Error("inner instruction group is malformed");
      }
      for (const ix of group.instructions) {
        if (!ix || typeof ix.programId !== "string" || !Array.isArray(ix.accounts) ||
            ix.accounts.some(index => !Number.isInteger(index) || index < 0 || index >= accountKeys.length)) {
          throw new Error("inner instruction account indexes are malformed");
        }
        cpi.push(Object.freeze({
          topLevelInstructionIndex: group.index,
          programId: ix.programId,
          accounts: Object.freeze(ix.accounts.map(index => accountKeys[index])),
          data: typeof ix.data === "string" ? ix.data : null,
          stackHeight: Number.isInteger(ix.stackHeight) ? ix.stackHeight : null
        }));
      }
    }
    const preTokenBalances = safeBalances(transaction.meta.preTokenBalances, "preTokenBalances");
    const postTokenBalances = safeBalances(transaction.meta.postTokenBalances, "postTokenBalances");
    const result = Object.freeze({
      ok: true,
      source: "solana-json-rpc",
      commitment: "confirmed",
      signature,
      transactionSlot: transaction.slot,
      blockTime: Number.isSafeInteger(transaction.blockTime) ? transaction.blockTime : null,
      accountKeys: Object.freeze(accountKeys),
      topLevelInstructionCount: message.instructions.length,
      cpiInstructionCount: cpi.length,
      cpiInstructions: Object.freeze(cpi),
      preTokenBalances: Object.freeze(preTokenBalances),
      postTokenBalances: Object.freeze(postTokenBalances),
      feeLamports: Number.isSafeInteger(transaction.meta.fee) ? transaction.meta.fee : null,
      historicalAccountBytesAvailable: false,
      transactionTimeStateVerified: false,
      executionApproved: false
    });
    verified.add(result);
    return result;
  } catch (error) {
    return fail(error?.message || "Free RPC transaction evidence rejected");
  }
}

async function fetchAndVerifyFreeRpcTransactionEvidence({ rpcRequest, signature } = {}) {
  try {
    if (typeof rpcRequest !== "function") throw new Error("read-only Solana JSON-RPC request function is required");
    if (typeof signature !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) {
      throw new Error("transaction signature is invalid");
    }
    const response = await rpcRequest("getTransaction", [signature, {
      commitment: "confirmed",
      encoding: "json",
      maxSupportedTransactionVersion: 0
    }]);
    if (response?.error) throw new Error("RPC getTransaction error: " + (response.error.message || "unknown error"));
    if (!response?.result) throw new Error("public RPC did not return the confirmed transaction");
    return verifyFreeRpcTransaction({ transaction: response.result, signature });
  } catch (error) {
    return fail(error?.message || "Free RPC transaction fetch failed");
  }
}

function isVerifiedFreeRpcTransactionEvidence(value) {
  return !!value && typeof value === "object" && verified.has(value);
}

module.exports = {
  verifyFreeRpcTransaction,
  fetchAndVerifyFreeRpcTransactionEvidence,
  isVerifiedFreeRpcTransactionEvidence
};
