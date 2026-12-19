# Phase 116 — exact-head Gate 2 trusted-time reassessment

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133
- Branch: `security/settlement-proof-ledger-enforcement`
- Exact head reviewed: `ee549380e76e7ca734ebbd048808a7aece63e08c`
- Status: **Gate 2 BLOCKED — no independently authenticated trusted-time source is implemented or evidenced in the reviewed repository tree.**
- Scope: read-only source/tree review and documentation-only checkpoint. No runtime, endpoint, credential, secret, key, resource, or state changes.

## A — Exact-head source findings

Re-read at the exact head:

- `solana-independent-trust-provider-contract.js`
- `solana-agave-trust-registry.js`
- `solana-agave-artifact-attestation.js`
- `solana-agave-replay-attestation.js`
- `tests/solana-independent-trust-provider-contract.test.mjs`
- `docs/phase-98-trusted-time-source-audit.md`
- `docs/phase-114-five-gate-external-evidence-intake-matrix.md`

The earlier Phase 98 audit identified caller-supplied time. The exact-head re-review confirms that boundary remains unchanged:

1. The policy snapshot validator requires `expected.nowUnixSeconds` and uses it to compare `activatedAt` and `expiresAt`.
2. The producer registry verifier requires `expected.nowUnixSeconds` and uses it for manifest validity and producer-key validity intervals.
3. The artifact-attestation entry point accepts `nowUnixSeconds` from its caller and forwards it to the registry verifier.
4. The detached replay-signature primitive verifies canonical payload signatures under a supplied key map; it does not establish trusted time.
5. The repository tree contains no independently authenticated trusted-time client wired into these verification paths.

These checks enforce a caller-selected validity window only. They do not prove that the supplied instant is current, independently sourced, authenticated, fresh, monotonic, or rollback-resistant.

The structural-contract tests explicitly assert `trustedTimeVerified: false` and `execution: "not-authorized"` even when a snapshot is structurally valid. Those tests preserve the fail-closed boundary; they are not evidence of an external clock.

## B — Required independent evidence

Before Gate 2 can be reconsidered, an independent operator must supply verifiable evidence for:

1. Time-source operator identity, governance, ownership, and separation from the application, provider, caller, Worker host, RPC provider, CI, and artifact producer.
2. Authenticated endpoint and peer/workload identity with out-of-band trust bootstrap and key/certificate lifecycle.
3. Cryptographically authenticated time responses bound to a verifier-generated unpredictable nonce and exact audience.
4. Defined maximum skew, freshness, response lifetime, holdover, availability, multi-source disagreement, and outage policy.
5. Independently reproducible vectors for stale, future, replayed, inconsistent, rolled-back, unavailable, and compromised time responses.
6. Evidence that the verifier—not a caller or provider payload—selects the time authority and validates its response.

Do not substitute `Date.now()`, host/Worker clock, RPC block time, artifact issue time, build timestamp, CI timestamp, or caller-provided `nowUnixSeconds`. Do not invent an endpoint, identity, credential, trust root, or fixture represented as operational trust.

## C — Disposition

Until the independent evidence is supplied and reviewed:

- Gate 2: **BLOCKED**
- `trustedTimeVerified: false`
- `execution: "not-authorized"`

Gate 2 does not promote Gate 1, Gate 3, Gate 4, or Gate 5. Their independent evidence requirements remain separate. Green repository CI cannot promote any trust flag.

## D — Exact-head CI and safety

GitHub Actions check-runs queried for exact head `ee549380e76e7ca734ebbd048808a7aece63e08c`:

- 8 check-runs: **success**.
- 5 check-runs: **skipped**.
- 0 check-runs: in progress or failure.

The skipped checks include isolated Preview publication, cleanup, explicit-confirmation, and funded Devnet lifecycle. In the Manual funded Devnet lifecycle workflow, the workflow completed successfully while both `require-explicit-confirmation` and `funded-devnet-lifecycle` jobs were skipped. No funded Devnet lifecycle ran. Cloudflare Worker Preview was skipped; no Preview publication or deployment occurred.

PR #133 remains Open/Draft/unmerged. This checkpoint is documentation-only. No merge, Production/Preview deployment, Mainnet activation, signing, transaction submission, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret/state mutation, or live-state migration is performed or authorized. Paper Trading and Dashboard remain untouched.
