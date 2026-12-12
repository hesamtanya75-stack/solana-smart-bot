# Phase 87 — Jupiter route-plan / runtime CPI account mapping

Status: **candidate mapping implemented; producer trust, completeness, deployed-layout reconciliation, and privilege verification remain blocked**.

## Objective

Continue from the opaque Jupiter route-plan evidence binding by correlating the exact decoded Jupiter outer instruction with direct CPI frames in the pinned Agave runtime trace, then expose pinned AMM account roles as a diagnostic candidate map.

## Analyze

The prior route-plan decoder already:
- Decodes the actual serialized Jupiter v6 outer instruction bytes.
- Mints route-plan evidence only for a successfully decoded signed transaction.
- Keeps that evidence opaque through a module-private WeakSet.
- Binds the evidence to the first transaction signature, exact outer instruction index, program ID, and instruction bytes.
- Rejects caller-created copies of route-hop evidence.

Provider-parsed `getTransaction` inner instructions remain insufficient for authenticated CPI privilege observations. A structurally valid Agave trace is also not authenticated merely because it claims a pinned runtime commit and complete capture.

## Build

Added `inspectBoundJupiterRuntimeCpiFrames` to `solana-jupiter-inner-instruction-evidence.js`.

The helper:
1. Requires opaque SDK-minted route-plan evidence and checks its signature, outer index, program ID, and instruction bytes against the expected transaction binding.
2. Validates the bounded runtime trace artifact with the existing pinned-Agave structural validator.
3. Locates the exact root frame for the Jupiter outer instruction.
4. Selects only direct child AMM CPI frames whose caller frame is that Jupiter root; nested CPI descendants are not mistaken for route hops.
5. Requires an exact count and ordered match between decoded route hops, each hop's unique outer remaining-account program candidate, and the direct runtime CPI program ID.
6. Uses the pinned AMM layout manifest to expose positional account-role candidates for supported fixed layouts. Each role includes its transaction account index and the trace's raw signer/writable observations, explicitly labelled untrusted.

The first supported account-role vertical slice is the fixed Raydium CLMM `swap` layout. Unknown, optional, dynamic, ambiguous, or unsupported layouts do not receive guessed role assignments.

Added `tests/solana-jupiter-runtime-cpi-binding.test.mjs` covering:
- A signed, SDK-decoded Jupiter route and exact outer-instruction binding.
- Direct AMM child-frame matching while excluding a nested token CPI.
- Raydium CLMM discriminator and positional account-role candidate mapping.
- Caller-forged route evidence, mismatched transaction identity, broken CPI ancestry, and wrong hop-program mapping.
- Fail-closed output flags.

The Live Order Execution Simulation workflow now runs the new regression file on relevant pull requests.

## Confirm

The helper's successful result is deliberately named `route-plan-bound-runtime-cpi-candidates-untrusted`. It does **not** claim:
- Authenticated producer identity or build provenance.
- Complete runtime trace capture or complete provider metadata.
- Reconciliation of the pinned AMM manifest with deployed on-chain program data.
- Verified CPI signer privileges, including `invoke_signed` PDA derivation.
- Verified CPI writable privileges, beyond structural checks in the untrusted trace validator.
- Cryptographically verified route-to-CPI execution or a valid swap outcome.

The following remain false or non-authorizing:
- `routeCpiVerified: false`
- `providerCompletenessVerified: false`
- `signerPrivilegesVerified: false`
- `writablePrivilegesVerified: false`
- `producerAuthenticityVerified: false`
- `execution: not-authorized`

## Remaining work

1. An independently administered authenticated runtime-trace producer and trust provider with trusted time, nonce/audience binding, and rollback-resistant policy state.
2. Runtime privilege verification against the exact pinned Agave invocation semantics, including inherited signers versus `invoke_signed`, PDA seeds/bump/program binding, duplicate metas, and writable propagation.
3. Independent deployed-program/IDL reconciliation for every supported AMM layout.
4. Explicit account-group boundary contracts for dynamic and optional remaining accounts, beginning with separately tested protocol-specific layouts.
5. Exact-head CI for the final implementation commit; previous SHA results must not be reused.

## Safety disposition

This phase is read-only evidence analysis and candidate mapping. It does not build, sign, or submit a transaction. Keep PR #133 Open/Draft and unmerged. Do not run a funded Devnet lifecycle, deploy, change Cloudflare resources/secrets/live state, or enable Mainnet. Preserve Paper Trading and Dashboard. Execution remains `not-authorized`.
