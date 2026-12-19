# Phase 66 — root-signed producer registry policy verifier

Status: **bounded verifier and artifact-bound orchestration added; trust root remains caller-injected and explicitly untrusted. No key provisioning or authenticity claim.**

## A — Boundary

Phase 63 identified that a detached producer signature is not enough: caller-supplied producer keys do not establish producer identity, governance, revocation, or rollback protection. This phase adds a bounded verifier for a root-signed registry manifest and artifact-bound producer signature orchestration, but intentionally does not solve root-key custody or governance.

## B — Build

Added `solana-agave-trust-registry.js` and negative tests. The verifier checks:

- exact manifest and attestation schemas, bounded entry count, canonical JSON, SHA-256 digest, and Ed25519 root signature;
- unique producer key IDs and Ed25519 public keys only;
- monotonic registry version against an externally supplied minimum version;
- registry issue/expiry interval and per-key validity interval;
- revocation, producer role, cluster genesis hash, artifact schema version, pinned Agave commit, and exact approved runtime binary digest.

Malformed, unknown, duplicate, revoked, expired, wrong-role, wrong-cluster, wrong-schema, wrong-build, rollback, and signature/digest mismatch cases fail closed.

## C — Artifact-bound signature orchestration

Added `solana-agave-artifact-attestation.js`. It canonicalizes and detaches the full replay artifact, validates its schema and expected transaction binding first, hashes the complete canonical artifact, verifies the root-signed registry policy, then verifies a producer signature over the artifact digest plus the exact registry version, registry digest, and producer key ID. This prevents an attestation from being replayed against a modified artifact or a different signed registry version. The verifier rejects accessor-backed inputs and enforces a 4 MiB canonical artifact bound.

Added regressions for valid signature composition, artifact mutation, transaction mismatch, registry-version substitution, caller-selected root key, and accessor-backed artifact inputs.

## D — Security limits

The root public key and minimum registry version are still supplied by the caller. A caller who controls both can create a self-consistent registry and signature. Therefore a successful result is only `artifact-and-registry-signatures-valid-untrusted`; it does not set `producerAuthenticityVerified`, `historicalReplayVerified`, privilege verification, or execution authorization.

Remaining requirements before any trust claim are specified in [Phase 67](phase-67-independent-trust-anchor-reproducible-build.md), including independently governed root-key custody and rollback protection, signed build provenance, and independent reproducible builds.

No keys are provisioned, no secrets are created, and no production configuration is changed. No signing, transaction submission, Mainnet activation, merge, deployment, Cloudflare/KV/Durable Object/Secrets mutation, or live-state migration is part of this phase. PR #133 remains Open/Draft/unmerged and execution remains `not-authorized`.
