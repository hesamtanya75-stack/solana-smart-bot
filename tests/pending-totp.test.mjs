import test from "node:test";
import assert from "node:assert/strict";
import { isPendingTotpValid, withoutPendingTotp, PENDING_TOTP_TTL_MS } from "../pending-totp.js";

const now = 1_800_000_000_000;

test("accepts a fresh pending TOTP setup within the ten-minute window", () => {
  assert.equal(isPendingTotpValid({ pendingTotpSecret: "secret", pendingTotpAt: now - 1 }, now), true);
  assert.equal(isPendingTotpValid({ pendingTotpSecret: "secret", pendingTotpAt: now - PENDING_TOTP_TTL_MS }, now), true);
});

test("rejects expired, missing, empty, future, and malformed pending TOTP data", () => {
  assert.equal(isPendingTotpValid({ pendingTotpSecret: "secret", pendingTotpAt: now - PENDING_TOTP_TTL_MS - 1 }, now), false);
  assert.equal(isPendingTotpValid({ pendingTotpSecret: "secret" }, now), false);
  assert.equal(isPendingTotpValid({ pendingTotpSecret: "", pendingTotpAt: now }, now), false);
  assert.equal(isPendingTotpValid({ pendingTotpSecret: "secret", pendingTotpAt: now + 1 }, now), false);
  for (const pendingTotpAt of [null, "not-a-timestamp", NaN, Infinity, 0, -1, 1.5]) {
    assert.equal(isPendingTotpValid({ pendingTotpSecret: "secret", pendingTotpAt }, now), false);
  }
});

test("cleanup removes only pending setup fields and preserves active MFA credentials and profile data", () => {
  const profile = {
    email: "user@example.test",
    totpEnabled: true,
    totpSecret: "active-secret",
    backupHash: "backup-hash",
    pendingTotpSecret: "expired-secret",
    pendingTotpAt: now - PENDING_TOTP_TTL_MS - 1
  };
  const cleaned = withoutPendingTotp(profile);
  assert.equal(cleaned.email, profile.email);
  assert.equal(cleaned.totpEnabled, true);
  assert.equal(cleaned.totpSecret, "active-secret");
  assert.equal(cleaned.backupHash, "backup-hash");
  assert.equal("pendingTotpSecret" in cleaned, false);
  assert.equal("pendingTotpAt" in cleaned, false);
  assert.equal(profile.pendingTotpSecret, "expired-secret", "cleanup must not mutate the caller's profile object");
});

test("cleanup is idempotent for missing or already-cleared pending fields", () => {
  const once = withoutPendingTotp({ email: "user@example.test" });
  const twice = withoutPendingTotp(once);
  assert.deepEqual(twice, once);
});
