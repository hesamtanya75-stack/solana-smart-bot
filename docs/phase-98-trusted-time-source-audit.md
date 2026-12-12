# Phase 98 — trusted-time source and validity-window audit

Status: **source audit complete; independently trusted time is not implemented.** This phase audits the exact PR #133 head `3e8f3411071464bac195195719ae0c2e68edd965`. It does not provision a clock, endpoint, credential, secret, or runtime binding.

## A — Analyze: exact source findings

Reviewed:

- `solana-independent-trust-provider-contract.js`
- `solana-agave-trust-registry.js`
- `solana-agave-artifact-attestation.js`
- `solana-agave-replay-attestation.js`
- `tests/solana-agave-trust-registry.test.mjs`
- `tests/solana-agave-artifact-attestation.test.mjs`
- `tests/solana-independent-trust-provider-contract.test.mjs`
- `docs/phase-80-authenticated-provider-envelope-design.md`

### 1. Current time is caller supplied at every policy-verification layer

- The policy snapshot contract requires `expected.nowUnixSeconds` and uses it to compare `activatedAt` / `expiresAt`.
- The producer registry requires `expected.nowUnixSeconds` and uses it for manifest issue/expiry and producer-key not-before/not-after checks.
- The artifact-attestation entry point accepts `nowUnixSeconds` and forwards it to the registry verifier.
- The replay-signature primitive does not establish time trust; it verifies a signature over canonical payload bytes under a supplied key map.

These comparisons can enforce a caller-selected validity window, but cannot prove that the supplied time is current, independently sourced, monotonic, or resistant to rollback. The repository contains no trusted-time client or independently governed time identity wired into these verification paths.

### 2. Existing tests preserve the fail-closed boundary

- The trust-provider contract tests assert that even a structurally valid snapshot has `trustedTimeVerified: false` and `execution: not-authorized`.
- Registry tests assert signature/policy checks do not set producer authenticity and do not authorize execution.
- Artifact-attestation tests include a caller-controlled root/floor/clock regression and assert forged evidence is not promoted to producer authenticity or execution authorization.

The tests validate safe rejection and correct non-promotion. They are not evidence that a trusted clock exists.

## B — Build disposition

No safe implementation can be made from repository-local time values alone. Do not replace the caller timestamp with `Date.now()` or a Worker host clock and label it trusted; neither establishes independent identity, integrity, freshness, holdover, or rollback resistance.

Before a trusted-time adapter can be implemented, an independent operator must provide:

1. Time-source operator identity and independence evidence.
2. Authenticated endpoint/workload identity and out-of-band trust bootstrap.
3. Signed or otherwise cryptographically authenticated time responses bound to verifier-generated nonce and exact audience.
4. Defined maximum skew, freshness, response lifetime, holdover, availability, and failure policy.
5. Rollback, replay, stale/future response, inconsistent-source, and outage test vectors.
6. Evidence that the verifier—not caller, Worker request, provider payload, RPC endpoint, or artifact producer—selects and validates the time source.

Until those inputs are independently supplied and reviewed, all time-dependent checks remain caller-relative and `trustedTimeVerified` must remain false. No new code path may convert a timestamp, test fixture, local clock, or CI value into a trust assertion.

## C — Confirm and safety

The exact-head GitHub Actions run set on `3e8f3411071464bac195195719ae0c2e68edd965` completed with all seven workflows successful except the safety-gated Cloudflare Preview workflow was skipped; the Manual funded Devnet workflow succeeded with explicit confirmation and funded lifecycle jobs skipped. These results are repository-local tests and non-deploying validation only.

PR #133 remains Open/Draft/unmerged. No merge, Production/Preview deployment, Mainnet activation, signing, transaction submission, funded Devnet lifecycle, Cloudflare resource/secret/state mutation, or live-state migration occurred. Deno is outside this workstream and was not inspected.
