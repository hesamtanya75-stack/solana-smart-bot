# Phase 90 — Runtime CPI evidence envelope and verifier-context binding

Status: **canonical detached-signature envelope verifier implemented; signature validity remains distinct from producer trust and replay authenticity**.

## A — Analyze

Phase 89 added runtime-owned evidence for PDA signer authorization at the pinned Agave CPI privilege gate. The runtime frame now carries the caller program, callee program, canonical transaction account index, and PDA signer public key accepted by the runtime.

A trace artifact still cannot authenticate itself. A SHA-256 digest only detects payload changes; an Ed25519 signature only proves that the supplied private key signed the canonical payload. If the public key registry is caller-selected or the key is self-generated in the same untrusted execution, neither fact authenticates the runtime producer.

A detached signature also needs to be bound to the exact expected transaction and the verifier's current request context. Otherwise a valid signed artifact can be replayed for a different transaction, offline runner, or verifier session.

## B — Build

Added `verifyAgaveRuntimeCpiEvidenceAttestation` to `solana-runtime-cpi-trace-evidence.js`.

The verifier:
1. Re-runs the bounded runtime trace and SDK-decoded transaction binding validator.
2. Requires an exact plain verifier-context object with a 32-byte lowercase-hex nonce and bounded audience identifier.
3. Requires the artifact's claimed nonce and audience to match a separately supplied expected verifier context.
4. Constructs a versioned canonical payload containing the full expected SDK binding, complete runtime artifact (including per-frame signer authorization observations), and verifier nonce/audience.
5. Delegates detached Ed25519 signature and SHA-256 payload digest checks to the existing canonical replay-attestation verifier.
6. Returns signature validity separately from all producer/replay/privilege trust claims.

Regression tests cover:
- A valid signature over the complete artifact and exact transaction binding.
- Tampering with runtime trace bytes after signing.
- Verifier nonce replay and audience substitution.
- Unknown key IDs and malformed verifier context.
- Explicit non-promotion of signature validity into producer authenticity, historical replay, signer/writable verification, invoke-signed derivation verification, or execution authorization.

## C — Confirm / limits

The envelope is an integrity and request-binding boundary only. The supplied key registry is still an input to the verifier and is not independently authenticated by this function. A valid signature therefore reports only:

- `signatureVerified: true`
- `nonceMatchesExpectedContext: true`
- `audienceMatchesExpectedContext: true`
- `verifierContextOwnershipVerified: false`
- `producerAuthenticityVerified: false`
- `historicalReplayVerified: false`
- `signerPrivilegesVerified: false`
- `writablePrivilegesVerified: false`
- `invokeSignedDerivationsVerified: false`
- `execution: not-authorized`

No root key, provider credential, trust registry, external clock, durable anti-rollback service, network adapter, Worker secret, or persistent state was provisioned or changed.

## Remaining external trust gates

1. Provision an independently governed producer identity and key registry outside the artifact submitter and application trust boundary.
2. Obtain nonce and audience from a verifier-owned request context, not from the artifact submitter; the current function compares supplied values but cannot prove their origin.
3. Bind trusted time, expiry, revocation, and monotonic anti-rollback state to an external authority.
4. Authenticate Agave source/patch/build materials and the exact producer binary independently.
5. Prove canonical ledger replay and capture provenance before promoting historical replay or effective privilege flags.

## Safety

PR #133 remains Open/Draft/unmerged. No signing of transactions, transaction submission, Mainnet activation, Production deployment, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret/state mutation, or live-state migration. Paper Trading and Dashboard remain preserved. Always keep `execution: not-authorized`.
