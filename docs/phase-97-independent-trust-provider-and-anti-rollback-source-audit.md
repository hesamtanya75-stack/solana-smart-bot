# Phase 97 — independent trust-provider and anti-rollback source audit

Status: **source audit complete; independent trust bootstrap and durable anti-rollback remain blocked by missing external evidence.** This checkpoint records a read-only review of the exact PR #133 head `42171b52fc363cbb4ffe92ef64df698c1dce7b86` (re-audited 2026-12-08). It does not claim an operational trust provider, trusted clock, monotonic store, producer authenticity, or live-trading readiness.

## A — Analyze: implementation boundary

Reviewed the current-head implementations and tests:

- `solana-independent-trust-provider-contract.js`
- `solana-agave-trust-registry.js`
- `solana-agave-artifact-attestation.js`
- `solana-agave-replay-attestation.js`
- `solana-agave-replay-capture-collector.js`
- `solana-agave-reproducible-build-evidence.js`
- `tests/solana-independent-trust-provider-contract.test.mjs`
- `tests/solana-agave-trust-registry.test.mjs`

### 1. Provider contract is structural, not authenticated

The policy snapshot parser enforces bounded canonical UTF-8 JSON, exact fields, digest consistency, provider/purpose/environment/cluster equality, policy and sequence floors, validity-window checks, revocation, and emergency deny. It explicitly returns all trust flags false.

The `expected` record is supplied by the caller and includes `minimumPolicyVersion`, `minimumRegistryVersion`, `minimumAntiRollbackSequence`, and `nowUnixSeconds`. Consequently, those checks establish only consistency with caller-provided values. They do not establish provider identity, trusted time, or a durable anti-rollback floor.

### 2. Producer registry signature is not a governed trust anchor

The registry verifier checks canonical manifest bytes, digest, Ed25519 signature, key validity/revocation, role, cluster, schema, Agave commit, and binary digest. However, both `rootPublicKey` and the minimum registry version and comparison time are caller inputs. A valid signature proves only that the manifest was signed by the key supplied to this invocation; it does not prove out-of-band key custody, governance, rotation, or revocation.

The tests intentionally generate ephemeral keys. They correctly assert that even a valid signature and policy match leave `producerAuthenticityVerified` and `historicalReplayVerified` false and execution `not-authorized`.

### 3. Artifact verification inherits the same trust limitation

The artifact verifier binds the artifact digest to the signed registry version/digest and producer key ID. It receives the root key, registry floor, and time from its caller and explicitly returns producer authenticity, historical replay, signer privilege, writable privilege, route/CPI, and deployed-program reconciliation as false.

### 4. Anti-rollback is not durable or monotonic

The current implementation compares a supplied registry version/sequence with caller-supplied minimum floors. It does not perform an atomic compare-and-set against an independently administered durable store, persist a high-water mark, or prove concurrency/restore/backup rollback resistance. A process-local value, repository constant, Worker KV, Durable Object, CI variable, cached provider response, or test fixture would not satisfy the independent-store requirement and must not be substituted.

### 5. Trusted time and provider transport are absent

The reviewed functions accept caller-supplied Unix time. The repository state reviewed here does not establish an independently authenticated time source, bounded freshness/holdover guarantees, or rollback detection. The structural parser is not an authenticated provider client: no independently bootstrapped endpoint, transport peer identity, provider signing-key lifecycle, verifier-owned nonce service, or exact audience binding is established by these files.

## B — Build disposition

No safe code change can turn caller-provided keys, floors, timestamps, or test fixtures into independent trust. Adding a fabricated endpoint, root key, provider ID, clock, monotonic counter, external-store adapter, or guessed Cloudflare binding would create false assurance and violate the security boundary.

Therefore this phase deliberately makes **no source-code, test, runtime configuration, secret, key, Cloudflare resource, or live-state change**. Existing fail-closed behavior is retained. The next implementation step remains blocked until an independently operated provider supplies the evidence package described in Phase 94, including:

1. Operator/governance identity and independent control evidence.
2. Out-of-band endpoint, transport peer identity, and verifier audience.
3. Provider/root signing-key bootstrap, custody, rotation, revocation, and signed test vectors.
4. Verifier-generated unpredictable single-use nonce and atomic replay-consumption evidence.
5. Independent trusted-time identity, freshness/skew/holdover policy, and rollback tests.
6. Independent durable anti-rollback store contract with atomic compare-and-set, concurrency, restore, disaster-recovery, and rollback-resistance evidence.
7. Independent security/governance review of the complete package.

Once that package is supplied, implementation must bind the trust roots, time source, nonce lifecycle, and monotonic store outside caller control, then add negative tests for substitution, replay, concurrency, stale restore, outage, corruption, and key rotation. Until then, every trust flag remains false.

## C — Confirm: authorization and safety

- `providerIdentityAuthenticated: false`
- `policyAuthenticityVerified: false`
- `trustedTimeVerified: false`
- `antiRollbackStateVerified: false`
- `producerAuthenticityVerified: false`
- `historicalReplayVerified: false`
- `execution: not-authorized`

PR #133 must remain Open/Draft/unmerged. No signing, transaction submission, Mainnet activation, funded Devnet lifecycle, Production deployment, Cloudflare resource/secret/state mutation, or live-state migration is authorized. Deno is outside this workstream and is not evaluated by this checkpoint. Paper Trading and Dashboard remain untouched.

Any follow-up commit must be checked against its own exact SHA. Repository-local CI and unsigned/read-only simulation do not satisfy the independent provider evidence gate.


## D — Re-audit on exact PR head 42171b52fc363cbb4ffe92ef64df698c1dce7b86

The provider contract, trust registry, replay-signature primitive, artifact verifier, historical replay structural validator, and provider-contract regression tests were re-read at this exact head. The earlier findings remain accurate:

- Gate 1 — Independent Trust Provider: **blocked**. No independently authenticated endpoint, transport peer identity, provider-key bootstrap, verifier-owned nonce/audience, or independent governance evidence is present.
- Gate 2 — Trusted Time: **blocked**. Policy, registry, key-validity, and artifact verification use caller-supplied `nowUnixSeconds`; no independently authenticated time service or rollback-resistant clock evidence is wired into these verifiers.
- Gate 3 — Anti-Rollback: **blocked**. The policy sequence and registry version are compared with caller-supplied minimum floors. There is no independent durable high-water store with atomic compare-and-set, concurrency protection, or restore/rollback proof.
- Gate 4 — Producer Authenticity: **blocked**. Registry and artifact signatures can be cryptographically checked, but the root public key/trust registry is caller supplied. A signature under an injected key is not an independently governed producer identity.
- Gate 5 — Historical Replay Verification: **blocked**. The artifact validator checks schema, pinned Agave identity, transaction bindings, replay-range structure, and trace shape. The attestation verifier checks a signature over canonical payload bytes. Both deliberately leave `historicalReplayVerified` false; these checks do not independently prove that the supplied ledger was replayed by a trusted producer.

### Exact-head CI snapshot

At the time of this re-audit, GitHub Actions on this exact SHA reported:

- Live Order Policy Tests — **success**.
- Live Order Reconciliation Tests — **success**.
- Worker state initialization tests — **success**.
- Agave Historical Replay Evidence Tests — **success**.
- Live Order Execution Simulation Tests — **in progress**; not counted as passed.
- Cloudflare Worker Preview — **skipped**.
- Manual funded Devnet lifecycle workflow — **success**, while explicit confirmation and funded lifecycle jobs were **skipped**; no funded lifecycle ran.

These are repository-local checks only. They do not complete any of the five independent trust gates.

PR #133 was confirmed Open/Draft/unmerged at this head. No merge, deployment, signing, transaction submission, Mainnet activation, funded Devnet lifecycle, Cloudflare resource/secret/state mutation, or live-state migration occurred. Deno remains outside this workstream and was not inspected.
