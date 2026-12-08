# Phase 144 — Hybrid Independent Monotonic Anchor Provider Architecture (Design Only)

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133
- Branch: `security/settlement-proof-ledger-enforcement`
- Status: **DESIGN PROPOSAL ONLY — NO PROVIDER SELECTED OR QUALIFIED**
- Relationship: builds on Phases 135, 141, 142, and 143; does not supersede their evidence requirements.
- Gate 2: **BLOCKED**. Gate 3: **BLOCKED**. Execution: `not-authorized`.

## 1. Purpose and non-goals

Define a vendor-neutral architecture for a future independent monotonic-anchor service using three logically separate roles:

1. A transactional monotonic authority (a serializable compare-and-commit store; Spanner is only an example candidate).
2. An append-only transparency witness (Rekor is only an example candidate).
3. An independently operated checkpoint monitor/witness that verifies log consistency and retains checkpoint evidence outside the bot's administrative and recovery domain.

This document is a design, not evidence that any service has been provisioned, configured, independently operated, or accepted. No vendor is selected. No adapter, endpoint, credential, project, database, log entry, checkpoint, secret, cloud resource, or test result is created by this phase.

Non-goals: deployment, live-state migration, trading, signing, submission, funded Devnet, Cloudflare/Durable Object/KV changes, Deno inspection, Paper Trading, or Dashboard work.

## 2. Trust boundaries

The intended trust domains are:

- **Bot domain:** Solana Smart Bot, its Worker/runtime, ledger, deployment identity, and application operators.
- **Monotonic authority domain:** separately administered transactional store and its recovery controls.
- **Transparency domain:** append-only log service and its operators.
- **Witness domain:** independent monitor/checkpoint custodian, with separate administration, identity, and recovery.

The bot must not be able to administer the authority, lower its high-water mark, rewrite witness history, replace the witness trust root, or unilaterally approve restore/bootstrap. Merely using separate products or accounts is insufficient; administrative and recovery separation must be evidenced.

## 3. Logical architecture

```text
Solana Smart Bot / Ledger
        |
        | authenticated, narrowly scoped request
        v
Independent Anchor Provider API
        |
        +--> Monotonic Authority
        |      atomic CAS + durable operation record
        |
        +--> Transparency Log
        |      append signed event / inclusion proof
        |
        +--> Independent Witness
               verify signed checkpoint + consistency
               retain checkpoint outside bot recovery domain
```

The three downstream roles are not interchangeable:

- The authority decides whether a scoped sequence advance is valid.
- The transparency log makes accepted event commitments auditable and tamper-evident.
- The independent witness checks log growth/consistency and preserves an independently controlled checkpoint.

A log inclusion proof alone does not prove that the authority enforced monotonic state. A database transaction alone does not prove independent checkpoint custody. A monitor alone does not make an untrusted authority trustworthy.

## 4. Scope key and record model

Every authority operation is scoped by the immutable tuple:

`(provider_id, policy_id, environment, cluster_genesis_hash)`

The authority record should include, at minimum:

- scope tuple and schema version;
- current monotonic sequence / revision;
- prior record digest and new record digest;
- unique operation ID and canonical request digest;
- policy and verifier versions;
- event type and bounded audit metadata;
- transparency-log entry reference and checkpoint reference once available;
- authority commit receipt and witness verification status.

The scope tuple must be canonicalized and validated. A request for one environment or cluster must never read or advance another scope. Sequence values must be integers with explicit bounds; wraparound, reset, and implicit bootstrap are forbidden.

## 5. Proposed advance protocol

This protocol is conceptual and must be validated against the selected real services before implementation.

1. **Authenticate:** verify a verifier-owned workload identity. Reject bot-supplied identity claims and unknown scopes.
2. **Read current state:** obtain a strongly consistent authority revision and high-water mark.
3. **Validate:** require the caller's expected revision, next sequence, operation ID, and request digest to match policy.
4. **Atomic compare-and-commit:** in one serializable authority transaction, conditionally advance the high-water mark and persist an idempotent operation/event record. A stale revision, duplicate ID with a different digest, or non-monotonic sequence is rejected.
5. **Publish commitment:** append the committed event digest and scope/revision metadata to the transparency log. Do not publish secrets or sensitive transaction payloads.
6. **Verify witness:** independently verify the log inclusion proof, signed checkpoint, and consistency from a previously retained checkpoint. Store the verified checkpoint in the witness domain.
7. **Acknowledge:** return an acceptance receipt only when the authority commit and required witness evidence are both verifiable. Otherwise return a bounded pending/denied result; the caller must not interpret timeout or ambiguity as acceptance.
8. **Reconcile:** retries use the same operation ID and request digest. Resolve ambiguous outcomes by reading the durable authority operation record and checking the exact log/witness references; never blindly increment again.

### Crash and ambiguity rules

- Crash before authority commit: no advance is accepted; retry may attempt the same operation.
- Authority commit succeeds but response is lost: query by operation ID and digest; return the original result only after verifying its witness state.
- Authority commit succeeds but log publication is pending: mark pending; do not issue an acceptance receipt.
- Log append succeeds but client response is lost: find the exact entry by stable operation commitment; do not append a semantically different duplicate.
- Witness unavailable, inconsistent, stale, or unable to prove continuity: fail closed. No trust promotion or execution authorization.
- Conflicting operation ID/digest, sequence rollback, scope mismatch, or unverifiable checkpoint: reject and preserve bounded audit evidence.

The exact ordering, recovery semantics, and availability policy must be proven for the selected implementations. The design must not assume a distributed atomic transaction across the authority, log, and witness.

## 6. Minimal API contract (illustrative, not an implemented endpoint)

### Advance request

- authenticated workload identity supplied by transport, not request JSON;
- immutable scope tuple;
- expected authority revision;
- proposed next sequence;
- operation ID;
- canonical request digest;
- bounded event type and policy version.

### Advance response

- explicit outcome: `accepted`, `pending`, or `rejected`;
- authority revision and committed sequence, if committed;
- operation ID and request digest;
- authority receipt reference;
- transparency entry reference and inclusion proof reference, if available;
- signed checkpoint and witness verification reference, if available;
- bounded machine-readable reason on non-acceptance.

No response field may be treated as trusted solely because the bot supplied it. Receipts and proofs must be independently verified against pinned, separately bootstrapped trust roots.

## 7. Required independent controls

Before a candidate can pass intake, evidence must prove:

- separate accountable operators and administrative principals for bot, authority, log, and witness;
- verifier-owned identity issuance, rotation, revocation, and endpoint authentication;
- least-privilege scope binding and prohibition on lowering/resetting the high-water mark;
- documented serializable/linearizable CAS, durability, read consistency, and ambiguous-commit semantics;
- independent backup, restore, failover, checkpoint custody, and recovery approval;
- witness monitoring from a previously retained checkpoint, not merely trusting the latest checkpoint returned by the log;
- key rotation, trust-root bootstrap, incident response, and audit retention;
- actual-store adversarial test evidence and independent review as required by Phase 143.

If any mandatory control is absent, the candidate remains rejected/not eligible. A vendor's general product documentation is not proof of this project's deployment configuration or operational separation.

## 8. Acceptance test plan (future isolated environment only)

The future actual-service test suite must cover at least:

1. concurrent CAS attempts against one expected revision: exactly one valid advance;
2. duplicate operation ID with same digest: idempotent result;
3. duplicate operation ID with different digest: rejection;
4. lower, repeated, skipped, overflowing, and reset sequence attempts;
5. timeout after authority commit and response-loss recovery;
6. authority failover and stale-read attempts;
7. log append timeout, duplicate append, inclusion proof mismatch;
8. checkpoint signature failure and consistency-proof failure;
9. witness restart from a previously retained checkpoint;
10. older valid ledger snapshot restored while independent high-water/checkpoint remains newer;
11. authority, log, or witness outage and access denial;
12. bootstrap, restore, key rotation, and recovery requiring separate approval.

Tests must run against the actual selected services and exact intended configuration in a separately approved isolated environment. Mocks, local databases, Miniflare, and vendor documentation are useful for development but do not satisfy actual-store evidence.

## 9. Candidate technology posture

| Role | Candidate example | What it may provide | What remains unproven |
|---|---|---|---|
| Transactional authority | Google Cloud Spanner | Transactional consistency primitives | Independent operator, project configuration, verifier identity, scoped CAS implementation, recovery separation, actual-store adversarial results |
| Transparency log | Sigstore Rekor | Append-only transparency log and inclusion proofs | Project-specific log policy, event completeness, pinned trust, witness coverage, operational independence |
| Independent witness | Separately operated monitor/checkpoint custodian | Checkpoint continuity verification and separate custody | Named operator, prior-checkpoint bootstrap, retention, access controls, recovery and review evidence |

These are examples for evaluation only. None is selected, provisioned, approved, or sufficient alone. S3 Object Lock may be evaluated for retention/custody but is not a substitute for the transactional monotonic authority or a consistency witness.

## 10. Decision and next gate

**Decision: architecture defined; provider selection and implementation remain blocked.**

The next valid step is to obtain a complete, independently attributable evidence packet for one candidate in each role and assess whether the roles can be operated across genuinely separate trust and recovery domains. Only after Phase 143 intake and independent review may a separately scoped adapter design be considered.

This design does not pass Gate 2 or Gate 3 and does not authorize implementation, deployment, migration, signing, submission, or trading.

## 11. Safety constraints

- PR #133 remains Open / Draft / Unmerged.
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

## 12. Validation boundary

This document is design-only. Any code or service implementation requires a separate review, approved isolated test environment, and exact-head CI. CI from earlier commits is not transferable. Cloudflare Preview and funded Devnet lifecycle must remain skipped.
