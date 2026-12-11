# Phase 149 — Order and Budget Reservation Transaction Boundary Design

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133 (keep Open / Draft / Unmerged)
- Branch: `security/settlement-proof-ledger-enforcement`
- Audit baseline: `a87620775d2f9fdf52adc874e8dc52012e66137d`
- Scope: source audit and implementation design only; no runtime integration, no authorization change.
- Decision: **Do not remove the live-order policy blockers. Gate 4 remains INCOMPLETE / NON-AUTHORIZING.**

## 1. Existing components and verified boundaries

The current repository contains:
- `LiveOrderLedger`, which persists authenticated order records through transactional storage and exposes order creation and lifecycle transitions.
- `LiveOrderBudgetLedger`, which persists authenticated budget/reservation state through transactional storage and exposes reserve, commit, release, wallet-bound release, position close, and snapshot operations.
- `LiveOrderLedgerObject`, which constructs both ledger instances over the same Durable Object storage and exposes separate `/reserve-budget` and `/release-budget` routes.
- `reservePreparedEvidence`, which verifies an HMAC evidence envelope and creates an order record with `status: "created"`; it explicitly returns `execution: "not-authorized"`.

Budget-ledger tests cover concurrent reservations, idempotent duplicate reservations, conflicting reuse, release, commit, expiry, UTC-day rollover, malformed limits, tampered persisted state, and wallet/session proof binding. These are useful module-level tests using mock storage.

## 2. Critical integration gap

The order ledger and budget ledger each open their own storage transactions. The current Durable Object routes expose budget bookkeeping separately from prepared-order reservation. No inspected coordinator path atomically binds:
- the immutable order record and its evidence digest;
- the exact budget reservation ID and amount/fee;
- the authenticated owner and session binding;
- the policy/limit snapshot and lifecycle state.

Calling `budgetLedger.reserve()` and then `ledger.create()` as two independent operations is not atomic. A crash, timeout, duplicate, or ambiguous result between the calls can leave an orphan reservation or an order without its required reservation. Similarly, committing a budget reservation independently from an order lifecycle transition can produce inconsistent terminal states.

Sharing the same Durable Object storage instance does not make two separate transactions one atomic transaction.

## 3. Safe implementation design

Before coding, define a single orchestration boundary that owns the state machine. Preferred implementation must use one Durable Object storage transaction for the coupled order/reservation records, with transaction-scoped helper functions that accept the already-open transaction handle. Do not call public ledger methods that open nested transactions from inside that transaction.

If a single transaction cannot be implemented safely with the actual storage API, use an explicit recoverable saga/state machine instead; never describe it as atomic. The saga must persist an immutable operation ID and binding, use idempotent steps, record every intermediate state, and reconcile ambiguous outcomes before retrying. No state may become authorization-ready while a required step is pending.

Minimum states to specify and test:
- `prepared`: evidence verified, no authorization.
- `reservation_pending`: immutable operation binding persisted; budget reservation not yet confirmed.
- `reserved`: order and exact budget reservation are durably linked.
- `settlement_pending`: external outcome is ambiguous; retain reservation and block new authorization for this order.
- `committed`: only after the defined authoritative lifecycle event and matching order/reservation binding.
- `released`: only when the order is safely cancelled/rejected/expired and no execution can still settle.
- `recovery_required`: any mismatch, ambiguous storage result, corruption, or unavailable dependency; fail closed.

The exact meanings of commit and release must be defined against the real order lifecycle. A reservation commit must not be equated with an on-chain swap settlement unless the settlement proof independently establishes that outcome.

## 4. Required immutable binding

The coordinator must derive and persist a canonical digest over at least:
- order ID and idempotency key;
- authenticated wallet owner and session binding;
- input and output mint;
- exact atomic input amount and minimum output;
- fee ceiling and trusted server-side policy/limit version;
- quote evidence digest and risk evidence digest;
- reservation ID and reservation amount;
- environment and cluster/genesis identity where relevant.

Client-supplied daily spend, open-position count, policy limits, trusted timestamps, or authenticity booleans must never be accepted as authoritative. Any retry with a changed binding must conflict rather than overwrite the original evidence or reservation.

## 5. Required adversarial tests

Tests must exercise the actual coordinator and transaction boundary, not only the two ledger classes separately:
1. Concurrent identical requests produce one order and one linked reservation.
2. Concurrent different orders cannot oversubscribe daily budget or open-position limits.
3. Failure before persistence leaves neither side partially committed.
4. Failure after persistence but before response is safely idempotent on retry.
5. Ambiguous commit is resolved from durable state; it never creates a second reservation.
6. Reservation/order ID, owner, session, amount, fee, policy version, or evidence digest mismatch fails closed.
7. Cancellation, expiry, rejection, settlement, and retry transitions cannot double-commit or double-release.
8. Restart/recovery at every intermediate state produces a deterministic safe result.
9. Corrupt or unavailable order/budget records block authorization without silently resetting state.
10. No test or route creates, signs, or submits a transaction.

Use the real Durable Object/SQLite transaction semantics in an isolated test harness where feasible. A serial in-memory mock is not proof of production transaction behavior.

## 6. Separate authorization blockers

Even a correct order-budget transaction integration would not satisfy the independent quote-authenticity blocker. The current policy explicitly rejects authorization because:
- atomic budget/open-position reservation is not integrated;
- quote authenticity has no cryptographic verifier at the execution boundary.

Do not remove either error until its corresponding verifier/integration and adversarial tests are implemented and reviewed. Gate 2 Trusted Time and Gate 3 Independent Anti-Rollback remain independently blocked; Gate 5 remains incomplete.

## 7. Safety disposition

- `trustedTimeVerified=false`
- `antiRollbackStateVerified=false`
- `execution="not-authorized"`
- PR #133 remains Open / Draft / Unmerged.
- No merge, Preview/Production deployment, Mainnet activation, signing, transaction submission, funded Devnet lifecycle, Deno access, Cloudflare resource/secret/state mutation, or live-state migration.

This phase is design documentation only. CI results from the baseline SHA do not apply to a new commit; exact-head CI must be checked after any documentation commit.
