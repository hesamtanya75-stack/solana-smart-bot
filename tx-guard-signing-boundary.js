"use strict";

const { guardJupiterTransaction } = require("./tx-guard.js");

/**
 * Guarded signing boundary.
 *
 * This module deliberately contains no wallet loading, key import, RPC, or
 * transaction submission. A caller must inject a signer. The signer is never
 * invoked unless the unsigned transaction passes the fail-closed guard.
 */
async function signGuardedTransaction({ transactionBase64, config, signer }) {
  if (typeof signer !== "function") {
    throw new Error("a signer function must be explicitly provided");
  }

  const verdict = guardJupiterTransaction({ transactionBase64, config });
  if (!verdict.ok) {
    throw new Error("transaction rejected before signing: " + verdict.reason);
  }

  const signedTransactionBase64 = await signer(transactionBase64);
  if (typeof signedTransactionBase64 !== "string" || !signedTransactionBase64) {
    throw new Error("signer returned an invalid transaction payload");
  }

  return Object.freeze({
    signedTransactionBase64,
    guard: verdict
  });
}

module.exports = { signGuardedTransaction };
