/**
 * Solana live-trading preparation module.
 * Server-side Jupiter V2 order retrieval only; no signing or submission.
 */
const SOL_MINT = "So11111111111111111111111111111111111111112";
const JUPITER_V6_PROGRAM_ID = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const V1_MAX_COMPUTE_UNIT_LIMIT = 1_400_000n;
const EXPECTED_BOT_WALLET = "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy";
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function isCanonicalPublicKey(value) {
  if (typeof value !== "string" || !BASE58.test(value)) return false;
  let decoded = 0n;
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit < 0) return false;
    decoded = decoded * 58n + BigInt(digit);
  }
  let byteLength = 0;
  while (decoded > 0n) {
    byteLength++;
    decoded >>= 8n;
  }
  for (let i = 0; i < value.length && value[i] === "1"; i++) byteLength++;
  return byteLength === 32;
}
import { validateAndResolveUnsignedJupiterTransaction, validateJupiterBuildResponse, compareJupiterBuildInstructionsToTransaction, decodeJupiterV6ExactInInstruction } from "./trusted-live-evidence.mjs";
import { readBoundedJsonResponse } from "./rpc-response.mjs";

async function fetchJupiterJson(fetchImpl, url, options) {
  const response = await fetchImpl(url, {
    ...options,
    // The API key is sent in a custom header; never forward it across redirects.
    redirect: "error"
  });
  if (response?.redirected === true) {
    throw new Error("Jupiter returned a redirected provider response");
  }
  if (!response?.ok) throw new Error("Jupiter request failed with HTTP " + response?.status);
  return readBoundedJsonResponse(response);
}

function finitePositive(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(name + " must be a positive finite number");
  return n;
}

function readLivePolicy(env = {}) {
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
  const maxPriorityFeeLamports = Number(env.LIVE_MAX_PRIORITY_FEE_LAMPORTS);

  if (!Number.isSafeInteger(maxTradeLamports) || maxTradeLamports <= 0) throw new Error("LIVE_MAX_TRADE_LAMPORTS must be a positive integer");
  if (!Number.isSafeInteger(maxDailyLamports) || maxDailyLamports < maxTradeLamports) throw new Error("LIVE_MAX_DAILY_LAMPORTS must be an integer at least as large as the trade limit");
  if (!Number.isInteger(maxSlippageBps) || maxSlippageBps < 1 || maxSlippageBps > 100) throw new Error("LIVE_MAX_SLIPPAGE_BPS must be between 1 and 100");
  finitePositive(minLiquidityUsd, "LIVE_MIN_LIQUIDITY_USD");
  finitePositive(minVolume24hUsd, "LIVE_MIN_VOLUME_24H_USD");
  if (!Number.isInteger(maxOpenPositions) || maxOpenPositions < 1 || maxOpenPositions > 10) throw new Error("LIVE_MAX_OPEN_POSITIONS must be between 1 and 10");
  if (!Number.isSafeInteger(maxPriorityFeeLamports) || maxPriorityFeeLamports <= 0) {
    throw new Error("LIVE_MAX_PRIORITY_FEE_LAMPORTS must be a positive integer");
  }
  if (!String(env.JUPITER_API_KEY || "").trim()) throw new Error("JUPITER_API_KEY is required");

  return Object.freeze({
    enabled: true, wallet: EXPECTED_BOT_WALLET, maxTradeLamports,
    maxDailyLamports, maxSlippageBps, minLiquidityUsd, minVolume24hUsd,
    maxOpenPositions, maxPriorityFeeLamports
  });
}

/**
 * All state and risk-check values must come from trusted, fresh server-side
 * sources. Missing values fail closed; browser-supplied values are not trusted.
 */
function evaluateLiveTradeEligibility({
  policy, amountLamports, dailySpentLamports, openPositions,
  liquidityUsd, volume24hUsd, riskChecks
} = {}) {
  if (!policy || policy.enabled !== true) throw new Error("Live trading policy is disabled");
  if (!Number.isSafeInteger(amountLamports) || amountLamports <= 0 || amountLamports > policy.maxTradeLamports) {
    throw new Error("Trade amount exceeds the configured per-trade limit");
  }
  if (!Number.isSafeInteger(dailySpentLamports) || dailySpentLamports < 0 ||
      dailySpentLamports > policy.maxDailyLamports ||
      amountLamports > policy.maxDailyLamports - dailySpentLamports) {
    throw new Error("Trade would exceed the configured daily spend limit");
  }
  if (!Number.isInteger(openPositions) || openPositions < 0 || openPositions >= policy.maxOpenPositions) {
    throw new Error("Maximum open positions reached or position count is unavailable");
  }
  if (!Number.isFinite(liquidityUsd) || liquidityUsd < policy.minLiquidityUsd) {
    throw new Error("Token liquidity is below the configured minimum or unavailable");
  }
  if (!Number.isFinite(volume24hUsd) || volume24hUsd < policy.minVolume24hUsd) {
    throw new Error("Token 24-hour volume is below the configured minimum or unavailable");
  }
  const requiredChecks = [
    "mintAuthoritySafe", "freezeAuthoritySafe", "token2022ExtensionsSafe",
    "holderConcentrationSafe", "sellRouteAvailable"
  ];
  if (!riskChecks || requiredChecks.some((key) => riskChecks[key] !== true)) {
    throw new Error("Token safety checks are missing or did not all pass");
  }
  return Object.freeze({ allowed: true });
}

function normalizeUntrustedRoutePlan(routePlan) {
  if (!Array.isArray(routePlan) || routePlan.length < 1 || routePlan.length > 64) {
    throw new Error("Jupiter route plan is missing or exceeds the supported step limit");
  }
  const validAddress = isCanonicalPublicKey;
  const validAmount = value => typeof value === "string" &&
    /^(0|[1-9][0-9]*)$/.test(value) && BigInt(value) > 0n &&
    BigInt(value) <= 18446744073709551615n;
  return Object.freeze(routePlan.map((step, index) => {
    const info = step?.swapInfo;
    if (!step || typeof step !== "object" || Array.isArray(step) ||
        !info || typeof info !== "object" || Array.isArray(info) ||
        !validAddress(info.ammKey) ||
        typeof info.label !== "string" || info.label.length < 1 || info.label.length > 128 ||
        !validAddress(info.inputMint) || !validAddress(info.outputMint) ||
        info.inputMint === info.outputMint ||
        !validAmount(info.inAmount) || !validAmount(info.outAmount) ||
        !Number.isFinite(step.percent) || step.percent < 0 || step.percent > 100 ||
        !Number.isInteger(step.bps) || step.bps < 0 || step.bps > 10000 ||
        (step.usdValue != null && (!Number.isFinite(step.usdValue) || step.usdValue < 0))) {
      throw new Error("Jupiter route plan step " + index + " is incomplete or malformed");
    }
    return Object.freeze({
      swapInfo: Object.freeze({
        ammKey: info.ammKey,
        label: info.label,
        inputMint: info.inputMint,
        outputMint: info.outputMint,
        inAmount: info.inAmount,
        outAmount: info.outAmount
      }),
      percent: step.percent,
      bps: step.bps,
      ...(step.usdValue == null ? {} : { usdValue: step.usdValue })
    });
  }));
}


const IDENTIFIED_CORE_PROGRAM_IDS = new Set([
  "11111111111111111111111111111111",
  "ComputeBudget111111111111111111111111111111",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  JUPITER_V6_PROGRAM_ID
]);

/**
 * Inventory program addresses from the parser's resolved compiled-instruction
 * evidence. This is address mapping only: it does not establish executable
 * code identity, DEX identity, CPI semantics, or an approved program registry.
 */
function inventoryUnsignedInstructionPrograms(evidence) {
  const metas = evidence?.resolvedAccountMetas;
  const instructions = evidence?.compiledInstructions;
  if (!Array.isArray(metas) || metas.length < 2 || metas.length > 256 ||
      !Array.isArray(instructions) || instructions.length < 1 || instructions.length > 256) {
    throw new Error("Unsigned instruction program inventory evidence is incomplete");
  }
  const counts = new Map();
  for (let i = 0; i < instructions.length; i++) {
    const instruction = instructions[i];
    if (!instruction || typeof instruction !== "object" || Array.isArray(instruction) ||
        instruction.instructionIndex !== i ||
        !Number.isInteger(instruction.programIdIndex) ||
        instruction.programIdIndex < 1 || instruction.programIdIndex >= metas.length ||
        !isCanonicalPublicKey(instruction.programId) ||
        !Array.isArray(instruction.accounts) || instruction.accounts.length > 256 ||
        typeof instruction.dataBase64 !== "string") {
      throw new Error("Unsigned instruction program inventory contains malformed instruction evidence");
    }
    const programMeta = metas[instruction.programIdIndex];
    if (!programMeta || programMeta.index !== instruction.programIdIndex ||
        programMeta.pubkey !== instruction.programId ||
        programMeta.isSigner !== false || programMeta.isWritable !== false) {
      throw new Error("Unsigned instruction program address does not match its resolved readonly account");
    }
    for (const account of instruction.accounts) {
      if (!account || typeof account !== "object" ||
          !Number.isInteger(account.index) || account.index < 0 || account.index >= metas.length) {
        throw new Error("Unsigned instruction inventory contains an invalid account reference");
      }
      const resolved = metas[account.index];
      if (!resolved || resolved.index !== account.index ||
          resolved.pubkey !== account.pubkey ||
          resolved.isSigner !== account.isSigner ||
          resolved.isWritable !== account.isWritable ||
          !isCanonicalPublicKey(account.pubkey) ||
          typeof account.isSigner !== "boolean" || typeof account.isWritable !== "boolean") {
        throw new Error("Unsigned instruction account does not match its resolved message key");
      }
    }
    if (!["static", "lookup-readonly"].includes(programMeta.source)) {
      throw new Error("Unsigned instruction program must resolve from a static or readonly lookup account");
    }
    const prior = counts.get(instruction.programId);
    if (prior && prior.programIdIndex !== instruction.programIdIndex) {
      throw new Error("One program address resolved to conflicting message-key indexes");
    }
    counts.set(instruction.programId, {
      programIdIndex: instruction.programIdIndex,
      messageKeySource: programMeta.source,
      instructionCount: (prior?.instructionCount || 0) + 1
    });
  }
  const programIds = [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([programId, record]) => Object.freeze({
      programId,
      programIdIndex: record.programIdIndex,
      messageKeySource: record.messageKeySource,
      isSigner: false,
      isWritable: false,
      instructionCount: record.instructionCount,
      knownCoreProgramId: IDENTIFIED_CORE_PROGRAM_IDS.has(programId)
    }));
  const unclassifiedProgramIds = programIds
    .filter(item => !item.knownCoreProgramId)
    .map(item => item.programId);
  return Object.freeze({
    scope: "resolved-compiled-program-address-inventory-only",
    instructionCount: instructions.length,
    programIds: Object.freeze(programIds),
    unclassifiedProgramIds: Object.freeze(unclassifiedProgramIds),
    allProgramIdsKnownCore: unclassifiedProgramIds.length === 0,
    instructionProgramAddressMappingVerified: true,
    executableCodeIdentityVerified: false,
    dexProgramIdentityVerified: false,
    approvedRegistryMatch: false,
    cpiProgramIdsVerified: false,
    semanticInstructionVerification: false,
    tokenBalanceEffectsVerified: false,
    accountPrivilegesVerified: false
  });
}

/**
 * Retrieves Jupiter Swap V2 Router /build raw instructions for offline review.
 * This is envelope validation only: no instruction semantics are trusted,
 * and this function never composes, signs, or submits a transaction.
 */
async function getJupiterBuild({
  env, inputMint = SOL_MINT, outputMint, amountLamports, eligibility,
  fetchImpl = fetch
}) {
  const policy = readLivePolicy(env);
  if (!policy.enabled) throw new Error(policy.reason || "Live trading is disabled");
  evaluateLiveTradeEligibility({ ...(eligibility || {}), policy, amountLamports });

  if (!isCanonicalPublicKey(inputMint) || !isCanonicalPublicKey(outputMint)) {
    throw new Error("Invalid token mint");
  }
  if (inputMint === outputMint) throw new Error("Input and output mints must differ");

  const params = new URLSearchParams({
    inputMint,
    outputMint,
    amount: String(amountLamports),
    taker: policy.wallet,
    slippageBps: String(policy.maxSlippageBps),
    transactionVersion: "1"
  });
  const rawBuild = await fetchJupiterJson(
    fetchImpl,
    "https://api.jup.ag/swap/v2/build?" + params.toString(),
    {
      method: "GET",
      headers: { "x-api-key": String(env.JUPITER_API_KEY).trim(), "Accept": "application/json" },
      signal: AbortSignal.timeout(10000)
    }
  );
  const build = validateJupiterBuildResponse(rawBuild, {
    inputMint, outputMint, amount: String(amountLamports)
  });
  if (build.transactionVersion !== 1 || build.swapMode !== "ExactIn" ||
      build.swapInstruction.programId !== JUPITER_V6_PROGRAM_ID ||
      typeof build.computeUnitPrice !== "string" ||
      build.slippageBps > policy.maxSlippageBps ||
      BigInt(build.otherAmountThreshold) === 0n ||
      BigInt(build.otherAmountThreshold) > BigInt(build.outAmount) ||
      build.routePlan.length !== 1 || build.routePlan[0].percent !== 100 ||
      (build.routePlan[0].bps != null && build.routePlan[0].bps !== 10000)) {
    throw new Error("Jupiter build response does not satisfy the pinned Metis v1 single-hop policy");
  }
  const worstCasePriorityFeeLamports =
    (BigInt(build.computeUnitPrice) * V1_MAX_COMPUTE_UNIT_LIMIT + 999_999n) / 1_000_000n;
  if (worstCasePriorityFeeLamports > BigInt(policy.maxPriorityFeeLamports)) {
    throw new Error("Jupiter v1 priority fee exceeds the configured worst-case fee cap");
  }
  if (build.computeBudgetInstructions.length !== 0 || build.setupInstructions.length !== 0 ||
      build.otherInstructions.length !== 0 || build.cleanupInstruction !== null ||
      build.tipInstruction !== null) {
    throw new Error("Jupiter v1 build contains unsupported non-swap instructions");
  }
  const decodedInstruction = decodeJupiterV6ExactInInstruction(build.swapInstruction, {
    inputMint, outputMint, amount: String(amountLamports),
    outAmount: build.outAmount, slippageBps: build.slippageBps, taker: policy.wallet
  });
  return Object.freeze({
    ...build,
    decodedInstruction,
    worstCasePriorityFeeLamports: worstCasePriorityFeeLamports.toString(),
    taker: policy.wallet,
    router: "metis",
    semanticInstructionVerification: false,
    cpiVerification: false,
    routeVerification: "v6-exact-in-decoded-cpi-unverified"
  });
}

/**
 * Binds a pinned Jupiter V2 /build response to an independently serialized
 * unsigned v1 message. This is structural parity only; it does not authorize
 * CPI semantics, signing, or submission.
 */
async function validateJupiterBuildUnsignedTransaction({
  build, transaction, fetchImpl = fetch
} = {}) {
  if (!build || typeof build !== "object" || Array.isArray(build) ||
      build.router !== "metis" ||
      build.transactionVersion !== 1 ||
      build.taker !== EXPECTED_BOT_WALLET ||
      build.decodedInstruction?.transferAuthority !== EXPECTED_BOT_WALLET) {
    throw new Error("Jupiter build is not the pinned unsigned v1 build for the bot wallet");
  }

  const transactionEvidence = await validateAndResolveUnsignedJupiterTransaction(
    transaction, EXPECTED_BOT_WALLET, fetchImpl
  );
  if (transactionEvidence.messageVersion !== 1) {
    throw new Error("Jupiter build requires a version 1 unsigned transaction");
  }
  const buildParity = compareJupiterBuildInstructionsToTransaction(build, transactionEvidence, {
    inputMint: build.inputMint,
    outputMint: build.outputMint,
    amount: build.inAmount,
    slippageBps: build.slippageBps,
    transactionVersion: 1
  });

  return Object.freeze({
    transactionEvidence,
    buildParity,
    semanticInstructionVerification: false,
    cpiVerification: false,
    signingAllowed: false,
    submissionAllowed: false
  });
}

/**
 * Retrieves an unsigned Jupiter V2 order only. It does not decode or approve
 * transaction instructions, sign, or submit a transaction.
 */
async function getJupiterOrder({
  env, inputMint = SOL_MINT, outputMint, amountLamports, eligibility,
  fetchImpl = fetch
}) {
  const policy = readLivePolicy(env);
  if (!policy.enabled) throw new Error(policy.reason || "Live trading is disabled");
  evaluateLiveTradeEligibility({ ...(eligibility || {}), policy, amountLamports });

  if (!isCanonicalPublicKey(inputMint) || !isCanonicalPublicKey(outputMint)) throw new Error("Invalid token mint");
  if (inputMint === outputMint) throw new Error("Input and output mints must differ");

  // Do not set receiver: Jupiter requires it to differ from taker, while this
  // single-wallet flow pins both signing and settlement to the bot wallet.
  // Exclude JupiterZ and accept only an explicitly returned Metis order below;
  // every other router remains fail-closed.
  const params = new URLSearchParams({
    inputMint, outputMint, amount: String(amountLamports),
    taker: policy.wallet,
    excludeRouters: "jupiterz,dflow,okx",
    maxSupportedTransactionVersion: "1",
    slippageBps: String(policy.maxSlippageBps)
  });
  const order = await fetchJupiterJson(
    fetchImpl,
    "https://api.jup.ag/swap/v2/order?" + params.toString(),
    {
      method: "GET",
      headers: { "x-api-key": String(env.JUPITER_API_KEY).trim(), "Accept": "application/json" },
      signal: AbortSignal.timeout(10000)
    }
  );

  if (!order || typeof order !== "object" ||
      typeof order.requestId !== "string" || !/^[!-~]{1,256}$/.test(order.requestId) ||
      typeof order.transaction !== "string" || order.transaction.length === 0 ||
      order.transaction.length > 5464 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)$/.test(order.transaction) ||
      !/^[0-9]+$/.test(String(order.inAmount || "")) ||
      String(order.inAmount) !== String(amountLamports) ||
      order.inputMint !== inputMint || order.outputMint !== outputMint ||
      order.router !== "metis" ||
      !/^(?:0|[1-9][0-9]*)$/.test(String(order.outAmount || "")) ||
      String(order.outAmount).length > 20 ||
      BigInt(order.outAmount) <= 0n || BigInt(order.outAmount) > 18446744073709551615n ||
      (order.feeBps != null && (!Number.isInteger(order.feeBps) || order.feeBps < 0 || order.feeBps > 10000)) ||
      !Number.isInteger(order.transactionVersion) || ![0, 1].includes(order.transactionVersion) ||
      !Array.isArray(order.routePlan) || order.routePlan.length === 0 || order.routePlan.length > 64) {
    throw new Error("Jupiter returned an incomplete or non-executable order");
  }
  const routePlan = normalizeUntrustedRoutePlan(order.routePlan);
  const transactionEvidence = await validateAndResolveUnsignedJupiterTransaction(
    order.transaction, policy.wallet, fetchImpl
  );
  const instructionProgramInventory = inventoryUnsignedInstructionPrograms(transactionEvidence);
  const parsedTransactionVersion = transactionEvidence.messageVersion === "legacy"
    ? 0 : transactionEvidence.messageVersion;
  if (parsedTransactionVersion !== order.transactionVersion) {
    throw new Error("Jupiter order transactionVersion does not match the serialized message");
  }
  // The route plan is provider-supplied evidence, not semantic proof. Still,
  // every declared AMM pool must be present as a writable account in the
  // compiled transaction instructions; otherwise quote and message disagree.
  const instructionAccounts = transactionEvidence.compiledInstructions.flatMap(
    instruction => instruction.accounts
  );
  for (const step of routePlan) {
    const ammAccount = instructionAccounts.find(account => account.pubkey === step.swapInfo.ammKey);
    if (!ammAccount || ammAccount.isWritable !== true) {
      throw new Error("Jupiter route-plan AMM account is absent or not writable in the transaction");
    }
  }
  return Object.freeze({
    requestId: order.requestId, transaction: order.transaction,
    inputMint, outputMint, inputAmount: String(amountLamports),
    outputAmount: String(order.outAmount), router: String(order.router || "unknown"),
    transactionVersion: parsedTransactionVersion,
    feeBps: Number.isFinite(Number(order.feeBps)) ? Number(order.feeBps) : null,
    routePlan,
    transactionEvidence,
    instructionProgramInventory,
    semanticInstructionVerification: false,
    routeVerification: "unsigned-structure-and-alt-only"
  });
}

async function executeLiveOrder() {
  throw new Error("Live execution is not implemented; no transaction was signed or submitted");
}

export {
  SOL_MINT, EXPECTED_BOT_WALLET, readLivePolicy,
  evaluateLiveTradeEligibility, getJupiterBuild, validateJupiterBuildUnsignedTransaction,
  getJupiterOrder, executeLiveOrder
};
