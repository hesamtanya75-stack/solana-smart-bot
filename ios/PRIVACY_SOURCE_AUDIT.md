# iOS Privacy Source Audit — Working Notes

**Status:** Internal engineering audit only. Not a public privacy policy, legal opinion, or confirmation of deployed production behavior.

**Initial reviewed source commit:** `4cf0aef632fa1a961e3e99634b7f814c4c81caae`
**Scope:** Native iOS client, `worker.js`, and `mfa-rate-limiter.js`.

## Confirmed from repository source

### iOS client data flow
- Sign-in sends the entered password to `POST /api/login` over the configured HTTPS origin. The iOS client does not intentionally persist the password.
- MFA sends the entered authenticator or backup code to `POST /api/login/totp`.
- The client stores the returned session token in Keychain with device-only, when-unlocked accessibility.
- The client requests only `GET /api/state/summary`: simulated balance, aggregate trade count, automation status, paused status, and update timestamp.
- The client uses an ephemeral URL session, disables URL cache and cookie storage, and rejects redirects.
- The iOS UI exposes refresh and sign-out. It does not expose wallet-key storage, signing, swaps, transaction submission, or Mainnet trading controls.

### Backend account and authentication records
- The Worker profile record can contain email, phone, verification flags, TOTP-enabled state, TOTP secret, backup-code hash, and authentication-version data.
- Session records are written to Workers KV with a seven-day expiry and include expiry/auth-version fields.
- MFA challenge records are written with a five-minute KV expiry and contain creation time and attempt count.
- TOTP setup stores a pending secret and timestamp in the profile. Confirmation rejects setup after ten minutes, but the reviewed code does not show automatic deletion of an expired pending secret.
- A successful MFA setup increments the authentication version, stores the active TOTP secret and a backup-code hash, and removes the pending TOTP fields.
- Backup-code use is one-time in the reviewed flow: the backup hash is cleared after successful session persistence.
- The rate limiter stores IP-hash-derived counters and claim records in Durable Object storage. Source-defined windows include 15 minutes for IP login/MFA counters, five minutes for challenge counters/claims, two minutes for credential claims, and ten minutes for TOTP setup claims. Expired rate-limit records are removed by its alarm cleanup.
- The Worker also reads legacy login/TOTP failure-counter keys derived from the connecting IP address. Their actual deployed presence and retention must be verified.

### Logout and account deletion
- `POST /api/logout` deletes only the current session key from Workers KV.
- The reviewed iOS UI has no account-deletion control.
- The reviewed Worker route set contains no self-service account-deletion endpoint.
- Sign-out does not, by itself, delete the profile, TOTP secret, backup-code hash, or Paper Trading state.
- This is a source-level finding for this commit. It does not rule out an external/manual support process that has not been documented in this repository.

### Paper Trading data
- The Worker state can contain simulated balance, trade rows, automation/pause flags, scanned/deferred token identifiers, scan reports, messages, and timestamps.
- The iOS client currently fetches only the aggregate summary endpoint, not the broader state payload.
- The Paper State Coordinator stores Paper Trading state separately from Workers KV session/profile records.

## Release blockers requiring operator verification

1. Identify the legal service operator and approved privacy contact.
2. Inventory hosting, monitoring, analytics, crash-reporting, support, and third-party processors actually enabled in the deployed environment.
3. Verify production logging, IP/request metadata, access controls, geographic processing, backup behavior, and actual retention periods from provider configuration and contracts.
4. Define and verify account access, correction, and deletion procedures. Do not describe sign-out as account deletion.
5. Decide how expired pending TOTP setup secrets are cleaned up and verify deployed behavior.
6. Verify how long profile, active TOTP secret, backup-code hash, and Paper Trading state remain after logout, credential rotation, or an account-deletion request.
7. Reconcile these findings with Apple's App Privacy answers and the final public privacy policy before submission.

## Explicit non-claims

- Source TTLs are not a complete data-retention policy.
- The repository does not establish provider log retention or all third-party disclosures.
- No claim is made that production uses exactly this source commit or configuration.
- This audit does not authorize changing live data, Cloudflare resources, secrets, bindings, or deployment configuration.
- This audit does not authorize Apple signing, archive, TestFlight, or App Store submission.


## Exact-head follow-up — 2026-12-06

This follow-up supersedes the earlier source snapshot and was performed against PR #134 head `4cf0aef632fa1a961e3e99634b7f814c4c81caae`. It is still a repository-source audit only; no deployed Worker, Cloudflare account, KV, Durable Object, secret, or live state was accessed.

### Re-verified iOS client behavior

- `APIClient.swift` accepts only an HTTPS origin with a host and no credentials, query, fragment, or non-root path; it uses an ephemeral URLSession, disables URL cache/cookies, sends no-store requests, and rejects redirects.
- The client sends the password only to `POST /api/login`, and MFA code/challenge only to `POST /api/login/totp`. It requests only `GET /api/state/summary` for dashboard data and calls `POST /api/logout` for session revocation.
- `SessionStore.swift` stores only the returned session token through the token-store abstraction; refresh failure clears the displayed summary. A 401 clears authentication state and attempts Keychain deletion. Sign-out attempts local token deletion and server revocation independently, and reports failures rather than claiming success.
- `KeychainStore.swift` uses `kSecAttrAccessibleWhenUnlockedThisDeviceOnly`; missing items are distinct from other Keychain read errors, and failed read/write/delete operations are surfaced.
- Added Swift regression tests cover login/MFA token persistence, refresh failure, unauthorized-session cleanup, sign-out revocation, Keychain missing/error/malformed-token behavior. These are deterministic stub tests and do not access a real user's Keychain or backend account.

### Account deletion — confirmed gap

- The current Worker route inventory includes login, MFA login, logout, profile read/update, TOTP setup/confirmation, wallet/live-order read-only endpoints, state summary/state, and automation routes.
- There is no self-service account-deletion route in the reviewed Worker source, and the iOS app has no account-deletion UI.
- Logout deletes only the current `session:<token>` KV entry. It does not delete the profile, active TOTP secret, backup-code hash, or Paper Trading state.
- Therefore account deletion is **not implemented or verified**. Do not describe logout as account deletion. A complete deletion design must identify and coordinate every account-owned record across KV and the Paper State Coordinator, define authorization/re-authentication and confirmation, handle retries/idempotency and partial failures, and specify audit/retention exceptions. This work must be separately designed and tested without touching live data; no destructive endpoint was added in this audit.

### Pending TOTP secret — confirmed cleanup gap

- `POST /api/totp/setup` writes `pendingTotpSecret` and `pendingTotpAt` into the profile record.
- `POST /api/totp/confirm` rejects a missing or older-than-ten-minutes pending secret, but the expired branch returns an error without deleting either pending field.
- Successful confirmation promotes the pending secret to the active TOTP secret and deletes both pending fields. No independent expiry cleanup was found in the reviewed route set.
- Consequently, the ten-minute check limits confirmation eligibility but does **not** remove the expired secret from the stored profile. It can remain at rest until another successful setup/confirmation or an explicit profile cleanup.
- Recommended safe follow-up is a narrowly scoped, idempotent cleanup of only expired pending TOTP fields, with deterministic tests for fresh, expired, missing-timestamp, malformed-timestamp, concurrent confirmation, and storage-failure cases. Do not delete active TOTP credentials or alter deployed records as part of this source-only audit.

### Privacy publication decision

- Keep `PRIVACY_POLICY_DRAFT.md` unpublished. Its operator identity, contact, provider/processor inventory, actual production logging, geographic processing, retention, deletion procedure, and legal review remain unverified.
- App Store metadata and screenshot plan are drafts; the physical-device test plan is prepared but not executed.
- No Apple signing, provisioning, archive, TestFlight, App Store submission, production API configuration, or deployment was performed.


## Follow-up implementation — 2026-12-06

Pending TOTP cleanup was implemented in source after the exact-head review:

- Added `pending-totp.js` with strict timestamp validation: a non-empty secret, safe integer timestamp, timestamp not in the future, and age no greater than ten minutes are all required.
- The TOTP confirmation route now fails closed for expired or malformed pending setup data and removes only `pendingTotpSecret` / `pendingTotpAt`. Active TOTP secret, backup-code hash, and unrelated profile fields are preserved.
- Before cleanup, the route re-reads the profile and clears only if the pending secret and timestamp still match the originally read values. This avoids overwriting a newer setup already visible at re-read time. **Workers KV has no compare-and-swap operation; a narrow race between re-read and write cannot be eliminated by this implementation and remains a design limitation.**
- A KV read/write failure returns 503. If there are no pending fields, the route does not perform a no-op profile write.
- Added unit and route regression coverage for fresh/expired/missing/malformed/future timestamps, idempotent cleanup, preservation of active MFA credentials, cleanup persistence failure, and a newer setup visible during the re-read.

The implementation and tests are source changes only. They have not been deployed and have not modified any Cloudflare KV, Durable Object, secret, or live profile.

### Remaining account-deletion blocker

Account deletion remains intentionally unimplemented. The reviewed application has a single admin profile and separately stored Paper Trading state; the repository does not establish per-user ownership or a complete inventory of every account-linked record, backups, provider logs, or retention exceptions. Adding a destructive endpoint without that model could erase shared state or leave personal data behind. The safe next step is a documented data-ownership/deletion design and tests using isolated synthetic storage, followed by operator/legal confirmation. No live data or shared Paper Trading state may be deleted as part of this work.
