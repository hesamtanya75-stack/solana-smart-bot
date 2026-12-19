# Phase 150 — Gate 4 Order/Budget Integration and Wallet-Binding Audit

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133 (keep Open / Draft / Unmerged)
- Branch: `security/settlement-proof-ledger-enforcement`
- Audited source head: `b9b521dd34a5933845fbede3653ea49c28becce0`
- Scope: read-only source-path audit of the Worker evidence route, Durable Object routes, order/budget ledgers, wallet ownership proof, and coordinator.
- Decision: **Gate 4 remains INCOMPLETE / NON-AUTHORIZING. Do not connect the current budget bookkeeping route to an execution authorization path.**

## 1. Verified source path

The Worker `POST /api/live-order/evidence` route:
- requires the existing dashboard session;
- parses only `idempotencyKey`, `inputMint`, `outputMint`, and `amountAtomic`;
- prepares server-side risk and Jupiter quote evidence;
- sends `{ binding, attestation }` to the Durable Object `/reserve-evidence` route.

The Durable Object `/reserve-evidence` route calls `reservePreparedEvidence`, which verifies the HMAC attestation and calls `ledger.create(record, requestHash)`. It creates a `status: "created"` evidence-only record and returns `execution: "not-authorized"`.

The same Durable Object separately exposes `/reserve-budget` and `/release-budget`. These routes call the budget ledger directly. They are not part of the Worker evidence reservation path and do not atomically create or bind an order record.

The Durable Object constructs both ledger instances over the same storage, but does not instantiate or call `OrderBudgetCoordinator`. Sharing a storage object is not itself a shared transaction.

## 2. Coordinator status

`order-budget-coordinator.js` provides a useful transaction-scoped orchestration helper. It calls `budgetLedger.reserveInTransaction` and `orderLedger.createInTransaction` inside one storage transaction and returns `execution: "not-authorized"`.

However:
- the coordinator is not imported or instantiated by `LiveOrderLedgerObject`;
- the Worker does not call it;
- its current unit tests use a serial in-memory transaction mock, not the actual Miniflare SQLite Durable Object runtime;
- the current evidence route does not provide a verified wallet owner/session binding or a trusted fee/budget policy snapshot to the coordinator.

Therefore coordinator module tests do not prove that the real request path is integrated.

## 3. Wallet ownership and fee-boundary findings

The wallet ownership route derives a session binding from the authenticated Bearer token and the challenge ledger stores a short-lived, HMAC-authenticated ownership proof. The budget ledger can verify that proof when a reservation is made with owner/session credentials.

But the evidence route does not currently carry an owner address into its immutable order binding, nor does it derive and pass the same authenticated session binding into a coordinator call. A session-authenticated dashboard request is not, by itself, proof that the connected wallet owns the settlement wallet.

The standalone `/reserve-budget` route accepts `feeLamports` in its request body. It checks aggregate order/daily limits, but the route does not derive that fee from a verified quote/transaction or bind it to the immutable order settlement fee ceiling. This route must remain bookkeeping-only.

## 4. Why an immediate wiring change would be unsafe

The current evidence reservation is deliberately read-only:
- the evidence attestation classifies the Jupiter response as `provider-response-unverified`;
- the created order record has no settlement binding or signature;
- evidence-only records are blocked from advancing into an execution lifecycle;
- there is no defined cancellation/expiry/recovery path that atomically releases a newly coupled budget reservation for an evidence-only record.

If a budget reservation were added now without defining the lifecycle and release/recovery semantics, it could strand reserved daily budget/open-position capacity. If a caller-provided fee or wallet field were trusted, it could also create an incorrect reservation binding.

Do not treat a successful bookkeeping reservation as authorization to build, sign, or submit a swap.

## 5. Required next implementation boundary

Before wiring the coordinator into the Worker/DO path, specify and test:
1. Server-derived wallet owner and authenticated session binding, tied to the existing consumed wallet ownership proof.
2. A canonical immutable order binding covering owner/session, input/output mints, exact atomic input, fee ceiling, policy version, evidence digest, reservation ID, and idempotency key.
3. Trusted server-side limits and a fee ceiling; no client-supplied authoritative fee, daily budget, position count, or policy values.
4. An explicit lifecycle for reservation expiry, cancellation/rejection, ambiguous outcomes, settlement, and restart recovery, with atomic release/commit semantics.
5. Actual Miniflare SQLite tests through the Durable Object request route for duplicate requests, conflicting bindings, concurrent limits, wallet/session mismatch, fee mismatch, injected transaction failure, and restart recovery.
6. A separate accepted cryptographic quote-authenticity verifier before the live-order policy boundary can ever become authorizing.

Only after those conditions are met should the unconditional policy blocker for atomic budget/open-position integration be reconsidered. The quote-authenticity blocker remains independent.

## 6. Gate and safety disposition

- Gate 4: **INCOMPLETE / NON-AUTHORIZING**.
- Gate 5: **INCOMPLETE**; no end-to-end live Buy/Sell release evidence.
- `trustedTimeVerified=false`.
- `antiRollbackStateVerified=false`.
- `execution="not-authorized"`.
- PR #133 remains Open / Draft / Unmerged.
- No merge, Preview/Production deployment, Mainnet activation, signing, transaction submission, funded Devnet lifecycle, Deno access, Cloudflare resource/secret/state mutation, or live-state migration.

This phase is documentation-only. CI from the audited parent SHA does not apply to the new commit; exact-head CI must be checked independently.
