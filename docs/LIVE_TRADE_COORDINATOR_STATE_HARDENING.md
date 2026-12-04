# Live trade coordinator state-boundary hardening

## Scope

This change hardens the isolated `LiveTradeCoordinator` state boundary. It does not bind or route the coordinator from `worker.js`, and it does not add signing, transaction construction, or submission.

## Transaction semantics

- Coordinator reads and writes now use the transaction-scoped storage object passed to the Durable Object transaction callback.
- The previous pattern used the outer storage object from inside the callback, which did not make the read/write boundary explicit and could undermine the intended serialized read-modify-write contract.
- The test storage adapter now models transaction-scoped `get` and `put` operations with isolated reads.

## Reservation ledger

- Persisted coordinator and ledger records must be plain data records with enumerable data properties; accessor-backed and non-plain records fail closed.
- Persisted idempotency keys are checked against the accepted key grammar.
- Prototype-sensitive names such as `__proto__`, `constructor`, `toString`, and related object-prototype names are rejected before they can be used as ledger keys.
- Corrupt ledger state is rejected rather than being enumerated through getters or silently counted incorrectly.

## Settlement confirmation boundary

- Confirmation requests require a base58-shaped transaction signature and a canonical positive u64 output amount before the settlement verifier is called.
- The reservation's immutable intent and all-in cost fields are snapshotted before external proof verification and compared again inside the final storage transaction. A changed reservation cannot be settled by proof fetched for its earlier contents.
- Finalized proof and cost objects must be plain data records; accessor-backed values are rejected before field reads.
- Seeded-address verification evidence must be a dense ordinary array with every item verified, and its completeness, count, failure, and aggregate-match fields must agree. Sparse arrays and contradictory summaries fail closed.

## Kill-switch audit

- Audit history must be a dense ordinary array within the configured history bound.
- Each audit entry must be a plain data record with a valid timestamp, action, and consistent previous/current boolean state.
- Malformed audit history is never silently replaced with an empty array. Ordinary state operations and audit reads fail closed while it remains corrupt.
- Emergency activation remains possible even with corrupt audit history: the damaged history is preserved, no fabricated event is appended, and the response reports `auditRecorded: false`.
- Disabling the kill switch requires both valid audit history and a valid reservation ledger; activating the emergency stop remains possible when the ledger is corrupt.

## Regression coverage

The live-trade coordinator test file contains 60 cases. New cases cover prototype-sensitive idempotency keys, accessor-backed persisted ledger records, malformed kill-switch audit history, settlement request validation, reservation mutation during proof verification, inconsistent seeded-address proof summaries, accessor-backed settlement proof rejection, and kill-switch behavior with a corrupt ledger.

## Safety and validation status

The coordinator remains isolated. No Worker route, Durable Object binding, Cloudflare resource, secret, or production setting was changed. No Mainnet trading, signing, or transaction submission was enabled.

Tests have been added but have not been executed against the current exact branch head. Do not treat them as passing until an approved local run or exact-head CI confirms them.


## Competing settlement confirmation regression — 2026-12-02

Added a deterministic concurrency regression in which two requests attempt to confirm the same pending reservation using different transaction signatures while both independent proof verifications are in flight. The expected outcome is exactly one successful commit and one conflict; the stored reservation must retain only the winning signature and remain a single open position. This complements the existing concurrent-identical-confirmation replay test and sequential changed-signature rejection test.

The regression is added but has not been executed. Exact-head CI is still required; the coordinator remains isolated from Worker routes, and this test does not enable signing, submission, or Mainnet trading.


## Durable Object runtime kill-switch concurrency regression — 2026-12-02

Added a Miniflare runtime test that sends eight concurrent emergency-stop activation requests to the same Durable Object instance, then recreates the namespace stub and verifies that all eight serialized audit events and the active stop state remain persisted. This exercises the actual Durable Object storage transaction boundary rather than only the in-memory unit-test adapter.

The regression is added but has not been executed. It does not exercise reservation evidence collection, signing, submission, Worker routing, or Mainnet trading; exact-head CI remains required.
