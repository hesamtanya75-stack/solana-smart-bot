# Phase 135 — vendor-neutral monotonic-store transaction contract

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133
- Branch: `security/settlement-proof-ledger-enforcement`
- Basis: Phase 132 candidate assessment, Phase 133 Gate 3 acceptance contract, Phase 134 trust-registry audit
- Scope: design contract and offline test vectors only. No Spanner project, database, endpoint, service account, credential, network call, or persistence resource is created or modified.

## 1. Decision boundary

Google Cloud Spanner remains a candidate transaction primitive, not an accepted independent anti-rollback authority. Serializable transactions and external consistency do not establish this application's operator independence, workload identity, authorization, backup/restore rollback resistance, or governance.

This document defines a provider-neutral contract that a future independently approved store adapter would have to satisfy. It is not an implementation, provider attestation, or test result. No trust flag is promoted.

## 2. Scope key and monotonic record

Every record is scoped by the complete immutable key:

`(providerId, policyId, environment, clusterGenesisHash)`

The authoritative record contains at minimum:

- `scopeKey`: canonical encoding of the complete scope key;
- `recordVersion`: store-controlled compare-and-set version;
- `policyVersion`: accepted policy version;
- `registryVersion`: accepted producer-registry version;
- `sequence`: verifier-authorized monotonic sequence;
- `lastOperationId`: globally unique operation identifier within the scope;
- `lastRequestDigest`: digest of the canonical authorized request;
- `auditReference`: append-only audit reference;
- `checkpointReference`: independently retained checkpoint reference.

The first record is not self-authorizing. Bootstrap must be separately approved by the verifier's governance process and independently witnessed. A caller cannot choose the initial floor or initialize a scope merely by presenting a high value.

## 3. Atomic advance contract

The verifier sends an authenticated request containing the exact scope, expected `recordVersion`, expected current tuple, proposed tuple, unique `operationId`, canonical request digest, and verifier authorization context.

Within one serializable transaction, the adapter must:

1. Authenticate the verifier-owned workload identity and authorize the exact scope and operation.
2. Read the authoritative record for that scope.
3. Resolve an existing `operationId` before attempting a new mutation:
   - same operation ID and same request digest: return the original committed result without a second advance;
   - same operation ID and different digest: reject and emit an audit event.
4. Compare the stored `recordVersion` and full current tuple with the verifier's expected values. Any mismatch is a conflict; do not overwrite or silently retry using a stale caller snapshot.
5. Require each proposed tuple component to be greater than or equal to its stored value, and require `sequence` to be strictly greater for every new operation. Any decrease or unchanged sequence is rejected.
6. Atomically write the complete new tuple, incremented store-controlled `recordVersion`, operation ID, request digest, and audit reference.
7. Commit all fields together or none of them. Partial advancement is forbidden.

A policy or registry version may remain unchanged during a legitimate sequence advance. No component may decrease. A version increase without a strictly higher sequence is not a valid new operation.

## 4. Conflict, retry, and ambiguous-commit semantics

- A known compare-and-set conflict returns a typed conflict and the caller must obtain a fresh authoritative read before constructing a new request.
- A duplicate request with the same operation ID and digest returns the original committed outcome.
- Reuse of an operation ID with a different digest is a hard rejection.
- A timeout or connection loss after commit may have begun is an ambiguous outcome, never a success.
- While outcome is ambiguous, authorization remains denied.
- Resolution requires a strongly consistent authoritative reread by operation ID and scope. If the exact operation is present with the exact digest, return its original result. If it is absent and the authoritative record still matches the original expected version and tuple, a verifier-controlled retry may be considered. If the store cannot establish either case, remain blocked.
- No local cache, process memory, Cloudflare KV/DO, CI variable, or caller-selected floor may resolve ambiguity.

## 5. Recovery and restore invariants

A database restore, failover, replica promotion, or disaster-recovery event must not silently lower the accepted high-water mark. Recovery requires an independently retained checkpoint under separate administrative control. If the restored record is below, inconsistent with, or cannot be reconciled against that checkpoint, the adapter must remain unavailable for authorization until an independently approved recovery completes.

The store operator must provide evidence for:
- legal and administrative separation from the trading application and its deployment operator;
- verifier workload identity, endpoint authentication, key lifecycle, least privilege, and access review;
- transaction isolation/consistency contract and operation-level audit;
- backup, restore, failover, stale-replica, corruption, and disaster-recovery behavior;
- independent checkpoint custody and restore approval;
- incident response, monitoring, and reproducible adversarial test evidence.

## 6. Offline acceptance vectors (model tests only)

These vectors can validate a future adapter or deterministic reference model. Passing model tests does not prove Spanner or any deployed service meets the contract.

| ID | Initial state / request | Expected result |
|---|---|---|
| M135-01 | No record; no separately approved bootstrap | Reject; do not initialize |
| M135-02 | Approved bootstrap with exact scope and witness | One record created atomically |
| M135-03 | Exact expected version; tuple increases; sequence increases | One atomic advance |
| M135-04 | Policy and registry unchanged; sequence increases | Accept |
| M135-05 | One or more tuple components decrease | Reject; state unchanged |
| M135-06 | Policy or registry increases but sequence does not | Reject |
| M135-07 | Two writers use the same expected record version | At most one commits; other gets conflict |
| M135-08 | Same operation ID and same digest repeated | Return original result; no second mutation |
| M135-09 | Same operation ID with a different digest | Reject; state unchanged |
| M135-10 | Timeout after possible commit; exact operation found on strong reread | Resolve to original committed result; no second advance |
| M135-11 | Timeout; store unavailable or outcome cannot be established | Remain unauthorized |
| M135-12 | Restore from a backup below independent checkpoint | Reject restored state; require separately approved recovery |
| M135-13 | Wrong provider, policy, environment, or genesis scope | Reject before mutation |
| M135-14 | Unauthorized workload identity | Reject before mutation |
| M135-15 | Corrupt tuple, audit pointer, or checkpoint reference | Fail closed and preserve evidence |
| M135-16 | Cache/local state claims a higher floor than authoritative store | Ignore cache; require authoritative read |

## 7. Gate 3 acceptance checklist

Gate 3 remains **BLOCKED** until all of the following are independently evidenced and reviewed:

- [ ] Named store operator and administrative separation verified.
- [ ] Verifier-owned workload identity and out-of-band endpoint authentication verified.
- [ ] Atomic transaction contract and exact isolation semantics reviewed.
- [ ] Scope binding, idempotency, conflict, retry, and ambiguous-commit behavior demonstrated.
- [ ] Concurrent-writer and stale-read adversarial tests pass against the real candidate service under an approved isolated test plan.
- [ ] Backup/restore, failover, stale-replica, and checkpoint recovery are independently demonstrated.
- [ ] Independent audit/checkpoint custody and restore approvals verified.
- [ ] Separate reviewer approves the evidence package and deployment-specific fail-closed behavior.

Until then:
- `antiRollbackStateVerified: false`
- Gate 3: **BLOCKED**
- `execution: "not-authorized"`

## 8. Safety constraints

- Keep PR #133 Open / Draft / Unmerged.
- No Preview or Production deployment.
- No Mainnet trading, signing, or transaction submission.
- No funded Devnet lifecycle.
- No Cloudflare namespace, KV, Durable Object, secret, or live-state changes.
- No Deno inspection or deployment.
- No state/data migration.
- No trust-flag promotion.
- Paper Trading and Dashboard remain untouched.


## 9. Exact-head repository implementation boundary

A read-only inventory of the complete Git tree at `786e54baaa54758e6b83d33bfa2a1ba1b8d2d0f8` found no source path implementing an independent anti-rollback store, monotonic high-water mark, Spanner adapter, or trust-provider persistence adapter. The trust-provider validator and Agave registry verifier remain caller-input structural/policy verifiers and explicitly return `antiRollbackStateVerified: false`.

The repository does contain `live-order-ledger-object.js`, an application Durable Object used for live-order evidence idempotency, budget reservations, wallet-ownership challenges, and reconciliation. It is not an independently administered trust authority, is not bound to the verifier's governance, and cannot be repurposed as Gate 3 evidence. Existing Cloudflare Durable Objects are explicitly out of scope under the project's safety constraints. No Cloudflare binding, namespace, storage, secret, or live state was read or modified as part of this audit.

Consequently, the Phase 135 vectors remain a future adapter acceptance contract only. They have not been run against a real store. There is no safe code-only implementation to add until the independent operator, authenticated endpoint/workload identity, governance, and recovery evidence listed above are supplied.
