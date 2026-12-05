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


## Pinned runtime trace API feasibility — follow-up

The Agave source was pinned to commit
`1e809a7adad6b413f70c3e2171ab7a89b4fa9e87` for this follow-up. The
following public runtime/context APIs were inspected at that exact commit:

- `InvokeContext` exposes its active `transaction_context` as a public
  mutable field while a transaction is being executed.
- `TransactionContext::get_instruction_trace_length()` returns the
  configured trace length (excluding the reserved next-instruction frame).
- `TransactionContext::get_instruction_context_at_index_in_trace(index)`
  returns an `InstructionContext` view for each captured frame.
- `InstructionContext` exposes `get_index_in_trace()`,
  `get_index_of_caller()`, `get_stack_height()`, `get_program_key()`,
  `get_instruction_data()`, `get_number_of_instruction_accounts()`,
  `get_key_of_instruction_account(index)`,
  `is_instruction_account_signer(index)`,
  `is_instruction_account_writable(index)`, and
  `instruction_accounts()`.
- The runtime's `verify_instruction_accounts` checks each callee account
  against the caller frame and rejects signer/writable privilege escalation.

This is stronger and more actionable than the initial source-only assessment:
the runtime has an in-memory instruction trace and a public read interface
that exposes the effective per-invocation account flags. A capture adapter
can enumerate the trace while the `TransactionContext` is still alive and
serialize the frame identity, caller relationship, program key, instruction
data, ordered account keys, and per-account signer/writable flags.

### Remaining integration boundary

The APIs above do **not** prove that an arbitrary RPC-observed historical
transaction was replayed under its exact historical bank state. The current
bot repository is a Node.js/Cloudflare Worker project and does not contain an
Agave Rust workspace or validator/bank replay integration. The next engineering
step is therefore a separate, pinned Rust capture/replay component or a
controlled Agave instrumentation build, not a JavaScript inference over RPC
metadata.

Before any artifact can be consumed as runtime evidence, the producer must
demonstrate:
1. exact cluster genesis hash, slot, blockhash, transaction signature and
   transaction index binding;
2. deterministic replay against the exact historical bank/accounts and
   feature set, including the deployed program versions at that slot;
3. complete instruction-trace capture, with no missing/duplicate/reordered
   trace frames and exact caller/parent relationships;
4. exact ordered account-key mapping and effective signer/writable flags
   obtained from each runtime `InstructionContext`, not copied from the
   outer message or provider response;
5. a reproducible runtime build identity and cryptographic digest over the
   capture artifact; and
6. negative tests for missing frames, altered account order, changed flags,
   wrong parent, wrong slot/blockhash/signature, runtime-build mismatch,
   unavailable historical state, and incomplete provider observations.

The artifact must remain non-authorizing until those producer guarantees,
independent validation, deployed-program reconciliation, and provider
completeness requirements are all satisfied. The Worker-side consumer must
also verify a bounded schema and provenance signature, but a signature alone
cannot turn an untrusted replay into historical truth.

## Updated Phase 62 status

- A — Audit: complete.
- B — Build: runtime capture API surface identified and pinned; historical
  replay/capture producer and its tests are not implemented. B remains
  incomplete.
- C — Confirm: this documentation update requires exact-head CI after commit.


## Worker-side trace envelope validator — implemented, non-authorizing

Added:
- `solana-runtime-cpi-trace-evidence.js`
- `tests/solana-runtime-cpi-trace-evidence.test.mjs`

The validator is pinned to the reviewed Agave commit and checks a bounded
runtime-trace envelope before downstream diagnostic use. It enforces:
- exact expected genesis hash, signature, slot, blockhash, and transaction index;
- exact pinned Agave runtime commit and declared evidence class;
- bounded, contiguous trace-frame indexes and bounded account/data arrays;
- caller-before-callee ordering, stack-height progression, and consistent
  top-level instruction ancestry;
- valid program/account public keys and boolean per-account privilege fields;
- canonical bounded Base64 instruction data; and
- presence of the expected outer instruction in the trace.

The validator deliberately reports
`runtime-trace-structure-valid-untrusted`. It does **not** authenticate the
producer, verify a replay against historical bank state, establish provider
completeness, reconcile deployed program versions, or mark signer/writable
privileges as verified. It cannot authorize signing or submission.

Negative tests cover transaction identity mismatch, wrong genesis/runtime,
incomplete or oversized traces, reordered frames, broken parent relationships,
malformed privilege fields/keys/data, and absent outer instructions.

## Updated Phase 62 status

- A — Audit: complete.
- B — Build: Worker-side bounded envelope validator and negative tests added.
  The actual Agave instrumentation/historical-bank replay producer, signed
  provenance, provider completeness proof, and slot-specific deployed-program
  reconciliation remain unimplemented. B remains incomplete.
- C — Confirm: all required checks passed on exact head
  `5c3566e1939bec779e008a847b9f54d38cb4c234`; this documentation update
  requires a fresh exact-head CI check.
