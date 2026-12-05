# Phase 62 — CPI Privilege Evidence Source Assessment

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133
- Branch: `security/settlement-proof-ledger-enforcement`
- Assessment baseline: `00ea89790522d4e850589caa1c3a89cd6ff5d25f`
- Scope: identify an authoritative source for per-CPI signer/writable privileges
- Status: source candidate identified; production-grade historical evidence path not yet implemented or validated

## Decision

The standard Solana RPC transaction response is not a trustworthy source for the exact per-invocation CPI `is_signer` and `is_writable` flags.

The official RPC structures expose transaction-level account signer/writable flags and inner-instruction program/account/data/stack metadata. They do not expose the effective AccountMeta privilege flags passed to each individual CPI invocation. Transaction-level privileges must not be copied onto CPI records.

References:
- Solana `getTransaction`: https://solana.com/docs/rpc/http/gettransaction
- Solana RPC JSON structures and `innerInstructions`: https://solana.com/docs/rpc/json-structures
- Solana CPI model: https://solana.com/docs/core/cpi

## Authoritative runtime source candidate

The Agave validator runtime is the strongest source candidate identified.

Source inspected:
- `anza-xyz/agave/program-runtime/src/invoke_context.rs`
- https://github.com/anza-xyz/agave/blob/master/program-runtime/src/invoke_context.rs

The runtime constructs the callee instruction frame from the CPI `Instruction.accounts` AccountMeta values. Each runtime `InstructionAccount` records signer and writable flags. Before executing the callee, `InvokeContext::verify_instruction_accounts` checks the requested writable privilege against the caller's writable privilege and checks signer privilege against either the caller's signer privilege or a PDA derived from the caller program's signer seeds. A privilege escalation fails with `InstructionError::PrivilegeEscalation`.

This is an authoritative implementation boundary for the effective privileges used by that runtime invocation. It is not, by itself, a ready-made archival evidence API or proof about an arbitrary historical transaction.

## Required evidence adapter design (not implemented)

A future trusted evidence adapter would need to capture the runtime's actual callee instruction context during deterministic replay, not infer flags from RPC account keys or IDL declarations.

At minimum, every captured CPI record must bind:
1. Cluster identity and genesis hash.
2. Finalized slot, blockhash, transaction index, and exact transaction signature.
3. Exact Agave release/commit, feature set, and runtime configuration used for replay.
4. Outer instruction index, CPI trace index/order, stack height, caller program ID, and callee program ID.
5. Exact instruction data and ordered account public keys.
6. The effective callee-frame `is_signer` and `is_writable` flags for every account, plus caller-frame flags and PDA signer derivation provenance where applicable.
7. A reproducible replay transcript and cryptographic digest tying the capture to the exact transaction and runtime build.

The adapter must reject missing trace entries, duplicate or reordered account mappings, unknown account indices, inconsistent caller/callee privilege propagation, and any mismatch in slot, blockhash, transaction identity, runtime build, or feature set.

## Separate unresolved requirements

Even a correct runtime trace does not automatically prove:
- that the replay used the exact historical bank state and program deployment applicable at the transaction's execution slot;
- that the provider's original transaction observation was complete;
- that the pinned Raydium CLMM, Meteora DLMM, or Orca Whirlpool IDL/layout matches the deployed program version at that slot.

Those require independent slot-specific bank/replay provenance, completeness guarantees, and deployed-program/version reconciliation. An upstream IDL or current program account snapshot alone is insufficient.

## Safety decision

Until a pinned, reproducible, independently reviewable historical replay pipeline exists and passes negative tests:

- `accountPrivilegeEvidence.status` remains `unavailable-from-provider-parsed-inner-instruction`.
- `signerPrivilegesVerified` remains `false`.
- `writablePrivilegesVerified` remains `false`.
- `routeCpiVerified` remains `false`.
- `providerCompletenessVerified` remains `false`.
- `execution` remains `not-authorized`.

No production code, execution policy, deployment configuration, Cloudflare resource, KV, Durable Object, secret, or live state is changed by this assessment. No Mainnet signing, transaction submission, or trading activation is permitted.

## Phase 62 status

- A — Audit: complete.
- B — Build: source assessment documented; runtime evidence adapter remains blocked pending a pinned historical replay design and implementation.
- C — Confirm: exact-head CI must be checked again after this documentation commit.

PR #133 must remain Draft/Open/unmerged. Keep `funded-devnet-lifecycle` and `require-explicit-confirmation` skipped. Preserve Paper Trading and Dashboard.
