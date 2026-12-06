# Phase 66 — root-signed producer registry policy verifier

Status: **bounded verifier added; trust root remains caller-injected and explicitly untrusted. No key provisioning or authenticity claim.**

## A — Boundary

Phase 63 identified that a detached producer signature is not enough: caller-supplied producer keys do not establish producer identity, governance, revocation, or rollback protection. This phase adds a bounded verifier for a root-signed registry manifest, but intentionally does not solve root-key custody or governance.

## B — Build

Added `solana-agave-trust-registry.js` and negative tests. The verifier checks:

- exact manifest and attestation schemas, bounded entry count, canonical JSON, SHA-256 digest, and Ed25519 root signature;
- unique producer key IDs and Ed25519 public keys only;
- monotonic registry version against an externally supplied minimum version;
- registry issue/expiry interval and per-key validity interval;
- revocation, producer role, cluster genesis hash, artifact schema version, pinned Agave commit, and exact approved runtime binary digest.

Malformed, unknown, duplicate, revoked, expired, wrong-role, wrong-cluster, wrong-schema, wrong-build, rollback, and signature/digest mismatch cases fail closed.

## C — Artifact-bound signature orchestration

Added `solana-agave-artifact-attestation.js`. It canonicalizes and detaches the full replay artifact, validates its schema and expected transaction binding first, hashes the complete canonical artifact, verifies the root-signed registry policy, then verifies a producer signature over the artifact digest plus the exact registry version, registry digest, and producer key ID. This prevents an attestation from being replayed against a modified artifact or a different signed registry version. The verifier rejects accessor-backed inputs and enforces a 4 MiB canonical artifact bound. Its result is integrity-only: all authenticity/replay/privilege flags remain false and execution remains `not-authorized`.

Added regressions for valid signature composition, artifact mutation, transaction mismatch, registry-version substitution, caller-selected root key, and accessor-backed artifact inputs.

## D — Security limits

The root public key and minimum registry version are still supplied by the caller. A caller who controls both can create a self-consistent registry and signature. Therefore a successful result is only `registry-signature-valid-policy-match-untrusted`; it does not set `producerAuthenticityVerified`, `historicalReplayVerified`, privilege verification, or execution authorization.

Still required before any trust claim:
1. independently pinned root public key and rollback floor in a separately governed deployment boundary;
2. root-key custody, approval quorum, rotation, recovery, emergency revocation, and audit trail;
3. signed registry publication and independent review of registry changes;
4. artifact-level orchestration that validates the full replay artifact and binds its digest, replay manifest, runtime identity, cluster, slot, and transaction context before signature verification;
5. reproducible producer build and independently governed isolated execution environment.

No keys are provisioned, no secrets are created, and no production configuration is changed. No signing, transaction submission, Mainnet activation, merge, deployment, Cloudflare/KV/Durable Object/Secrets mutation, or live-state migration is part of this phase. PR #133 remains Open/Draft/unmerged and execution remains `not-authorized`.
