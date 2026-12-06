# Phase 86 — Runtime CPI privilege evidence contract

Status: **design contract only; implementation and authenticated privilege verification remain open**.

## Objective

Define the evidence required before a runtime CPI trace may make signer or writable privilege claims. A structurally valid trace is not, by itself, an authenticated trace. Do not promote caller-supplied fields, provider-parsed inner instructions, message-level privileges, or IDL expectations into proof of effective invocation privileges.

## Evidence binding

A candidate evidence bundle must bind:
- Cluster genesis hash and finalized transaction signature, slot, blockhash, and transaction index.
- Canonical serialized transaction bytes and SDK-decoded account-key list, including address lookup table resolution at the relevant bank context.
- Exact compiled outer instruction index, program ID, instruction data bytes, and ordered account indexes.
- Every runtime frame's trace index, caller frame, top-level instruction index, stack height, program ID, instruction data, and ordered account metas.
- For each account meta, transaction-account index, public key, and effective signer/writable observations captured from the live pinned Agave instruction context.
- Pinned Agave source commit, patch digest, build materials, executable digest, capture configuration, and replay input identity.

Duplicate account positions must remain distinct. Account indexes must resolve consistently to the canonical transaction account-key list. CPI ancestry must be derived from runtime frame parent links, not inferred from chronological ordering or provider-parsed inner-instruction arrays.

## Privilege semantics

1. **Message-level privileges** describe the transaction message and are not equivalent to effective privileges for a particular CPI invocation.
2. **Writable privilege** must be checked against the exact caller frame and runtime's account privilege propagation semantics. A child must not gain writable access that the runtime would not permit.
3. **Signer privilege** must not be accepted merely because a child frame reports isSigner=true. The verifier must establish whether the signer was inherited from the transaction message or introduced by invoke_signed, and bind the latter to the invoking program, seed/bump derivation, derived PDA, and runtime-observed signer result.
4. Missing, ambiguous, incomplete, or unsupported privilege evidence must fail closed. No defaulting absent fields to false or inheriting privileges by guesswork.
5. Runtime capture errors, truncated traces, unknown frame relationships, unsupported instruction-context behavior, and mismatched transaction identities invalidate the bundle.

## Producer and replay trust gate

The producer must be authenticated independently of the artifact it emits. Required evidence includes an independently governed producer identity, authenticated build provenance for the pinned Agave binary and patch, a trusted capture environment, and replay input provenance. A self-reported runtime commit, digest, signature field, or CI result is not an independent trust anchor.

The verifier must consume a verifier-owned nonce/audience and trusted-time policy, reject replayed or stale evidence, and consult an externally administered monotonic anti-rollback state source. Repository constants, Worker KV, Durable Objects, CI variables, and mock registries are not acceptable trust authorities.

Until the independent producer and replay trust gates are implemented, output flags must remain:
- signerPrivilegesVerified: false
- writablePrivilegesVerified: false
- producerAuthenticityVerified: false
- historicalReplayVerified: false
- routeCpiVerified: false
- execution: "not-authorized"

## Required regression matrix

- Inherited message signer versus PDA signer introduced through invoke_signed.
- Valid and invalid PDA derivations, including wrong invoking program, seed bytes, bump, and derived address.
- Duplicate account metas and repeated transaction-account indexes without collapsing instruction-local positions.
- Writable privilege propagation across nested CPI frames and attempted escalation.
- Nested invocations, multiple top-level instructions, repeated program IDs, and ambiguous route-hop candidates.
- Missing, reordered, truncated, duplicated, or conflicting frames and capture errors.
- Legacy and versioned transactions with address lookup tables, including unavailable or mismatched lookup evidence.
- Wrong transaction signature, slot, blockhash, transaction index, genesis hash, runtime binary, patch digest, or replay input.
- Unauthenticated producer, stale trusted time, nonce replay, anti-rollback regression, and trust-provider outage.
- Deterministic replay: independently reproduce the same ordered trace from the same authenticated replay inputs.

## Completion criteria

Phase 86 may be marked complete only when the runtime capture implementation, independent producer authentication, privilege semantics verifier, replay integration, regression matrix, and exact-head CI evidence are all present. A documentation-only contract or green structural-schema tests do not complete this phase.

## Safety disposition

This phase does not authorize signing, transaction submission, Mainnet activation, Production deployment, funded Devnet execution, merge, Cloudflare resource/secret/state mutation, or live-state migration. Keep PR #133 Open/Draft and preserve execution: not-authorized.