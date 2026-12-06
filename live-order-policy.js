/**
 * Fail-closed validation primitives for a future live-order path.
 * These functions do not create, sign, or submit transactions.
 */
export function validateLiveOrderPolicy(order, policy, now = Date.now()) {
  const errors = [];
  if (!Number.isFinite(now)) errors.push("Validation clock must be finite");
  const finitePositive = value => typeof value === "number" && Number.isFinite(value) && value > 0;
  const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
  // Compare SOL spend in integer lamports; floating-point addition can turn an exact
  // boundary (0.449 + 0.05 + 0.001) into 0.5000000000000001.
  const toLamports = value => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
    const scaled = value * 1_000_000_000;
    if (!Number.isSafeInteger(Math.round(scaled)) || Math.abs(scaled - Math.round(scaled)) > 0.0001) return null;
    return BigInt(Math.round(scaled));
  };
  if (!policy || policy.liveEnabled !== true) errors.push("Live trading is not explicitly enabled");
  if (!policy || policy.emergencyPause !== false) errors.push("Emergency pause is active or not explicitly cleared");
  if (!isRecord(order)) return { ok: false, errors: ["Order payload is missing or malformed"] };
  if (!finitePositive(order.amountSol)) errors.push("Order amount must be a finite positive SOL value");
  if (!finitePositive(policy?.maxOrderSol) || (finitePositive(order.amountSol) && order.amountSol > policy.maxOrderSol)) {
    errors.push("Order exceeds or has no valid per-order spend limit");
  }
  if (!finitePositive(policy?.maxDailySol)) errors.push("Daily spend limit is missing or invalid");
  if (!Number.isFinite(policy?.maxEstimatedFeeSol) || policy.maxEstimatedFeeSol < 0) {
    errors.push("Estimated-fee ceiling is missing or invalid");
  }
  if (!Number.isFinite(order?.estimatedFeeSol) || order.estimatedFeeSol < 0 ||
      (Number.isFinite(policy?.maxEstimatedFeeSol) && order.estimatedFeeSol > policy.maxEstimatedFeeSol)) {
    errors.push("Estimated transaction fee exceeds or has no valid fee ceiling");
  }
  if (!Number.isSafeInteger(policy?.maxOpenPositions) || policy.maxOpenPositions < 1) errors.push("Open-position limit is missing or invalid");
  if (!Number.isFinite(policy?.maxSlippageBps) || policy.maxSlippageBps < 1 || policy.maxSlippageBps > 3000) {
    errors.push("Slippage limit is missing or outside the supported safety range");
  }
  const dailySpendLamports = toLamports(order?.dailySpendSol);
  const amountLamports = toLamports(order?.amountSol);
  const feeLamports = toLamports(order?.estimatedFeeSol);
  const dailyLimitLamports = toLamports(policy?.maxDailySol);
  const projectedDailySpendLamports = dailySpendLamports !== null && amountLamports !== null && feeLamports !== null
    ? dailySpendLamports + amountLamports + feeLamports
    : null;
  if (dailySpendLamports === null || amountLamports === null || feeLamports === null ||
      projectedDailySpendLamports === null || dailyLimitLamports === null || dailyLimitLamports === 0n ||
      projectedDailySpendLamports > dailyLimitLamports) {
    errors.push("Daily spend would exceed the configured limit or its ledger is invalid");
  }
  if (!Number.isSafeInteger(order?.openPositions) || order.openPositions < 0 ||
      (Number.isSafeInteger(policy?.maxOpenPositions) && order.openPositions >= policy.maxOpenPositions)) {
    errors.push("Open-position limit reached or position count is invalid");
  }
  const riskSummary = order.riskEvidence?.riskSummary;
  if (!isRecord(order.riskEvidence) || order.riskEvidence.passed !== true ||
      order.riskEvidence.mint !== order.outputMint ||
      order.riskEvidence.riskSource !== "worker-inspectMint" ||
      !isRecord(riskSummary) ||
      !Number.isFinite(riskSummary.rugScore) || riskSummary.rugScore < 0 || riskSummary.rugScore > 2500 ||
      !Number.isFinite(riskSummary.largestHolderPct) || riskSummary.largestHolderPct < 0 || riskSummary.largestHolderPct > 30 ||
      !Number.isFinite(riskSummary.topTenHolderPct) || riskSummary.topTenHolderPct < 0 || riskSummary.topTenHolderPct > 50 ||
      !Number.isSafeInteger(order.riskEvidence.checkedAt) ||
      now - order.riskEvidence.checkedAt < 0 ||
      now - order.riskEvidence.checkedAt > 30_000) {
    errors.push("Risk evidence is missing, failed, mismatched, unsafe, future-dated, or stale");
  }
  if (!isRecord(order.quote) || order.quote.trusted !== true ||
      order.quote.evidenceClass !== "provider-response-authenticated" ||
      !Number.isFinite(order.quote.checkedAt) ||
      now - order.quote.checkedAt < 0 ||
      now - order.quote.checkedAt > 15_000) {
    errors.push("Trusted quote is missing, untrusted, future-dated, or stale");
  }
  // A caller-controlled boolean/string is not an authenticity proof. The current
  // Jupiter adapter deliberately returns provider-response-unverified evidence, and
  // the HMAC evidence envelope binds that data to a request but does not verify a
  // provider-signed quote. Until a verifier is wired into this policy boundary,
  // no quote may authorize a live order.
  errors.push("Quote authenticity has no cryptographic verifier at the execution boundary");
  if (!Number.isSafeInteger(order?.quote?.slippageBps) || order.quote.slippageBps < 0 ||
      (Number.isFinite(policy?.maxSlippageBps) && order.quote.slippageBps > policy.maxSlippageBps)) {
    errors.push("Quoted slippage exceeds or has no valid slippage ceiling");
  }
  const validMint = value => typeof value === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
  if (!validMint(order.inputMint) || !validMint(order.outputMint) ||
      order.inputMint === order.outputMint ||
      !order?.quote || !validMint(order.quote.inputMint) || !validMint(order.quote.outputMint) ||
      order.quote.inputMint === order.quote.outputMint ||
      order.quote.inputMint !== order.inputMint ||
      order.quote.outputMint !== order.outputMint ||
      !finitePositive(order.quote.inputAmount) ||
      !finitePositive(order.quote.minimumOutput) ||
      (finitePositive(order.amountSol) && Math.abs(order.quote.inputAmount - order.amountSol) > 1e-9)) {
    errors.push("Quote mint or amount fields do not match the requested order");
  }
  if (typeof order?.idempotencyKey !== "string" ||
      !/^[A-Za-z0-9._:-]{16,128}$/.test(order.idempotencyKey)) {
    errors.push("A bounded idempotency key is required");
  }
  return { ok: errors.length === 0, errors };
}
