# Phase 123 — Gate 2 Independent Trust and Evidence Acceptance Contract

Date: 2026-12-08

## Scope

This document defines the evidence required before Gate 2 may accept a Jupiter route simulation as semantically complete and eligible for downstream consideration. It records acceptance criteria only. It does not supply a provider, key, endpoint, registry, artifact, or trust anchor, and it does not authorize signing, submission, or execution.

Current branch: `security/settlement-proof-ledger-enforcement`  
Pull request: #133  
Audited head before this document: `2217876d99186871c1096449ca87470f2abfdc92`

## Current disposition

Gate 2 remains **BLOCKED**.

The Phase 121–122 audits found that:
- The default SDK Inspector does not establish complete semantic verification for the Jupiter route path.
- Positive simulator tests using an injected callback that returns a hand-authored `semanticVerification: "complete"` are test fixtures, not evidence of a trusted end-to-end production inspection path.
- Runtime CPI observations are explicitly classified as untrusted producer observations; route CPI, provider completeness, signer privileges, writable privileges, and producer authenticity are not verified.
- Replay and artifact signatures can validate relative to caller-supplied trust inputs, but the current result remains explicitly untrusted and does not establish producer authenticity or historical replay verification.

No acceptance status may be inferred from successful compilation or CI alone.

## Required trust and evidence contract

### 1. Independent trust-root establishment
- The trust root must be provisioned and authenticated independently of the artifact, replay payload, registry document, and caller-controlled request fields.
- A caller-supplied public key must not become trusted merely because a signature verifies against it.
- Trust-root rotation, revocation, and recovery must be explicit, auditable, and fail closed.
- Missing, malformed, expired, revoked, or ambiguous trust configuration must reject the evidence.

### 2. Registry freshness and policy binding
- The producer registry must be authenticated under the independently established trust root.
- Registry version/epoch anti-rollback policy and validity time must come from trusted policy, not caller-selected minimums or caller-controlled clocks.
- The registry entry must bind the exact producer identity, artifact schema, cluster/genesis identity, Agave/runtime revision, and binary/build digest required by policy.
- Unknown, stale, revoked, or policy-mismatched producers must remain untrusted.

### 3. Producer and artifact provenance
- The evidence artifact must be bound cryptographically to the exact producer, build identity, runtime version, cluster, transaction, and replay inputs it claims to describe.
- Producer signature validity is necessary but not sufficient: the signer identity must resolve through the authenticated registry and satisfy policy.
- Reproducible-build or equivalent provenance evidence must be independently verifiable where required by policy.
- A valid signature from an untrusted or unregistered key must never promote evidence to trusted.

### 4. Runtime trace integrity and CPI semantics
- Runtime trace provenance must be authenticated and bound to the exact transaction and replay context.
- The trace must establish the expected outer Jupiter instruction and the exact ordered route CPI frames, including program IDs and account mappings.
- AMM/program account identities must be resolved against authenticated transaction/runtime evidence, not inferred from opaque route labels or caller-supplied candidates.
- Signer and writable privilege transitions must be verified from authoritative runtime metadata for each relevant CPI frame.
- Missing frames, ambiguous mappings, truncated traces, unexpected invocations, or incomplete privilege data must fail closed.

### 5. Route and provider completeness
- Every route hop must map unambiguously to the actual invoked program and required account set.
- The evidence must demonstrate that all relevant CPI frames and route hops are present; a partial trace cannot be treated as complete.
- Provider completeness and authenticity must be established by an explicit trusted contract. A provider name, callback, or injected inspector is not proof of provider authenticity.
- Synthetic fixtures may test rejection and acceptance logic, but must remain clearly distinguished from real trusted-provider evidence.

### 6. Finalized balance-delta evidence
- Any settlement proof must be tied to the exact transaction signature, cluster/genesis, finalized slot, and relevant token accounts.
- Input debit and output credit must be derived from authoritative finalized account/balance evidence with owner, mint, and token-account identity validated.
- The proof must reject missing, stale, mismatched, duplicated, ambiguous, or non-finalized observations.
- Simulation evidence must not be substituted for finalized settlement evidence.

## Gate 2 acceptance criteria

Gate 2 may be reconsidered only when all of the following are demonstrated by independently verifiable evidence:

1. An independently authenticated trust root and trusted freshness/anti-rollback policy are available.
2. The producer registry and producer identity validate against that trust root and policy.
3. Artifact provenance binds the exact producer/build/runtime/cluster/transaction inputs.
4. Runtime trace integrity is authenticated and bound to the exact transaction.
5. Jupiter route hops, AMM CPI frames, program/account mappings, and signer/writable privilege transitions are completely verified.
6. Provider completeness and authenticity are proven rather than asserted by a caller-provided callback.
7. Relevant finalized token-account evidence is independently validated for exact input debit and output credit.
8. Negative tests demonstrate fail-closed behavior for every missing, stale, forged, mismatched, partial, revoked, or ambiguous evidence class.
9. Positive tests exercise the real trusted inspection path; injected synthetic callbacks remain test-only and cannot satisfy production acceptance.
10. The exact candidate commit passes its required CI, and the evidence reviewed is tied to that exact commit and transaction context.

Until every applicable criterion is satisfied, `semanticVerification: "complete"` must not be emitted by the production path, and execution must remain `not-authorized`.

## Explicit non-actions

This phase does not:
- Change runtime code or trust flags.
- Add or invent a provider, endpoint, public key, registry, artifact, or producer identity.
- Relax the simulator's `semanticVerification === "complete"` requirement.
- Enable signing, transaction submission, Mainnet, or funded Devnet execution.
- Run Preview or Production deployment.
- Modify Cloudflare resources, secrets, namespaces, KV, Durable Objects, or live state.
- Migrate state or data.

## Conclusion

The next valid progress is evidence acquisition and independent trust establishment through an approved, verifiable source, followed by implementation and tests against that real contract. A documentation-only phase cannot close Gate 2. Current disposition remains **BLOCKED / not-authorized**.
