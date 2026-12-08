# Phase 125 — Exact-Head CI and External Trust-Evidence Intake Gate

Date: 2026-12-08

Repository: `hesamtanya75-stack/solana-smart-bot`
PR: #133 (must remain Open / Draft / Unmerged)
Branch: `security/settlement-proof-ledger-enforcement`
Base: `security/finalized-swap-balance-delta-proof`
Starting head: `e7ef567d8a747ddb55bcb828880acd0fd629e1f4`
Prior audit: `docs/phase-124-exact-head-ci-and-independent-trust-root-resolution-audit.md`

## 1. Scope and safety

This phase records the completed GitHub Actions results for the exact starting head and defines a bounded intake contract for the external trust evidence missing from Gate 2. It is documentation-only.

No runtime code, trust flag, key, registry, endpoint, secret, deployment configuration, or live state is changed. No key is generated or provisioned. No signing, transaction submission, Mainnet, funded Devnet lifecycle, Preview/Production deployment, merge, Cloudflare resource change, Deno operation, or data migration is authorized. Paper Trading and Dashboard behavior must remain unchanged.

## 2. Exact-head CI — starting SHA

GitHub Actions returned exactly seven pull-request workflow runs for `e7ef567d8a747ddb55bcb828880acd0fd629e1f4`. Every run's `head_sha` matched this SHA.

| Workflow | Result | Job-level detail |
| --- | --- | --- |
| Agave Historical Replay Evidence Tests | success | Fail-closed historical replay evidence v2 tests: success |
| Live Order Reconciliation Tests | success | Fail-closed signature reconciliation tests: success |
| Live Order Policy Tests | success | Fail-closed order policy tests: success |
| Worker state initialization tests | success | worker-state-tests: success |
| Live Order Execution Simulation Tests | success | unsigned-transaction-simulation and pinned Agave runtime trace patch compile: success |
| Manual funded Devnet lifecycle | success | validate-workflow, validate-new-worker, and test: success; require-explicit-confirmation and funded-devnet-lifecycle: skipped |
| Cloudflare Worker Preview | skipped | cleanup and Build/publish isolated Preview: skipped |

Interpretation:
- Six workflows completed with conclusion `success`; the seventh (Cloudflare Worker Preview) was `skipped`.
- The Manual funded Devnet workflow's funded lifecycle and explicit-confirmation jobs were skipped. No funded Devnet lifecycle ran.
- Cloudflare Preview was skipped. No Preview deployment occurred.
- A skipped job is not a successful execution of that job and must not be reported as one.
- These results apply only to the exact starting SHA above. Any later commit requires a fresh exact-head CI audit.

## 3. External trust-evidence intake contract

The repository does not currently contain independently governed evidence sufficient to establish a production trust root, producer authenticity, independent builder provenance, or historical ledger provenance. The next Gate 2 step is evidence intake and verification, not fabrication of missing values.

Before any implementation may consume a production trust root, the responsible external authority must supply reviewable evidence for each item below:

1. **Accountable governance:** named legal/operational authority, root-key custodians, independent producer-key approvers, separation of duties, and documented approval/revocation procedure.
2. **Out-of-band root identity:** a documented offline root-key ceremony and a public-key fingerprint independently confirmed through an approved out-of-band channel. The private key must remain outside this repository, CI, Worker source, KV, Durable Objects, logs, browser storage, and deployment secrets.
3. **Authenticated policy distribution:** a defined read-only policy source, signed registry manifest, monotonic registry epoch/version, anti-rollback floor, and trusted-time mechanism. These values must not be arbitrary request/caller inputs.
4. **Producer identity and authorization:** producer key identity, role, cluster/genesis scope, artifact schema, validity interval, revocation status, approved source commit, and approved binary digest, all bound by the governed registry.
5. **Independent builder provenance:** authenticated attestations from separately governed builders, verifiable builder identities, source/patch/dependency/toolchain materials, and exact output binary digest. Distinct builder-name strings alone are insufficient.
6. **Historical ledger provenance:** authenticated genesis and snapshot provenance, canonical complete ledger manifest, slot ancestry/completeness, target transaction identity and ordinal, replay trace, scheduler-drain evidence, and bank-hash verification tied to the pinned Agave replay path.

Evidence intake must record the issuer, approver, issuance time, expiry, revocation/rotation process, immutable digest, verification method, and independent reviewer for each artifact. If an item is absent, unverifiable, expired, revoked, self-asserted, or supplied only by the request caller, mark it missing/untrusted and stop.

Do not put private key material or credentials into GitHub files, source, CI artifacts, logs, Cloudflare resources, or this evidence record.

## 4. Fail-closed implementation requirements

Only after the external evidence above is independently available may a later implementation phase propose a trust-provider interface. That proposal must:
- obtain the root pin, authenticated policy epoch/floor, and trusted time from the approved trust provider rather than request parameters;
- validate the complete artifact schema and recompute canonical digests before signature verification;
- verify root-signed registry policy and producer signature binding to the exact artifact digest and replay context;
- verify builder identity and signed build provenance, not caller-provided builder labels;
- verify canonical historical ledger/snapshot provenance and complete replay evidence through the concrete pinned Agave path;
- reject caller-controlled trust flags, root substitution, clock/floor rollback, expired/revoked keys, wrong role/cluster, mismatched build or artifact digest, incomplete ledger ancestry, and trace tampering;
- preserve all authenticity/evidence flags as false on every missing or failed proof; and
- keep execution `not-authorized` even when evidence verification eventually succeeds, pending a separate authorization review.

No implementation may turn synthetic fixtures, mocked adapters, passing CI, valid signatures under caller-selected keys, or provider booleans into independent trust evidence.

## 5. Gate decision

Gate 2 remains **BLOCKED** pending independently verifiable external governance and evidence.

The following remain false/unverified:
- `producerAuthenticityVerified`;
- `historicalReplayVerified`;
- `buildProvenanceVerified`;
- `signerPrivilegesVerified`;
- `writablePrivilegesVerified`;
- `routeCpiVerified`;
- `providerCompletenessVerified`;
- `deployedProgramReconciliationVerified`.

Execution remains `not-authorized`. Passing CI validates the tested code paths; it does not establish external producer identity or trust-root governance.

## 6. ABC result and next action

- **Analyze:** all seven Actions runs and their job conclusions were checked against the exact starting SHA.
- **Build:** added this documentation-only external evidence intake and acceptance gate. No runtime shortcut was safe because the independent authority and evidence are absent.
- **Check:** the recorded CI results are exact-head results; the Manual funded lifecycle and Cloudflare Preview remained skipped; no trust claim was promoted.

Next valid action: obtain the external authority's independently verifiable trust-root, producer, builder, and historical-ledger evidence. If that evidence is unavailable, continue only with fail-closed negative regression tests; do not mark Gate 2 complete.

## 7. Explicit non-actions

- Keep PR #133 Open/Draft and unmerged.
- No Preview or Production deployment.
- No Mainnet activation, signing, or transaction submission.
- No funded Devnet lifecycle.
- No Cloudflare namespace, KV, Durable Object, secret, or live-state changes.
- No Deno inspection or deployment.
- No state/data migration.
- No changes to Paper Trading or Dashboard.
