export const PENDING_TOTP_TTL_MS = 10 * 60 * 1000;

export function isPendingTotpValid(profile, now = Date.now()) {
  if (!profile || typeof profile.pendingTotpSecret !== "string" || profile.pendingTotpSecret.length === 0) {
    return false;
  }
  const createdAt = profile.pendingTotpAt;
  return Number.isSafeInteger(createdAt) &&
    createdAt > 0 &&
    createdAt <= now &&
    now - createdAt <= PENDING_TOTP_TTL_MS;
}

export function withoutPendingTotp(profile) {
  const next = { ...(profile && typeof profile === "object" ? profile : {}) };
  delete next.pendingTotpSecret;
  delete next.pendingTotpAt;
  return next;
}
