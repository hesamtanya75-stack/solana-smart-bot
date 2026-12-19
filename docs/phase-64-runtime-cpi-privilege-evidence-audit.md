# Phase 64 — runtime CPI privilege evidence integrity audit

Status: **bounded schema hardening only; privilege claims remain unverified**.
Audited base: PR #133 Phase 63 head `c9ed2e9013216939e979f665106667cb85edaacd`.
Pinned Agave source: `1e809a7adad6b413f70c3e2171ab7a89b4fa9e87`.

## A — Source audit

The pinned Agave instrumentation captures each instruction account's transaction-account index, public key, signer flag, and writable flag directly from the live `InstructionContext` accessors. The account index is represented in the Rust trace record as `u16`.

The JS runtime-trace validator previously checked account key and boolean privilege field shapes but did not require the transaction-account index at all, nor check that repeated indexes always resolved to the same public key. The historical replay validator required a non-negative safe integer and stable index-to-key mapping, but did not enforce the source type's u16 upper bound.

The provider-parsed `getTransaction.meta.innerInstructions` path remains fundamentally different: it exposes account keys but not per-CPI signer/writable privileges. Caller-supplied extensions, outer message privileges, stack heights, and static IDL layouts cannot substitute for runtime-context capture. Sequential route-hop candidate matching remains diagnostic only and must not be promoted to route attribution.

## B — Implemented hardening

- Runtime trace validation now requires every account record to include an integer transaction-account index in the exact u16 range [0, 65535].
- Runtime trace validation now enforces a stable transaction-account-index-to-public-key mapping across all frames.
- Historical replay validation now rejects account indexes outside the same source-level u16 range.
- Regression tests cover missing, negative, fractional, non-finite, and over-range indexes, the maximum valid u16 boundary, and conflicting index-to-key mappings.
- The focused Agave historical replay evidence workflow now includes the runtime trace validator and its regression suite.

These are schema-integrity checks, not proof that an artifact came from Agave or that the recorded privileges are authentic. Results must continue to report signer/writable privilege verification false, producer authenticity false, historical replay verification false, route-CPI verification false, and execution `not-authorized`.

## C — Remaining work

1. Bind the runtime trace account indexes and privilege observations to the canonical serialized transaction account-key list, including address lookup table resolution and the exact compiled instruction account indexes.
2. Validate per-frame account ordering and duplicate-meta semantics against the pinned Agave instruction-context behavior; do not collapse duplicate metas.
3. Add a replay-derived privilege comparison that proves effective signer/writable privileges for each CPI frame while preserving the distinction between message-level privileges and per-invocation effective privileges.
4. Bind Jupiter route-plan hops to actual runtime CPI frames using transaction-derived program IDs, instruction data, and account groups. Do not infer one-to-one correspondence from ordering alone.
5. Reconcile pinned AMM layouts and program binaries to the deployed program version at the replayed slot, with complete provider/source provenance.
6. Keep all results diagnostic until Phase 63's independent producer trust root and artifact attestation binding are implemented and validated.

## Safety disposition

No signature/submission capability, wallet access, Mainnet activation, Production deployment, merge, Cloudflare/KV/Durable Object/secret mutation, or live-state migration is permitted. PR #133 remains Open/Draft. The simulator must retain its fail-closed authorization gate.
