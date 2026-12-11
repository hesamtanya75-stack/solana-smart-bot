# Phase 152 — Miniflare SQLite Integration Readiness and Fail-Closed Contract

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133 — keep Open / Draft / Unmerged
- Branch: `security/settlement-proof-ledger-enforcement`
- Parent audit commit: `f9af6cc3e71c0337329ed5e25ced2316f4d49d39`
- Scope: inspect the existing Miniflare SQLite runtime harness and define the safe integration boundary.
- Disposition: **SQLite runtime coverage exists for the ledger, but not yet for the real Worker evidence → wallet proof → coordinator → order/budget path. Gate 4 remains INCOMPLETE.**

## 1. Existing runtime harness

The repository already has:
- `tests/live-order-ledger-runtime.test.mjs`, which creates a Miniflare worker with a SQLite Durable Object export and exercises the Durable Object through its stub;
- a runtime test fixture at `tests/fixtures/live-order-ledger-runtime-worker.mjs`;
- in-memory coordinator unit tests in `tests/order-budget-coordinator.test.mjs`;
- Durable Object unit tests in `tests/live-order-ledger-object.test.mjs`.

These test layers are useful but do not prove the full Worker-to-Durable-Object integration. The Miniflare runtime test currently targets a test fixture worker/export, while the production `LiveOrderLedgerObject` constructor does not instantiate `OrderBudgetCoordinator` and its `/reserve-evidence` route still calls `reservePreparedEvidence` → `ledger.create()`.

## 2. Integration prerequisites that are not yet defined

Do not manufacture values for the following security-sensitive inputs:

1. **Trusted wallet binding:** the Worker must derive the session binding from its authenticated session and the Durable Object must validate the corresponding consumed wallet ownership proof inside the same SQLite transaction as both reservations.
2. **Trusted budget policy:** maximum per-order lamports, daily lamports, open positions, and policy version must come only from server-controlled configuration. The repository currently has no dedicated immutable `LIVE_ORDER_MAX_FEE_LAMPORTS` policy setting.
3. **Fee semantics:** the current evidence preparation response contains a Jupiter quote marked `provider-response-unverified`. Its output amount is not an independently authenticated settlement or a complete network/priority-fee estimate. Do not treat it as a fee oracle or as authorization to reserve/execute a live order.
4. **Asset denomination:** `LiveOrderBudgetLedger` accounts in lamports. The evidence request accepts arbitrary valid input mints. An SPL-token input amount cannot be passed to a lamport budget as if it were SOL. A policy-approved conversion/valuation source and freshness contract are required, or the route must be explicitly limited to wrapped SOL input.
5. **Immutable canonical record:** define how the evidence digest, quote output/minimum output, owner, session binding, amount, fee ceiling, policy version, and reservation ID map into the existing immutable `settlementBinding` and request hash. The current `validateOrderRecord` schema does not store a policy version or quote-verification provenance.
6. **Expiry and restart semantics:** the same SQLite transaction must atomically reserve budget and create the order; restart/recovery must never release a submitted or uncertain order.

## 3. Required real-path Miniflare tests

After the prerequisites above are specified, add tests using the actual `LiveOrderLedgerObject` and production Worker route modules, not only a test-only duplicate implementation:

- authenticated Worker session required; missing/expired session denied;
- wallet proof missing, expired, consumed incorrectly, or bound to another session denied;
- same authenticated owner/session and same canonical request is idempotent;
- changed owner, session, mint, amount, quote digest, policy version, or reservation ID conflicts;
- fee above server-side immutable ceiling rejected;
- non-SOL input cannot be miscounted as lamports;
- concurrent reservations cannot exceed per-order, daily, or open-position limits;
- order creation failure rolls back the budget reservation in the same SQLite transaction;
- duplicate partial state is detected and rolled back;
- process/runtime restart preserves both order and budget state;
- expired unsubmitted order and budget reservation recover atomically;
- submitted/uncertain orders retain their reservation through recovery;
- unavailable configuration, wallet proof, RPC, quote verification, or SQLite storage fails closed;
- no signing, transaction building, submission, live Buy, or live Sell capability is introduced.

## 4. Safe next implementation sequence

A. Define and review the server-controlled budget/fee policy and supported input denomination.
B. Extend the strict Worker request parser only after the canonical binding is agreed.
C. Instantiate `OrderBudgetCoordinator` in `LiveOrderLedgerObject` using the same `ctx.storage`, `ledger`, and `budgetLedger`.
D. Add a dedicated internal coordinator route with an exact field allowlist; do not repurpose the standalone budget endpoint.
E. Route evidence reservation through that coordinator only after the Worker has derived the authenticated session binding and the Durable Object has a verifiable wallet proof.
F. Add real-path Miniflare SQLite integration tests, including rollback and restart cases.
G. Run all relevant CI and verify every result belongs to the exact PR head SHA.

## 5. Safety disposition

- Gate 4: **INCOMPLETE / NON-AUTHORIZING**.
- Gate 5: **INCOMPLETE**.
- Evidence quote class remains `provider-response-unverified`.
- `execution="not-authorized"`.
- No Mainnet signing or submission.
- No merge, Preview/Production deploy, Deno deployment, Cloudflare namespace/KV/DO/secret/state mutation, or live-state migration.
- PR #133 remains Open / Draft / Unmerged.

This document is an implementation contract and audit record, not a claim that integration tests have already passed.
