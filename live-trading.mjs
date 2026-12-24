/**
 * Solana live-trading preparation module.
 *
 * Server-side Jupiter V2 order retrieval only. It is intentionally not wired
 * into the Worker scheduler and cannot sign or submit a transaction.
 * The dedicated wallet address is pinned in code; it cannot be overridden
 * through a dashboard request or an arbitrary environment value.
 */
import txGuard from "./tx-guard.js";
import accountEvidence from "./solana-account-evidence.js";

const SOL_MINT = "So11111111111111111111111111111111111111112";
const EXPECTED_BOT_WALLET = "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy";
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function decodeBase58PublicKey(value) {
  if (!isSolanaPublicKey(value)) throw new Error("Invalid Solana public key");
  let number = 0n;
  for (const char of value) number = number * 58n + BigInt(BASE58_ALPHABET.indexOf(char));
  let hex = number.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? [] : hex.match(/.{2}/g).map(part => parseInt(part, 16));
  let leadingZeroes = 0;
  while (leadingZeroes < value.length && value[leadingZeroes] === "1") leadingZeroes++;
  const bytes = new Uint8Array(leadingZeroes + body.length);
  bytes.set(body, leadingZeroes);
  if (bytes.length !== 32) throw new Error("Invalid Solana public key length");
  return bytes;
}

function encodeBase58PublicKey(bytes) {
  let leadingZeroes = 0;
  while (leadingZeroes < bytes.length && bytes[leadingZeroes] === 0) leadingZeroes++;
  let number = 0n;
  for (const byte of bytes) number = (number << 8n) + BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    const remainder = Number(number % 58n);
    encoded = BASE58_ALPHABET[remainder] + encoded;
    number /= 58n;
  }
  return "1".repeat(leadingZeroes) + encoded;
}

function isSolanaPublicKey(value) {
  if (typeof value !== "string" || !BASE58.test(value)) return false;
  let number = 0n;
  for (const char of value) {
    const digit = BASE58_ALPHABET.indexOf(char);
    if (digit < 0) return false;
    number = number * 58n + BigInt(digit);
  }
  let hex = number.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const byteLength = hex === "00" ? 0 : hex.length / 2;
  let leadingZeroes = 0;
  while (leadingZeroes < value.length && value[leadingZeroes] === "1") leadingZeroes++;
  return leadingZeroes + byteLength === 32;
}

function validateUnsignedTransactionEnvelope(value) {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("Jupiter transaction must be canonical base64");
  }
  const binary = atob(value);
  if (btoa(binary) !== value) throw new Error("Jupiter transaction has non-canonical base64 padding bits");
  if (binary.length > 1232) throw new Error("Jupiter transaction exceeds Solana's serialized size limit");

  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  const state = { offset: 0 };
  const read = count => {
    if (!Number.isSafeInteger(count) || count < 0 || state.offset + count > bytes.length) {
      throw new Error("Jupiter transaction envelope is truncated");
    }
    const out = bytes.subarray(state.offset, state.offset + count);
    state.offset += count;
    return out;
  };
  const shortVec = () => {
    let result = 0, multiplier = 1;
    for (let i = 0; i < 3; i++) {
      const byte = read(1)[0], digit = byte & 0x7f;
      result += digit * multiplier;
      if (result > 0xffff) throw new Error("Jupiter transaction compact length exceeds u16");
      if ((byte & 0x80) === 0) {
        if (i > 0 && digit === 0) throw new Error("Jupiter transaction has non-canonical compact length");
        return result;
      }
      if (i === 2) throw new Error("Jupiter transaction has invalid compact length");
      multiplier *= 128;
    }
    throw new Error("Jupiter transaction has invalid compact length");
  };

  const signatureCount = shortVec();
  if (signatureCount !== 1) throw new Error("Jupiter transaction must contain exactly one required signer");
  const signatures = read(signatureCount * 64);
  if (signatures.some(byte => byte !== 0)) {
    throw new Error("Jupiter transaction must be unsigned before guard validation");
  }

  const first = read(1)[0];
  let version = "legacy";
  let requiredSignatures, readonlySigned, readonlyUnsigned;
  if (first & 0x80) {
    const messageVersion = first & 0x7f;
    if (messageVersion !== 0) throw new Error("Jupiter transaction uses an unsupported message version");
    version = 0;
    [requiredSignatures, readonlySigned, readonlyUnsigned] = read(3);
  } else {
    [requiredSignatures, readonlySigned, readonlyUnsigned] = [first, ...read(2)];
  }
  if (requiredSignatures !== signatureCount || requiredSignatures < 1 ||
      readonlySigned >= requiredSignatures) {
    throw new Error("Jupiter transaction signature header is inconsistent");
  }

  const keyCount = shortVec();
  if (keyCount < requiredSignatures || keyCount > 256 ||
      requiredSignatures + readonlySigned > keyCount ||
      readonlyUnsigned > keyCount - requiredSignatures) {
    throw new Error("Jupiter transaction has an invalid account header");
  }
  const staticKeys = [];
  const uniqueStaticKeys = new Set();
  for (let i = 0; i < keyCount; i++) {
    const key = encodeBase58PublicKey(read(32));
    if (uniqueStaticKeys.has(key)) {
      throw new Error("Jupiter transaction contains duplicate static account keys");
    }
    uniqueStaticKeys.add(key);
    staticKeys.push(key);
  }
  if (staticKeys[0] !== EXPECTED_BOT_WALLET) {
    throw new Error("Jupiter transaction fee payer does not match the pinned bot wallet");
  }
  read(32); // recent blockhash

  const instructionCount = shortVec();
  if (instructionCount < 1 || instructionCount > 256) {
    throw new Error("Jupiter transaction has an invalid instruction count");
  }
  const instructions = [];
  for (let i = 0; i < instructionCount; i++) {
    const programIndex = read(1)[0];
    const accountCount = shortVec();
    if (accountCount > 256) throw new Error("Jupiter transaction has too many instruction accounts");
    const accountIndexes = read(accountCount);
    const dataLength = shortVec();
    read(dataLength);
    instructions.push({ programIndex, accountIndexes: Array.from(accountIndexes) });
  }

  let loadedCount = 0;
  if (version === 0) {
    const lookupCount = shortVec();
    if (lookupCount > 64) throw new Error("Jupiter transaction has too many address table lookups");
    const seenLookupTables = new Set();
    for (let i = 0; i < lookupCount; i++) {
      const tableKey = encodeBase58PublicKey(read(32));
      if (seenLookupTables.has(tableKey)) {
        throw new Error("Jupiter transaction contains a duplicate address lookup table reference");
      }
      seenLookupTables.add(tableKey);
      const writableIndexes = Array.from(read(shortVec()));
      const readonlyIndexes = Array.from(read(shortVec()));
      const seenIndexes = new Set();
      for (const index of [...writableIndexes, ...readonlyIndexes]) {
        if (seenIndexes.has(index)) {
          throw new Error("Jupiter transaction contains a duplicate address lookup index");
        }
        seenIndexes.add(index);
      }
      loadedCount += writableIndexes.length + readonlyIndexes.length;
      if (loadedCount > 256) throw new Error("Jupiter transaction has too many loaded addresses");
    }
  }
  if (state.offset !== bytes.length) throw new Error("Jupiter transaction contains trailing bytes");
  const totalKeys = keyCount + loadedCount;
  for (const instruction of instructions) {
    if (instruction.programIndex >= totalKeys ||
        instruction.accountIndexes.some(index => index >= totalKeys)) {
      throw new Error("Jupiter transaction instruction account index is out of range");
    }
  }
  return Object.freeze({ version, signatureCount, staticAccountCount: keyCount, instructionCount, loadedAddressCount: loadedCount });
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
function freezeJupiterRoutePlan(routePlan) {
  if (!Array.isArray(routePlan) || routePlan.length === 0 || routePlan.length > 64) {
    throw new Error("Jupiter route plan must contain between 1 and 64 hops");
  }
  let totalPercent = 0;
  const frozen = routePlan.map((step, index) => {
    if (!step || typeof step !== "object" || Array.isArray(step) ||
        !step.swapInfo || typeof step.swapInfo !== "object" || Array.isArray(step.swapInfo)) {
      throw new Error("Jupiter route plan hop " + index + " is malformed");
    }
    const { swapInfo } = step;
    if (!Number.isInteger(step.percent) || step.percent < 1 || step.percent > 100) {
      throw new Error("Jupiter route plan hop " + index + " has an invalid percentage");
    }
    totalPercent += step.percent;
    if (typeof swapInfo.label !== "string" || swapInfo.label.trim().length === 0 ||
        !isSolanaPublicKey(swapInfo.ammKey) ||
        !isSolanaPublicKey(swapInfo.inputMint) ||
        !isSolanaPublicKey(swapInfo.outputMint) ||
        swapInfo.inputMint === swapInfo.outputMint ||
        typeof swapInfo.inAmount !== "string" || !/^(0|[1-9][0-9]*)$/.test(swapInfo.inAmount) ||
        BigInt(swapInfo.inAmount) <= 0n ||
        typeof swapInfo.outAmount !== "string" || !/^(0|[1-9][0-9]*)$/.test(swapInfo.outAmount) ||
        BigInt(swapInfo.outAmount) <= 0n ||
        typeof swapInfo.feeAmount !== "string" || !/^(0|[1-9][0-9]*)$/.test(swapInfo.feeAmount) ||
        !isSolanaPublicKey(swapInfo.feeMint)) {
      throw new Error("Jupiter route plan hop " + index + " has invalid pool, mint, amount, or fee metadata");
    }
    return Object.freeze({
      percent: step.percent,
      bps: Number.isInteger(step.bps) && step.bps >= 0 && step.bps <= 10000 ? step.bps : null,
      swapInfo: Object.freeze({
        ammKey: swapInfo.ammKey,
        label: swapInfo.label,
        inputMint: swapInfo.inputMint,
        outputMint: swapInfo.outputMint,
        inAmount: swapInfo.inAmount,
        outAmount: swapInfo.outAmount,
        feeAmount: swapInfo.feeAmount,
        feeMint: swapInfo.feeMint
      })
    });
  });
  if (totalPercent !== 100) {
    throw new Error("Jupiter route plan percentages must total 100");
  }
  return Object.freeze(frozen);
}


// Inspection only: the guard verdict is recorded with the order. Whatever it
// says, this module never marks an order as approved, signable or submittable.
function txGuardConfig() {
  const systemProgramId = "11111111111111111111111111111111";
  return {
    walletPublicKey: EXPECTED_BOT_WALLET,
    systemProgramId,
    allowedProgramIds: [systemProgramId],
    expectedSwapAccounts: []
  };
}

function inspectOrderWithTxGuard(transactionBase64) {
  const verdict = txGuard.guardJupiterTransaction({
    transactionBase64,
    config: txGuardConfig()
  });
  return Object.freeze({
    ok: verdict.ok === true,
    reason: String(verdict.reason || "no guard reason"),
    instructionDecoded: verdict.instructionDecoded === true,
    instruction: verdict.instruction ?? null,
    executionApproval: "BLOCKED",
    signingAllowed: false,
    submissionAllowed: false
  });
}


 // Token-2022 net-output inspection only. This does not establish deployed
 // Jupiter minimum-output arithmetic or deployed Token-2022 fee semantics.
async function inspectToken2022NetOutput({ transactionBase64, outputMint, token2022 }) {
  const blocked = (ok, reason, extra = {}) => Object.freeze({
    ...extra, ok, reason,
    minimumOutputVerified: false,
    token2022FeeSemanticsVerified: false,
    executionApproval: "BLOCKED",
    signingAllowed: false,
    submissionAllowed: false
  });
  if (!token2022) return blocked(false, "Token-2022 net output was not checked");
  try {
    const outputEvidence = await accountEvidence.fetchAndVerifyToken2022AtaEvidence({
      wallet: EXPECTED_BOT_WALLET,
      mint: outputMint,
      expectedAmount: token2022.expectedOutputBalance,
      rpcRequest: token2022.rpcRequest,
      rpcUrl: token2022.rpcUrl,
      env: token2022.env,
      fetchImpl: token2022.fetchImpl,
      requireEpochEvidence: true
    });
    if (!outputEvidence.ok) return blocked(false, outputEvidence.reason);
    const result = txGuard.inspectJupiterV6RouteV2WithToken2022OutputEvidence({
      transactionBase64,
      config: txGuardConfig(),
      outputEvidence,
      minNetOutAmount: token2022.minNetOutAmount
    });
    if (!result.ok) return blocked(false, result.reason);
    return blocked(true, result.reason, {
      feeAmount: result.netOutput.feeAmount,
      netAmount: result.netOutput.netAmount,
      minimumNetAmount: result.netOutput.minimumNetAmount
    });
  } catch (error) {
    return blocked(false, error?.message || "Token-2022 net output check failed");
  }
}

async function getJupiterOrder({ env, inputMint = SOL_MINT, outputMint, amountLamports, fetchImpl = fetch, token2022 }) {
  const policy = readLivePolicy(env);
  if (!policy.enabled) throw new Error(policy.reason || "Live trading is disabled");
  if (!isSolanaPublicKey(inputMint) || !isSolanaPublicKey(outputMint)) throw new Error("Invalid token mint public key");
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

  if (!order || typeof order !== "object" || Array.isArray(order) ||
      typeof order.requestId !== "string" || order.requestId.length === 0 ||
      typeof order.transaction !== "string" ||
      typeof order.outAmount !== "string" || !/^(0|[1-9][0-9]*)$/.test(order.outAmount) ||
      BigInt(order.outAmount) <= 0n ||
      !Array.isArray(order.routePlan) || order.routePlan.length === 0) {
    throw new Error("Jupiter returned an incomplete or non-executable order");
  }
  // Parse the transaction envelope first so structural/signature failures retain
  // their precise rejection reason even when the surrounding order is incomplete.
  validateUnsignedTransactionEnvelope(order.transaction);
  if (typeof order.inputMint !== "string" || typeof order.outputMint !== "string" ||
      typeof order.inAmount !== "string" || !/^(0|[1-9][0-9]*)$/.test(order.inAmount) ||
      BigInt(order.inAmount) <= 0n) {
    throw new Error("Jupiter returned an incomplete or non-executable order");
  }
  if (order.inputMint !== inputMint) throw new Error("Jupiter input mint mismatch");
  if (order.outputMint !== outputMint) throw new Error("Jupiter output mint mismatch");
  if (order.inAmount !== String(amountLamports)) throw new Error("Jupiter input amount mismatch");
  // The pinned transaction decoder currently supports Jupiter V6 Metis
  // on-chain routing only. JupiterZ is RFQ; Dflow and OKX use other routers.
  // Do not silently pass those transaction formats to the V6 route decoder.
  if (order.router !== "metis") {
    throw new Error("unsupported Jupiter V2 router; only Metis on-chain routing is supported");
  }
  const routePlan = freezeJupiterRoutePlan(order.routePlan);
  const netOutputCheck = await inspectToken2022NetOutput({
    transactionBase64: order.transaction, outputMint, token2022
  });

  return Object.freeze({
    requestId: order.requestId,
    transaction: order.transaction,
    inputMint,
    outputMint,
    inputAmount: String(amountLamports),
    outputAmount: String(order.outAmount),
    router: order.router,
    routePlan,
    guard: inspectOrderWithTxGuard(order.transaction),
    netOutputCheck,
    transactionVersion: order.transactionVersion ?? 0,
    feeBps: Number.isFinite(Number(order.feeBps)) ? Number(order.feeBps) : null
  });
}

async function executeLiveOrder() {
  throw new Error("Live execution is not implemented; no transaction was signed or submitted");
}

export { SOL_MINT, EXPECTED_BOT_WALLET, readLivePolicy, getJupiterOrder, executeLiveOrder };
