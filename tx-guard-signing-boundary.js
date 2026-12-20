"use strict";

const { guardJupiterTransaction } = require("./tx-guard.js");


function decodeCanonicalBase64(value) {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("invalid base64 transaction");
  }
  const binary = atob(value);
  if (btoa(binary) !== value) throw new Error("non-canonical base64 transaction");
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

function signatureLayout(bytes) {
  let offset = 0;
  let count = 0;
  let shift = 0;
  for (let i = 0; i < 3; i++) {
    if (offset >= bytes.length) throw new Error("truncated signature count");
    const byte = bytes[offset++];
    count |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
    if (i === 2) throw new Error("invalid signature count");
  }
  if (count !== 1 || offset + count * 64 > bytes.length) {
    throw new Error("invalid signature layout");
  }
  return { messageOffset: offset + count * 64, signature: bytes.subarray(offset, offset + count * 64) };
}

function assertSignedPayloadMatches(unsignedBase64, signedBase64) {
  const unsignedBytes = decodeCanonicalBase64(unsignedBase64);
  const signedBytes = decodeCanonicalBase64(signedBase64);
  const unsignedLayout = signatureLayout(unsignedBytes);
  const signedLayout = signatureLayout(signedBytes);
  if (unsignedLayout.messageOffset !== signedLayout.messageOffset ||
      unsignedBytes.length - unsignedLayout.messageOffset !== signedBytes.length - signedLayout.messageOffset) {
    throw new Error("signed transaction layout changed");
  }
  for (let i = 0; i < unsignedBytes.length - unsignedLayout.messageOffset; i++) {
    if (unsignedBytes[unsignedLayout.messageOffset + i] !== signedBytes[signedLayout.messageOffset + i]) {
      throw new Error("signer changed the transaction message");
    }
  }
  if (signedLayout.signature.every(byte => byte === 0)) {
    throw new Error("signer returned an empty signature");
  }
}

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
  try {
    assertSignedPayloadMatches(transactionBase64, signedTransactionBase64);
  } catch (error) {
    throw new Error("signer output rejected: " + String(error?.message || error));
  }

  return Object.freeze({
    signedTransactionBase64,
    guard: verdict
  });
}

module.exports = { signGuardedTransaction };
