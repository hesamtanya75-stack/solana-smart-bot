# Phase 63 — producer authenticity and trust-root audit

Status: **Audit/design gate only. No producer key is provisioned and no authenticity claim is enabled.**
Base audited commit: `2bfda1226783d67178dc92d50d0905a2147eac5a`.
Scope: offline Agave replay capture, detached Ed25519 attestation, and the boundary between evidence validation and execution authorization.

## A — Audit

The exact PR head contains a bounded canonical JSON encoder and detached Ed25519 signature verifier. It rejects ambiguous JavaScript payload shapes, non-canonical signatures, malformed envelopes, unknown key IDs, and private key material in the supplied registry.

The remaining trust boundary is material:

1. `verifyAgaveReplayAttestation()` receives `trustedKeys` from its caller. It can prove that the supplied public key verifies the supplied payload signature; it cannot prove that the key was independently approved or belongs to the authorized replay producer.
2. The key registry has no signed root, immutable registry version/digest, key purpose/role, cluster scope, validity interval, revocation state, or rollback policy.
3. The detached verifier accepts a generic canonical JSON payload. There is no single orchestration function that first validates the complete historical replay artifact, binds the exact artifact digest and replay manifest to the attestation, then evaluates a governed key policy.
4. A valid Ed25519 signature currently returns `producer-signature-valid-untrusted`; `producerAuthenticityVerified` and `historicalReplayVerified` remain false. This is correct and must not be relaxed.
5. The pinned Agave local-ledger regression demonstrates deterministic capture from a temporary fixture ledger. It does not establish provenance or completeness of an externally supplied historical ledger, nor does it prove that a deployed producer binary was built and operated in an isolated trusted environment.
6. The JavaScript offline runner still consumes an adapter contract. Its mocked-adapter tests validate fail-closed orchestration; they are not a second independent proof of the Rust replay implementation.

A caller-supplied key map must therefore be treated as test input or an untrusted trust assertion, not as a production trust root.

## B — Required design before implementation

The next implementation must be split into independently reviewable pieces:

### 1. Governed trust root and registry

- Define who controls the offline root key and who approves replay-producer keys.
- Keep all private keys outside the repository, Worker source, KV, Durable Objects, logs, browser storage, and CI artifacts.
- Define a root-authenticated registry manifest with a monotonic version and digest.
- Each producer key entry must bind a unique key ID, public key, producer role, permitted cluster/genesis hash, permitted artifact schema, validity interval, revocation state, and minimum approved producer build.
- Define rotation, emergency revocation, expiry, recovery, and rollback protection.
- Reject missing, stale, revoked, expired, wrong-role, wrong-cluster, or rollback registry state. Do not silently fall back to caller-supplied keys.

### 2. Artifact-to-attestation binding

The signed canonical payload must bind, at minimum:

- cluster genesis hash;
- exact slot, block ID, transaction signature, transaction ordinal, and recent blockhash;
- contiguous replay range, canonical ledger manifest digest, root snapshot provenance, and verified target bank hash;
- pinned Agave source commit, reproducible build identity, binary digest, and feature-set digest;
- complete bounded trace digest and the exact schema version;
- trust-registry version/digest and producer key ID.

A verifier must validate the artifact structure first, recompute the canonical artifact digest itself, and verify the detached signature over that exact digest and context. No caller-provided `trusted`, `verified`, or `authorized` boolean may be promoted into a verification result.

### 3. Independent replay and execution separation

- Define ledger provenance and completeness evidence separately from a producer signature.
- Require a reproducible/pinned producer build and an independently governed execution environment before any producer-authenticity claim.
- Keep `historicalReplayVerified` false until canonical ledger replay, complete slot ancestry, scheduler drain, and bank-hash checks are tied together by the concrete producer adapter and independently validated artifact.
- Even after evidence verification, return `execution: not-authorized`. Signing, submission, and live trading require a separate authorization design and review.

### 4. Required regression matrix

Add tests for forged self-asserted verification fields, untrusted caller-supplied keys, unknown/revoked/expired keys, wrong producer role, wrong cluster, registry rollback, malformed root signatures, artifact-digest mismatch, replay-manifest mismatch, trace tampering, key rotation, and revocation during a verification window. Tests must prove that failures never set producer authenticity, historical replay verification, signer/writable privilege verification, route-CPI verification, or execution authorization.

## C — Confirmation and disposition

At base SHA `2bfda1226783d67178dc92d50d0905a2147eac5a`, the seven pull-request GitHub Actions workflows were completed successfully. The Agave historical replay evidence workflow and the pinned Agave compile/runtime/local-ledger regression steps passed. In the Manual funded Devnet workflow, `require-explicit-confirmation` and `funded-devnet-lifecycle` were skipped; no funded lifecycle ran. The separate Deno Deploy status context was failed and is not a GitHub Actions test result; no deployment was attempted.

This phase is an audit/design record, not a completed producer-authentication implementation. Do not provision keys, enable signing, submit transactions, activate Mainnet, merge, deploy, or modify Cloudflare resources, KV, Durable Objects, secrets, or live state. Keep PR #133 Open/Draft and preserve the existing fail-closed execution boundary.
