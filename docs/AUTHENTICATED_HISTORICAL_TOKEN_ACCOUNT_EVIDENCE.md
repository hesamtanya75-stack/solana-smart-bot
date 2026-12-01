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
