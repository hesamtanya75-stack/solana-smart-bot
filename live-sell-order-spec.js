/**
 * Non-authorizing specification validator for a future token-to-SOL sell.
 * This module validates immutable sell intent only. It has no signer, RPC,
 * transaction builder, storage adapter, or submission capability.
 */
import { isValidSolanaPublicKey } from "./solana-wallet-reconciliation.js";

export const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";
const ATOMIC = /^[1-9][0-9]{0,39}$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{16,128}$/;
const QUOTE_TTL_MS = 15_000;
const ORDER_FIELDS = [
  "side", "owner", "tokenMint", "tokenDecimals", "tokenAmountAtomic",
  "outputMint", "minimumOutputLamports", "maxFeeLamports",
  "estimatedFeeLamports", "idempotencyKey", "quote"
];
const QUOTE_FIELDS = [
  "provider", "evidenceClass", "inputMint", "outputMint",
  "inputAmountAtomic", "outputAmountLamports", "fetchedAt"
];

function hasExactFields(value, fields) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort().join(",") === [...fields].sort().join(",");
}

/**
 * A successful result means only that the sell intent is structurally safe
 * for isolated review/tests. It never means that a trade is authorized.
 */
export function validateLiveSellOrderSpec(order, now = Date.now()) {
  const fail = reason => Object.freeze({
    ok: false, mode: "live-sell-order-spec-validation",
    execution: "not-authorized", reason
  });
  try {
    if (!Number.isSafeInteger(now) || now <= 0) return fail("Trusted validation clock is invalid");
    if (!hasExactFields(order, ORDER_FIELDS)) return fail("Sell order contains missing or unsupported fields");
    if (order.side !== "sell") return fail("Only sell-side order specifications are accepted");
    if (!isValidSolanaPublicKey(order.owner)) return fail("Sell owner wallet is invalid");
    if (!isValidSolanaPublicKey(order.tokenMint) || order.tokenMint === WRAPPED_SOL_MINT) {
      return fail("Sell token mint is invalid or is already wrapped SOL");
    }
    if (!Number.isSafeInteger(order.tokenDecimals) || order.tokenDecimals < 0 || order.tokenDecimals > 255) {
      return fail("Sell token decimals are invalid");
    }
    if (typeof order.tokenAmountAtomic !== "string" || !ATOMIC.test(order.tokenAmountAtomic)) {
      return fail("Sell token amount must be a positive exact atomic-unit string");
    }
    if (order.outputMint !== WRAPPED_SOL_MINT) return fail("Sell output must be wrapped SOL");
    for (const [field, value] of [
      ["minimumOutputLamports", order.minimumOutputLamports],
      ["maxFeeLamports", order.maxFeeLamports],
      ["estimatedFeeLamports", order.estimatedFeeLamports]
    ]) {
      if (typeof value !== "string" || !ATOMIC.test(value)) {
        return fail(field + " must be a positive exact lamport string");
      }
    }
    if (BigInt(order.estimatedFeeLamports) > BigInt(order.maxFeeLamports)) {
      return fail("Estimated transaction fee exceeds the configured fee ceiling");
    }
    if (typeof order.idempotencyKey !== "string" || !IDEMPOTENCY_KEY.test(order.idempotencyKey)) {
      return fail("A bounded idempotency key is required");
    }
    const quote = order.quote;
    if (!hasExactFields(quote, QUOTE_FIELDS) ||
        quote.provider !== "jupiter-swap-v2" ||
        quote.evidenceClass !== "provider-response-unverified" ||
        quote.inputMint !== order.tokenMint ||
        quote.outputMint !== WRAPPED_SOL_MINT ||
        quote.inputAmountAtomic !== order.tokenAmountAtomic ||
        typeof quote.outputAmountLamports !== "string" || !ATOMIC.test(quote.outputAmountLamports) ||
        !Number.isSafeInteger(quote.fetchedAt) || quote.fetchedAt <= 0 ||
        quote.fetchedAt > now || now - quote.fetchedAt > QUOTE_TTL_MS) {
      return fail("Sell quote is missing, stale, malformed, or mismatched to the exact order");
    }
    if (BigInt(quote.outputAmountLamports) < BigInt(order.minimumOutputLamports)) {
      return fail("Quoted SOL proceeds are below the required minimum output");
    }
    return Object.freeze({
      ok: true,
      mode: "live-sell-order-spec-validation",
      execution: "not-authorized",
      authorization: false,
      side: "sell",
      owner: order.owner,
      tokenMint: order.tokenMint,
      tokenDecimals: order.tokenDecimals,
      tokenAmountAtomic: order.tokenAmountAtomic,
      outputMint: WRAPPED_SOL_MINT,
      minimumOutputLamports: order.minimumOutputLamports,
      maxFeeLamports: order.maxFeeLamports,
      estimatedFeeLamports: order.estimatedFeeLamports,
      idempotencyKey: order.idempotencyKey,
      quoteFetchedAt: quote.fetchedAt,
      quoteEvidenceClass: quote.evidenceClass,
      quoteAuthenticityVerified: false,
      transactionBuilt: false,
      signed: false,
      submitted: false
    });
  } catch {
    return fail("Sell order specification validation failed closed");
  }
}
