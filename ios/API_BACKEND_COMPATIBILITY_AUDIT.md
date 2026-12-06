# iOS API and Backend Compatibility Audit

**Scope:** PR #134, branch `ios/app-store-foundation`  
**Audited head before this report:** `7c3bd42200f13c208e03bf9bebcfbf29d0cd0dcc`  
**Date:** 2026-12-06  
**Status:** Source-level compatibility review completed; release/integration gates remain open.

## Executive result

No blocking request-path or JSON-field mismatch was found between the native Swift client and the repository Worker routes reviewed at the audited head. This is a source-level conclusion only. It does not prove that a deployed Worker, production hostname, account, or live service is compatible.

The iOS client remains read-only. No wallet-key handling, signing, transaction submission, swaps, Mainnet controls, or Paper Trading state mutation is part of its API surface.

## Endpoint contract

| iOS operation | Request | Worker contract observed | Result |
|---|---|---|---|
| Password login | `POST /api/login`, JSON `password` | Returns `token` or `mfaRequired: true` with `challengeId` | Compatible |
| MFA verification | `POST /api/login/totp`, JSON `challengeId` and `code` | Returns `token`; accepts TOTP or one-time backup code | Compatible |
| Dashboard summary | `GET /api/state/summary`, Bearer token | Returns `balance`, `tradeCount`, `autoEnabled`, `paused`, `updatedAt` | Compatible |
| Logout | `POST /api/logout`, Bearer token | Deletes the current session key and returns `ok` | Compatible |

The summary route is inside the authenticated `/api/` routing guard. Its response is an aggregate projection and does not expose trade rows, mint identifiers, scan reports, or internal messages.

## Client-side safeguards observed

- API origin must be HTTPS, include a host, and contain no credentials, query, fragment, or non-root path.
- The API origin is deliberately unset in the repository; the app fails closed until an operator supplies the approved environment origin.
- URLSession uses ephemeral configuration, disables URL cache and cookie storage, and rejects redirects.
- Requests use Bearer authorization for authenticated operations and request `Cache-Control: no-store`.
- The client validates summary numeric and Boolean fields, rejects invalid/negative/non-finite values, and bounds `tradeCount` to 0–500.
- The session token is stored through the Keychain abstraction; the password is not persisted by the client.
- A 401 summary response clears the in-memory session and attempts to delete the Keychain token.
- Logout clears local session state and attempts server-side revocation; failures are surfaced rather than reported as successful revocation.

## Backend behavior observed

- Password login returns the exact `mfaRequired` and `challengeId` fields consumed by the Swift client.
- The MFA challenge is short-lived (five minutes) and the Worker supports both TOTP and the one-time backup credential through the same verification endpoint.
- Authenticated sessions are created with a seven-day expiry and checked against the profile authentication version.
- The summary endpoint is GET-only and returns aggregate fields.
- The logout endpoint is authenticated and removes only the presented session key.
- Unavailable live-order sell/sign/execute/submit routes remain absent in the reviewed Worker source; existing tests assert that probes do not access signer or ledger bindings.

## Remaining findings and release gates

1. **Approved API origin is missing.** The Xcode build setting `SOLANA_BOT_API_BASE_URL` is intentionally blank. Do not guess a hostname or configure a production endpoint without explicit operator approval.
2. **No end-to-end deployed API verification was performed.** The review inspected repository source and tests only. No production or Cloudflare request was made.
3. **Cross-layer contract coverage can be stronger.** Swift client tests and Worker route tests exist, but a shared contract fixture or dedicated integration test should verify the exact login, MFA, summary, and logout envelopes across both implementations.
4. **Physical-device validation remains open.** Keychain behavior, MFA retry/expiry, network loss, redirect rejection, logout failure, and session restoration must be exercised on supported physical devices before release.
5. **Privacy and deletion gates remain open.** The privacy draft requires operator/provider verification. Account deletion remains design-only because current profile and Paper Trading state ownership is not safely partitioned.
6. **External deployment status is separate from GitHub Actions.** The commit status context `deploy/hesamtanya75-stack/solana-smart-bot-17` reported failure on the audited head. This is not evidence of a Swift build or API contract failure; no deployment was attempted.

## Validation evidence

At the audited head `7c3bd42200f13c208e03bf9bebcfbf29d0cd0dcc`, GitHub Actions reported success for:
- iOS Build Validation
- Live Order Policy Tests
- Worker State Initialization Tests

The combined commit status separately reported the external Deno deployment context as failure. Do not describe that status as a passing deployment or as a successful production check.

## Safety boundary

This audit made no API requests to a deployed environment and performed no migration, state mutation, Cloudflare/KV/Durable Object/secret change, signing, transaction submission, Mainnet activation, production deployment, App Store submission, or PR merge.

PR #134 must remain Open/Draft. Re-run applicable CI against the new commit created by this audit report; previous exact-head results validate only the SHA listed above.
