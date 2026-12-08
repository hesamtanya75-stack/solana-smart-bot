# Phase 141 — Independent Monotonic Store Acceptance Contract

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133
- Branch: `security/settlement-proof-ledger-enforcement`
- Status: design / acceptance contract only; no production adapter implemented.
- Security posture: Gate 2 and Gate 3 remain **BLOCKED**; execution remains `not-authorized`.

## 1. Purpose and threat model

Phase 140 demonstrated that an old but correctly HMAC-authenticated ledger snapshot can be accepted after a simulated rollback. HMAC authenticates bytes; it does not prove freshness.

This contract defines the minimum properties required before an anti-rollback store can be considered. It does not assert that the current Durable Object storage, SQLite test harness, a vendor-neutral interface, or this document already provides those properties.

The threat model includes:
- restoration of an older valid snapshot after a newer version was committed;
- process/object restart between any two durable steps;
- concurrent writers attempting to consume the same version;
- lost, delayed, duplicated, or reordered acknowledgements;
- partial failure while committing an order update and its global signature reservation;
- stale replicas or reads that return a previously valid state;
- corruption, missing records, and unavailable monotonic authority.

The trust anchor must be outside the rollback domain of the ledger snapshot it is intended to protect. A counter stored only beside the ledger in the same restorable database is not an independent monotonic anchor.

## 2. Required abstract operations

An implementation may choose its own API, but it must provide semantics equivalent to the following operations:

### Read authenticated current state

`readCurrent(orderId)` returns either:
- the current authenticated order entry and its monotonic revision; or
- an explicit absent/tombstoned result with its monotonic revision.

A successful read must establish that the returned revision is not below the independent high-water mark for that order. A stale replica or restored snapshot must never be returned as current.

### Atomic compare-and-commit

`commitTransition({ orderId, expectedRevision, nextEntry, signatureClaimMutation })` must:
- compare the caller's expected revision with the independently anchored current revision;
- validate the legal state transition and immutable order/signature binding;
- advance the monotonic revision exactly once;
- durably commit the new entry and any related global signature-claim mutation as one indivisible logical operation;
- return the committed revision only after the durability condition is satisfied.

Two concurrent requests with the same expected revision must not both succeed. A retry after an uncertain acknowledgement must be idempotently resolvable without creating a second revision or reassigning a signature claim.

### Global signature uniqueness

The global signature reservation and order transition must share an atomicity boundary, or use a formally specified reservation protocol whose crash states are all safe and recoverable. The implementation must not create an order in `submitted` without its matching authenticated claim, nor make a claim reusable while an order may still own it.

## 3. Non-negotiable invariants

1. **No revision regression:** once revision N is acknowledged, no read or commit may expose a revision below N as current.
2. **No silent reset:** loss or unavailability of the monotonic authority is a hard failure, not permission to initialize a fresh counter from the ledger snapshot.
3. **No stale-write acceptance:** a commit based on any revision other than the anchored current revision is rejected.
4. **Linearizable CAS:** concurrent commits for one order have a single total order; at most one consumes a given expected revision.
5. **Durable acknowledgement:** success is returned only after both ledger state and monotonic revision satisfy the documented durability boundary.
6. **Atomic coupled state:** order state and signature claim changes cannot be observed in a partially committed combination.
7. **Tombstone monotonicity:** deleting or expiring an order must not erase the high-water mark or permit the same order identity / signature to be silently recreated.
8. **Fail closed:** missing anchor, stale reads, malformed anchor responses, integrity mismatch, ambiguous commit result, or unavailable backing service cannot authorize a transition.
9. **No trust escalation:** provider-parsed Solana transaction metadata remains provider-parsed evidence; this store does not turn it into cryptographic proof of provider completeness or swap execution.
10. **No hidden migration:** adoption must not import, rewrite, or migrate existing live state as part of an unreviewed rollout.

## 4. Required crash and adversarial test matrix

An implementation is not accepted based on interface mocks alone. Tests must exercise the actual selected store/runtime and its documented durability model.

| Scenario | Required result |
|---|---|
| Restore an old valid ledger snapshot after revision N+1 was acknowledged | Read rejects / detects rollback; never returns old snapshot as current |
| Restart after durable commit, before response reaches caller | Read returns committed revision; retry is idempotent |
| Crash before durable commit | Neither order nor anchor advances |
| Crash between internal persistence steps | Recovery yields either the complete prior state or complete next state, never a mixed state |
| Two writers use the same expected revision | Exactly one commit succeeds |
| Two orders claim the same signature concurrently | Exactly one claim/submit succeeds |
| Signature claim write or order write fails | No partial claim/order combination is visible |
| Anchor unavailable or loses its state | All writes fail closed; no automatic reseed |
| Stale replica returns an older revision | Result is rejected against the independent high-water mark |
| Order deletion / retention expiry / restore | Tombstone and high-water mark prevent identity reuse or rollback |
| Duplicate request after unknown commit outcome | Caller can discover the one committed result without double-advancing |
| Corrupt anchor or mismatched order identity | No ledger transition; preserve evidence for diagnosis |

Tests must include deterministic fault injection at each durability boundary and restart the real runtime/store between fault and recovery. Test reports must name the exact store/runtime version and commit SHA.

## 5. Evidence required before gate consideration

The following are all required and must be independently reviewable:
- concrete store implementation and threat model;
- documented independent rollback domain for the monotonic anchor;
- atomicity and durability guarantees from the actual store provider/runtime;
- exact-head automated tests for the matrix above;
- restart/recovery evidence against the actual persistence implementation, not only a fake adapter;
- operational failure behavior for unavailable, corrupted, or stale anchor state;
- explicit review of retention, backup/restore, disaster recovery, and tombstone semantics;
- no production deployment or live-state migration as part of proving the design.

A vendor-neutral interface, a monotonically increasing integer in the same database, an HMAC, a unit-test fake, or a Miniflare-only happy-path test is insufficient by itself.

## 6. Explicit non-goals and safety constraints

This contract does not:
- implement or enable a monotonic store;
- authorize transaction signing, submission, Mainnet trading, or funded Devnet activity;
- modify Cloudflare namespaces, KV, Durable Objects, secrets, or live state;
- perform a Preview or Production deployment;
- inspect or deploy Deno;
- migrate existing state;
- change Paper Trading or Dashboard behavior;
- promote settlement proof trust flags.

PR #133 must remain Open / Draft / Unmerged. Gate 2 and Gate 3 remain **BLOCKED** until independent evidence is produced and reviewed. Execution remains `not-authorized`.

## 7. Phase 141 disposition

Phase 141 records the acceptance criteria needed to evaluate a future concrete implementation. It is not implementation evidence and does not close the Phase 140 rollback/freshness gap.
