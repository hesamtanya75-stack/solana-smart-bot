# Phase 60 — CPI to Route-Hop Attribution Audit

Audit baseline: PR #133 head `600395683e6bfbbe993aa0dcd8ee4eb8c59bd60f`.

## A — Audit findings

### 1. Program-ID matching is candidate evidence only

`inspectJupiterInnerInstructionPrograms` matches observed inner-instruction program IDs against the caller-provided `routeHops` list. A program-ID match cannot identify which invocation belongs to which route hop when a route repeats a venue/program or when multiple route variants share one deployed program ID.

The implementation correctly labels these observations as unbound candidates and keeps `routeCpiVerified: false`.

### 2. Invocation ancestry is derived but not used for attribution

The inspector derives parent relationships from provider stack-height metadata. Those parent links are diagnostic only; the current route-hop matching does not use them to establish an AMM invocation boundary or correlate descendants with one route hop.

Stack height is not itself proof of route-hop identity, account privileges, or provider completeness.

### 3. Route-hop input is not independently bound to the Jupiter outer instruction

The inspector accepts `routeHops` as caller-supplied metadata. It validates hop ordering and AMM labels, but does not prove that this list is the route plan encoded in the selected outer Jupiter instruction or that its order matches actual AMM invocations.

A future implementation must bind the route plan to independently decoded outer-instruction bytes and preserve an explicit distinction between supplied, observed, candidate, and verified evidence.

### 4. Quote output is not a route-plan evidence source

`fetchJupiterQuote` returns mint/amount and limited provider metadata, but its output does not preserve a normalized route-hop plan for later independent comparison. Its evidence class remains `provider-response-unverified`, correctly preventing it from becoming trusted execution evidence.

### 5. Pinned AMM layouts are not deployed-program proof

The inner inspector currently performs a positional diagnostic for Raydium CLMM only. The offline manifest contains additional AMM layouts, but their pinned source snapshots have not been reconciled against deployed program data. A matching discriminator/account count is not enough to authenticate a CPI-to-hop mapping.

### 6. Account privilege evidence remains unavailable

Phase 59 explicitly marks per-CPI signer/writable privilege evidence as unavailable from provider-parsed inner instructions. Phase 60 must preserve that limitation. Neither outer transaction privileges nor caller-supplied IDL metadata may be promoted into per-CPI privilege proof.

## Required Build criteria

- Bind route-hop metadata to the exact selected Jupiter outer instruction and independently decoded route-plan data.
- Model invocation ancestry without treating stack height alone as hop identity.
- Detect repeated program IDs, repeated venues, nested CPIs, unsupported route variants, and ambiguous CPI-to-hop mappings.
- Require exact instruction discriminator and bounded account-layout evidence before reporting a candidate match.
- Keep unresolved, unsupported, incomplete, or ambiguous cases explicitly unverified and fail closed.
- Add regression tests for forged route plans, duplicate AMM programs, reordered hops, nested CPI descendants, missing metadata, and account-layout mismatches.
- Preserve `routeCpiVerified: false` and `execution: not-authorized` until every required evidence source is independently bound and reconciled.

## Safety and release constraints

Do not merge PR #133. Do not production-deploy. Do not enable Mainnet trading, signing, or submission. Do not modify Cloudflare, KV, Durable Objects, secrets, or live state. Keep `funded-devnet-lifecycle` and `require-explicit-confirmation` skipped. Preserve Paper Trading and Dashboard.

Phase 60 is not complete by this audit document. Build and Confirm require implementation evidence and exact-final-SHA CI.


## B — Build implementation (candidate-only)

The inner-instruction inspector now derives a conservative sequential candidate map from AMM invocations that are direct children of the selected Jupiter outer instruction (`stackHeight === 2`).

The helper:
- requires complete, valid stack-height ancestry metadata;
- excludes nested AMM calls (for example, an AMM's own token-program CPI) from the direct-hop sequence;
- requires the number of recognized direct AMM invocations to equal the supplied route-hop count;
- requires each direct AMM program ID to match the corresponding route-hop allowlist entry in sequence;
- rejects unsupported route families, count mismatches, incomplete stack metadata, and order/program mismatches without emitting partial matches.

Each returned mapping is explicitly labeled `sequential-direct-cpi-candidate-only`. The result records `sourceBinding: caller-supplied-route-hop-metadata`, `routeCpiVerified: false`, and `providerCompletenessVerified: false`. This is diagnostic candidate evidence, not proof that the caller's route plan is authentic, that the RPC provider returned complete metadata, or that every route hop has been reconciled. It does not establish CPI signer/writable privileges or authorize execution.

Regression tests cover repeated same-program hops, nested AMM invocations, order/program mismatch, direct-invocation count mismatch, incomplete stack metadata, and unsupported AMM variants.
