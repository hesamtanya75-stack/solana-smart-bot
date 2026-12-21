/**
 * Solana live-trading preparation module.
 *
 * Server-side Jupiter V2 order retrieval only. It is intentionally not wired
 * into the Worker scheduler and cannot sign or submit a transaction.
 * The dedicated wallet address is pinned in code; it cannot be overridden
 * through a dashboard request or an arbitrary environment value.
 */
const SOL_MINT = "So11111111111111111111111111111111111111112";
const EXPECTED_BOT_WALLET = "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy";
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function validateUnsignedTransactionEnvelope(value) {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("Jupiter transaction must be canonical base64");
  }
  const binary = atob(value);
  if (btoa(binary) !== value) throw new Error("Jupiter transaction has non-canonical base64 padding bits");
  if (binary.length < 170 || binary.length > 1232) {
    throw new Error("Jupiter transaction envelope has an invalid serialized size");
  }

  // Solana wire format starts with a compact-u16 signature count followed by
  // 64-byte signature slots. This endpoint is expected to return unsigned data.
  const first = binary.charCodeAt(0);
  if ((first & 0x80) !== 0 || first < 1 || first > 64) {
    throw new Error("Jupiter transaction has an invalid signature count");
  }
  if (binary.length < 1 + first * 64 + 3) {
    throw new Error("Jupiter transaction is truncated before its message header");
  }
  for (let i = 1; i < 1 + first * 64; i++) {
    if (binary.charCodeAt(i) !== 0) {
      throw new Error("Jupiter transaction must be unsigned before guard validation");
    }
  }
  const messageOffset = 1 + first * 64;
  const messagePrefix = binary.charCodeAt(messageOffset);
  if ((messagePrefix & 0x80) !== 0 && (messagePrefix & 0x7f) !== 0) {
    throw new Error("Jupiter transaction uses an unsupported message version");
  }
  return value;
}

function finitePositive(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(name + " must be a positive finite number");
  return n;
}

function readLivePolicy(env = {}) {
  // Fail closed: both explicit enablement and explicit release of the kill switch are required.
  if (env.LIVE_TRADING_ENABLED !== "true") {
    return Object.freeze({ enabled: false, reason: "Live trading feature flag is not explicitly enabled" });
  }
  if (env.LIVE_TRADING_KILL_SWITCH !== "false") {
    return Object.freeze({ enabled: false, reason: "Emergency kill switch is active" });
  }

  const configuredWallet = String(env.BOT_WALLET_PUBLIC_KEY || "").trim();
  if (configuredWallet !== EXPECTED_BOT_WALLET) {
    throw new Error("Configured bot wallet does not match the pinned dedicated wallet");
  }

  const maxTradeLamports = Number(env.LIVE_MAX_TRADE_LAMPORTS);
  const maxDailyLamports = Number(env.LIVE_MAX_DAILY_LAMPORTS);
  const maxSlippageBps = Number(env.LIVE_MAX_SLIPPAGE_BPS);
  const minLiquidityUsd = Number(env.LIVE_MIN_LIQUIDITY_USD);
  const minVolume24hUsd = Number(env.LIVE_MIN_VOLUME_24H_USD);
  const maxOpenPositions = Number(env.LIVE_MAX_OPEN_POSITIONS);

  if (!Number.isSafeInteger(maxTradeLamports) || maxTradeLamports <= 0) throw new Error("LIVE_MAX_TRADE_LAMPORTS must be a positive integer");
  if (!Number.isSafeInteger(maxDailyLamports) || maxDailyLamports < maxTradeLamports) throw new Error("LIVE_MAX_DAILY_LAMPORTS must be an integer at least as large as the trade limit");
  if (!Number.isInteger(maxSlippageBps) || maxSlippageBps < 1 || maxSlippageBps > 100) throw new Error("LIVE_MAX_SLIPPAGE_BPS must be between 1 and 100");
  finitePositive(minLiquidityUsd, "LIVE_MIN_LIQUIDITY_USD");
  finitePositive(minVolume24hUsd, "LIVE_MIN_VOLUME_24H_USD");
  if (!Number.isInteger(maxOpenPositions) || maxOpenPositions < 1 || maxOpenPositions > 10) throw new Error("LIVE_MAX_OPEN_POSITIONS must be between 1 and 10");
  if (!String(env.JUPITER_API_KEY || "").trim()) throw new Error("JUPITER_API_KEY is required");

  return Object.freeze({
    enabled: true,
    wallet: EXPECTED_BOT_WALLET,
    maxTradeLamports,
    maxDailyLamports,
    maxSlippageBps,
    minLiquidityUsd,
    minVolume24hUsd,
    maxOpenPositions
  });
}

/**
 * Fetches an unsigned Jupiter V2 order only. Never submit this transaction
 * without audited Solana message decoding, destination/program allow-listing,
 * dedicated-key signing, and durable idempotency/confirmation handling.
 */
async function getJupiterOrder({ env, inputMint = SOL_MINT, outputMint, amountLamports, fetchImpl = fetch }) {
  const policy = readLivePolicy(env);
  if (!policy.enabled) throw new Error(policy.reason || "Live trading is disabled");
  if (!BASE58.test(String(inputMint)) || !BASE58.test(String(outputMint))) throw new Error("Invalid token mint");
  if (inputMint === outputMint) throw new Error("Input and output mints must differ");
  if (!Number.isSafeInteger(amountLamports) || amountLamports <= 0 || amountLamports > policy.maxTradeLamports) {
    throw new Error("Trade amount exceeds the configured per-trade limit");
  }

  const params = new URLSearchParams({
    inputMint,
    outputMint,
    amount: String(amountLamports),
    taker: policy.wallet,
    slippageBps: String(policy.maxSlippageBps)
  });
  const response = await fetchImpl("https://api.jup.ag/swap/v2/order?" + params.toString(), {
    method: "GET",
    headers: { "x-api-key": String(env.JUPITER_API_KEY).trim(), "Accept": "application/json" },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error("Jupiter order request failed with HTTP " + response.status);
  const order = await response.json();

  if (!order || typeof order !== "object" ||
      typeof order.requestId !== "string" || !order.requestId ||
      typeof order.transaction !== "string" ||
      !/^[0-9]+$/.test(String(order.outAmount || "")) ||
      BigInt(order.outAmount) <= 0n ||
      !Array.isArray(order.routePlan) || order.routePlan.length === 0) {
    throw new Error("Jupiter returned an incomplete or non-executable order");
  }
  validateUnsignedTransactionEnvelope(order.transaction);
  if (order.inputMint && order.inputMint !== inputMint) throw new Error("Jupiter input mint mismatch");
  if (order.outputMint && order.outputMint !== outputMint) throw new Error("Jupiter output mint mismatch");
  if (order.inAmount && String(order.inAmount) !== String(amountLamports)) throw new Error("Jupiter input amount mismatch");

  return Object.freeze({
    requestId: order.requestId,
    transaction: order.transaction,
    inputMint,
    outputMint,
    inputAmount: String(amountLamports),
    outputAmount: String(order.outAmount),
    router: String(order.router || "unknown"),
    transactionVersion: order.transactionVersion ?? 0,
    feeBps: Number.isFinite(Number(order.feeBps)) ? Number(order.feeBps) : null
  });
}

async function executeLiveOrder() {
  throw new Error("Live execution is not implemented; no transaction was signed or submitted");
}

export { SOL_MINT, EXPECTED_BOT_WALLET, readLivePolicy, getJupiterOrder, executeLiveOrder };
