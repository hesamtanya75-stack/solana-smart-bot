# Phase 130 — Exact-Head Gate 2 and Settlement Source Audit

Date: 2026-12-08

Repository: `hesamtanya75-stack/solana-smart-bot`
PR: #133 (keep Open / Draft / Unmerged)
Branch: `security/settlement-proof-ledger-enforcement`
Base: `security/finalized-swap-balance-delta-proof`
Audited head: `beb1d219e7821befac17597fbab04963214f99e2`
Prior audit: `docs/phase-129-exact-head-ci-and-five-gate-readiness-audit.md`

## 1. Scope and exact-head identity

The branch was compared directly with the audited commit. GitHub reports `identical`, with zero commits ahead or behind. PR #133 was returned as Open and Draft.

This phase is a documentation-only source audit. No runtime code, tests, trust flags, keys, endpoints, secrets, deployment configuration, Cloudflare resources, or live state are changed.

## 2. Exact-head GitHub Actions

All seven pull-request workflow runs associated with the audited SHA are completed:

| Workflow | Conclusion |
| --- | --- |
| Agave Historical Replay Evidence Tests | success |
| Live Order Execution Simulation Tests | success |
| Live Order Policy Tests | success |
| Live Order Reconciliation Tests | success |
| Worker state initialization tests | success |
| Manual funded Devnet lifecycle | success |
| Cloudflare Worker Preview | skipped |

The execution-simulation workflow's two jobs both succeeded. The unsigned transaction simulation reported 194/194 tests passed. The pinned Agave runtime job completed compile and regression steps, including direct/nested/failed-CPI invoke_signed, opt-in trace capture, bounded Runtime Sink, Scheduler completion sink, and Local Ledger replay capture. The Local Ledger replay tests reported 2 passed, 0 failed.

The Manual funded Devnet workflow conclusion of `success` does not mean a funded lifecycle ran: its `funded-devnet-lifecycle` and `require-explicit-confirmation` jobs were skipped. Cloudflare Worker Preview was skipped; no Preview deployment occurred. No deployment was performed.

The combined commit status still reports `deploy/hesamtanya75-stack/solana-smart-bot-17` as `failure`, an external Deno deployment context. It is not a GitHub Actions test failure. Deno was not inspected or changed.

## 3. Gate 2 source audit

### 3.1 Provider policy snapshot

`solana-independent-trust-provider-contract.js` validates a strict snapshot schema, canonical digest, caller-requested identity/purpose/environment/cluster bindings, policy and registry floors, anti-rollback sequence, validity window, revocation, and emergency-deny fields.

The expected bindings explicitly include caller-supplied `minimumPolicyVersion`, `minimumRegistryVersion`, `minimumAntiRollbackSequence`, and `nowUnixSeconds`. The module documentation states that these inputs cannot authenticate the provider, establish trusted time, or prove durable anti-rollback. Even a structurally valid snapshot returns:
- `providerIdentityAuthenticated: false`
- `policyAuthenticityVerified: false`
- `trustedTimeVerified: false`
- `antiRollbackStateVerified: false`
- `producerAuthenticityVerified: false`
- `historicalReplayVerified: false`
- `execution: not-authorized`

### 3.2 Producer registry

`solana-agave-trust-registry.js` verifies canonical manifest digest and Ed25519 signature, producer key policy, role, cluster, artifact schema, Agave commit, binary digest, expiry, and revocation. However, root public key, minimum registry version, and current time are injected by the caller. Its successful result explicitly labels the registry as an untrusted policy match and leaves producer authenticity and historical replay false.

### 3.3 Gate decision

Gate 2 remains **BLOCKED**. No independently authenticated trusted-time authority or external durable atomic compare-and-set anti-rollback high-water-mark service is established in the audited source/evidence. Do not replace these dependencies with Worker time, `Date.now()`, CI timestamps, RPC block time, repository constants, KV/DO state, or caller inputs. No trust flag is promoted.

## 4. Settlement and ledger source audit

### 4.1 Finalized transaction fetch

`solana-swap-settlement.js` requests `getTransaction` at `finalized` commitment, validates a public HTTPS RPC URL, rejects redirects, applies a timeout and bounded response reading, and checks JSON-RPC version/request ID/envelope. The finalized transaction slot must match the finalized signature-status slot.

### 4.2 Balance-delta verification

The settlement verifier binds the transaction primary signature, finalized slot, expected owner, token mints, exact input debit, minimum output credit, and optional maximum fee. It validates account-index references, owner/mint identity, duplicate token rows, decimals, and atomic amount strings.

The verifier deliberately describes its evidence as `provider-parsed-finalized-transaction-delta`. It explicitly returns:
- `providerCompletenessVerified: false`
- `accountOwnershipCryptographicallyVerified: false`
- `swapInstructionVerified: false`
- `execution: not-authorized`

Its proof scope is owner/mint balance deltas only; it does not prove provider completeness, swap-program execution, or CPI route semantics. This limitation is intentional and must remain visible.

### 4.3 Ledger commit boundary

`live-order-ledger.js` requires a stored settlement binding for reconciliation, reserves reconciliation attempts transactionally, validates the global signature reservation, and rechecks the stored order version/status/signature inside the final transaction before committing a terminal state. A `confirmed` transition requires the finalized transaction proof and matching slot. The lifecycle validates and preserves the immutable settlement binding/proof.

The inspected ledger uses an injected local clock for cooldown/attempt timestamps; this is not a trusted-time authority and must not be promoted to Gate 2 evidence. The test storage adapter is a serialized mock and is not proof of the production Durable Object runtime.

## 5. Test evidence and limits

Settlement tests cover BUY and SELL directionality, minimum output, exact input debit, newly created output accounts, signer presence, signature/slot/error mismatches, malformed/duplicate token rows, mint/owner changes, invalid account indexes, missing metadata, and bounded finalized RPC envelope behavior.

Trust-provider and registry tests explicitly verify that caller-selected root keys and caller-controlled clock/floor inputs can at most yield untrusted structural/signature-policy results. These tests support the blocked disposition; they do not create an external trust anchor.

## 6. ABC result

- **Analyze:** exact branch/head identity confirmed; PR #133 Open/Draft; all seven workflow conclusions checked; Gate 2 and settlement source/tests reviewed.
- **Build:** recorded this documentation-only audit. No runtime fix is justified without independently governed external evidence; weakening the fail-closed checks would be unsafe.
- **Check:** six workflows succeeded and Preview was skipped; funded Devnet lifecycle jobs were skipped; external Deno status remains separate; settlement remains provider-parsed; Gate 2 remains BLOCKED; execution remains `not-authorized`.

## 7. Explicit non-actions

- Keep PR #133 Open / Draft / Unmerged.
- No Preview or Production deployment.
- No Mainnet activation, signing, or transaction submission.
- No funded Devnet lifecycle.
- No Cloudflare namespace, KV, Durable Object, secret, or live-state changes.
- No Deno inspection or deployment.
- No state/data migration.
- No changes to Paper Trading or Dashboard.
- Keep Gate 2 BLOCKED, all unproven trust flags false, and execution `not-authorized`.
