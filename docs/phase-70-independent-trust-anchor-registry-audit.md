# Phase 70 — independent trust-anchor and producer-registry audit

Status: **Audit complete; implementation gate remains blocked. No independent trust anchor, governed root, trusted clock, rollback-resistant registry state, authenticated producer identity, or signed build provenance is provisioned or claimed.**

- PR: #133 (Open/Draft)
- Branch: `security/settlement-proof-ledger-enforcement`
- Audited source head: `bf4ee1297f70484ae28fac11638b4150b634379f`
- Scope: Phase 63, 66, 67, and 69 trust-root / producer-registry / reproducible-build boundaries; `solana-agave-trust-registry.js`, `solana-agave-artifact-attestation.js`, and their regression tests.

## A — Audit findings

### 1. Existing registry verifier: useful integrity checks, not a trust anchor

The Phase 66 verifier performs bounded canonical-manifest validation, SHA-256 digest checking, Ed25519 root-signature verification, monotonic-version comparison, validity-window checks, revocation checks, and producer role/cluster/schema/Agave-commit/binary-digest binding. It rejects malformed, duplicate, accessor-backed, and hostile Proxy inputs.

The security boundary is explicit in code: `rootPublicKey`, `expected.minimumRegistryVersion`, and `expected.nowUnixSeconds` are caller-supplied. The verifier can establish that a signature matches the supplied root key and that the supplied manifest satisfies the supplied policy inputs. It cannot establish that the root was independently approved, that the version floor is durable, or that the supplied time is trusted.

The success status is correctly limited to `registry-signature-valid-policy-match-untrusted`; `producerAuthenticityVerified` and `historicalReplayVerified` remain false and `execution` remains `not-authorized`.

### 2. Caller-selected root is an intentional negative trust boundary

The registry regression suite includes a test where an attacker-generated root key signs a self-consistent manifest. Verification of that supplied signature succeeds, but the result remains explicitly untrusted and non-authorizing. This is expected behavior, not a reason to embed a replacement key in repository source or CI configuration.

### 3. Rollback resistance and trusted time are not implemented

The current verifier compares a registry version against a caller-provided minimum and checks time against a caller-provided Unix timestamp. There is no independent provider, durable monotonic floor, atomic floor advancement, authenticated trusted-time source, replay-resistant policy response, or independent revocation service in this implementation.

A stale cache, reset application configuration, caller-controlled clock, or caller-selected floor cannot be promoted into trusted policy. Provider outage or inability to read/advance the rollback floor must fail closed.

### 4. Producer and builder provenance remain unauthenticated

The artifact-attestation composition binds the canonical replay-artifact digest to a registry version/digest and producer key ID, then verifies the producer signature. This proves only the cryptographic relationships under caller-supplied trust inputs.

The reproducible-build validator is structural: it compares two declared builder records and their output digests against the artifact binary digest. Builder IDs and workflow revisions are not authenticated by independently governed identities or signed provenance. Matching digest fields therefore do not establish independent builds or trusted producer identity.

### 5. No governance evidence is present

The reviewed implementation and design records do not establish:
- independently administered, non-exportable root-key custody;
- two-person/quorum approval for root creation, registry authorization, rotation, recovery, and revocation;
- an append-only approval/audit record retained outside this repository and deployment account;
- rollback-resistant registry state and authenticated trusted time;
- authenticated provider identity, transport, policy snapshots, or revocation propagation;
- independently authenticated builders and signed SLSA/in-toto-style build provenance.

No claim is made that these controls exist outside the repository; they require separately supplied, independently reviewable evidence before activation.

## B — Regression coverage reviewed

Existing tests cover manifest tampering, caller-selected root behavior, registry rollback against the supplied floor, expiry, revocation, wrong role/cluster/schema/build binding, unknown/duplicate key IDs, malformed/private-key entries, oversized signatures, malformed expected bindings, accessor-backed values, and hostile Proxy inputs.

Artifact-attestation tests additionally cover artifact mutation, transaction mismatch, registry-version substitution, caller-selected root behavior, rebuild digest mismatch, artifact-binary binding, and hostile top-level inputs.

These tests support the fail-closed integrity boundary. They do **not** test or prove a live independent provider, durable anti-rollback storage, trusted time, quorum governance, authenticated builder identity, or signed build provenance because those systems are not implemented.

## C — Required next implementation boundary

Proceed only as separately reviewable, non-production components:

1. Define a provider interface that returns one authenticated immutable policy snapshot. The provider identity and transport must be independently established; the artifact submitter and verifier caller must not choose the root, clock, environment, approval state, or version floor.
2. Define an external durable monotonic registry floor with atomic advancement, replay protection, revocation handling, and fail-closed outage behavior. Do not use Worker KV, Durable Objects, repository constants, request fields, or CI variables as an asserted independent root or rollback authority.
3. Specify governance evidence for root custody, quorum approvals, rotation, recovery, revocation, and externally retained audit records before any root is provisioned.
4. Separately authenticate producer and builder identities; require signed provenance from independently provisioned builders before making a reproducibility or producer-authenticity claim.
5. Add provider-contract tests for unauthenticated/substituted provider, stale/replayed policy snapshot, clock substitution, policy and registry rollback, unavailable floor, revocation, wrong purpose/environment/cluster, quorum failure, builder substitution, unsigned provenance, and digest mismatch.
6. Preserve independent result dimensions. No successful sub-check may set producer authenticity, historical replay completeness, privilege/CPI verification, settlement confirmation, or execution authorization by implication.

## D — Disposition and safety

- Audit outcome: **Trust Anchor / Registry implementation is not ready for trust activation.**
- No trust root, producer key, provider credential, secret, or rollback state was created.
- No Cloudflare namespace/KV/Durable Object/secret/live-state changes were made.
- No funded Devnet, signing, transaction submission, Mainnet activation, deployment, or migration was performed.
- PR #133 must remain Open/Draft/unmerged.
- Execution remains `not-authorized`; all authenticity and historical-provenance claims remain false until independently evidenced and separately reviewed.

## E — Exact-head CI context at audit time

On source head `bf4ee1297f70484ae28fac11638b4150b634379f`, GitHub Actions reported success for:
- Agave Historical Replay Evidence Tests;
- Live Order Execution Simulation Tests;
- Live Order Reconciliation Tests;
- Live Order Policy Tests;
- Worker state initialization tests;
- Manual funded Devnet lifecycle workflow (workflow completed; funded lifecycle and explicit-confirmation jobs were skipped, so no funded Devnet lifecycle ran).

Cloudflare Worker Preview was skipped. The combined commit status separately reports the external Deno Deploy context as failure; it is not counted as a GitHub Actions test result and no deployment was attempted.

This CI context validates only the named workflows on the source head. It does not establish trust-anchor governance, external provenance, or production readiness.
