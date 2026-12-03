# Authenticated historical token-account evidence composition

## Purpose

`authenticated-historical-token-account-state-evidence.mjs` composes the signed capture-manifest verifier with `validateHistoricalTokenAccountStateEvidence()`. The original structural validator remains unchanged and continues to return `verified: false` for standalone evidence.

## Binding contract

The composition accepts three separate inputs: historical account-state evidence, a signed capture manifest, and verifier-owned trust anchors. It authenticates the manifest first. It then requires exact equality for:

- Transaction signature
- Transaction slot
- Transaction index
- Transaction blockhash
- Capture stream ID
- Evidence rooted slot and blockhash versus the final rooted-chain checkpoint in the signed manifest

Only after those bindings match does it call the existing structural validator with the authenticated transaction identity. Account-state digest checks, token-program owner checks, write ordering, and post-state consistency must all pass.

If account evidence is structurally invalid after the manifest was authenticated, the result accurately preserves `operatorAttestationAuthenticated: true` while reporting `structuralValidation: false`. A binding mismatch rejects the combined evidence and never claims global verification.

## Deliberate non-claims

A successful composition returns:

- `operatorAttestationAuthenticated: true`
- `rootedSlotContinuityVerified: true`
- `structuralValidation: true`
- `verified: false`

This is an authenticated operator attestation combined with structurally consistent account evidence. It is **not** independent proof that the Geyser provider captured every validator event, that the root anchor is canonical, that event-range digest matches a retained event log, or that account writes are independently correlated with finalized ledger execution. No settlement, principal, native-cost, CPI, coordinator, or live-trading gate is changed.

## Regression coverage

`tests/authenticated-historical-token-account-state-evidence.test.mjs` covers a successful join and rejects transaction-signature mismatch, blockhash mismatch, stream/rooted-tip mismatch, caller-expected transaction mismatch, structurally invalid account evidence, and an unpinned operator.

No Worker route or scheduled handler calls this composition yet. It is an isolated verification API pending exact-head CI and later source/data provenance work. No merge, deployment, signing, submission, Mainnet activation, or live-state mutation is included.


## Descriptor-snapshot hardening — 2026-12-01

The composite authenticated-evidence verifier now snapshots all four caller inputs (historical account evidence, signed manifest, verifier trust anchors, and expected transaction binding) from own data descriptors before joining them. It does not use ordinary property reads to retrieve values after descriptor inspection, preventing Proxy `get` traps from substituting a different transaction, operator pin, or caller expectation between validation steps.

The bounded snapshot rejects accessors, hidden/decorated fields, sparse/decorated arrays, non-plain records, unsupported values, excessive nesting, and oversized input structures. Throwing reflection traps produce a stable `authenticated-evidence-input-inspection-failed` rejection.

Regression tests cover spoofing `get` traps on all four top-level inputs and a throwing `ownKeys` trap. This is input-consistency hardening only. The composite result remains `verified: false`; operator attestation and structural consistency do not prove validator event completeness, canonical rooted ledger history, or historical account-state provenance.

Tests are added but are not claimed to have executed until exact-head CI reports results. No Worker binding, cursor, Durable Object, Cloudflare resource, or production configuration was changed.


## Authenticated SPL observation input-size bound — 2026-12-03

The decoded classic-SPL observation wrapper now applies a 4 MiB aggregate UTF-8 string-data ceiling while taking its own descriptor-based snapshot, before manifest authentication and token-account decoding. This complements the existing node, depth, array-length, accessor, and plain-record limits and prevents one or several oversized strings from consuming unbounded memory at this boundary. A regression test exercises an oversized provider identifier and confirms fail-closed rejection. This is input-resource hardening only; the result remains an operator-attested, structurally decoded observation with `verified: false`, not independent historical ledger proof.
