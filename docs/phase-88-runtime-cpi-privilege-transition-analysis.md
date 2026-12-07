# Phase 88 — Runtime CPI privilege transition analysis

Status: **transition classification implemented; privilege authenticity and verification remain blocked**.

## A — Analyze

The pinned Agave trace patch records effective `is_signer` and `is_writable` observations from each runtime instruction context. The bounded trace validator already:
- Binds the root frame to the exact SDK-decoded outer instruction.
- Preserves duplicate account positions.
- Requires each CPI account index/key to exist in its caller frame.
- Rejects writable privilege escalation.
- Allows a child signer observation not present in the parent, because Solana `invoke_signed` can introduce a PDA signer.

However, the trace schema does not include the signer seed groups, bump, invoking program derivation, derived PDA address, or an independently authenticated runtime producer. Therefore a signer transition from false to true cannot be proven to be a valid `invoke_signed`; it may be an unverified observation or a fabricated trace claim.

## B — Build

Added `analyzeRuntimeCpiPrivilegeTransitions({ artifact, expected })` to `solana-runtime-cpi-trace-evidence.js`.

For every CPI account position, the analyzer:
1. Re-validates the bounded runtime artifact and transaction binding.
2. Matches child accounts to caller accounts by transaction account index and public key.
3. Preserves duplicate account positions instead of collapsing them.
4. Classifies signer observations as inherited, absent, or `invoke-signed-or-unverified-signer-escalation`.
5. Classifies writable observations as within-caller or restricted, while failing closed on writable escalation.
6. Keeps all observations explicitly untrusted.

The Jupiter route/CPI binder now attaches the corresponding privilege transition records to each ordered AMM hop. It exposes a count of potential invoke-signed transitions but does not claim that those transitions are valid PDA signatures.

Regression coverage was added for:
- Inherited signer observations.
- PDA signer candidates distinct from inherited signers.
- Duplicate CPI account positions.
- Writable escalation rejection.
- Jupiter hop-level transition attachment.

The existing Live Order Execution Simulation workflow already includes both the runtime trace and Jupiter CPI regression suites, so these tests run together on relevant PR heads.

## C — Confirm / limits

The analysis output is diagnostic and untrusted. It does not authenticate the producer or prove runtime completeness. It does not verify PDA derivation, signer privilege authenticity, writable privilege authenticity, historical replay, or provider completeness.

The following remain false:
- `signerPrivilegesVerified: false`
- `writablePrivilegesVerified: false`
- `invokeSignedDerivationsVerified: false`
- `producerAuthenticityVerified: false`
- `historicalReplayVerified: false`
- `routeCpiVerified: false`
- `execution: not-authorized`

## Required follow-on work

1. Extend the pinned Agave instrumentation at the actual `invoke_signed` boundary to record the invoking program ID, ordered signer seed groups, bump/derived addresses, and the runtime's resulting signer privilege decision. The evidence must be captured from runtime-owned invocation state, not caller-supplied claims.
2. Add independent test vectors for valid/invalid PDA derivations, wrong invoking program, altered seed order/bytes, wrong bump, duplicate signer metas, and nested CPI propagation.
3. Bind trace capture to authenticated producer build provenance and independently administered nonce, audience, trusted time, and anti-rollback policy.
4. Verify writable propagation against the exact pinned runtime implementation, including duplicate account metas and nested invocations.
5. Run exact-head CI after all changes; do not reuse older SHA results.

## Safety disposition

Read-only diagnostics only. No transaction signing, submission, Mainnet activation, Production deployment, merge, funded Devnet lifecycle, Cloudflare resource/secret/state mutation, or live-state migration. Keep PR #133 Open/Draft, preserve Paper Trading and Dashboard, and keep `execution: not-authorized`.
