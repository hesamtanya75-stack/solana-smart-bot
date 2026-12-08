# Phase 133 — Gate 2/3 acceptance and negative-test contract

Date: 2026-12-08
Repository: `hesamtanya75-stack/solana-smart-bot`
PR: #133 (keep Open / Draft / Unmerged)
Branch: `security/settlement-proof-ledger-enforcement`
Starting exact head: `04f40b3e85a4867c6a509aa2a60c8ec5033fa1c8`
Prior assessment: `docs/phase-132-gate2-time-and-anti-rollback-candidate-assessment.md`

## 1. Purpose and decision boundary

This phase converts the Phase 132 Netnod NTS and Google Cloud Spanner candidate assessment into explicit acceptance and negative-test criteria. It is a documentation-only test contract. It does not claim that either candidate is integrated, independently approved, or operationally trusted.

No external service was contacted. No endpoint was queried, pinned, configured, or added to source/CI. No account, credential, key, database, resource, secret, state, or deployment was created or changed.

The test contract distinguishes:
- protocol/adapter conformance using deterministic offline fixtures and test doubles;
- independent operator evidence and deployment-specific acceptance, which cannot be established by unit tests;
- the final trust decision, which remains owned by the verifier and fail-closed.

## 2. Gate 2 — Netnod NTS trusted-time acceptance

### 2.1 Preconditions before an implementation can be accepted

An implementation may be considered for review only after an independently obtained evidence package establishes:
1. Netnod legal/operator identity, selected endpoint, service scope, governance, and operational contact.
2. NTS-KE certificate chain, hostname binding, trust-anchor bootstrap provenance, certificate rotation/revocation handling, and the verifier's validation policy.
3. Independence analysis covering the application operator, Worker host, RPC providers, CI, artifact producer, and upstream time sources.
4. Verifier-owned endpoint selection; callers cannot supply an endpoint, trust root, time value, or policy override.
5. Defined maximum offset/skew, freshness window, sample lifetime, holdover, availability, source-disagreement, and outage policies.
6. RFC 8915 NTS-KE and NTP authentication, including certificate/hostname validation, authenticated NTP extension fields, and a fresh NTS Unique Identifier checked against the corresponding response. Any application-level audience or request/session binding must be enforced separately by the verifier; do not misrepresent it as an NTS protocol field.
7. Independent operational assurance, monitoring, incident response, compromise handling, and reproducible evidence provenance.

A successful NTS exchange alone does not establish producer authenticity, policy governance, or Gate 3 anti-rollback state.

### 2.2 Positive acceptance tests (offline conformance only)

The following tests must pass with deterministic fixtures before any candidate adapter is eligible for external review:

| ID | Scenario | Required assertion |
|---|---|---|
| T2-A01 | Valid NTS-KE handshake with trusted test CA and correct hostname | Adapter returns a bounded authenticated sample; test fixture does not set production trust flags |
| T2-A02 | Valid authenticated NTP response with the fresh NTS Unique Identifier echoed and authenticated as specified by RFC 8915 | Verifier accepts only the response matching that outstanding NTS exchange; application request/session binding is checked separately |
| T2-A03 | Sample within configured skew and freshness bounds | Policy receives the authenticated time value and provenance metadata |
| T2-A04 | Valid certificate rotation under the documented trust policy | Only the explicitly authorized new chain is accepted |
| T2-A05 | Two independently configured sources agree within policy | Verifier applies the documented quorum/agreement rule |
| T2-A06 | Time source unavailable while no valid holdover exists | Verification fails closed; no caller/local clock fallback |

These are adapter-conformance tests, not evidence that Netnod has been contracted, independently approved, or contacted.

### 2.3 Mandatory negative tests

| ID | Adversarial condition | Required assertion |
|---|---|---|
| T2-N01 | Untrusted, expired, revoked, or malformed certificate | Reject; no trust flag promotion |
| T2-N02 | Certificate hostname mismatch or invalid chain | Reject before accepting any time sample |
| T2-N03 | Invalid NTS-KE negotiation or unauthenticated response | Reject |
| T2-N04 | Missing, wrong, reused, or replayed NTS Unique Identifier / authenticator | Reject; response cannot be rebound to another outstanding NTS exchange |
| T2-N05 | Wrong audience, request ID, or session binding | Reject |
| T2-N06 | Stale sample or expired response lifetime | Reject |
| T2-N07 | Future-dated sample or offset beyond maximum skew | Reject |
| T2-N08 | Conflicting independent sources beyond disagreement threshold | Reject or remain blocked under the documented policy |
| T2-N09 | Source outage, timeout, malformed packet, or truncated response | Fail closed; no Worker clock, `Date.now()`, RPC block time, CI timestamp, or caller-time fallback |
| T2-N10 | Holdover expired or uncertainty exceeds configured bound | Reject |
| T2-N11 | Certificate rotation to an unapproved key or rollback to a revoked key | Reject |
| T2-N12 | Caller attempts to choose endpoint, trust root, nonce, minimum freshness, or accepted time | Reject unsupported caller-controlled trust inputs |

### 2.4 Gate 2 acceptance decision

Gate 2 can only be reconsidered after:
- all offline positive and negative tests pass;
- independent operator and trust-bootstrap evidence is reviewed out of band;
- the deployed verifier's endpoint, certificate policy, source independence, and operational controls are independently attested;
- a separate reviewer confirms the verifier owns the time decision and all failure paths remain fail-closed.

Until then:
- `trustedTimeVerified: false`
- Gate 2: **BLOCKED**
- `execution: "not-authorized"`

## 3. Gate 3 — Spanner candidate anti-rollback acceptance

### 3.1 Preconditions

Spanner's serializable transaction capability is only a candidate primitive. Before Gate 3 can be considered, independent evidence must establish:
1. Separate legal/operator identity, administrative ownership, and operational separation.
2. Authenticated workload identity, out-of-band endpoint authentication, least-privilege authorization, and key lifecycle.
3. An exact serializable transaction contract for the monotonic tuple scoped by provider, policy, registry, environment, and cluster/genesis.
4. Idempotency and unique operation IDs; explicit conflict, retry, and ambiguous-commit semantics.
5. Backup/restore and disaster-recovery controls that prevent silent rollback of the accepted high-water mark.
6. Append-only audit, independently retained checkpoints, and independently controlled restore approvals.
7. Independent assurance, monitoring, incident response, access review, and recovery evidence.

No Cloudflare KV, Durable Object, local counter, in-memory state, cache, CI variable, or caller-selected floor may substitute for this authority.

### 3.2 Positive acceptance tests (offline contract tests)

| ID | Scenario | Required assertion |
|---|---|---|
| T3-A01 | First authorized monotonic tuple | One atomic record is committed with the expected scope and operation ID |
| T3-A02 | Strictly higher policy, registry, and sequence tuple | All required monotonic fields advance atomically |
| T3-A03 | Two concurrent writers with the same expected version | At most one commits; the loser receives a conflict and rereads authoritative state |
| T3-A04 | Duplicate idempotency key and identical request | No duplicate advancement; stable original operation result |
| T3-A05 | Timeout after a potentially committed transaction | No authorization on ambiguity; authoritative reread resolves state before retry |
| T3-A06 | Restart after successful transaction | Durable authoritative high-water mark is unchanged |

### 3.3 Mandatory negative tests

| ID | Adversarial condition | Required assertion |
|---|---|---|
| T3-N01 | Lower policy version, registry floor, or sequence | Reject without changing stored state |
| T3-N02 | Duplicate or conflicting operation ID with different payload | Reject; no second mutation |
| T3-N03 | Stale expected version / stale read | Reject with conflict; caller cannot overwrite newer state |
| T3-N04 | Concurrent updates racing on the same version | Exactly one conditional advancement succeeds |
| T3-N05 | Unauthorized workload identity or wrong scope | Reject before mutation |
| T3-N06 | Provider, environment, or cluster/genesis substitution | Reject; records remain scope-bound |
| T3-N07 | Store outage, timeout, or unavailable quorum | Fail closed; do not authorize from cache or local state |
| T3-N08 | Ambiguous commit result | Remain unauthorized until authoritative reread establishes outcome |
| T3-N09 | Corrupt record or inconsistent monotonic tuple | Reject and preserve evidence for investigation |
| T3-N10 | Restore from older backup or stale replica | Detect rollback against independently retained checkpoint; do not accept restored lower floor |
| T3-N11 | Retry after uncertain commit | Idempotent recovery; no double advancement |
| T3-N12 | Attempt to disable audit, alter checkpoint, or self-approve restore | Reject under independently governed authorization controls |

### 3.4 Gate 3 acceptance decision

Gate 3 can only be reconsidered after:
- offline transaction contract and adversarial tests pass;
- independent operator, identity, and administrative-separation evidence is reviewed;
- backup/restore and disaster-recovery rollback resistance is demonstrated;
- an external reviewer verifies authoritative reread and fail-closed behavior for ambiguous outcomes.

Until then:
- `antiRollbackStateVerified: false`
- Gate 3: **BLOCKED**
- `execution: "not-authorized"`

## 4. Cross-gate and integration invariants

1. Gate 2 and Gate 3 are separate authorities and must not be conflated.
2. A successful unit test, CI run, documentation entry, provider brochure, or public endpoint listing cannot promote a trust flag.
3. No test fixture, mock, local clock, CI timestamp, Worker clock, RPC block time, or caller-supplied timestamp may be represented as live independent trust.
4. The verifier owns endpoint selection, trust-root selection, freshness/skew policy, monotonic floor, and authorization decision.
5. Any authentication, freshness, disagreement, rollback, outage, corruption, timeout, or ambiguous-commit failure leaves execution unauthorized.
6. No trust flag is changed to true until independent evidence and deployment-specific acceptance have been reviewed and approved through the project's governance process.

## 5. ABC result and next action

- **Analyze:** confirmed Phase 132's candidate-only disposition and the existing caller-supplied time boundary in `solana-independent-trust-provider-contract.js`.
- **Build:** defined deterministic offline acceptance and negative-test contracts for NTS trusted time and serializable anti-rollback storage. This is documentation-only; no ungrounded provider adapter was added.
- **Check:** Gate 2 and Gate 3 remain **BLOCKED**; all trust flags remain false; execution remains `not-authorized`.

Next valid step: obtain the independent Netnod operator/trust-bootstrap evidence package and the separately governed anti-rollback operator contract. After review, implement isolated adapters and execute these test vectors without connecting to production resources.

## 6. Explicit safety constraints

- Keep PR #133 Open / Draft / Unmerged.
- No Preview or Production deployment.
- No Mainnet trading, signing, or transaction submission.
- No funded Devnet lifecycle.
- No Cloudflare namespace, KV, Durable Object, secret, or live-state changes.
- No Deno inspection or deployment.
- No state/data migration.
- No trust-flag promotion.
- Preserve execution as `not-authorized`.
- Verify every CI result against the exact commit SHA it validates.
- Do not change Paper Trading or Dashboard.
