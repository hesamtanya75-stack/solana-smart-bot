# Phase 143 — Independent Anchor Provider Evidence Intake

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133
- Branch: `security/settlement-proof-ledger-enforcement`
- Starting head: `0c2f13815360839b3e4a0fbe44ef813ec75fb3de`
- Scope: repository evidence intake and provider-selection gate; no provider provisioning, credentials, network endpoint, or persistence resource is accessed or created.
- Disposition: **NO QUALIFIED PROVIDER EVIDENCE RECEIVED / NO PROVIDER SELECTED**.
- Gate 2: **BLOCKED**. Gate 3: **BLOCKED**. Execution: `not-authorized`.

## 1. Purpose

Phase 142 found no compatible independent monotonic anchor evidenced in the repository. Phase 143 defines the evidence packet required to evaluate a candidate without confusing product capability, vendor documentation, or a design proposal with proof that this project has an independently operated rollback-resistant authority.

This phase does not select a vendor. It does not treat the prior mention of Google Cloud Spanner in Phase 135 as provider approval or evidence of an existing project, operator, workload identity, endpoint, independent checkpoint, or configured store.

## 2. Intake result

The repository evidence reviewed for this phase includes:
- Phase 135 vendor-neutral monotonic-store transaction contract;
- Phase 141 independent monotonic-store acceptance contract;
- Phase 142 compatible-store and independent-anchor audit;
- the current Live Order ledger and Durable Object source inventory;
- repository code-search results for Spanner and anti-rollback implementation identifiers.

No candidate evidence packet was found that identifies and independently verifies all of:
- the named provider and accountable service operator;
- administrative separation from the trading application and its deployment operator;
- a verifier-owned workload identity and authenticated endpoint;
- an independently controlled high-water mark / checkpoint;
- actual transaction consistency and durability guarantees for the proposed deployment;
- restore, failover, stale-replica, disaster-recovery and rollback-resistance procedures;
- an authorized isolated environment and evidence from tests against the actual candidate service;
- independent assurance review and operational recovery ownership.

**Intake outcome:** no candidate can be advanced to implementation or gate acceptance on the current repository evidence. This is an evidence gap, not a claim that no suitable provider exists.

## 3. Required candidate evidence packet

A candidate submission must be complete, versioned, attributable, and independently reviewable. It must include:

### A. Provider and operator identity
- Legal/provider service name, product, region, service tier, and service version where applicable.
- Named accountable operator and service owner.
- Evidence that administration and recovery controls are separate from the bot's runtime/deployment identity.
- Administrative access model, access-review process, audit-log custody, and incident escalation.

### B. Verifier identity and endpoint trust
- Verifier-owned workload identity, issuance and rotation model.
- Endpoint authentication and out-of-band trust bootstrap.
- Least-privilege policy scoped to the complete immutable provider/policy/environment/cluster-genesis key.
- Evidence that the trading application cannot lower, reset, bootstrap, or rewrite the verifier's accepted floor.

### C. Transaction and consistency semantics
- Provider documentation for transaction isolation, serializability/linearizability claims, compare-and-set semantics, read consistency, and durability acknowledgement.
- Exact handling of concurrent writers, duplicate operation IDs, request-digest mismatch, retries, timeouts, and ambiguous commit outcomes.
- Atomic coupling of high-water-mark advancement and its audit/checkpoint references.
- Evidence that successful acknowledgements cannot be lost by the documented durability/failover model.

### D. Independent rollback domain and recovery
- Architecture proving the anchor is not restored from the same backup or administrative rollback domain as the ledger.
- Independent checkpoint custody and authorization for restore/recovery.
- Backup retention, failover, stale replica, corruption, regional outage, disaster recovery, and tombstone/high-water retention procedures.
- Demonstration that a restored older but valid ledger snapshot is rejected against the independently retained floor.
- Fail-closed behavior when the anchor is unavailable or its state cannot be established.

### E. Actual-store adversarial evidence
The candidate must be tested in an isolated, separately approved environment against the actual service and intended configuration. Evidence must identify the exact service version, configuration fingerprint, test harness commit, test time, and result artifacts.

Required scenarios:
1. Two concurrent writers using the same expected revision.
2. Duplicate operation ID with identical and then altered request digest.
3. Timeout after commit with an unknown client outcome.
4. Process restart and service failover at each commit boundary.
5. Stale read / stale replica and concurrent read-after-write.
6. Restore of an older valid ledger snapshot while the anchor remains newer.
7. Anchor loss, corruption, access denial, and endpoint unavailability.
8. Tombstone retention and attempted reuse of order/signature identity.
9. Partial failure around coupled order state and global signature-claim updates.
10. Independent checkpoint restore and operator approval workflow.

A mock, local database, Miniflare-only test, vendor marketing claim, or unit-test fake is not actual-store evidence.

### F. Independent review
- Reviewer identity, competence/scope, independence from implementation and provider operation.
- Evidence manifest with hashes and immutable references.
- Findings, exceptions, remediation, and explicit acceptance/rejection.
- Separate operational owner for incident response and recovery.

## 4. Candidate scoring and stop conditions

A candidate is **REJECTED / NOT ELIGIBLE** if any mandatory category above is absent, unverified, internally controlled by the trading application, or contradicted by the actual-store tests.

A candidate is **PENDING REVIEW** only when the complete evidence packet is supplied; this label does not authorize implementation or gate passage.

A candidate may be considered **ELIGIBLE FOR AN ISOLATED ADAPTER DESIGN** only after independent review confirms the mandatory identity, transaction, rollback-domain, recovery, and actual-store test evidence. Even then, implementation requires a separate code review and exact-head CI. Eligibility does not authorize deployment, live-state migration, signing, submission, or trading.

No numeric score can compensate for a failed mandatory security property.

## 5. Intake decision

| Evidence category | Current repository packet |
|---|---|
| Named accountable independent provider/operator | Not supplied |
| Administrative separation | Not evidenced |
| Verifier workload identity / endpoint trust | Not supplied |
| Actual transaction semantics for selected deployment | Not evidenced |
| Independent checkpoint custody | Not supplied |
| Backup/restore rollback resistance | Not evidenced |
| Actual-store adversarial test results | Not supplied |
| Independent assurance review | Not supplied |

**Decision: NO PROVIDER SELECTED. Implementation remains blocked.**

The next valid input is an independently attributable candidate evidence packet. Do not fabricate a provider, endpoint, project, region, identity, secret, service account, checkpoint, or test result to fill this gap.

## 6. Safety constraints

- PR #133 must remain Open / Draft / Unmerged.
- No Preview or Production deployment.
- No Mainnet trading, signing, or transaction submission.
- No funded Devnet lifecycle.
- No Cloudflare namespace, KV, Durable Object, secret, or live-state changes.
- No Deno inspection or deployment.
- No state/data migration.
- No Paper Trading or Dashboard changes.
- No trust-flag promotion.
- Gate 2 and Gate 3 remain **BLOCKED**.
- Execution remains `not-authorized`.

## 7. Exact-head validation

This document is an evidence-intake record only. After commit, count only GitHub Actions workflow runs whose checked-out head SHA exactly equals the new commit SHA. Earlier-head CI is not transferable. Cloudflare Preview and funded Devnet lifecycle must remain skipped; do not manually dispatch or enable them.
