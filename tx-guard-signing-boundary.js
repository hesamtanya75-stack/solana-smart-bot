"use strict";

const { createTxGuardConfig, guardJupiterTransaction } = require("./tx-guard.js");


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
    if (i > 0 && (byte & 0x7f) === 0) {
      throw new Error("non-canonical signature count");
    }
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


function decodeBase58PublicKey(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  if (typeof value !== "string" || value.length < 32 || value.length > 44) {
    throw new Error("invalid wallet public key");
  }
  let number = 0n;
  for (const char of value) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) throw new Error("invalid wallet public key");
    number = number * 58n + BigInt(digit);
  }
  let hex = number.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? [] : hex.match(/.{2}/g).map(part => parseInt(part, 16));
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros++;
  const bytes = new Uint8Array(zeros + body.length);
  bytes.set(body, zeros);
  if (bytes.length !== 32) throw new Error("wallet public key must decode to 32 bytes");
  return bytes;
}

async function assertEd25519Signature(signedBase64, walletPublicKey) {
  const bytes = decodeCanonicalBase64(signedBase64);
  const layout = signatureLayout(bytes);
  if (layout.signature.length !== 64) throw new Error("Ed25519 signature must be 64 bytes");
  const message = bytes.subarray(layout.messageOffset);
  const publicKeyBytes = decodeBase58PublicKey(walletPublicKey);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("WebCrypto Ed25519 verification is unavailable");
  let key;
  try {
    key = await subtle.importKey("raw", publicKeyBytes, { name: "Ed25519" }, false, ["verify"]);
  } catch (error) {
    throw new Error("Ed25519 public key import failed: " + String(error?.message || error));
  }
  let valid = false;
  try {
    valid = await subtle.verify({ name: "Ed25519" }, key, layout.signature, message);
  } catch (error) {
    throw new Error("Ed25519 verification failed: " + String(error?.message || error));
  }
  if (!valid) throw new Error("Ed25519 signature verification failed");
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

  let safeConfig;
  try {
    // Snapshot and freeze policy before the async signer boundary. Never read
    // mutable caller-owned policy again after awaiting the signer.
    safeConfig = createTxGuardConfig(config);
  } catch (error) {
    throw new Error("transaction rejected before signing: " + String(error?.message || error));
  }

  const verdict = guardJupiterTransaction({ transactionBase64, config: safeConfig });
  if (!verdict.ok) {
    throw new Error("transaction rejected before signing: " + verdict.reason);
  }

  const signedTransactionBase64 = await signer(transactionBase64);
  if (typeof signedTransactionBase64 !== "string" || !signedTransactionBase64) {
    throw new Error("signer returned an invalid transaction payload");
  }
  try {
    assertSignedPayloadMatches(transactionBase64, signedTransactionBase64);
    await assertEd25519Signature(signedTransactionBase64, safeConfig.walletPublicKey);
  } catch (error) {
    throw new Error("signer output rejected: " + String(error?.message || error));
  }

  return Object.freeze({
    signedTransactionBase64,
    guard: verdict
  });
}

module.exports = { signGuardedTransaction, assertEd25519Signature };
