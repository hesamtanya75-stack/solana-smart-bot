# Phase 100 — Agave producer-authenticity source audit

Status: **source audit complete; producer authenticity remains unverified.** Audited PR #133 head: `e265c78f77e50838883b1d3f423225031b5ed8ba`. This phase records the code-level trust boundary and does not provision or select any production key, builder identity, endpoint, or external trust provider.

## A — Analyze: exact source findings

Reviewed:

- `solana-agave-trust-registry.js`
- `solana-agave-artifact-attestation.js`
- `solana-agave-replay-attestation.js`
- `solana-agave-historical-replay-evidence.js`
- `solana-agave-reproducible-build-evidence.js`
- `tests/solana-agave-trust-registry.test.mjs`
- `tests/solana-agave-artifact-attestation.test.mjs`
- `tests/solana-agave-replay-attestation.test.mjs`
- `tests/solana-agave-reproducible-build-evidence.test.mjs`
- `docs/phase-63-producer-authenticity-trust-root-audit.md`
- `docs/phase-66-root-signed-producer-registry.md`
- `docs/phase-67-independent-trust-anchor-reproducible-build.md`

### 1. Registry signature is cryptographic integrity, not governed producer identity

`verifyAgaveProducerRegistry` verifies an Ed25519 registry signature using the `rootPublicKey` passed into the function. The module explicitly documents that this key is caller-injected and that its out-of-band custody is not proven. The registry version floor and time are also caller-supplied. A caller who controls the root key can create a self-consistent registry; successful verification is therefore reported as `registry-signature-valid-policy-match-untrusted`, with producer authenticity false and execution not authorized.

### 2. Producer signature is bound to artifact and registry, but inherits the untrusted root

`verifyAgaveReplayArtifactAttestation` validates the artifact structure and transaction binding, computes the canonical artifact digest itself, checks the registry, and verifies the producer signature over the artifact digest plus registry version/digest and producer key ID. This is a meaningful integrity and substitution defense.

However, the producer public key is selected from the manifest whose root signature is validated under the caller-provided root key. The orchestration function also receives the registry floor and clock from its caller. Consequently, a valid producer signature proves only that the key in that caller-selected registry signed the bound payload; it does not independently prove that the signer is an authorized Agave producer.

### 3. Detached signature primitive trusts caller-supplied key maps

`verifyAgaveReplayAttestation` verifies a detached Ed25519 signature using `trustedKeys` supplied by its caller. The module explicitly requires the caller to supply an independently governed key registry and refuses to assert authenticity or replay verification itself. Tests demonstrate that a self-asserted producer/replay claim signed by a caller-selected key remains untrusted.

### 4. Reproducible-build evidence is structural only

`validateAgaveReproducibleBuildEvidence` checks that two declared builder records have distinct IDs, matching source/material digests, byte-identical output digests and sizes, and that the output digest matches the artifact runtime binary digest. Its source explicitly says it does not authenticate builders or provenance signatures. It returns `rebuildsByteIdentical: true` and `artifactBinaryBound: true` where appropriate, while keeping `buildProvenanceVerified: false`, `producerAuthenticityVerified: false`, and execution `not-authorized`.

The builder IDs and workflow revision strings are input records, not cryptographically authenticated builder identities. Matching declared hashes do not establish that two independently governed builders actually performed the builds.

### 5. Historical replay validator does not establish producer authenticity

The historical replay evidence validator checks bounded artifact structure, pinned Agave commit, transaction identity, trace shape, and CPI privilege consistency. It explicitly leaves producer authenticity and historical replay verification false. These checks do not replace independent producer identity, signed build provenance, or proof that the submitted trace came from the claimed binary and a complete trusted ledger replay.

## B — Required evidence before Gate 4 can pass

Do not change any trust flag or authorization result until an independent evidence package is supplied and reviewed. Required evidence includes:

1. Independently governed root-key custody, key fingerprint, operator identity, approval quorum, rotation, revocation, recovery, and append-only audit evidence.
2. An authenticated trust-provider identity and out-of-band bootstrap for the root key; the artifact caller must not select or replace the trust root.
3. A registry policy binding producer key ID, public key, role, environment, cluster/genesis, schema, exact Agave commit, exact binary digest, validity, revocation, and monotonic version.
4. Authenticated producer-key custody and signing-service identity, with evidence that the key is controlled by the authorized producer rather than the artifact submitter.
5. Signed build provenance binding repository/source commit, Agave commit, patch set, lockfile, dependency materials, toolchain, build parameters, workflow revision, builder identity, and runtime binary digest.
6. Two genuinely independent builders with independently authenticated identities and independently resolved environments, plus provenance signatures validated under governed builder roots.
7. Independent replay/ledger provenance and completeness evidence, separate from producer signatures and structural trace validation.
8. Negative test vectors for root/key substitution, key rotation/revocation, wrong role/cluster/build, compromised builder identity, provenance-signature tampering, artifact substitution, and stale registry rollback.

A repository constant, fixture key, CI success, builder ID string, caller-provided PEM, unsigned provenance record, or matching hash pair must never be promoted into producer authenticity.

## C — Build disposition

No safe implementation change is possible from the repository inputs alone. The existing fail-closed results are correct and remain mandatory:

- `registrySignatureVerified` may indicate only that the supplied root verifies the supplied registry bytes.
- `producerSignatureVerified` may indicate only that the registry-selected key verifies the artifact-bound signature.
- `rebuildsByteIdentical` and `artifactBinaryBound` may indicate structural digest consistency only.
- `buildProvenanceVerified`, `producerAuthenticityVerified`, and `historicalReplayVerified` remain false.
- `execution` remains `not-authorized`.

## D — CI and safety checkpoint

At the time of this audit, PR #133 remained Open/Draft/unmerged at `e265c78f77e50838883b1d3f423225031b5ed8ba`.

Exact-head workflow observations at that SHA:
- Agave Historical Replay Evidence Tests — success.
- Live Order Policy Tests — success.
- Live Order Reconciliation Tests — success.
- Worker state initialization tests — success.
- Live Order Execution Simulation Tests — still in progress; unsigned-transaction-simulation succeeded and pinned Agave runtime trace patch compilation remained in progress.
- Manual funded Devnet lifecycle workflow — workflow success, but `require-explicit-confirmation` and `funded-devnet-lifecycle` jobs were skipped.
- Cloudflare Worker Preview — skipped.

These are results for the audited parent SHA only. CI for this new documentation commit must be checked independently; no prior-head results are carried forward.

No merge, Production/Preview deployment, Mainnet activation, signing, transaction submission, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret/state mutation, or live-state migration occurred. Deno remains outside this workstream and was not inspected.
