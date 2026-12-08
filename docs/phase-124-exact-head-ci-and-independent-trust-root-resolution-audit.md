# Phase 124 — Exact-Head CI and Independent Trust-Root Resolution Audit

Date: 2026-12-08

Repository: `hesamtanya75-stack/solana-smart-bot`
PR: #133 (Open / Draft / Unmerged)
Branch: `security/settlement-proof-ledger-enforcement`
Base: `security/finalized-swap-balance-delta-proof`
Audited head: `7ab1994d667edaafc64c00da2a4b11630b4686e5`
Prior phase: `docs/phase-123-gate-2-independent-trust-and-evidence-acceptance-contract.md`

## 1. Scope and safety

This phase performs exact-head CI confirmation and a read-only audit of the existing Gate 2 trust-root, producer-authenticity, reproducible-build, and replay-evidence boundaries. It records the next independently verifiable resolution path.

No runtime code, trust flag, key, registry, endpoint, secret, deployment configuration, or live state is changed by this phase. No key is generated or provisioned. No signing, transaction submission, Mainnet, funded Devnet lifecycle, Preview/Production deployment, merge, Cloudflare resource change, Deno operation, or data migration is authorized.

Paper Trading and Dashboard behavior remain out of scope and must remain unchanged.

## 2. Exact-head CI confirmation

GitHub Actions was queried for commit `7ab1994d667edaafc64c00da2a4b11630b4686e5` with the `pull_request` event. The returned runs were associated with that exact head SHA; the jobs also completed their explicit “Verify exact pull request head checkout” steps successfully.

| Workflow | Exact-head result |
| --- | --- |
| Agave Historical Replay Evidence Tests | success |
| Live Order Reconciliation Tests | success |
| Live Order Policy Tests | success |
| Worker state initialization tests | success |
| Live Order Execution Simulation Tests | success |
| Manual funded Devnet lifecycle | success (funded lifecycle and explicit-confirmation jobs skipped) |
| Cloudflare Worker Preview | skipped |

The Manual funded Devnet workflow's `funded-devnet-lifecycle` and `require-explicit-confirmation` jobs were both skipped. No funded Devnet lifecycle ran. Cloudflare Worker Preview was skipped. The Worker build and Wrangler checks present in CI were non-deploying validation only.

Disposition: required exact-head GitHub Actions workflows succeeded. Skipped jobs are not passes and are not represented as executed validation. No earlier commit's CI was substituted for this head.

## 3. Read-only trust boundary findings

### 3.1 Trust registry

At the audited head, `solana-agave-trust-registry.js` verifies a canonical registry manifest digest and Ed25519 signature, checks producer entry fields, validity, revocation, role, cluster, schema, Agave commit, and binary digest.

However, the verifier receives all of the following from its caller:
- `rootPublicKey`;
- `expected.minimumRegistryVersion`;
- `expected.nowUnixSeconds`.

The function's own contract correctly states that the injected root key cannot prove out-of-band custody, pinning, or governance. The minimum anti-rollback floor and verification time are also caller-controlled. A caller can supply an attacker-controlled root, a low version floor, and a chosen clock. The current function therefore returns `registry-signature-valid-policy-match-untrusted`, not a trusted result. Existing regression tests intentionally demonstrate that an attacker-selected root can produce a cryptographically valid policy match while `producerAuthenticityVerified` remains false.

### 3.2 Artifact-to-attestation orchestration

`solana-agave-artifact-attestation.js` validates the schema-v2 artifact, recomputes its canonical digest, binds the producer signature to the artifact digest and registry version/digest, and checks the producer key entry.

The orchestration still receives `rootPublicKey`, `minimumRegistryVersion`, and `nowUnixSeconds` from its caller. It correctly returns `artifact-and-registry-signatures-valid-untrusted`; it does not establish independently governed producer identity. No caller-supplied trust assertion may be promoted.

### 3.3 Reproducible-build evidence

`solana-agave-reproducible-build-evidence.js` checks the structure and consistency of two build records, including matching materials, source commit, binary digest, and output size.

The records do not carry independently authenticated builder identities or provenance signatures. Distinct caller-supplied `builderId` strings are not proof of independent builders. The validator correctly leaves `buildProvenanceVerified` and `producerAuthenticityVerified` false.

### 3.4 Replay capture and historical completeness

The schema-v2 artifact validator and replay capture components enforce bounded structure, ordered task identities, trace presence, and explicit fail-closed conditions. The capture collector still depends on its caller to provide the expected canonical task list and to assert scheduler drain, slot replay verification, and bank-hash verification at finalization. These booleans are not independent proof of canonical replay.

Phase 62 explicitly records that the full offline historical-bank resolver/manifest trust pipeline, independent ledger/snapshot provenance, authenticated producer/build provenance, and independent reproducible-build pipeline remain unimplemented. The JavaScript offline runner consumes an adapter contract; mocked-adapter tests are not a second independent proof of the Rust replay implementation. The existing local-ledger fixture regression is useful test evidence but does not authenticate an externally supplied historical ledger or producer environment.

### 3.5 Disposition

The cryptographic primitives and structural checks provide integrity checks relative to supplied inputs. They do not establish who controls the trust root, who approved the producer, whether the builder identities are real and independent, or whether the historical ledger/snapshot provenance is authentic.

No positive test fixture, valid signature against a caller-supplied key, passing CI run, provider label, or injected callback may be treated as independent trust evidence.

## 4. Required resolution path — no implementation shortcut

The following external trust decisions and evidence must exist before code can safely consume a production trust root:

1. **Governance and custody:** identify the accountable authority that controls the offline root key, the independent approvers for producer keys, and the auditable key-approval/revocation process. This authority has not been identified by repository evidence.
2. **Out-of-band root establishment:** perform a documented offline root-key ceremony under that authority. Publish and independently confirm the root public-key fingerprint through an approved out-of-band channel. Keep private root material outside this repository, Worker source, CI, KV, Durable Objects, logs, browser storage, and deployment secrets.
3. **Authenticated policy source:** specify a read-only trust-policy distribution mechanism whose root pin cannot be replaced by the request caller. It must provide a monotonic registry epoch/rollback floor and a trusted time source. Neither may be supplied as arbitrary caller values.
4. **Root-signed producer registry:** bind each producer key to key ID, role, cluster genesis hash, artifact schema, pinned Agave source commit, approved binary digest, validity interval, revocation status, and registry epoch. Define rotation, emergency revocation, expiry, recovery, and rollback behavior.
5. **Producer isolation and provenance:** define the actual offline producer environment and independently authenticate producer identity. A valid Ed25519 signature alone is insufficient.
6. **Independent build provenance:** obtain authenticated attestations from independently governed builders. Verify builder identity and provenance signatures, source/patch/dependency/toolchain materials, and the exact binary digest bound into the replay artifact. Do not infer builder independence from two arbitrary labels.
7. **Historical replay provenance:** authenticate the genesis/snapshot and complete canonical ledger input manifest; verify ancestry, slot completeness, target transaction ordinal, runtime trace, scheduler drain, and bank hash through the concrete pinned Agave replay path. Do not treat caller booleans or mocked adapters as proof.
8. **Single verifier boundary:** only after the above contracts exist, implement an orchestration boundary that obtains root, policy epoch, and time from the approved trust provider; validates artifact structure; recomputes artifact and manifest digests; verifies root and producer signatures; verifies build provenance and replay evidence; and returns a non-authorizing evidence result.
9. **Adversarial regression coverage:** test caller-root substitution, caller clock/floor rollback, forged self-asserted flags, registry rollback, expiry/revocation/rotation, wrong role/cluster/build, builder impersonation, artifact/manifest/trace tampering, missing ledger ancestry, and incomplete replay. Every failure must preserve all trust and verification flags as false and execution as `not-authorized`.

The approved governance authority, out-of-band root fingerprint, authenticated policy source, trusted clock/epoch source, producer identity, and independent builder attestations are not present in the repository evidence reviewed in this phase. They must not be invented or fabricated to make implementation appear complete.

## 5. Gate 2 decision

Gate 2 remains **BLOCKED**.

The following remain false/unverified:
- `producerAuthenticityVerified`;
- `historicalReplayVerified`;
- `buildProvenanceVerified`;
- `signerPrivilegesVerified`;
- `writablePrivilegesVerified`;
- `routeCpiVerified`;
- `providerCompletenessVerified`;
- `deployedProgramReconciliationVerified`.

Execution remains `not-authorized`. A documentation audit and successful CI do not close Gate 2.

## 6. Phase 124 result and next gate

- A — Analyze: exact-head CI and the trust-root/producer/build/replay code paths audited.
- B — Build: no runtime implementation was safe to add because the independent governance and trust-provider inputs are absent. This is an explicit blocker, not a request to weaken the verifier.
- C — Check: exact-head CI passed as recorded above; all trust claims remain untrusted and non-authorizing.

The next valid phase must begin with evidence from the external trust authority and producer/build governance, or continue with strictly fail-closed negative tests that do not fabricate a trusted identity. Do not enable any trust flag based on synthetic fixtures.

## 7. Explicit non-actions

- No PR merge; keep PR #133 Open/Draft.
- No Preview or Production deployment.
- No Mainnet activation, signing, or transaction submission.
- No funded Devnet lifecycle.
- No Cloudflare namespace, KV, Durable Object, secret, or live-state changes.
- No Deno inspection or deployment.
- No state/data migration.
- No changes to Paper Trading or Dashboard.
