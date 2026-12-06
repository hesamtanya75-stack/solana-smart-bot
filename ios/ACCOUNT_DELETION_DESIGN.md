# Account deletion and data ownership — design gate

Status: **Design only. No deletion endpoint is implemented.**
Scope: Native iOS/App Store readiness and the current Worker/Cloudflare storage model.
Safety: No production requests, KV mutations, Durable Object mutations, migrations, or deletion operations are authorized by this document.

## 1. Source-backed current-state observations

Reviewed at source commit `ecd8f2a1ba1f7835c6f045814111082cf0d29abb`.

- The Worker reads and writes one Workers KV profile record at `admin_profile`. The profile shape includes account contact fields, verification flags, TOTP configuration, backup-code hash, and an authentication-version value.
- Authenticated sessions are stored as individual `session:<token>` KV keys. Authorization checks session expiry and compares the session's authentication version with the single shared profile's authentication version.
- Logout deletes only the current session key. The current Worker does not expose an account-deletion route.
- Canonical Paper Trading data is stored by a Durable Object coordinator using a single stable object name, `paper-state`. The state includes simulated balance, trades, automation/pause flags, scanned/deferred mint identifiers, scan reports, and timestamps.
- Paper Trading state is not partitioned by account/user identifier in the reviewed coordinator schema. Worker API routes and Cron use the same coordinator.
- The source review does not establish complete provider-side logs, backups, billing records, support records, infrastructure retention, or legal retention exceptions.

These are observations about repository source, not proof of the currently deployed configuration or actual operational retention.

## 2. Why a delete endpoint is blocked

A deletion request cannot safely infer ownership of the singleton profile or shared Paper Trading object. Deleting either could affect unrelated service use or erase shared operational state. Deleting only the profile could leave sessions, authentication records, rate-limit metadata, backups, or provider-side data. Deleting all session keys also requires a bounded, paginated KV inventory and a race-safe revocation strategy; a profile auth-version change invalidates sessions but does not itself physically erase all session records.

Therefore do not implement a route that deletes `admin_profile`, the `paper-state` Durable Object, or broad KV prefixes until the account model and every data owner are explicitly defined.

## 3. Required decisions before implementation

1. **Account model:** confirm whether the product is intentionally single-operator or will support multiple independent users. Name the authoritative immutable account ID and define its lifecycle.
2. **Ownership map:** every profile, session, MFA challenge, rate-limit record, Paper Trading state, audit record, backup, and external-provider record must have a documented owner or an explicit shared/system classification.
3. **State partitioning:** if multiple users are supported, move Paper Trading state to a per-account Durable Object identity (or another proven isolation boundary). Do not use an email address or mutable contact field as the durable owner key.
4. **Session revocation:** define a race-safe deletion/tombstone state that prevents new sessions and rejects existing sessions before asynchronous cleanup begins. Physical session-key cleanup must be bounded, paginated, retryable, and idempotent.
5. **MFA handling:** specify removal of TOTP secrets, backup-code hashes, pending TOTP setup data, and active challenges, including failure behavior.
6. **Shared data:** explicitly state what must never be deleted by an individual account request, including global configuration and any shared Paper Trading state.
7. **Provider and backup inventory:** verify hosting, observability, support, backup, and any other processors; document retention periods, deletion interfaces, legal holds, and completion evidence.
8. **User experience and policy:** confirm applicable legal/product requirements, re-authentication/MFA, confirmation language, cancellation window (if any), support escalation, and how completion is communicated.
9. **Operational controls:** define a dry-run inventory, per-account scope preview, operator audit trail without secrets, retry queue, failure alerting, and independent review before any destructive action.

## 4. Proposed safe lifecycle (not implemented)

`ACTIVE -> DELETION_REQUESTED -> ACCESS_REVOKED -> DATA_INVENTORIED -> APPROVED_CLEANUP -> PROVIDER_CLEANUP -> VERIFIED_COMPLETE`

- A request first creates a non-destructive deletion intent tied to the immutable account ID.
- The service marks the account as deletion-pending and blocks new login/session issuance and all authenticated access.
- Existing sessions are invalidated immediately by a server-side account status/version check; physical cleanup follows.
- A dry-run inventory lists only records proven to belong to that account. Shared/system records are excluded.
- Cleanup runs idempotently against the approved inventory, with retryable per-store results. It never deletes an unowned or shared record.
- Provider-side and backup retention are handled according to verified provider capabilities and legal requirements; the UI must not claim complete deletion while any required stage is unverified.
- A final verification records counts/status only, never secrets or raw personal data.

## 5. Required tests before a destructive implementation

- Account A deletion cannot read, mutate, or delete Account B's profile, sessions, MFA records, or Paper Trading state.
- A shared/system record is never deleted by an account-scoped request.
- A pending-deletion account cannot sign in, refresh a session, or use an old session.
- Concurrent login and deletion cannot create a valid session after the deletion tombstone is committed.
- Cleanup pagination covers every owned record without crossing account boundaries.
- Repeated cleanup is idempotent; partial failures remain visible and retryable.
- Storage/provider failure never returns a false deletion-success response.
- No secrets, tokens, TOTP seeds, backup codes, or personal values appear in audit output.
- A dry-run inventory and explicit approval gate precede every destructive operation.

## 6. Release gate

Until the decisions and tests above are complete:

- Do not expose an in-app destructive delete control that implies deletion is available.
- Do not add a Worker deletion endpoint.
- Do not delete profile, sessions, MFA records, rate-limit state, Paper Trading state, KV namespaces, Durable Objects, backups, or provider data.
- Keep the privacy policy draft explicit that deletion behavior and retention require operator verification; do not claim a deletion SLA or completed deletion capability.
- Keep PRs Draft and unmerged; do not deploy or enable Mainnet trading/signing/submission.
