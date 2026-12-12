# Phase 121 — Gate 2 Default Inspector to Simulation Readiness Audit

## Scope

Read-only audit of the current PR #133 head after Phase 120. Focus: whether the default SDK transaction inspector can produce the semantic-completeness proof required by the unsigned simulation gate, and whether existing positive simulation tests demonstrate a real end-to-end path.

Audited:
- `solana-sdk-transaction-inspector.js`
- `jupiter-swap-build-client.js`
- `solana-execution-simulator.js`
- `tests/jupiter-swap-build-client.test.mjs`
- `tests/solana-execution-simulator.test.mjs`
- `solana-jupiter-inner-instruction-evidence.js`
- `docs/phase-87-jupiter-route-plan-runtime-cpi-mapping.md`

## A — Findings

### 1. Default transaction inspector is deliberately non-complete

The SDK inspector derives `semanticVerification` as:
- `partial` when no unsupported instructions remain.
- `incomplete` when unsupported instructions remain.

The Jupiter route decoder also explicitly leaves AMM route-hop verification unverified and marks remaining AMM account groups unassigned until a pinned protocol-specific layout exists. The inner-instruction evidence helper describes provider-parsed inner instructions as diagnostic-only and states that per-CPI signer/writable privileges are unavailable from that evidence source.

The audited default inspector therefore does not produce `semanticVerification: "complete"` for the supported Jupiter route path.

### 2. Builder correctly preserves the incomplete classification

`prepareUnsignedJupiterSwap` returns the SDK inspection result and propagates its semantic classification. It explicitly retains:
- `quoteEvidenceClass: "provider-response-unverified"`
- `transactionInspectionClass: "decoded-structural-only"` or `"finalized-account-state-bound-structural-only"`
- `execution: "not-authorized"`
- `signed: false`
- `submitted: false`

The builder test asserts the ordinary prepared transaction returns `semanticVerification: "incomplete"`. This is a meaningful fail-closed assertion, not a successful trusted-swap proof.

### 3. Simulator gate is fail-closed, but positive tests inject synthetic inspection output

`simulateUnsignedSwap` requires the inspection adapter to return `semanticVerification === "complete"` before it calls the read-only simulation RPC.

The positive simulator tests supply an injected `inspectUnsignedTransaction` callback returning a hand-built object with `semanticVerification: "complete"`. Those tests validate the simulator's gate and RPC configuration behavior, but do not prove that the real default SDK inspector can produce a complete semantic result for a Jupiter transaction.

Consequently, the real default-inspector-to-simulation positive path remains unavailable on the audited evidence. Do not treat the synthetic callback fixture as proof of semantic verification.

### 4. Remaining proof gaps

Before Gate 2 can be considered ready, the project needs independently verifiable evidence for at least:
- Provider completeness and authenticity for the quote/build response and finalized transaction metadata.
- Exact route-plan-to-CPI binding for every supported AMM route, not merely program-ID presence or candidate ordering.
- Deployed AMM program/IDL/layout reconciliation, including dynamic and optional account groups.
- CPI signer and writable privilege semantics, including `invoke_signed`, PDA derivation, duplicate account metas, and privilege propagation, from an authenticated pinned runtime trace.
- Token-account ownership/mint/amount state binding and exact input debit/output credit semantics for all supported route variants.
- A positive test that uses the real default inspector and independently verified evidence, not a synthetic `complete` object.

## B — Disposition

**Gate 2 remains INCOMPLETE / NOT READY.**

Unsigned Buy/Sell construction and fail-closed simulation guardrails exist, but the default inspector-to-simulation success path and complete trusted Jupiter/AMM semantic verification are not established.

No safe code-only change is justified by this audit. Do not weaken the `complete` requirement, alter the default inspector to emit `complete` without evidence, or promote caller-provided/synthetic inspection results into trusted proof.

Keep:
- `execution: "not-authorized"`
- `signed: false`
- `submitted: false`
- all five trust gates blocked until their independent evidence requirements are satisfied.

## C — Safety

Documentation-only. No source or test code, endpoint, credential, key, secret, Cloudflare resource, or live state changed. No signing, transaction submission, funded Devnet lifecycle, Preview/Production deployment, or Mainnet action occurred. PR #133 remains Draft/Open/unmerged. Paper Trading and Dashboard remain untouched. Deno is outside this workstream and was not inspected.
