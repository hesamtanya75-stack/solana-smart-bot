# Phase 114 — five-gate external evidence intake and acceptance matrix

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133
- Branch: `security/settlement-proof-ledger-enforcement`
- Base: `security/finalized-swap-balance-delta-proof`
- Baseline head reviewed: `e88dd56d1f3ac8776fad4aaf5ae115b4f91a6f4c`
- Status: **No independently governed external evidence package has been supplied in the reviewed PR evidence set. All five gates remain blocked.**
- Scope: documentation-only evidence intake and acceptance criteria. No code, runtime, secret, key, endpoint, resource, or state changes.

## A — Evidence boundary and current conclusion

The repository contains structural validators, signature-verification primitives, local replay capture, regression fixtures, and source-audit documentation. Those components can reject malformed, substituted, stale-relative-to-caller, or structurally inconsistent inputs. They do not by themselves establish independent control of the provider, clock, monotonic state, producer identity, or historical ledger source.

This phase records only what is evidenced in the reviewed repository state. It does not claim that external services do not exist; no operator-signed external package, authenticated service transcript, governance record, independently administered store contract, or independently verified historical replay package was supplied for this review.

Repository-local tests and CI are not substitutes for any of the five independent trust gates.

## B — Five-gate intake and acceptance matrix

### Gate 1 — Independent Trust Provider: BLOCKED

**Required evidence package**
- Named independent operator, accountable security owner, governance/approval policy, separation-of-duties evidence, and independent assurance report.
- Operator-issued endpoint and exact verifier audience, authenticated transport peer identity, out-of-band trust bootstrap, and certificate/key rotation and revocation procedures.
- Provider signing-key bootstrap and custody record; key ID, public-key fingerprint, purpose, scope, validity, rotation, revocation, emergency-deny and compromise recovery.
- Frozen canonical envelope specification with domain separation and exact signed fields.
- Signed interoperability vectors binding provider identity, key identity, audience, verifier-generated unpredictable nonce, issue/expiry, policy digest, environment, cluster/genesis, registry floor, monotonic sequence, quorum approvals and revocation state.
- Proof that nonce issuance and single-use consumption are verifier-controlled and atomic.

**Acceptance tests after evidence is supplied**
- Positive verification using only independently bootstrapped trust roots.
- Reject unknown/substituted keys, wrong peer/audience/purpose/scope, altered/non-canonical payloads, duplicate fields, nonce replay, expiry, revoked keys, emergency deny, and provider outage.
- Confirm no caller-controlled value can replace the endpoint, trust root, audience, nonce, or policy floor.

**Prohibited substitutes:** caller-supplied root key, repository constant, fixture/test key, unsigned provider JSON, caller-selected endpoint, digest-only validation, CI variable, or application-controlled approval record.

### Gate 2 — Trusted Time: BLOCKED

**Required evidence package**
- Independent time operator identity and separation from provider, caller, Worker host, RPC provider, CI, and artifact producer.
- Authenticated time endpoint and peer identity bootstrapped out-of-band.
- Cryptographically authenticated response bound to verifier-generated nonce and exact audience.
- Documented maximum skew, freshness, response lifetime, availability, holdover, multi-source disagreement, and outage policy.
- Signed vectors and operational evidence for stale, future, replayed, inconsistent, rolled-back, unavailable, and compromised time responses.

**Acceptance tests after evidence is supplied**
- Verifier selects the time authority; callers cannot provide or override the trusted instant.
- Reject stale/future/replayed responses, nonce/audience mismatch, source disagreement outside policy, expired credentials, rollback, and service outage.
- No fallback to local wall clock, Worker clock, RPC timestamp, artifact timestamp, or CI timestamp.

**Prohibited substitutes:** `Date.now()`, host clock, RPC block time, artifact issue time, build timestamp, or a caller-provided `nowUnixSeconds`.

### Gate 3 — Anti-Rollback Protection: BLOCKED

**Required evidence package**
- Independent store operator identity, administrative separation, service ownership, authenticated endpoint and out-of-band workload identity.
- Versioned store contract and atomic compare-and-set or serializable transaction semantics.
- Monotonic key scope binding provider identity, policy version, registry version, sequence, environment, and cluster/genesis.
- Consistency, concurrency, idempotency, authorization, audit, backup/restore, disaster recovery, stale-replica and rollback-resistance guarantees.
- Independently reproducible vectors for concurrent updates, duplicate requests, lower sequence/version, stale restore, corruption, outage, timeout, and ambiguous commit outcomes.

**Acceptance tests after evidence is supplied**
- Concurrent stale snapshots cannot both advance the high-water mark.
- Lower or duplicate sequence/version cannot roll state backward or cause ambiguous authorization.
- Restart, backup restore, stale replica, corruption, timeout, and unavailable-store conditions fail closed.
- No local/cache/caller-provided fallback; uncertain commit outcome requires authoritative reread before proceeding.

**Prohibited substitutes:** in-memory counter, module singleton, repository constant, caller-selected minimum floor, CI variable, cache, Worker KV, Durable Object, or any Cloudflare resource not independently governed and explicitly authorized.

### Gate 4 — Producer Authenticity: BLOCKED

**Required evidence package**
- Independent producer/operator identity, organizational ownership, key custody, authorization and separation from artifact submitter and application deployer.
- Out-of-band root-key bootstrap and governance record; key rotation, revocation, compromise response, and audit trail.
- Signed producer attestation binding artifact digest, exact source repository/commit, patch set, dependency lock/materials, toolchain, build target, binary digest, build environment, and registry version.
- Independently authenticated builder identities and two independent reproducible builds, with signed provenance and matching output digests.
- Signed vectors for wrong key, key substitution, artifact mutation, source/commit mismatch, build-material mismatch, revoked producer, registry rollback, and wrong runtime target.

**Acceptance tests after evidence is supplied**
- Trust root and producer identity originate from verifier-owned, independently governed configuration.
- Artifact, source, build materials, toolchain, binary, registry and target runtime are cryptographically bound.
- Two independent builder attestations validate under separately authenticated builder identities.
- Caller-supplied public key or self-signed registry cannot promote producer authenticity.

**Prohibited substitutes:** ephemeral test keys, injected caller root key, self-asserted builder ID, matching caller-provided hashes, unverified build logs, or a registry signature whose root custody is not independently established.

### Gate 5 — Historical Replay Verification: BLOCKED

**Required evidence package**
- Independent archive/snapshot operator identity, authenticated source endpoint, trust bootstrap, signed manifest, retention/completeness policy and source provenance.
- Canonical ledger evidence for every ancestor slot and target slot, including fork-choice/parent linkage, block identity, transaction order, target transaction identity and completeness.
- Independently authenticated historical Agave source/build identity, binary digest, feature-set identity, runtime patch provenance, and deployed program/program-data versions at the target slot.
- Verifier-owned replay execution transcript binding source snapshot, complete ancestor range, runtime, scheduler completion set, failed/successful transaction outcomes, target signature/ordinal, replay manifest and target bank hash.
- Independent reproduction or attestation from an operator separate from the archive producer and artifact submitter.

**Acceptance tests after evidence is supplied**
- Reject missing, reordered, forked, partial, or substituted ancestor/target slots and mismatched block/transaction identity.
- Reject incomplete scheduler drain, duplicate/missing ordinals, missing successful-target trace, failed target, and mismatched bank hash.
- Preserve unrelated failed transactions explicitly without treating them as successful evidence.
- Verify the replay result against authenticated source and producer identities; local adapter assertions alone cannot set historical replay trust.
- Bind final evidence to verifier identity, exact source, exact runtime/build, exact target transaction and independent attestation.

**Prohibited substitutes:** local fixture, caller-controlled adapter booleans, RPC response alone, artifact's self-declared `complete` flag, unverified bank-hash string, or a signature under an unauthenticated producer key.

## C — Cross-gate dependency and promotion rule

No gate may be promoted merely because another gate passes:

- Gate 1 supplies the independently authenticated provider trust root and policy.
- Gate 2 supplies an independently authenticated current-time basis for validity and freshness decisions.
- Gate 3 supplies durable monotonic state that prevents policy/registry rollback.
- Gate 4 supplies independently governed producer and build identity.
- Gate 5 supplies independently sourced, complete historical ledger replay evidence bound to the authenticated producer/runtime.

Each gate needs its own evidence package, verifier-owned configuration, positive vectors, negative vectors, operational failure policy, and independent review. A combined “all green” result is not accepted unless every gate's own evidence is independently validated.

Until then, these fields remain false:
- `providerIdentityAuthenticated`
- `policyAuthenticityVerified`
- `trustedTimeVerified`
- `antiRollbackStateVerified`
- `producerAuthenticityVerified`
- `buildProvenanceVerified`
- `historicalReplayVerified`

Execution remains `not-authorized`.

## D — Exact-head CI baseline and safety

The baseline head `e88dd56d1f3ac8776fad4aaf5ae115b4f91a6f4c` was checked against its own GitHub Actions runs:
- Live Order Reconciliation Tests — success.
- Live Order Policy Tests — success.
- Live Order Execution Simulation Tests — success, including pinned Agave patch application/compilation and read-only unsigned simulation.
- Agave Historical Replay Evidence Tests — success.
- Worker state initialization tests — success.
- Manual funded Devnet lifecycle workflow — workflow success; `require-explicit-confirmation` and `funded-devnet-lifecycle` jobs skipped. No funded lifecycle ran.
- Cloudflare Worker Preview — skipped.

The combined commit status separately reports the external Deno deployment context as failure. Deno is outside this workstream and is not inspected or used as a test result. No deployment is attempted.

This phase is documentation-only. PR #133 remains Open/Draft/unmerged. No merge, Production or Cloudflare Preview deployment, Mainnet trading/signing/submission, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret/state mutation, or live-state migration is performed or authorized. No Deno work is included. Paper Trading and Dashboard remain untouched.

A follow-up implementation is prohibited until the corresponding independent evidence is actually supplied, independently reviewed, and bound to verifier-owned configuration. Green CI alone never promotes a trust flag.
