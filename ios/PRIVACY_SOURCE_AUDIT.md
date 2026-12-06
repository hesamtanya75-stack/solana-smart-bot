# iOS Privacy Source Audit — Working Notes

**Status:** Internal engineering audit only. Not a public privacy policy, legal opinion, or confirmation of deployed production behavior.

**Reviewed commit:** `92261aa6caf037087ba946da47cef181c33809d7`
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
2. Inventory Cloudflare and any other hosting, monitoring, analytics, crash-reporting, support, and third-party processors actually enabled in the deployed environment.
3. Verify production logging, IP/request metadata, access controls, geographic processing, backup behavior, and actual retention periods from provider configuration and contracts.
4. Define and verify account access, correction, and deletion procedures. Decide whether a self-service deletion flow is required; do not describe sign-out as account deletion.
5. Decide how expired pending TOTP setup secrets are cleaned up and verify the deployed behavior.
6. Verify how long profile, active TOTP secret, backup-code hash, and Paper Trading state remain after logout, credential rotation, or an account-deletion request.
7. Reconcile these findings with Apple's App Privacy answers and the final public privacy policy before submission.

## Explicit non-claims

- Source TTLs are not a complete data-retention policy.
- The repository does not establish Cloudflare/provider log retention or all third-party disclosures.
- No claim is made that production uses exactly this commit or configuration.
- This audit does not authorize changing live data, Cloudflare resources, secrets, bindings, or deployment configuration.
- This audit does not authorize Apple signing, archive, TestFlight, or App Store submission.
