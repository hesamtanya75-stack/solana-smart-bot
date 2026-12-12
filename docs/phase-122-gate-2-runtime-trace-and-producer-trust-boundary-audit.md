# Phase 122 — Gate 2 Runtime Trace and Producer Trust Boundary Audit

## Scope

Read-only audit of PR #133 at exact head `cd211c5fee0acf1ecf7439753c0f10fd3e447605`, following Phase 121. Determine whether the existing Jupiter runtime-CPI and Agave replay-attestation helpers can supply the independently trusted evidence needed to promote Gate 2 semantic verification.

Audited:
- `solana-jupiter-inner-instruction-evidence.js`
- `solana-agave-replay-attestation.js`
- `solana-agave-trust-registry.js`
- `solana-agave-artifact-attestation.js`
- `solana-sdk-transaction-inspector.js`

## A — Findings

### 1. Runtime CPI helper binds structure, not producer trust

`inspectBoundJupiterRuntimeCpiFrames` requires opaque SDK-decoded route-plan evidence and exact expected binding to the serialized Jupiter outer instruction. It validates the runtime trace structure, transaction identity, root instruction, direct-child AMM frame count/order, and candidate program-account mapping.

Its own result deliberately remains:
- `traceArtifactTrust: "untrusted-producer"`
- `privilegeTransitionAnalysis: "classified-untrusted-observations"`
- `privilegeVerification: "untrusted-runtime-observation-not-verified"`
- `routeCpiVerified: false`
- `providerCompletenessVerified: false`
- `signerPrivilegesVerified: false`
- `writablePrivilegesVerified: false`
- `producerAuthenticityVerified: false`
- `execution: "not-authorized"`

Therefore, structural/runtime transaction binding is useful diagnostic evidence but cannot be promoted to trusted CPI semantics.

### 2. Detached signature verification is intentionally insufficient

`verifyAgaveReplayAttestation` verifies a canonical payload digest and Ed25519 signature against a caller-supplied key registry. Even on successful signature verification, its status is `producer-signature-valid-untrusted`; producer authenticity and historical replay verification remain false.

A valid signature only proves consistency with the supplied public key. It does not independently establish who controls that key or whether the producer environment was isolated and trustworthy.

### 3. Producer registry has caller-controlled trust inputs

`verifyAgaveProducerRegistry` verifies a root-signed registry and checks producer role, cluster genesis hash, artifact schema, Agave commit, binary digest, validity interval, and revocation fields.

However, the root public key, minimum registry version, and current time are supplied by the caller. The implementation explicitly returns `registry-signature-valid-policy-match-untrusted` and keeps `producerAuthenticityVerified: false` and `historicalReplayVerified: false`.

### 4. Artifact attestation composes checks without creating an independent trust anchor

`verifyAgaveReplayArtifactAttestation` composes artifact structure, registry policy, producer signature, and optional reproducible-build checks. Its success status remains `artifact-and-registry-signatures-valid-untrusted`; producer authenticity is false.

Composition does not cure the missing independently governed root-key custody, trusted time, and anti-rollback authority. It would be incorrect to relabel this result as authenticated producer evidence.

### 5. No safe code-only promotion exists

The current helper boundaries are explicit and fail closed. Changing their result flags or allowing caller-supplied keys, clocks, registry floors, fixtures, or trace fields to count as independent trust would weaken the security model without adding evidence.

## B — Disposition

**Gate 2 remains BLOCKED / INCOMPLETE.** The runtime trace pipeline can produce structurally bound, diagnostic CPI candidates; the attestation pipeline can verify signatures and policy consistency relative to caller-supplied inputs. Neither establishes an independently governed producer trust root or authenticated runtime privilege evidence.

Do not:
- set producer authenticity, CPI verification, provider completeness, signer privilege, or writable privilege flags to true from these helpers;
- treat a structurally valid trace, local fixture, CI variable, injected public key, caller-provided clock, or caller-provided registry floor as independent trust;
- weaken the simulator's `semanticVerification === "complete"` requirement;
- fabricate endpoints, keys, identities, providers, operators, or evidence.

Gate 2 requires externally governed trust-root bootstrap, independently authenticated producer/runtime provenance, trusted time and monotonic anti-rollback authority, complete route-hop/account mapping, and authenticated CPI privilege evidence before a real default-inspector positive path can be considered.

Keep:
- `execution: "not-authorized"`
- `signed: false`
- `submitted: false`
- all five trust gates BLOCKED.

## C — Safety and validation

This phase is documentation-only. No source/test code, provider, endpoint, key, identity, secret, Cloudflare resource, live state, Paper Trading, or Dashboard state was changed. No signing, transaction submission, funded Devnet lifecycle, Preview/Production deployment, Mainnet action, or Deno inspection was performed.

PR #133 must remain Draft/Open/unmerged. CI results must be evaluated only against the exact head SHA that contains this audit.
