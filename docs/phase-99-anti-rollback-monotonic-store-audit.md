# Phase 99 — anti-rollback monotonic-store audit

Status: **source audit complete; independent durable anti-rollback is not implemented.** This audit was performed against PR #133 head `69631c75b8deba399b69b48a7a93ff6a9b1ec84c`. It does not provision or mutate any persistence resource.

## A — Analyze: exact source findings

Reviewed:

- `solana-independent-trust-provider-contract.js`
- `solana-agave-trust-registry.js`
- `tests/solana-independent-trust-provider-contract.test.mjs`
- `tests/solana-agave-trust-registry.test.mjs`
- `docs/phase-94-independent-trust-provider-evidence-intake-gate.md`
- `docs/phase-97-independent-trust-provider-and-anti-rollback-source-audit.md`

### 1. The current floor checks are caller-relative

The policy snapshot contract requires `minimumAntiRollbackSequence` in the caller-provided `expected` record. It compares the snapshot's `antiRollbackSequence` and `registryVersionFloor` to caller-supplied minimum values. The producer registry similarly compares the manifest registry version against a caller-supplied minimum registry version.

These checks reject values below the caller's requested floor. They do not retrieve a previously accepted high-water mark from an independent authority, persist a newly accepted value, or prevent a caller from selecting an older floor on a later request.

### 2. No independent atomic monotonic persistence boundary exists in the audited path

The audited verifier modules contain no external anti-rollback store integration, durable high-water mark, or atomic compare-and-set/transaction call. Repository-wide code-search probes for compare-and-set, compare-and-swap, and high-water-mark identifiers returned no matching implementation. This finding is scoped to the PR tree and the audited trust-verification path; it is not a claim about unrelated infrastructure outside the repository.

A process-local variable, module singleton, repository constant, caller-provided floor, CI value, cache, or ordinary provider response cannot provide independent monotonic persistence. Cloudflare KV or Durable Objects must not be improvised as a substitute: the required authority must be independently administered and its atomicity, access control, backup/restore, and rollback resistance evidenced.

### 3. Existing tests preserve fail-closed behavior

The provider-contract tests cover policy/registry/sequence floor regressions and assert `antiRollbackStateVerified: false` and `execution: not-authorized`. The registry verifier likewise does not promote producer authenticity or authorize execution. These tests demonstrate rejection behavior, not existence of a monotonic external store.

## B — Build disposition and required evidence

No code-only change can create an independent monotonic authority. Do not add a guessed endpoint, Cloudflare binding, KV key, Durable Object, local database, environment variable, or synthetic counter.

Before implementation, the independent store operator must provide:

1. Operator identity, governance, administrative separation, and service ownership evidence.
2. Authenticated endpoint and workload identity with out-of-band trust bootstrap.
3. A documented atomic compare-and-set or serializable transaction contract keyed to provider identity, policy version, registry version, sequence, environment, and cluster/genesis.
4. Read/write authorization, replay protection, idempotency, concurrency semantics, and consistency guarantees.
5. Backup, restore, disaster-recovery, stale-replica, corruption, and rollback-resistance evidence.
6. Defined outage and timeout behavior that fails closed without falling back to local or caller-supplied state.
7. Independent test vectors for concurrent updates, duplicate submissions, lower sequence/version, stale restore, provider/key rotation, unavailable store, and corrupted state.
8. Independent security review and operational ownership for incident response and recovery.

Only after that evidence is supplied and reviewed can a verifier-owned adapter and negative/positive integration tests be safely designed. Until then, `antiRollbackStateVerified` must remain false and execution must remain `not-authorized`.

## C — Confirm and safety

At the start of this phase, PR #133 was Open, Draft, and unmerged at `69631c75b8deba399b69b48a7a93ff6a9b1ec84c`. CI for that SHA was still in progress for several workflows; no new-head CI result is inferred from prior commits. The historical replay evidence workflow had succeeded, and Cloudflare Worker Preview was skipped.

This phase adds documentation only. No merge, Production/Preview deployment, Mainnet activation, signing, transaction submission, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret/state mutation, or live-state migration occurred. Deno remains outside this workstream and was not inspected.
