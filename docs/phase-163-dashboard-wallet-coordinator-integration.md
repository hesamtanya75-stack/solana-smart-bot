# Phase 163 — Dashboard Wallet Coordinator Integration

## Scope
- Require a validated Solana wallet owner in the Worker evidence request.
- Include the owner in the server HMAC evidence binding.
- Verify the current wallet-ownership proof against the authenticated dashboard session before remote risk/quote providers are called.
- Re-check wallet ownership and session binding inside the atomic SQLite coordinator transaction.
- Replace the evidence endpoint's separate evidence-only reservation with one atomic order + budget reservation.
- Expose a dashboard preparation action that reports a created reservation while keeping execution explicitly `not-authorized`.

## Invariants
- Input mint remains wrapped SOL only.
- Client-supplied quote and risk evidence remain rejected; providers and HMAC attestation are server-side.
- Wallet owner is public-key validated and bound to the current session proof.
- Idempotency key is preserved across retries until the response is confirmed.
- Evidence digest, settlement binding, and budget reservation are committed through the same Durable Object transaction.
- The dashboard action does not sign, build, or submit transactions.
- No live deployment, namespace/KV/secret change, state migration, or funded Devnet lifecycle is part of this phase.

## Validation
- Parser rejects missing or malformed owners.
- Worker route rejects stale/missing wallet proof before provider access.
- Coordinator route verifies that the attestation owner matches the reservation owner.
- Dashboard script tests enforce wallet binding and the no-sign/no-submit contract.
- Existing Miniflare SQLite runtime tests cover idempotency, concurrent reservations, rollback/recovery, and wallet/session binding.
