"use strict";

/*
 * V29 transaction block-time metadata binding.
 *
 * This binds the confirmed Solana RPC blockTime for a transaction slot to
 * the same opaque Stage 11 transaction and Stage 16 route. It is chain-reported
 * timestamp metadata only: it is NOT an independent trusted clock, a Roughtime
 * attestation, or proof of historical account/pool state.
 * No signing, submission, or execution authorization is provided.
 */

const stage11 = require("./solana-stage11-binding.js");
const stage16 = require("./solana-stage16-route-binding.js");
const verifiedEvidence = new WeakSet();

function fail(reason) {
  return Object.freeze({
    ok: false,
    reason: String(reason || "transaction blockTime evidence rejected"),
    transactionBlockTimeVerified: false,
    historicalPoolStateVerified: false,
    executionApproval: "BLOCKED"
  });
}

async function fetchAndVerifyTransactionBlockTimeEvidence({
  stage11Evidence,
  routeBinding,
  rpcRequest
} = {}) {
  try {
    if (!stage11.isVerifiedStage11Evidence(stage11Evidence)) {
      throw new Error("authentic opaque Stage 11 transaction evidence required");
    }
    if (!stage16.isVerifiedRouteBinding(routeBinding)) {
      throw new Error("authentic opaque Stage 16 route binding required");
    }
    if (typeof rpcRequest !== "function") {
      throw new Error("read-only Solana RPC request function required");
    }

    const transaction = stage11.getVerifiedStage11Transaction(stage11Evidence);
    if (!transaction || transaction.meta?.err !== null ||
        stage11Evidence.source !== "solana-json-rpc" ||
        stage11Evidence.commitment !== "confirmed") {
      throw new Error("confirmed successful Stage 11 transaction snapshot required");
    }
    const signature = stage11Evidence.signature;
    const transactionSlot = stage11Evidence.transactionSlot;
    if (routeBinding.signature !== signature ||
        routeBinding.transactionSlot !== transactionSlot ||
        transaction.slot !== transactionSlot) {
      throw new Error("Stage 11 transaction and Stage 16 route signature/slot mismatch");
    }

    const transactionBlockTime = transaction.blockTime;
    if (!Number.isSafeInteger(transactionBlockTime) || transactionBlockTime <= 0) {
      throw new Error("confirmed transaction has no valid Solana blockTime");
    }

    const response = await rpcRequest("getBlockTime", [transactionSlot]);
    const rpcBlockTime = response?.result;
    if (!Number.isSafeInteger(rpcBlockTime) || rpcBlockTime <= 0) {
      throw new Error("Solana getBlockTime returned no valid timestamp for transaction slot");
    }
    if (rpcBlockTime !== transactionBlockTime) {
      throw new Error("getTransaction blockTime does not match getBlockTime for the bound slot");
    }

    const evidence = Object.freeze({
      ok: true,
      reason: "Solana-reported blockTime is bound to the authentic Stage 11 transaction and Stage 16 route",
      signature,
      transactionSlot,
      blockTimeUnixSeconds: rpcBlockTime,
      blockTimeSource: "solana-json-rpc-getTransaction+getBlockTime",
      commitment: "confirmed",
      transactionBlockTimeVerified: true,
      historicalPoolStateVerified: false,
      independentTrustedTimeVerified: false,
      executionApproval: "BLOCKED"
    });
    verifiedEvidence.add(evidence);
    return evidence;
  } catch (error) {
    return fail(error?.message || "transaction blockTime evidence rejected");
  }
}

function isVerifiedTransactionBlockTimeEvidence(value) {
  return !!value && typeof value === "object" && verifiedEvidence.has(value);
}

module.exports = {
  fetchAndVerifyTransactionBlockTimeEvidence,
  isVerifiedTransactionBlockTimeEvidence
};
