# Phase 132 — Gate 2 External Time and Anti-Rollback Candidate Assessment

Date: 2026-12-08

Repository: `hesamtanya75-stack/solana-smart-bot`
PR: #133 (keep Open / Draft / Unmerged)
Branch: `security/settlement-proof-ledger-enforcement`
Audited starting head: `8862c51852a0255caf46c8097499e9d31547e6f0`
Prior audit: `docs/phase-131-exact-head-ci-completion-runtime-evidence-audit.md`

## 1. Purpose and decision boundary

This phase performs a bounded public-source assessment of possible independent Gate 2 components. It does not appoint a provider, accept a trust root, provision an account/resource, create credentials, or integrate a service. No external service was contacted.

The two missing capabilities are distinct and must not be conflated:

1. Authenticated current-time evidence from an independently governed time operator.
2. Durable, atomic, monotonic anti-rollback state from an independently administered store operator.

A service being publicly documented or technically capable does not establish that this project has an agreement, authenticated endpoint configuration, approved identity, key bootstrap, operational controls, or accepted evidence.

## 2. Trusted-time candidate: Netnod NTS

### Publicly documented facts

Netnod publicly documents its Network Time Security (NTS) service and lists `nts.netnod.se` plus regional NTS endpoints. Netnod describes the service as available publicly and states that its time service is operated by Netnod, monitored by RISE Research Institutes of Sweden, and financed by the Swedish Post and Telecom Authority (PTS).

Sources:
- Netnod NTS service and endpoint list: https://www.netnod.se/nts/network-time-security
- Netnod time-service governance and monitoring description: https://www.netnod.se/time
- Netnod NTS client setup: https://www.netnod.se/netnod-time/how-to-use-nts
- IETF RFC 8915, Network Time Security: https://www.rfc-editor.org/rfc/rfc8915

RFC 8915 specifies TLS-based NTS Key Establishment and authenticated NTP extension fields. Its stated security properties include authenticated server identity, packet authentication, replay protection, and request-response consistency.

### Candidate disposition

**Netnod is a credible public technical candidate for independent authenticated time transport, not an accepted Gate 2 authority yet.**

Before acceptance, the project must independently establish:
- the legal/operator identity and exact service scope for the selected endpoint;
- the NTS-KE certificate and trust-chain validation policy, hostname binding, and certificate-rotation/revocation handling;
- whether the selected Netnod service and its upstream time sources are operationally independent from the Worker host, RPC providers, CI, and artifact producer;
- the verifier-side NTS client implementation, authenticated sample handling, offset/uncertainty bounds, freshness policy, and multi-source disagreement policy;
- operator/service assurance evidence, monitoring, outage and compromise procedures;
- application-level binding of the accepted time sample to the verifier's request/session and policy decision.

NTS is a transport/time-synchronization protocol. It does not itself supply this project's policy governance, producer authorization, monotonic registry floor, or durable anti-rollback state. A successful NTS exchange alone must not set any repository trust flag.

No NTS endpoint was queried, pinned, configured, or added to source or CI in this phase.

## 3. Anti-rollback candidate: Google Cloud Spanner

### Publicly documented facts

Google Cloud documentation states that Spanner's default serializable read-write transactions atomically read, modify, and write data and provide external consistency. This is a useful primitive for a conditional monotonic high-water-mark update.

Sources:
- Spanner transactions and serializable read-write behavior: https://docs.cloud.google.com/spanner/docs/transactions
- Spanner TrueTime and external consistency: https://docs.cloud.google.com/spanner/docs/true-time-external-consistency
- Spanner isolation levels: https://docs.cloud.google.com/spanner/docs/isolation-levels

### Candidate disposition

**Spanner is a candidate storage primitive only; it is not, by itself, an independent anti-rollback authority.**

A possible future service contract would perform one serializable transaction:
1. Read the record keyed by provider identity, policy ID, environment, and cluster/genesis.
2. Compare the supplied expected version and sequence against the authoritative stored values.
3. Reject duplicate, lower, stale, or mismatched values.
4. Atomically write only a strictly higher policy version, registry version, and sequence, plus a unique operation ID and audit reference.
5. Return a transaction result that the verifier can authenticate and bind to its request.
6. On timeout or ambiguous commit, do not authorize; perform an authoritative reread before any retry or decision.

Before acceptance, the independent store operator must provide:
- separate legal/operator identity, project ownership, administrative separation, workload identity, least-privilege policy, and out-of-band endpoint authentication;
- the exact serializable transaction contract and conformance vectors for concurrent writers, stale reads, duplicate requests, retries, ambiguous commits, outages, and authorization failures;
- backup/restore and disaster-recovery procedures that cannot silently reintroduce an older accepted high-water mark;
- append-only audit and externally retained checkpoints, with independently controlled restore approvals;
- evidence of operational monitoring, incident response, access review, key rotation, and independent assurance.

Spanner's documented transaction guarantees do not alone prove the proposed application's authorization model, administrator separation, backup/restore rollback resistance, or the existence of an independently governed operator. Those require separate evidence and adversarial tests.

No GCP project, database, service account, credential, endpoint, or data was created or changed.

## 4. Required separation and architecture

Netnod and a future Spanner operator must not be treated as the same trust function. The project verifier must own the decision to accept a time sample and advance a monotonic policy/registry high-water mark. The caller must not choose the trusted time, root pin, endpoint, or minimum floor.

The verifier must fail closed when:
- NTS authentication, certificate validation, freshness, or source agreement fails;
- the time service is unavailable or returns an out-of-policy sample;
- the anti-rollback transaction is unavailable, stale, ambiguous, or unauthorized;
- a lower/duplicate sequence or policy/registry version is proposed;
- the store is restored from an older snapshot without an independently verified monotonic checkpoint.

Do not substitute `Date.now()`, Worker time, RPC block time, CI timestamps, artifact timestamps, caller-supplied `nowUnixSeconds`, local counters, KV/DO, or an unauthenticated HTTP time endpoint.

## 5. Gate decision

- Gate 2 trusted time: **BLOCKED** — Netnod is a research candidate only; no project-specific operator acceptance, endpoint bootstrap, or verifier integration exists.
- Gate 3 anti-rollback: **BLOCKED** — Spanner is a storage primitive candidate only; no independent operator contract, deployed service, authenticated workload identity, or restore-resistant monotonic checkpoint exists.
- Gate 1, Gate 4, and Gate 5 remain as previously assessed: **BLOCKED**.
- No authenticity, trusted-time, anti-rollback, producer, or historical-replay flag is promoted.
- Execution remains `not-authorized`.

## 6. ABC result and next action

- **Analyze:** reviewed the repository's prior Gate 2/3 acceptance criteria and public Netnod NTS, RFC 8915, and Spanner transaction documentation.
- **Build:** recorded candidate capabilities and explicit limits in this documentation-only assessment. No runtime integration is justified before independent operator evidence and authorization.
- **Check:** candidate services are not accepted providers; no endpoint, account, secret, key, state, or deployment resource was changed. The Gate 2 and Gate 3 blockers remain explicit.

Next valid step: obtain and independently review a Netnod service/operator evidence package and a separately governed anti-rollback store operator's contract. Only then design isolated verifier adapters and negative/positive conformance tests. Until that evidence exists, preserve fail-closed behavior.

## 7. Explicit non-actions

- Keep PR #133 Open / Draft / Unmerged.
- No Preview or Production deployment.
- No Mainnet activation, signing, or transaction submission.
- No funded Devnet lifecycle.
- No Cloudflare namespace, KV, Durable Object, secret, or live-state changes.
- No Deno inspection or deployment.
- No state/data migration.
- No changes to Paper Trading or Dashboard.
- Do not promote any trust flag or authorize execution.
