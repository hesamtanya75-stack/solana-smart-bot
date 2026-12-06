# Phase 67 — independently governed trust anchors and reproducible Agave build evidence

Status: **design and acceptance contract only; no trust anchor is provisioned, no producer build is claimed reproducible, and no authenticity or execution authority is granted.**

## A — Objective and security boundary

Phase 66 now validates the complete replay artifact, binds its canonical digest to a signed producer registry version/digest and producer key ID, and verifies the producer signature. That result is still deliberately untrusted because the root public key, anti-rollback floor, and verification time enter through caller-controlled arguments.

Phase 67 defines the evidence and governance boundary required before those caller inputs can become independently trusted. This phase does not install a root key, create secrets, configure a signing service, change deployment configuration, or authorize transaction execution.

## B — Independent trust-anchor requirements

A future trust-anchor provider MUST be outside the caller-controlled artifact and request path. It must supply one immutable, versioned policy snapshot containing:

- the approved Ed25519 root public-key fingerprint and key identifier;
- a monotonic minimum registry version held in rollback-resistant storage;
- policy version, activation time, expiry, and explicit revocation state;
- the approved registry-signing purpose and environment;
- a provenance reference for the policy change and its independent approvals.

The provider boundary must be separately governed from the verifier caller. Passing a PEM string, a minimum version, an environment variable, a request field, a repository artifact, or a value selected by the same caller is not independent pinning.

### Governance controls required before activation

1. Root private-key custody in an independently administered HSM or equivalent non-exportable signing boundary.
2. Two-person approval (or stronger documented quorum) for root creation, registry authorization, rotation, recovery, and emergency revocation.
3. Offline recovery procedure, key compromise playbook, and tested revocation propagation.
4. Append-only, independently retained audit records for approvals, registry versions, key changes, and policy-floor changes.
5. Root-key rotation with explicit overlap and retirement windows; no silent key substitution.
6. Rollback-floor persistence that cannot be reset by replaying an older application config, artifact, or deployment.
7. Independent review of policy-provider implementation, access controls, and recovery paths.

Until all controls are independently evidenced, registry signature validity remains a cryptographic fact only—not producer identity, authenticity, or authorization.

## C — Reproducible producer build evidence contract

A producer build claim must be backed by two independently executed builds and a provenance record. The evidence contract must bind at least:

- source repository identity and exact 40-character source commit;
- exact Agave upstream commit and digest of every applied patch;
- lockfile digest and complete resolved dependency/material digests;
- compiler, Rust toolchain, Cargo version, linker, LLVM/Clang, target triple, and relevant build flags;
- build recipe/workflow identity and immutable workflow revision;
- builder identity, issuer, execution environment, and build invocation parameters;
- output subject name, media type, byte length, and SHA-256 digest;
- timestamps and any declared byproducts;
- independent rebuild identity and independently observed output digest.

The evidence must use a documented, canonical serialization and a recognized provenance envelope (for example, an in-toto/SLSA provenance statement) whose subject digest is the exact runtime binary digest consumed by the replay artifact. A source commit alone, a CI green check, a release checksum published by the same builder, or two builds sharing the same mutable runner image is insufficient.

### Reproducibility acceptance

- Build A and Build B use independently provisioned builders and independently resolved execution environments.
- Both builds start from the exact same source commit, patch set, lockfile, target, and declared build parameters.
- All fetched materials are content-addressed and verified; mutable tags and unpinned dependencies are rejected.
- Both outputs have byte-identical SHA-256 digests. If the build is not bit-for-bit reproducible, the mismatch is investigated and documented; no equivalence claim is inferred from matching version strings.
- Provenance signatures are verified against independently governed builder identities and policy, not a key supplied by the artifact submitter.
- The verified binary digest is compared exactly with the runtime binary digest in the historical replay artifact and the producer registry entry.

## D — Verifier behavior and fail-closed rules

A future implementation may expose separate results for trust-anchor policy verification, build-provenance verification, independent rebuild comparison, and artifact-to-binary binding. It MUST NOT collapse these into a single generic “verified” flag.

The following conditions must fail closed:

- missing, expired, revoked, or caller-selected trust-anchor policy;
- missing, stale, or rolled-back registry version;
- unapproved builder identity, workflow revision, source repository, Agave commit, patch digest, toolchain, dependency material, or build parameter;
- absent or invalid provenance signature;
- missing second independent build or output digest mismatch;
- artifact runtime digest not equal to the independently reproduced binary digest;
- ambiguous, non-canonical, oversized, or duplicate evidence fields;
- unavailable trust-policy service or inability to establish current revocation/rollback state.

On every failure, all producer authenticity, historical replay, signer privilege, writable privilege, route CPI, and deployed-program reconciliation flags remain false and execution remains `not-authorized`.

## E — Required tests before any trust claim

- caller-controlled root PEM, registry version floor, environment variable, or request field cannot establish a trusted root;
- revoked/expired root policy and rollback attempts fail closed;
- quorum and key-rotation policy transitions require independent approval evidence;
- builder identity and workflow revision substitution fail;
- source, patch, lockfile, dependency, toolchain, and build-parameter mutation fail provenance binding;
- one-build-only evidence and two-build digest mismatch fail reproducibility;
- a matching digest from an unapproved builder is rejected;
- artifact binary digest mismatch fails the final binding;
- unavailable policy/provenance dependencies never degrade to permissive verification.

## G — Structural independent-rebuild evidence validator

A bounded structural validator now checks a versioned two-build evidence record without claiming builder authentication. It requires:
- exact source repository, source commit, pinned Agave commit, patch-set digest, lockfile digest, dependency-material digest, toolchain digest, target, and build-parameter digest;
- exactly two records with distinct builder identifiers and immutable workflow revision commits;
- matching source commit and resolved-material manifest digest across both builds;
- byte-identical output SHA-256 and output byte length;
- exact equality between the reproduced output digest and the replay artifact runtime binary digest.

The validator rejects malformed/accessor-backed records and never reports signed provenance or producer authenticity as verified. Its success status is only `rebuild-digests-match-untrusted`; independent builder identity signatures, policy verification, and trust-anchor governance remain unimplemented. Regression tests cover builder reuse, source/material substitution, output mismatch, artifact digest mismatch, malformed records, and accessor rejection.

## F — Current implementation status

Implemented before this phase:
- bounded root-signed producer registry verifier;
- complete artifact digest binding to registry version, registry digest, and producer key ID;
- producer signature verification over that binding;
- regression tests for mutation, transaction mismatch, registry-version substitution, caller-selected root key, and accessor-backed inputs.

Not implemented by this phase:
- independent trust-anchor provider or persistent anti-rollback storage;
- root-key custody, quorum approval, rotation, recovery, or audit service;
- signed build provenance verification;
- independently executed reproducible build pipeline with authenticated builders and signed provenance;
- structural two-build digest comparison only (implemented; explicitly untrusted);
- production trust activation or any execution authorization.

No keys or secrets are provisioned. No Cloudflare/KV/Durable Object configuration or live state is changed. No signing, transaction submission, funded Devnet lifecycle, Mainnet activation, merge, or Production deployment is performed. PR #133 remains Open/Draft/unmerged and execution remains `not-authorized`.

## H — Artifact-attestation composition follow-up

The artifact verifier now accepts optional `reproducibleBuildEvidence`. When supplied, it checks the two-build structural record against the replay artifact's exact `runtime.binarySha256` before accepting the artifact/registry/producer signature composition. A mismatched or malformed rebuild record fails the artifact-attestation path closed. The result exposes only `rebuildDigestsMatch` and `artifactBinaryBound`; `buildProvenanceVerified` and `producerAuthenticityVerified` remain false.

Regression tests cover both a matching artifact-bound rebuild record and a mismatched second-build binary digest. Omitting rebuild evidence remains explicitly distinguishable as `not-supplied` internally and does not promote any trust flag. This composition does not authenticate the two builder IDs or their provenance.

## I — Public artifact verifier hostile-input boundary

The composed artifact-attestation verifier now accepts its public input as an ordinary parameter and invokes the destructuring/internal verifier only inside a catch boundary. This matters because destructuring a caller-supplied Proxy can trigger a throwing property-access trap before the verifier body starts; catching only the nested canonicalization and registry helpers does not protect that public entry point.

A regression supplies a top-level Proxy whose property getter throws and asserts the public verifier returns an invalid artifact-attestation result, keeps all trust/provenance/replay flags false, and leaves execution `not-authorized`. This is exception containment only; it does not authenticate the root key, builder identities, producer, replay, or any execution path.

## J — Descriptor-safe detached attestation inputs

The detached Ed25519 verifier now requires the attestation envelope to be an exact plain data object with the five supported own fields. It reads values from property descriptors rather than evaluating getters. Plain-object trusted-key maps are also resolved through own data descriptors; Map lookups use the intrinsic Map.prototype.get method rather than a caller-overridden instance method.

Regression tests supply accessor-backed envelope and trusted-key properties and assert the getters are never invoked, signature verification remains false, and execution remains not-authorized. This prevents input inspection from triggering caller-defined getter behavior; it does not establish independent trust in the supplied key registry.
