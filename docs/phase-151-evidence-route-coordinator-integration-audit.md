# Phase 151 — Evidence Route and Order/Budget Coordinator Integration Audit

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133 (keep Open / Draft / Unmerged)
- Branch: `security/settlement-proof-ledger-enforcement`
- Audited head: `355d9afccb404c4db7200370f22320e0b9866577`
- Scope: read-only source-path audit of the Worker evidence endpoint, wallet ownership endpoints, Durable Object construction, and the existing order/budget coordinator.
- Decision: **Do not wire the coordinator into the evidence route yet. Gate 4 remains INCOMPLETE / NON-AUTHORIZING.**

## 1. Verified current request paths

The authenticated Worker `POST /api/live-order/evidence` route:
- validates the existing dashboard session;
- applies the evidence rate limit;
- parses the strict evidence request fields;
- prepares server-side risk and Jupiter quote evidence;
- forwards only `{ binding, attestation }` to the Durable Object `/reserve-evidence` route.

The Durable Object `/reserve-evidence` handler calls `reservePreparedEvidence`, which verifies the evidence attestation and persists a `created` evidence-only order through `ledger.create()`. It returns `execution: "not-authorized"`.

The separate Worker wallet ownership endpoints:
- require the authenticated dashboard session;
- derive `sessionBinding` from the Bearer session token;
- issue, verify/consume, or query a wallet ownership proof through separate Durable Object routes.

The budget reserve/release endpoints are also separate. They accept wallet-bound budget bookkeeping requests but do not atomically create the evidence order.

## 2. Coordinator exists but is not on the request path

`order-budget-coordinator.js` implements a shared-storage transaction boundary:
- validates order/reservation ID equality;
- validates the settlement wallet and session binding shape;
- enforces the immutable order fee ceiling against the requested fee;
- invokes budget reservation and order creation inside one storage transaction;
- keeps its result explicitly `execution: "not-authorized"`.

However, `LiveOrderLedgerObject` does not import or instantiate `OrderBudgetCoordinator`. The Worker evidence route does not call a coordinator route. The coordinator tests use a serial in-memory transaction mock; they do not establish actual Miniflare SQLite request-path integration.

## 3. Required missing bindings

The current evidence request binding contains only:
- idempotency key;
- input mint;
- output mint;
- atomic input amount.

The evidence route does not currently derive and pass the verified wallet owner/session binding into the immutable order record and coordinator operation. The route also does not provide a server-derived trusted budget policy snapshot and fee ceiling tied to the evidence used for that order.

A separately verified wallet proof must be checked against the same authenticated session and wallet owner inside the transaction that reserves the budget. A dashboard session alone is not proof of wallet ownership.

The standalone budget endpoint's client-supplied fee must not become authoritative order fee evidence.

## 4. Safe implementation prerequisites

Before integration, specify and test all of the following:

1. A server-side path that obtains the consumed wallet ownership proof for the authenticated session and binds the exact wallet owner to the order.
2. A trusted server-side fee ceiling and budget/position policy snapshot; no client-supplied policy values or fee may be authoritative.
3. An immutable canonical order/reservation binding covering idempotency key, owner, session binding, mints, exact input amount, minimum output, fee ceiling, policy version, evidence digest, and reservation ID.
4. A coordinator entry point in the Durable Object that is invoked by the Worker evidence route only after all required server-side checks pass.
5. Explicit expiry, cancellation, ambiguous-outcome, and recovery behavior with order and budget transitions committed atomically.
6. Miniflare SQLite integration tests through the real Worker-to-Durable-Object request path for duplicate requests, conflicting bindings, concurrent budget limits, wallet/session mismatch, fee mismatch, transaction abort, restart recovery, and unavailable dependencies.
7. Independent quote-authenticity verification before any execution authorization blocker can be reconsidered.

## 5. Safety and gate disposition

- Gate 4: **INCOMPLETE / NON-AUTHORIZING**.
- Gate 5: **INCOMPLETE**; this audit does not establish end-to-end live Buy/Sell readiness.
- `trustedTimeVerified=false`.
- `antiRollbackStateVerified=false`.
- `execution="not-authorized"`.
- No signing or transaction submission.
- PR #133 remains Open / Draft / Unmerged.
- No merge, Preview/Production deployment, Mainnet activation, funded Devnet lifecycle, Deno access, Cloudflare resource/secret/state mutation, or live-state migration.

This phase is documentation-only. CI must be checked against the exact new commit SHA; prior-head results are not evidence for a later commit.
