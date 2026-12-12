# Phase 148 — Gate 4 Budget Ledger Integration Boundary Audit

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133 (keep Open / Draft / Unmerged)
- Branch: `security/settlement-proof-ledger-enforcement`
- Audited head: `5e5a64d72646f4fd43feefb685f8c24a987d4583`
- Scope: read-only source-path audit of the budget ledger, Durable Object routes, and live-order policy.
- Decision: **Gate 4 remains INCOMPLETE / NON-AUTHORIZING. No source integration or authorization change is made in this phase.**

## 1. Source-path findings

The audited source contains a transactional `LiveOrderBudgetLedger` with authenticated persisted state and reservation records. Its `reserve` operation checks server-supplied limits, wallet/session binding, and a verified wallet-ownership proof when a wallet is supplied. The ledger exposes internal `commit`, `release`, `releaseForWallet`, `closePosition`, and `snapshot` methods.

The Durable Object constructs this budget ledger, but its HTTP surface exposes only `/reserve-budget` and `/release-budget`. There is no corresponding order-coordinator call path that binds a reservation ID to an immutable order, commits/releases it based on a verified order lifecycle, or atomically coordinates budget state with the order ledger's state transition.

The reserve/release routes return bookkeeping results with `execution: "not-authorized"`; they do not authorize, build, sign, or submit a transaction. The internal `commit` method is not evidence of an integrated order lifecycle merely because the method exists.

## 2. Policy boundary remains fail-closed

`validateLiveOrderPolicy` unconditionally adds:
- `Atomic budget and open-position reservation ledger is not integrated`
- `Quote authenticity has no cryptographic verifier at the execution boundary`

It also validates risk evidence, quote freshness, mints, amounts, fees, slippage, and idempotency inputs. Caller-supplied daily spend and open-position counts are not accepted as authoritative.

These unconditional blockers must not be removed to make a policy test pass. The quote field `trusted` and evidence-class string are caller data, not a provider signature or cryptographic authenticity proof.

## 3. Required integration evidence before changing the policy boundary

A future implementation must demonstrate, with tests against the actual coordinator and Durable Object transaction semantics:

1. A server-derived, immutable order binding covering order ID, owner/session, input/output mints, atomic input amount, fee ceiling, policy version, and idempotency key.
2. Reservation creation and order-state transition with explicit atomicity or a documented recoverable state machine; no window in which an order is accepted without its budget/position reservation.
3. Idempotent duplicate requests, conflicting reservation reuse, concurrent orders at daily and position limits, expired reservations, and UTC-day rollover.
4. Lifecycle-specific commit/release/close semantics, including cancellation, failure, confirmed settlement, partial/ambiguous outcomes, and retries after storage restart.
5. No client-controlled budget limits, timestamps, owner binding, quote authenticity, or execution authorization.
6. Fail-closed behavior on missing bindings, corrupted records, storage errors, ambiguous commits, and mismatched order/reservation bindings.
7. A policy decision that remains non-authorizing unless a separate cryptographic quote-authenticity verifier is integrated and its trust model is accepted.

A Durable Object transaction around the budget ledger alone does not prove atomicity across the order ledger and budget ledger. Tests must exercise the real coordinator boundary, not only the ledger module in isolation.

## 4. Independent blockers remain independent

- Gate 2 Trusted Time: **BLOCKED**. Netnod NTS remains a candidate only; no operator evidence packet, endpoint pinning, accepted trust bootstrap, or runtime integration is evidenced.
- Gate 3 Independent Anti-Rollback: **BLOCKED**. No qualified independent authority, transparency service, two independently administered witnesses, or actual-store rollback/failover evidence is evidenced.
- Gate 5 Product/Release: **INCOMPLETE**. No end-to-end authorized live Buy/Sell path or release evidence is established.

Passing CI, local fake-adapter tests, or a bookkeeping endpoint cannot satisfy these external trust and integration requirements.

## 5. Safety disposition

- Keep `trustedTimeVerified=false`.
- Keep `antiRollbackStateVerified=false`.
- Keep `execution="not-authorized"`.
- Keep PR #133 Open / Draft / Unmerged.
- No merge, Preview/Production deploy, Mainnet activation, signing, transaction submission, funded Devnet lifecycle, Deno access, Cloudflare resource/secret/state mutation, or live-state migration.

This phase is documentation-only. It does not claim that the audited parent SHA's CI results apply to this new commit; exact-head CI must be checked separately.
