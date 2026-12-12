# Phase 156 — Exact-Head CI, Wallet Binding, and Atomic Coordinator Integration Audit

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133 — keep Open / Draft / Unmerged
- Branch: `security/settlement-proof-ledger-enforcement`
- Audited head: `1130864d964e58c5d43d3603f3597fa759785bcd`
- Scope: exact-head CI, wallet ownership proof/session binding, Durable Object coordinator wiring, and Miniflare SQLite coverage.
- Disposition: **Partial validation passed; Worker evidence route is not yet wired through the atomic order/budget coordinator. Gate 4 remains INCOMPLETE / NON-AUTHORIZING.**

## 1. Exact-head CI evidence

GitHub PR head and commit metadata both report `1130864d964e58c5d43d3603f3597fa759785bcd`.

Observed workflow runs for this exact head:
- Live Order Policy Tests — success.
- Live Order Reconciliation Tests — success.
- Worker state initialization tests — success.
- Agave Historical Replay Evidence Tests — success.
- RFC 3161 TSA Verifier Tests — success.
- Independent Monotonic Anchor Contract Tests — success.
- Mainnet Read-only Program Identity — success.
- Live Order Execution Simulation Tests — in progress at audit time. The unsigned transaction simulation job passed; the pinned Agave patch/compile/runtime job was still in progress.
- Cloudflare Worker Validation (No Deploy) — in progress at audit time. Regression tests and dashboard screenshot steps passed; the Worker build verification step was still in progress.
- Manual funded Devnet lifecycle workflow — validation/test/build jobs succeeded; `require-explicit-confirmation` and `funded-devnet-lifecycle` were skipped. No funded Devnet lifecycle ran.

The combined commit status also reports the separate external Deno deployment context as failed. It is not a GitHub Actions test result; no Deno deployment was attempted. Do not count this external status as a unit-test failure or as a passing CI workflow.

## 2. Wallet proof and session binding

Verified in source at the audited head:
- Wallet ownership uses a server-issued, short-lived challenge and Ed25519 verification over the exact challenge message.
- The proof is one-time consumed by the wallet ownership ledger and is HMAC-authenticated in Durable Object storage.
- Worker wallet routes derive `sessionBinding = SHA-256(Bearer session token)`; the client cannot supply the session binding.
- The budget ledger reads the stored proof inside the caller-owned transaction and checks HMAC integrity, exact owner, exact session binding, proof class, non-authorization flag, challenge ID, and proof validity window.
- Wallet proof explicitly does not authorize transactions, signing, or submission.

## 3. Atomic coordinator and runtime test findings

Verified:
- `LiveOrderLedgerObject` now imports and constructs `OrderBudgetCoordinator` with the same `ctx.storage`, `LiveOrderLedger`, and `LiveOrderBudgetLedger`.
- The internal `/reserve-coordinated-order` route requires a complete server-side budget policy, strict request fields, a non-expired evidence record, wrapped-SOL input denomination, and matching order/reservation/wallet/session/fee fields.
- The coordinator reserves budget and creates the order inside one storage transaction. It returns `execution: "not-authorized"`.
- Miniflare SQLite tests exercise coordinated reservation idempotency/concurrency, conflicting order state rollback, missing policy/proof fail-closed behavior, and related reservation/recovery paths. Coordinator unit tests also cover cancellation and expiry behavior, including not releasing submitted/uncertain reservations.

## 4. Blocking integration gap

The production Worker `POST /api/live-order/evidence` handler still forwards `{ binding, attestation }` to the Durable Object `/reserve-evidence` route. That route calls `reservePreparedEvidence(... ledger: this.ledger ...)` and persists an evidence-only `created` order via `ledger.create()`.

It does **not** call `/reserve-coordinated-order`, does not pass a server-derived owner/session binding into the immutable order record, and does not atomically reserve budget alongside that evidence order.

The existing coordinated route/runtime tests therefore prove the Durable Object coordinator contract, but do not prove the real production Worker evidence → authenticated session → consumed wallet proof → coordinator → SQLite transaction path.

Do not claim Phase 156 complete based on the coordinator's existence or isolated route tests.

## 5. Safe next implementation prerequisites

Before changing the production Worker path:
1. Define the canonical mapping from the verified evidence attestation to the immutable order record, including input/output mint, atomic input amount, minimum output, evidence digest/expiry, owner, and request hash.
2. Derive the owner from a strictly validated public wallet address supplied by the request, then require the stored consumed proof for that exact owner and the Worker-derived session binding inside the coordinator transaction. Never accept a client-supplied session binding.
3. Keep the budget policy entirely server-controlled. Reserve the configured maximum fee only if its semantics are explicitly defined as a conservative fee ceiling; do not treat an unverified Jupiter quote as a fee oracle or as settlement evidence.
4. Preserve the current wrapped-SOL-only budget denomination restriction unless a separately reviewed valuation policy is implemented.
5. Add Miniflare SQLite tests through the real Worker request handler and production Durable Object class for missing/expired/wrong-session wallet proof, owner mismatch, evidence tampering/expiry, fee/policy mismatch, concurrent budget exhaustion, transaction abort rollback, and restart recovery.
6. Keep evidence-only behavior fail-closed and non-authorizing until the end-to-end path is proven. No signing, transaction construction, submission, Mainnet trading, or Live Sell authorization may be introduced by this integration.

## 6. Safety disposition

- Gate 4: **INCOMPLETE / NON-AUTHORIZING**.
- Gate 5: **INCOMPLETE**.
- Quote authenticity remains unverified; no provider trust promotion.
- `execution = "not-authorized"`.
- PR #133 remains Open / Draft / Unmerged.
- No merge, Preview/Production deployment, signing, transaction submission, Mainnet activation/trading, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret/state mutation, Deno deployment, or live-state migration.

This is a source-backed audit record, not a claim that the production Worker-to-coordinator integration is complete.
