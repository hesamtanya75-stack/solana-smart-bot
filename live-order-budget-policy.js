/**
 * Strict resolver for server-controlled live-order budget limits.
 *
 * No defaults are supplied: absent, malformed, or contradictory policy
 * configuration disables coordinated reservations. This module never
 * authorizes signing, transaction submission, or live trading.
 */
const INTEGER_PATTERN = /^[1-9][0-9]{0,39}$/;
const POSITION_PATTERN = /^[1-9][0-9]{0,2}$/;

function parsePositiveAtomic(value) {
  return typeof value === "string" && INTEGER_PATTERN.test(value) ? value : null;
}

export function resolveLiveOrderBudgetPolicy(env) {
  if (!env || typeof env !== "object" || Array.isArray(env)) return null;

  const maxOrderLamports = parsePositiveAtomic(env.LIVE_ORDER_MAX_ORDER_LAMPORTS);
  const maxDailyLamports = parsePositiveAtomic(env.LIVE_ORDER_MAX_DAILY_LAMPORTS);
  const maxFeeLamports = parsePositiveAtomic(env.LIVE_ORDER_MAX_FEE_LAMPORTS);
  const positionsRaw = env.LIVE_ORDER_MAX_OPEN_POSITIONS;

  if (!maxOrderLamports || !maxDailyLamports || !maxFeeLamports ||
      typeof positionsRaw !== "string" || !POSITION_PATTERN.test(positionsRaw)) {
    return null;
  }

  const maxOrder = BigInt(maxOrderLamports);
  const maxDaily = BigInt(maxDailyLamports);
  const maxFee = BigInt(maxFeeLamports);
  const maxOpenPositions = Number(positionsRaw);

  if (maxDaily < maxOrder || maxFee > maxOrder ||
      !Number.isSafeInteger(maxOpenPositions) || maxOpenPositions < 1 ||
      maxOpenPositions > 100) {
    return null;
  }

  return Object.freeze({
    maxOrderLamports,
    maxDailyLamports,
    maxFeeLamports,
    maxOpenPositions
  });
}
