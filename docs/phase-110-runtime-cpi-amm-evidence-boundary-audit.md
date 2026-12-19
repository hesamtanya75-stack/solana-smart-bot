# Phase 110 — runtime CPI and AMM evidence boundary audit

Status: **read-only structural and candidate mapping verified; authenticated CPI provenance, deployed AMM reconciliation, and execution authorization remain blocked.**

## A — Analyze: exact audited head

Audited PR #133, branch `security/settlement-proof-ledger-enforcement`, at:

`2383f27afa8b6429ccd78a38070bf9d806695ffb`

The PR is Open, Draft, and unmerged.

### Runtime trace validator

`solana-runtime-cpi-trace-evidence.js` validates bounded trace structure and transaction binding:
- Pinned Agave commit identifier, cluster genesis hash, signature, slot, blockhash, transaction index, and outer instruction identity.
- Ordered top-level roots and parent/child stack-height relationships.
- Trace account indices and public keys against the SDK-decoded transaction account list.
- Exact outer-instruction account ordering and privilege observations.
- CPI writable observations cannot exceed the caller's observed writable privileges.
- Child-only signer observations require explicit signer-authorization records when those records are supplied.

The validator explicitly returns `runtime-trace-structure-valid-untrusted`; it does not authenticate the trace producer, prove capture completeness, independently replay a historical bank, verify deployed program identities, or verify signer/writable privileges. In particular, an `invoke_signed` observation is not proof of PDA derivation because the trace schema does not itself authenticate the seeds, bump, and invoking-program derivation context.

### Jupiter route-to-CPI mapping

`solana-jupiter-inner-instruction-evidence.js` provides two distinct evidence paths:
- Provider-parsed `getTransaction` inner-instruction inspection is diagnostic only. Its source does not provide per-CPI signer/writable AccountMeta privileges.
- The Agave trace helper binds opaque SDK-decoded Jupiter route-plan evidence to the exact outer instruction, then selects direct child AMM frames and produces ordered route-hop candidates.

The latter remains candidate-only. Route-hop metadata is caller-supplied to the helper, and a trace artifact can claim `capture.complete` and a pinned runtime commit without proving who produced it or whether capture was complete. The result therefore keeps route CPI verification, provider completeness, producer authenticity, signer/writable verification, and execution authorization false.

### AMM instruction layouts

`amm-idl-layouts.json` pins source snapshots for Raydium CLMM, Meteora DLMM, and Orca Whirlpool. The manifest itself states that deployed on-chain program reconciliation has not been performed. The semantic verifier cross-checks caller-supplied instruction bytes and role-to-key mappings against those pinned snapshots; it does not independently discover the CPI account boundaries or authenticate the supplied mapping.

The runtime Jupiter mapping currently exposes a deliberately narrow fixed-layout positional candidate for Raydium CLMM. Unsupported, optional, dynamic, ambiguous, or unrecognized layouts are not guessed. This is safer than treating a flat remaining-account list as a verified AMM account group.

## B — Build: safe disposition

No code or runtime configuration was changed in this audit. No repository-only edit can establish:
1. An independently administered and authenticated runtime trace producer, with key custody/rotation/revocation and transport identity.
2. Trusted time, verifier-owned nonce/audience binding, and external atomic anti-rollback state for trace policy.
3. Authenticated proof of complete trace capture and exact producer build provenance.
4. Independent deployed-program/IDL reconciliation for every AMM layout before its account semantics are relied upon.
5. Runtime-equivalent verification of signer propagation, `invoke_signed` PDA seeds/bump/program derivation, duplicate account metas, and writable privilege propagation.

Do not replace these dependencies with fixtures, mock keys, repository constants, caller assertions, CI variables, or a provider-parsed RPC response. Such substitutions would create false assurance.

## C — Confirm: existing evidence and limitations

The audited head's observed GitHub Actions included successful Live Order Execution Simulation Tests, Agave Historical Replay Evidence Tests, Live Order Reconciliation Tests, Live Order Policy Tests, and Worker state initialization tests. The Manual funded Devnet workflow completed successfully, but its explicit-confirmation and funded-lifecycle jobs were skipped; no funded lifecycle ran. Cloudflare Worker Preview was skipped.

The separate combined commit status reports the external Deno Deploy check as failed. This is an external deployment-status result, not a unit-test failure; no deployment was attempted. These results apply only to the audited SHA and must not be reused for a later commit.

This phase is an audit record, not a new implementation or authorization milestone.

## Safety disposition

Keep PR #133 Open/Draft/unmerged. Keep `execution: not-authorized`. Do not merge, deploy, activate Mainnet, sign or submit transactions, run funded Devnet lifecycle, mutate Cloudflare namespaces/KV/Durable Objects/secrets/live state, or migrate live state. Preserve Paper Trading and Dashboard.
