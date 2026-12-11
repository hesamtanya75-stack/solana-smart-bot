# Phase 159 — Server-Derived Canonical Coordinator Fingerprint

- PR: #133 — keep Open / Draft / Unmerged
- Branch: `security/settlement-proof-ledger-enforcement`
- Parent audited head: `bead67fbea24bc22aeb785547fab36c6d008820f`
- Implementation commits: `c3c8cdc72e6e21da5ad7202dd2a7b4d2d3fee62e`, `53be26926b082e18f8fe97f29e653a27b6a1ac69`
- Scope: remove caller control over the idempotency fingerprint accepted by the internal atomic order/budget reservation route.

## 1. Finding

The internal `/reserve-coordinated-order` route previously accepted a caller-provided `requestHash` as long as it was 64 hexadecimal characters. It passed that value to the ledger without recomputing it from the validated order and wallet/session-bound budget payload.

The ledger's idempotency logic correctly compares stored and incoming fingerprints, evidence digests, and settlement bindings. However, the Durable Object route did not itself establish that the supplied fingerprint represented the complete request. This left canonical fingerprint construction to its caller and made the internal contract weaker than necessary.

## 2. Change

- Added deterministic recursive JSON canonicalization in `live-order-ledger-object.js`.
- The Durable Object now computes SHA-256 over the canonical `{ budget, record }` object after strict field validation and before invoking `OrderBudgetCoordinator`.
- The route now accepts exactly `budget` and `record`; a caller-supplied `requestHash` is an unsupported field and is rejected.
- The fingerprint therefore includes the complete immutable order record (including evidence digest, expiry, and settlement binding) and the full budget payload (including owner and server-derived session binding).
- Updated the Miniflare SQLite coordinated-reservation payload to omit caller-generated hashes.
- Added a regression proving that a caller-supplied request fingerprint is rejected and leaves order, reservation, and budget state empty.

## 3. Security boundary

This change hardens idempotency input integrity only. It does not authenticate Jupiter quote provenance, define minimum-output/slippage policy, bind the production Worker evidence route to the coordinator, or grant signing/submission authority.

The Worker evidence route still uses the evidence-only reservation path. The real Worker → authenticated session → wallet proof → atomic coordinator → SQLite path remains unimplemented and must not be represented as complete.

## 4. Exact-head validation

The implementation SHA is `53be26926b082e18f8fe97f29e653a27b6a1ac69`. Relevant GitHub Actions workflows were triggered for this exact SHA; their final conclusions must be checked against the final PR head. Do not reuse prior-SHA results.

## 5. Remaining Phase 159 prerequisites

1. Define the canonical settlement contract including owner, input/output mints, atomic debit, policy-derived minimum output, configured fee ceiling, evidence digest/expiry, and immutable policy version.
2. Define the server-owned slippage policy. Do not treat Jupiter's unverified quoted output as minimum output.
3. Derive session binding only from the authenticated Worker Bearer token and verify the matching HMAC-authenticated wallet proof inside the same SQLite transaction.
4. Replace the production evidence-only persistence path only after the canonical contract is fully defined.
5. Add real Worker-handler + production Durable Object Miniflare SQLite tests for wrong/expired session proof, owner mismatch, quote tampering/expiry, fee/policy mismatch, concurrency exhaustion, rollback, idempotency, and restart recovery.

## 6. Safety disposition

- Gate 4: **INCOMPLETE / NON-AUTHORIZING**.
- Gate 5: **INCOMPLETE**.
- Quote evidence remains `provider-response-unverified`.
- `execution = "not-authorized"`.
- PR #133 remains Open / Draft / Unmerged.
- No merge, Preview/Production deployment, Deno deployment, Mainnet activation, signing, submission, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret/state mutation, or live-state migration.
