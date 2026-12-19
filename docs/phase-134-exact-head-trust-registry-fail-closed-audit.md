# Phase 134 — exact-head trust registry fail-closed audit

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133
- Branch: `security/settlement-proof-ledger-enforcement`
- Audited starting head: `5fe1813a48b3c0ee211fce09a5221c0032cedd68`
- Scope: offline source/test review only; no external provider, endpoint, account, credential, persistence resource, or deployment was used.

## A — Analyze

Reviewed:
- `solana-agave-trust-registry.js`
- `tests/solana-agave-trust-registry.test.mjs`
- `solana-independent-trust-provider-contract.js`
- `tests/solana-independent-trust-provider-contract.test.mjs`
- `docs/phase-132-gate2-time-and-anti-rollback-candidate-assessment.md`
- `docs/phase-133-gate2-gate3-acceptance-and-negative-test-contract.md`

The trust-registry verifier validates a caller-injected root key, caller-supplied `nowUnixSeconds`, and caller-supplied `minimumRegistryVersion`. A valid signature and policy match therefore prove only that the supplied key verified the supplied manifest and that the caller's local constraints matched. They do not establish governed root-key custody, independent trusted time, or durable anti-rollback state.

The verifier has no independently authenticated monotonic store, no durable high-water mark, no atomic compare-and-set operation, and no restore-resistant checkpoint. A caller can lower its requested minimum version and supply a time value that makes an old but correctly signed registry appear current. Such a result must remain explicitly untrusted.

## B — Build

The trust-registry result contract now explicitly includes:
- `trustedTimeVerified: false`
- `antiRollbackStateVerified: false`

These values are returned both for successful signature/policy matches and for fail-closed results. The existing stale-registry regression test asserts both flags remain false even when a caller lowers the minimum version and supplies an old time.

An additional regression test asserts that digest tampering, malformed expected floors, and malformed signature envelopes all preserve:
- `trustedTimeVerified: false`
- `antiRollbackStateVerified: false`
- `producerAuthenticityVerified: false`
- `historicalReplayVerified: false`
- `execution: "not-authorized"`

This is a verifier-boundary regression only. It is not a Spanner implementation, a durable-store simulation, or proof of independent trust.

## C — Check and decision

The test workflow already includes `tests/solana-agave-trust-registry.test.mjs` and checks out the exact PR head before running tests. This phase also adds this audit document to that workflow's path filter so future edits to the audit trigger the bounded regression workflow.

Gate decisions remain unchanged:
- Gate 2 trusted time: **BLOCKED** — no accepted independent NTS trust bootstrap or verifier integration.
- Gate 3 anti-rollback: **BLOCKED** — no independent store operator evidence, authenticated workload identity, atomic monotonic transaction, or restore-resistant checkpoint.
- Producer authenticity and historical replay trust remain unverified.
- Execution remains `not-authorized`.

## Explicit safety boundary

- Keep PR #133 Open / Draft / Unmerged.
- No Preview or Production deployment.
- No Mainnet trading, signing, or transaction submission.
- No funded Devnet lifecycle.
- No Cloudflare namespace, KV, Durable Object, secret, or live-state changes.
- No Deno inspection or deployment.
- No state/data migration.
- No trust-flag promotion.
- Paper Trading and Dashboard remain untouched.
