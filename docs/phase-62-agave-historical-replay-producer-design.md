# Phase 62 — Pinned Agave Historical Replay Producer Design

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133
- Branch: `security/settlement-proof-ledger-enforcement`
- Agave source pin: `anza-xyz/agave@1e809a7adad6b413f70c3e2171ab7a89b4fa9e87`
- Status: schema-v2 structural validator, bounded replay collector, offline replay orchestration boundary, detached Ed25519 attestation verifier, opt-in pinned-Agave runtime trace instrumentation, bounded Rust scheduler completion sink, canonical read-only ledger replay adapter, and deterministic local-ledger integration regression are implemented in the pinned Agave patch. Exact-head CI for head 001944f0654f84aa3f9e2b70fbaa703a395c9ff0 passed compilation and all four runtime/ledger regressions. Evidence remains diagnostic/untrusted and non-authorizing.
- Trust status: every artifact remains diagnostic/untrusted and non-authorizing

## 1. Decision and scope

The Worker-side `solana-runtime-cpi-trace-evidence.js` validator is only a bounded structural validator. It must never be described as a runtime capture or historical replay implementation.

The producer must execute inside an instrumented build of the pinned Agave source tree. A standalone JavaScript adapter, an RPC reconstruction, a Geyser transaction callback alone, or a synthetic trace fixture is not an acceptable substitute.

The current repository is a Node.js/Cloudflare Worker project and has no Rust workspace. Agave at the selected pin is a Rust 2024 workspace requiring Rust `1.99.1` and uses extensive path-linked workspace crates. Therefore the producer should be maintained as a small, reviewable Agave instrumentation patch/fork plus a separately versioned offline runner, not by adding an unverified thin Cargo dependency to the Worker runtime.

## 2. Source feasibility verified at the exact pin

The following source files were inspected at the pinned Agave commit:

- `program-runtime/src/invoke_context.rs`
- `transaction-context/src/transaction.rs`
- `transaction-context/src/instruction.rs`
- `svm/src/transaction_processor.rs`
- `runtime/src/bank.rs`
- `ledger/src/blockstore_processor.rs`

The runtime exposes the required in-memory trace while a transaction is executing:

- `InvokeContext.transaction_context` is public during execution.
- `TransactionContext::get_instruction_trace_length()` excludes the reserved empty next-instruction frame.
- `TransactionContext::get_instruction_context_at_index_in_trace(index)` returns each frame.
- `InstructionContext` exposes trace index, caller index, stack height, program key, instruction bytes, ordered account keys, signer flags, and writable flags.
- `solana-ledger::blockstore_processor` contains the canonical slot replay path, including `process_single_slot` and `process_blockstore_from_root`.

The correct instrumentation point is in `svm/src/transaction_processor.rs`, inside `TransactionBatchProcessor::execute_loaded_transaction`, after `invoke_context.process_message(...)` has returned and before the invocation/transaction contexts are dropped or deconstructed. The hook must read the trace from the live `InvokeContext.transaction_context`; it must not reconstruct it from `inner_instructions` or RPC JSON. This is represented by `agave-patches/phase-62-runtime-instruction-trace.patch`. The patch adds typed runtime frame/account records to `ExecutedTransaction`, captures trace index, caller ancestry, stack height, program ID, instruction bytes, transaction-account index, and effective signer/writable flags. Capture is gated by the dedicated `enable_runtime_instruction_trace_recording` flag, which defaults to false and is independent of ordinary CPI recording. Capture failures are now retained separately as `runtime_instruction_trace_capture_error` (debug-formatted diagnostic text) instead of being silently collapsed into `None`. The trace remains absent on capture failure, and every replay consumer must reject the capture when this diagnostic is present. This is an intermediate error-preservation improvement. A replay-only scheduler completion sink is now added in the same patch; it is opt-in, bounded, rejects missing/failed traces, duplicate task IDs/signatures within a slot and overflows, and drains each slot once after that slot's scheduler reports completion with its exact canonical task-ID set. It remains an in-memory scheduler boundary, not yet a canonical-ledger replay export. On exact head 001944f0654f84aa3f9e2b70fbaa703a395c9ff0, pinned SVM/Bank/RPC compilation and the explicit runtime trace, bounded Runtime Sink, Scheduler completion sink, and Local Ledger replay capture regressions all completed successfully.

## 3. Historical bank resolver and replay contract

The offline runner must accept an explicit, immutable replay input manifest. It must not discover a target from a public RPC response and then claim that response is the source of historical truth.

Required inputs:

1. Expected cluster genesis hash.
2. Target slot, target transaction signature, and expected transaction index.
3. A trusted Agave-compatible genesis configuration and/or a verified snapshot whose root slot is strictly earlier than the target slot.
4. The complete canonical ledger data needed to replay every slot from that root through the target slot.
5. The exact Agave commit, build flags, runtime feature set, and replay configuration.
6. A read-only output directory and strict resource limits.

Required replay procedure:

1. Open ledger inputs read-only. Never open a primary/write Blockstore for this operation.
2. Verify the genesis hash and snapshot identity/hash against the supplied trust manifest.
3. Reject a snapshot at or after the target slot: it cannot reconstruct the target slot's pre-transaction bank state.
4. Reconstruct the root bank from the verified snapshot (or genesis) and replay the canonical ledger in slot/entry/transaction order using Agave's replay path. Do not skip inter-slot checks, slot completeness checks, or bank-hash verification.
5. Require every ancestor slot and the complete target slot. Missing shreds, missing entries, incomplete slots, dead slots, unverifiable bank hashes, unavailable account state, or feature-set ambiguity abort the run.
6. During target-slot replay, identify the target transaction by exact signature and ordinal in the canonical block entries. Require exactly one match and require the ordinal to equal the caller-supplied expected transaction index.
7. Capture the runtime trace only for that exact transaction. Require successful transaction execution and a complete trace for every executed top-level instruction. A failed or partially executed target transaction is not eligible for a positive evidence artifact.
8. Verify the target slot's canonical block ID/hash and the replayed bank's expected frozen hash before finalizing the capture.
9. Run all output checks offline. No RPC fallback is permitted for missing historical state or trace data.

A snapshot is a replay starting point, not independent proof by itself. Its provenance and bank hash must be trusted and recorded. A snapshot at the target slot cannot establish the state immediately before a transaction within that slot.

## 4. Runtime capture contract

For each trace frame, capture values directly from the Agave `InstructionContext`:

- `traceIndex` from `get_index_in_trace()`;
- caller trace index from `get_index_of_caller()`, normalized to null only for a verified root frame;
- `stackHeight` from `get_stack_height()`;
- program ID from `get_program_key()`;
- exact instruction bytes from `get_instruction_data()`;
- each account's ordered public key from `get_key_of_instruction_account(i)`;
- effective signer and writable flags from `is_instruction_account_signer(i)` and `is_instruction_account_writable(i)`.

Additional required capture fields:

- transaction-account index for each instruction account, preserving duplicate-account semantics and exact mapping;
- top-level instruction index, derived only by walking verified parent relationships to the root and assigning roots in execution order;
- the transaction's message recent blockhash, separately named from the canonical target slot block ID/hash;
- target transaction signature, slot, canonical slot block ID/hash, transaction ordinal, and genesis hash;
- Agave commit, binary/build digest, enabled feature set, and replay manifest digest;
- snapshot root slot/hash and the verified ancestor range used for replay;
- per-frame program account identity and the slot-specific executable/program-data code hash, where available.

Do not overload a generic `transaction.blockhash` field with both the message recent blockhash and the slot's canonical block ID. The next artifact schema revision should name these independently (for example, `transaction.recentBlockhash` and `slot.blockId`) and bind both in the Worker validator.

The legacy Worker validator in `solana-runtime-cpi-trace-evidence.js` remains schema v1 and untrusted. A separate `solana-agave-historical-replay-evidence.js` schema-v2 validator now requires distinct slot block ID and transaction recent blockhash fields, snapshot provenance, a contiguous ancestor range, replay manifest/build/feature-set digests, historical program hashes, and transaction-account indexes. It preserves duplicate account metas while rejecting conflicting index-to-key mappings. Its success status is explicitly `historical-replay-structure-valid-untrusted`; it does not authenticate the producer or prove replay occurred.

## 5. Producer authentication and artifact format

The producer should emit a canonical, bounded JSON payload and a detached attestation envelope. The payload digest must cover every identity, replay, feature-set, program-version, and trace field. Canonicalization must be deterministic and versioned.

A plain SHA-256/BLAKE3 digest detects accidental changes but does not authenticate the producer. A self-signed key generated inside the same untrusted run is not producer authentication. Before the Worker can elevate any evidence state, the offline runner needs a separately provisioned, independently governed signing identity and a verifier-pinned trust policy. Key provisioning is deliberately outside this PR step; do not create or modify Cloudflare secrets.

The artifact must include an explicit evidence class such as `agave-historical-replay-trace-untrusted` until producer authentication and independent replay verification are implemented. No boolean supplied by the artifact may self-assert that replay, privileges, provider completeness, or deployed-program reconciliation has been verified.

## 6. Fail-closed conditions

The producer must emit no positive artifact (or emit an explicit invalid diagnostic record) if any of these conditions occur:

- genesis, slot, block ID, signature, transaction index, or recent blockhash mismatch;
- snapshot provenance/hash mismatch or snapshot root not strictly before target slot;
- missing/incomplete/corrupt ledger data, skipped slots, failed inter-slot verification, or bank hash mismatch;
- target signature absent, duplicated, or found at an unexpected transaction index;
- Agave commit/build/feature-set mismatch;
- missing, duplicate, reordered, oversized, or malformed trace frames/accounts;
- caller/stack ancestry mismatch or a missing top-level root;
- account key/index mapping mismatch or privilege-field read failure;
- program account or program-data version unavailable at the target slot;
- resource limit, timeout, serialization, digest, or attestation failure.

No RPC-derived trace fallback, current-program snapshot substitution, IDL-derived privilege inference, or guessed transaction index is allowed.

## 7. Required independent tests

The Agave-side test suite must use deterministic local ledger fixtures and a known historical bank state. The current patch compile check does not yet supply this suite. It must test:

- a successful transaction with nested CPI frames and distinct signer/writable privileges;
- PDA signer derivation and caller-to-callee privilege propagation;
- duplicate account metas and exact ordered index mapping;
- missing/reordered/duplicated trace frames and broken parent links;
- wrong genesis, target slot, block ID, recent blockhash, signature, and transaction ordinal;
- missing historical snapshot/ledger data and unavailable account state;
- wrong Agave build or feature-set identity;
- changed executable program/program-data hash at the target slot;
- failed transaction and partial trace capture;
- altered artifact bytes, digest mismatch, invalid attestation, and unknown signer;
- deterministic byte-for-byte artifact output across repeated runs.

The schema-v2 Worker-side structural validator has positive and negative fixtures in `tests/solana-agave-historical-replay-evidence.test.mjs`, with an isolated GitHub Actions workflow in `.github/workflows/agave-historical-replay-evidence-tests.yml`. These tests cover transaction identity, pinned build metadata, snapshot/replay range, program hashes, trace ancestry, duplicate account metas, account-index consistency, and fail-closed bounds. They do not replace the required Agave-side deterministic replay tests. Passing the Worker validator alone is not evidence that Agave replay occurred.

## 8. Safety boundary

- The runner is offline/read-only and has no transaction-signing or submission interface.
- It must not connect to Mainnet RPC to fill missing historical data.
- It must not write to Cloudflare, KV, Durable Objects, secrets, or live state.
- It must not change Paper Trading or Dashboard behavior.
- `signerPrivilegesVerified`, `writablePrivilegesVerified`, `routeCpiVerified`, `providerCompletenessVerified`, `historicalReplayVerified`, and `deployedProgramReconciliationVerified` remain false until independently verified.
- `execution` remains `not-authorized`.
- PR #133 remains Draft/Open/unmerged. `funded-devnet-lifecycle` and `require-explicit-confirmation` remain skipped.

## 9. Phase 62 status after this design checkpoint

- A — Audit: complete.
- B — Build: pinned Agave runtime instrumentation, bounded scheduler completion sink, canonical read-only ledger replay adapter, and deterministic local-ledger replay capture regression are implemented and passed exact-head CI. The full offline historical-bank resolver/manifest trust pipeline, independent ledger/snapshot provenance, independently governed trust provider, authenticated producer/build provenance, and independent reproducible-build pipeline remain NOT implemented. B remains incomplete.
- C — Confirm: the exact latest SHA must have the isolated schema-v2 workflow complete successfully before this validator change can be counted as confirmed. Earlier SHA results must not be reused.
## 10. Replay-result propagation gap found during implementation review

The current instrumentation patch compiles, but compile success alone does not make the trace consumable by the canonical ledger replay caller.

At the pinned Agave source:
- `TransactionBatchProcessor::execute_loaded_transaction` returns `ExecutedTransaction` with the optional runtime trace.
- `load_and_execute_sanitized_transactions` wraps that value in `ProcessedTransaction::Executed`.
- The current PR patch now explicitly copies `ExecutedTransaction.runtime_instruction_trace` into the internal `CommittedTransaction.runtime_instruction_trace` field in `Bank::create_commit_results`; FeesOnly and NoOp results set it to `None`.
- This fixes the previously identified drop at the Bank commit-result conversion, but does not yet prove that the canonical `blockstore_processor` historical replay caller can receive and export the field. The patch does not yet add a dedicated offline capture callback/result at that caller boundary, and the simulation-result conversion still needs separate review.

This is a blocking integration gap, not a cosmetic issue. Do not claim the current patch is a working historical evidence producer. The next Agave patch revision must add an explicit, opt-in trace export path from the processed transaction through the Bank/replay boundary, without adding the trace to ordinary RPC transaction-status metadata or enabling it during normal validator operation. Next, add a dedicated replay-capture result/callback at the canonical ledger replay boundary, enabled only by an offline runner; preserve exact transaction ordering and make trace absence or capture failure explicit. Add a deterministic test proving the replay caller receives the same frame sequence captured from the live TransactionContext, and proving the default non-capture path exports no trace.

Until that propagation path and a deterministic local-ledger replay test exist:
- the instrumentation patch is compile-validated only;
- the historical replay runner is not implemented;
- no Agave runtime trace is available to the Worker as authenticated evidence;
- all verification flags remain false and execution remains `not-authorized`.


## 11. Follow-up: Bank commit-result propagation update

The current PR patch was extended to carry the optional trace from `ExecutedTransaction` into the internal `CommittedTransaction` produced by `Bank::create_commit_results`. This is a concrete improvement over the earlier propagation-gap description: the Bank conversion no longer intentionally drops the field. FeesOnly and NoOp transaction results explicitly carry no trace.

This is not yet end-to-end historical replay export. The current patch now includes a bounded Rust ReplayTransactionCompletionSink and an opt-in DefaultSchedulerPool::new_with_replay_completion_sink constructor. The sink preserves the full-width scheduler task ID, requires successful CommittedTransaction.status, a non-empty runtime trace and no capture diagnostic, rejects duplicate (slot, task-ID) and (slot, signature) identities and configured task/frame/byte overflows, and drains each slot once only after that slot's scheduler completion with its exact strictly increasing expected task-ID set. Slot scoping is required because competing ledger forks can legitimately reuse the same transaction task index and signature in different slots. Regression tests cover ordered exact-set drain, duplicates, overflow, capture errors, missing completions and drain gating. However, the patch has not demonstrated that the canonical solana-ledger::blockstore_processor historical replay caller installs this sink and exports its drained records to the offline runner. A deterministic local-ledger integration test at that boundary is still missing. The exact-head workflow is currently compiling the patched SVM/Bank/RPC/scheduler crates; compile and runtime regression must all complete successfully on the exact head before being claimed.

Required next steps:
- confirm exact-head compilation of the patched `solana-svm`, `solana-runtime`, and `solana-rpc` crates;
- add a replay-only capture handoff from the canonical ledger replay caller, without adding trace data to ordinary RPC transaction-status metadata;
- prove with a deterministic local-ledger test that the replay consumer receives the same ordered frames captured from the live `TransactionContext`;
- prove the default non-capture path exports no trace and every capture failure remains unavailable/fail-closed;
- keep the Worker validator's success state untrusted and all authorization flags false until producer authentication and independent replay verification exist.

No RPC fallback, signing, transaction submission, deployment, Cloudflare resource/secret changes, or live-state migration is part of this work.


## 12. Exact pinned ledger replay handoff inspection

A follow-up source inspection was performed against the exact pinned Agave commit `1e809a7adad6b413f70c3e2171ab7a89b4fa9e87`, including `ledger/src/blockstore_processor.rs`.

The canonical startup replay call chain is now grounded more precisely:
- `process_single_slot` calls `confirm_full_slot`;
- `confirm_full_slot` calls `confirm_slot`;
- `confirm_slot` loads ordered `EntryBatch` components and calls `confirm_slot_entries`;
- `confirm_slot_entries` validates and hashes the entries, assigns each transaction its slot-relative starting index, and calls `schedule_entries`;
- `schedule_entries` validates account locks and submits ordered replay transactions through `BankWithScheduler::schedule_transaction_executions`, using ordered task IDs derived from the starting transaction index.

This means the canonical replay caller does not synchronously receive a vector of `CommittedTransaction` values at `confirm_slot_entries`. The existing addition of `runtime_instruction_trace` to the Bank's internal `CommittedTransaction` type is therefore not, by itself, proof of an end-to-end trace handoff from the unified replay scheduler. The next implementation must trace the exact pinned scheduler execution/result path and add an explicit opt-in capture channel that preserves slot-relative transaction ordering and propagates capture errors. It must not infer success from task scheduling, ordinary transaction-status notifications, or the Bank commit-result field alone.

The pinned `blockstore_processor` path also defers final tick registration until scheduled transactions finish, then verifies the bank hash in `process_single_slot`. Any offline producer must retain these canonical replay, completion, and bank-hash checks; it must not short-circuit them to obtain trace data.

Status remains unchanged: historical replay producer and offline runner are not implemented; all evidence is diagnostic/untrusted; all verification flags remain false; execution remains `not-authorized`.


## 13. Exact pinned Unified Scheduler recording-path inspection

A further inspection of the pinned Agave source identified the concrete missing link between replay scheduling and the current runtime-trace recording opt-in.

At the pinned source:
- `ledger/src/blockstore_processor.rs::confirm_slot_entries` calls `schedule_entries` after validating and hashing ordered ledger entries.
- `schedule_entries` assigns slot-relative ordered task IDs and submits each `ReplayTransaction` through `BankWithScheduler::schedule_transaction_executions`.
- `runtime/src/installed_scheduler_pool.rs::BankWithScheduler::schedule_transaction_executions` forwards each transaction and task ID to the installed scheduler.
- `unified-scheduler-pool/src/lib.rs::DefaultTaskHandler::handle` creates a one-transaction batch and calls `runtime::transaction_execution::execute_batch`.
- `runtime/src/transaction_execution.rs::execute_batch` currently constructs its `ExecutionRecordingConfig` using `ExecutionRecordingConfig::new_single_setting(transaction_status_sender.is_some())`.

Consequently, the current Phase 62 patch's `enable_runtime_instruction_trace_recording` flag is not explicitly threaded from the offline replay entrypoint through the unified scheduler's handler context into `execute_batch`. The current `CommittedTransaction.runtime_instruction_trace` addition does not bridge this missing opt-in path. The transaction-status sender is also not an acceptable substitute for a dedicated offline capture sink: it is optional, serves ordinary transaction status, and must not become the authentication or persistence boundary for historical evidence.

Required implementation design before claiming producer completion:
- introduce a narrowly scoped, explicit replay-capture configuration and sink that is absent/disabled by default;
- thread that configuration through the canonical replay scheduler context into `execute_batch` and the Bank execution recording config, without changing ordinary validator defaults;
- collect per-transaction trace results keyed by exact slot-relative ordered task ID and transaction identity, with bounded memory and explicit duplicate/missing/error handling;
- propagate capture failures as unavailable/fail-closed evidence rather than silently converting them to an empty trace;
- drain and validate the capture results only after scheduler session completion and the canonical slot/bank-hash checks; preserve original ledger ordering when producing the artifact;
- add tests for default-disabled behavior, explicit replay opt-in, parallel task completion arriving out of order, missing/duplicate task IDs, capture failure, and deterministic ordered artifact output.

No implementation of this handoff is claimed by this documentation update. Historical replay producer and offline runner remain incomplete. All verification flags remain false and execution remains `not-authorized`.


## 14. Capture-error preservation patch update

Commit `04291bd4293810d779f81426dab50783f50a5a25` updates the pinned Agave instrumentation patch so a failure from `capture_runtime_instruction_trace` is no longer discarded by `.ok()`.

The SVM execution result now carries both:
- `runtime_instruction_trace`: present only when capture succeeds;
- `runtime_instruction_trace_capture_error`: present when an explicitly enabled capture fails, retained as diagnostic text.

The Bank's internal `CommittedTransaction` propagates the diagnostic field; non-executed FeesOnly/NoOp paths and RPC test fixtures initialize it to `None`. A successful opt-in regression also asserts that the capture-error field is absent. The field is internal and is not added to ordinary transaction-status RPC output.

This change closes the silent-error-erasure defect at the SVM/Bank conversion boundary. It does **not** yet cause the canonical ledger replay caller to abort or export a capture result: the dedicated scheduler sink, task-ID keyed collection, post-session validation, offline runner, and deterministic replay tests remain outstanding. Until those are implemented, the diagnostic field is not independently consumable evidence and the producer remains incomplete/untrusted.

The new patch commit is `04291bd4293810d779f81426dab50783f50a5a25`; all CI must be checked against the exact resulting branch head. No merge, deploy, signing, submission, Mainnet activation, Cloudflare/KV/DO/secret changes, or live-state migration was performed. PR #133 remains Draft/Open.


## 13. Exact scheduler completion-channel audit (pinned Agave)

A second source-level audit was completed against Agave commit `1e809a7adad6b413f70c3e2171ab7a89b4fa9e87` after the exact-head compile was observed running.

Verified interfaces and behavior:

- `ledger/src/blockstore_processor.rs::schedule_entries` converts each replay transaction to a `ReplayTransaction` and submits it with a slot-relative `OrderedTaskId` through `BankWithScheduler::schedule_transaction_executions`.
- `runtime/src/installed_scheduler_pool.rs::BankWithScheduler::schedule_transaction_executions` calls `scheduler.schedule_execution(transaction, task_id)` and returns a scheduling/abort result. It does not return the per-transaction `ProcessedTransaction` or `ExecutedTransaction`.
- `BankWithScheduler::wait_for_completed_scheduler` returns only the scheduler's aggregate `ResultWithTimings`; it is a slot-drain/error boundary, not a per-transaction trace collection API.
- The existing replay transaction-status notification path carries transaction indexes and status/batch metadata. It is not a safe substitute for the in-memory `ExecutedTransaction.runtime_instruction_trace`, and completion order is not guaranteed to be transaction order.
- Therefore, copying trace fields into Bank's internal `CommittedTransaction` remains insufficient: the canonical unified-scheduler replay caller has no demonstrated typed path to retrieve those per-transaction values.

Implementation consequence:

1. The handoff must be added at the scheduler task-result boundary (or a narrowly scoped opt-in completion callback owned by that boundary), not by treating `schedule_execution` or `wait_for_completed_scheduler` as a transaction result.
2. The callback must carry the immutable slot-relative task ID together with either the complete executed trace or an explicit capture error/unavailable result. It must be disabled by default and absent from ordinary RPC/status notifications.
3. The offline replay consumer must collect by task ID, reject duplicate/missing IDs, and emit in canonical transaction order only after the scheduler has drained successfully and the slot's replay verification/bank-hash checks have passed.
4. A deterministic Agave test must prove that the trace observed by the opt-in replay consumer is byte-for-byte/frame-for-frame the trace captured from the live transaction context; a separate default-path test must prove that no trace is exported when capture is disabled.
5. Until the scheduler task-result boundary is extended and those tests pass at the pinned Agave commit, this repository must continue to classify the patch as instrumentation-only. No Worker validator result may be promoted to authenticated historical replay evidence.

This section records source findings only; it does not claim the scheduler handoff or offline replay runner has been implemented. No RPC fallback, signing, transaction submission, deployment, Cloudflare resource/secret changes, or live-state migration is authorized.


## 14. NoOp commit-result initialization defect found in patch review

A focused review of every `CommittedTransaction` constructor in the patch found that the `ProcessedTransaction::NoOp` arm initialized `runtime_instruction_trace` but omitted the newly required `runtime_instruction_trace_capture_error` field. This would prevent the patched Agave source from compiling once the affected crate is compiled.

The patch now initializes both fields to `None` for the NoOp path, matching the FeesOnly path. The Phase 62 patch contract test now explicitly inspects both non-executed constructors and asserts that both trace fields are initialized. This is a source-level correction only; it is not a claim that the Agave compile or runtime regression has passed. Exact-head CI must run against the resulting commit.


## 15. Bounded offline replay capture collector (consumer-side implementation)

Added `solana-agave-replay-capture-collector.js` and focused tests. The collector accepts completion records from a future explicit Agave scheduler capture sink, keyed by canonical slot-relative `OrderedTaskId` (decimal u128). It bounds the expected task set and per-task frame count, rejects malformed/unexpected/duplicate IDs, rejects missing/empty traces and capture errors, and buffers parallel completions until it can emit records in the original strictly increasing ledger order.

The collector refuses finalization unless the caller confirms all three independent gates: scheduler drained successfully, slot replay verification passed, and bank-hash verification passed. Its successful output is deliberately labelled `ordered-replay-capture-collected-untrusted`; producer authenticity and historical replay verification remain false and execution remains `not-authorized`.

The Agave Historical Replay Evidence workflow now runs the collector's regression tests. These tests cover out-of-order completions, duplicate and missing IDs, capture errors, empty traces, failed finalization gates, and u128/order bounds.

**Scope limitation:** this is the offline consumer/ordering boundary, not the Agave-side scheduler callback or a complete historical replay runner. The exact pinned Agave source still needs a replay-only opt-in context threaded into `DefaultTaskHandler::handle` / `execute_batch`, plus a typed completion sink carrying task ID, transaction identity, and trace/error. No current Agave scheduler result is yet wired into this collector. Do not represent the collector tests as proof of Agave historical replay or producer authenticity.


### Collector memory-bound refinement

The consumer enforces an aggregate frame budget across the entire replay capture (default 100,000 frames), a per-frame serialized JSON byte limit (default 256 KiB), and an aggregate serialized-frame byte budget (default 16 MiB), in addition to per-task frame and task-count limits. Each accepted frame is JSON-round-tripped before retention so nested caller-owned objects are detached from the collector. Non-serializable frames and either byte-budget overflow fail closed. Regression tests cover aggregate frame and byte exhaustion, malformed frames, and caller-mutation isolation. The offline runner must still impose a separate whole-artifact byte limit on its manifest and envelope.


## 16. Exact pinned scheduler result-channel audit (follow-up)

Re-inspected the pinned Agave commit `1e809a7adad6b413f70c3e2171ab7a89b4fa9e87` after the first exact-head CI failure.

The concrete handoff gap is now narrowed to the scheduler's task-result contract:
- `unified-scheduler-pool::TaskHandler::handle` returns only `Result<TrackedCost>`.
- `DefaultTaskHandler::handle` calls `execute_batch(...)` and maps the returned `Vec<TransactionCost>` to the first transaction's tracked cost, discarding all other result data at this boundary.
- `ExecutedTask` stores only `task: Task` and `result: Result<TrackedCost>`.
- The scheduler's accumulation path consumes that result for ordering/conflict handling; it is not a typed replay evidence channel.
- `runtime::transaction_execution::execute_batch` currently chooses `ExecutionRecordingConfig::new_single_setting(transaction_status_sender.is_some())`; a dedicated replay-only capture option must be threaded separately and remain disabled by default.

Therefore, adding a callback only in the ledger caller or reusing the optional transaction-status sender would not be sufficient. The next Agave patch must deliberately extend the task-handler completion payload and its internal channel/accumulation path to carry a typed `(OrderedTaskId, transaction identity, trace-or-capture-error)` record, with replay-only opt-in context. It must preserve the scheduler's existing tracked-cost/error behavior and avoid changing normal block-production or RPC semantics. No source patch is claimed for this scheduler handoff yet.

## 17. CI failure triage

The exact-head Agave Historical Replay Evidence run on `fabbddeaf8e3b8ce129faeb7d25b8cdf02036f77` reported 18 passing tests and 3 failures in the newly added collector tests. Two failures exposed that the aggregate frame counter had been declared but not incremented/enforced; the third was an assertion-message mismatch. Both implementation and assertion have since been corrected in later commits. The correction is pending a fresh Actions run on the new exact head; the failed earlier run remains failed and is not relabelled.


### Exact-head collector byte-budget follow-up

The collector now enforces per-frame and aggregate serialized JSON byte limits, and deep-detaches accepted frame values through JSON serialization/parsing before retaining them. This closes the gap where a caller could mutate nested account arrays after recording and adds an explicit byte budget alongside the existing frame-count budgets. Tests cover both byte ceilings and mutation isolation. This is still consumer-side hardening only; it does not implement or authenticate the Agave producer.


### Collector identity and immutability follow-up

The bounded collector now rejects duplicate transaction identities even when they arrive under distinct ordered task IDs. Frames are deep-frozen after their bounded JSON round-trip, including nested account arrays and account records, so callers cannot mutate accepted data either before finalization or through the finalized result. Regression tests cover duplicate identities and nested post-finalization mutation. These controls harden the consumer boundary; they do not authenticate the scheduler or constitute a historical replay producer.


### Serialization-boundary regression coverage

The collector regression suite additionally verifies that BigInt/circular frame payloads are rejected without retaining partial task data and that a frame exactly equal to the configured serialized-byte ceiling is accepted. This complements oversized-frame and aggregate-byte rejection tests, giving explicit boundary coverage for the canonical JSON copy stage.


## 18. Narrowed scheduler capture integration design (source-audit follow-up)

The pinned scheduler source was re-read to distinguish the generic task-result contract from the default replay handler's execution boundary. The generic `TaskHandler::handle` trait is used by multiple test and scheduler handler implementations; changing its return type would create a broad compatibility surface. The default handler, however, has a narrower point where the exact `task.task_id()`, the one-transaction batch, and the result of `execute_batch` are all available together.

A lower-impact implementation candidate is therefore an explicit optional capture callback/sink carried by the scheduler's cloned `HandlerContext` and consumed only by `DefaultTaskHandler`. The callback must be absent by default. The default handler can pass the opt-in into `execute_batch`; the execution boundary can emit a typed completion containing the exact ordered task ID, transaction identity, and either the full immutable trace or an explicit capture error. This avoids changing the generic `TaskHandler::handle -> Result<TrackedCost>` contract, while still making the capture a result of actual execution rather than a scheduling notification. This is a design candidate, not an implemented patch.

Before coding this path, the patch must verify all of the following against the pinned source:
- the callback/sink type can live in a crate already depended on by both the runtime execution code and the unified scheduler, avoiding a dependency cycle;
- the offline replay entrypoint can construct a scheduler pool with the sink enabled without changing normal validator pool constructors or defaults;
- task IDs are preserved without lossy conversion (the existing handler currently converts its task ID for the transaction-index vector, so the capture identity must retain the original canonical u128 value);
- each handler emits exactly one terminal completion for each expected task, including explicit unavailable/error outcomes for non-executed transactions and capture failures;
- callback failure is propagated into the offline replay result and cannot be swallowed while preserving a successful bank replay result;
- the sink is drained only after `wait_for_completed_scheduler` succeeds and after the canonical slot replay and bank-hash checks have completed;
- bounded collection, duplicate/missing detection, and canonical-order output continue to be enforced by `solana-agave-replay-capture-collector.js`.

The implementation must retain the existing scheduler cost/error semantics and must not use the transaction-status sender as the capture channel. Tests must cover both the default-disabled path and explicit replay-only opt-in, plus out-of-order completion, duplicate/missing IDs, callback failure, and deterministic ordered output. Until those code changes and pinned Agave tests exist, this section is architecture guidance only: the scheduler sink and offline runner remain unimplemented, all evidence remains untrusted, all verification flags remain false, and execution remains `not-authorized`.



## 19. Offline replay runner orchestration boundary

Added `solana-agave-offline-replay-runner.js` with a narrow adapter contract and regression tests. The runner:
- refuses adapters that do not explicitly declare `mode: "offline"`;
- requires the exact pinned Agave source commit and complete runtime binary/feature-set SHA-256 identities;
- verifies the historical snapshot root, cluster genesis hash, bank hash, and provenance digest before replay;
- passes only the contiguous ancestor range and canonical ordered u128 task IDs to the adapter;
- routes task completions through the bounded collector and propagates duplicate, missing, malformed, or capture-error outcomes as unavailable;
- requires scheduler drain, slot replay verification, exact target bank-hash match, and a replay manifest digest before emitting ordered records.

The runner and its mocked-adapter contract tests are now included in the Agave Historical Replay Evidence workflow. These tests validate orchestration and fail-closed gates only. They do **not** constitute an Agave ledger replay: there is not yet a concrete adapter backed by the pinned Agave scheduler completion sink, and no claim is made that historical ledger data was replayed by these mocked tests.

Remaining producer work is unchanged and blocking:
1. implement the default-disabled replay capture sink through the pinned Agave scheduler handler context and execution completion path;
2. implement callback failure propagation and post-session sink draining in the canonical ledger replay caller;
3. provide a concrete offline adapter that drives Agave's canonical ledger replay, snapshot verification, slot verification, and bank-hash verification;
4. run the pinned Agave compile and deterministic integration tests against that adapter.

Until those items pass on the exact PR head, Phase 62 remains incomplete, producer authenticity and historical replay verification remain false, and execution remains `not-authorized`.


## 20. Replay runner and attestation boundary hardening

The offline replay runner now binds its collector to the canonical task-ID list supplied by the replay request. Caller-provided collector limits cannot replace that list. The runner also validates the cluster genesis hash as a Solana public key before invoking the adapter. Regression tests cover both conditions.

The detached attestation verifier now rejects non-JSON JavaScript payload shapes that could make canonicalization ambiguous or execute accessor getters: symbol keys, hidden properties, sparse/extended arrays, and accessors are rejected. The supplied trust registry must contain Ed25519 public keys only; private PEM/KeyObject/JWK material is rejected. These checks harden the serialization and key-registry boundary but do not independently govern the trust registry or establish historical replay. A valid detached signature remains `producer-signature-valid-untrusted`, `historicalReplayVerified: false`, and `execution: not-authorized`.

The regression workflow includes the runner and attestation test files. The exact-head results for the commits adding these changes must be checked separately; earlier CI is not reusable evidence.


The replay runner additionally rejects caller-supplied collector limits that exceed the collector's fixed resource ceilings, contain unknown/accessor/symbol fields, or cannot hold the canonical task set. Collector initialization exceptions are converted to an explicit unavailable result. Tests cover oversized byte limits and a task cap smaller than the required replay task list.


## 21. Pinned unified-scheduler completion handoff — exact source audit

The pinned Agave source tree at `1e809a7adad6b413f70c3e2171ab7a89b4fa9e87` was inspected directly for the scheduler completion path. The exact source locations are:

- `unified-scheduler-pool/src/lib.rs`: `TaskHandler::handle`, `DefaultTaskHandler::handle`, `HandlerContext`, and `CommonHandlerContext`.
- `runtime/src/transaction_execution.rs`: `execute_batch`, which receives the committed transaction results before optionally moving them into the ordinary transaction-status sender.
- `runtime/src/installed_scheduler_pool.rs`: `BankWithScheduler::wait_for_completed_scheduler` and `schedule_transaction_executions`.

The default scheduler handler has the canonical `task.task_id()` at the same point where it calls `execute_batch`. `execute_batch` obtains the internal `TransactionCommitResult` vector from `Bank::load_execute_and_commit_transactions_with_pre_commit_callback`, and that vector is available before ordinary transaction-status publication. This is the correct bounded handoff point for a replay-only completion sink; the scheduler's `TrackedCost` return value is not sufficient evidence and must not be repurposed as a trace transport.

The required implementation shape is now pinned to those source boundaries:

1. Add an opt-in replay completion sink to `HandlerContext` / `CommonHandlerContext`, defaulting to absent for every ordinary scheduler pool. Expose it only through a dedicated offline/replay scheduler-pool constructor; do not set it globally on production pools.
2. Add a separate `execute_batch_with_completion_sink` path while keeping the existing `execute_batch` API behavior unchanged. Invoke the sink on the committed-result vector before that vector can be moved into the RPC/status sender. The ordinary transaction-status metadata must never receive the runtime trace.
3. The default task handler supplies the exact `u128 task_id` and transaction signature with the corresponding internal commit result. Do not narrow task identity to `usize` for evidence identity, even if Agave internally uses a transaction index for cost accounting.
4. The sink must retain every completion or a terminal failure, enforce hard task/frame/byte caps, reject duplicate task IDs and duplicate transaction identities, and preserve the trace-capture error separately from an absent trace.
5. After `wait_for_completed_scheduler()` has completed, the offline caller drains the sink exactly once, verifies scheduler success and the complete expected task set, then hands records to the canonical replay manifest/bank-hash verifier. Scheduler drain alone is not proof of canonical ledger replay or bank-hash verification.

No scheduler completion sink or constructor has been added by this audit section. It records the exact source-level integration point and contract so that the next Rust patch can be narrowly applied and compiled at the pinned commit. Until that patch and deterministic Agave-side tests land, Phase 62 remains incomplete and no runtime replay producer is claimed.


## 22. Verified commit-result handoff boundary at the pinned source

A follow-up source inspection at the exact Agave pin verified the missing bridge between the SVM trace capture and the scheduler completion sink:

- `svm/src/transaction_processor.rs` constructs `ExecutedTransaction` after the live instruction context has been inspected.
- `svm/src/transaction_execution_result.rs` defines `ExecutedTransaction`; the current instrumentation patch adds the optional runtime trace and capture diagnostic there.
- `runtime/src/bank.rs`, inside `do_load_execute_and_commit_transactions_with_pre_commit_callback`, converts `ProcessedTransaction::Executed(executed_tx)` into `CommittedTransaction`. The current conversion moves `executed_tx.execution_details` and the loaded-account fields, but does not yet move the newly captured trace or capture diagnostic.
- `svm/src/transaction_commit_result.rs` defines `CommittedTransaction` and `TransactionCommitResult`. The current type has no runtime-trace fields.
- `runtime/src/transaction_execution.rs::execute_batch` receives the resulting `Vec<TransactionCommitResult>`. It computes costs and updates the fee cache before the optional status sender consumes the vector. This is the correct downstream observation point for an opt-in completion sink, but it cannot receive the trace until the Bank conversion above propagates it.

This establishes a concrete two-hop implementation requirement, not a completed implementation:

1. Extend `CommittedTransaction` with the optional typed runtime trace and its separate capture-error diagnostic, and move both fields from `ExecutedTransaction` in the `ProcessedTransaction::Executed` arm in `runtime/src/bank.rs`. The fees-only and no-op arms must explicitly set both fields to `None`; those cases must not be represented as an empty successful trace.
2. Add a replay-only completion sink path to the scheduler/execute-batch boundary. The sink must receive the full-width scheduler task ID and transaction signature alongside the exact corresponding commit result, preserve capture errors, reject duplicate task/transaction identities, and enforce hard task/frame/byte limits. Ordinary scheduler construction and normal transaction-status behavior must remain unchanged when the opt-in sink is absent.
3. Add deterministic Rust tests covering successful trace propagation, trace-capture failure propagation, fees-only/no-op absence, sink overflow, duplicate identities, and scheduler drain after completion. The offline replay adapter must consume the sink only after scheduler completion and must verify the complete expected task set before producing any artifact.

**Historical status at this design revision:** the initial patch captured trace data in `ExecutedTransaction` only. The later scheduler handoff and bounded sink are implemented in section 12; the later canonical ledger adapter is covered in section 23. Do not treat this earlier status paragraph as the current implementation status.


## 12. Follow-up: bounded Rust scheduler completion sink

The pinned Agave patch now includes an opt-in ReplayTransactionCompletionSink handoff from the unified scheduler's completed transaction result. The scheduler passes the original u128 task identity through the callback; it is not reconstructed from a transaction index or signature. The default scheduler constructor passes no sink and preserves ordinary behavior. Only the dedicated replay constructor enables runtime trace recording.

The concrete BoundedReplayTransactionCompletionSink is in-memory and capped at 10,000 tasks, 100,000 frames, and 16 MiB across the capture session. It rejects failed commit results, unsuccessful transaction status, absent/empty traces, capture diagnostics, duplicate (slot, task-ID) pairs, duplicate (slot, signature) pairs, oversized records, poisoned state, and writes to an already-drained slot. Its one-shot drain is scoped to a slot and requires the scheduler-drained signal plus that slot's exact strictly increasing expected task-ID set. This prevents legitimate task-index reuse across competing forks from being mistaken for a duplicate. Rust regression tests cover successful ordered drain, duplicate identities, cross-slot task-index reuse, frame overflow, capture errors, missing task completions, and drain gating.

This closes the scheduler callback implementation gap only. The canonical ledger replay caller still needs to install the replay-only pool, derive each slot's canonical task-ID range from the replayed ledger entries, drain that slot after full verification, and pass slot-qualified records to the offline runner. The JavaScript collector/runner contract must preserve the slot namespace instead of treating task IDs as globally unique across forks. Add a deterministic local-ledger integration test proving that the canonical replay caller receives the exact frame sequence produced by live TransactionContext capture. Until that work and exact-head Rust CI succeed, this remains an intermediate untrusted capture mechanism and does not prove historical replay or authorize execution.

## 23. Exact canonical-ledger replay integration boundary — follow-up source audit

The pinned Agave source was re-opened at `1e809a7adad6b413f70c3e2171ab7a89b4fa9e87` after the replay-only scheduler handoff compiled and its two scheduler regressions passed on PR head `613158b00e0d5be52476d6d1dec12e0d64ad2f66`.

The ledger-side source audit establishes these exact integration points:

- `ledger/src/blockstore_processor.rs::process_blockstore_from_root` is the canonical root-bank replay entrypoint. It receives an already-created root `BankForks`, `ProcessOptions`, and the ledger `Blockstore`.
- `process_blockstore_from_root` explicitly mutates root/connectivity metadata only when `blockstore.is_primary_access()` is true. A historical evidence adapter must open the ledger with `Blockstore::open_with_options(..., BlockstoreOptions { access_type: AccessType::ReadOnly, .. })` and reject a primary-access handle before replay. Read-only access prevents these startup mutations; it does not by itself prove ledger completeness or provenance.
- The scheduler pool must be installed on the supplied `BankForks` before replay. The dedicated `DefaultSchedulerPool::new_with_replay_completion_sink` constructor is available from the instrumentation patch; ordinary pool constructors remain capture-disabled. The offline adapter must install it exactly once and must not replace an already-installed pool.
- `ledger/src/blockstore_processor.rs::confirm_full_slot` waits for `bank.wait_for_completed_scheduler()` and propagates scheduler errors before `finish_slot_replay`.
- `process_single_slot` then obtains the canonical slot block ID and calls `bank.freeze_and_verify_bank_hash()`. The safe export point is after that bank-hash verification succeeds, not when tasks are merely scheduled or when an individual callback fires.
- `confirm_slot_entries` seeds each replay entry's `starting_index` from `progress.num_txs`; `schedule_entries` turns the canonical transaction index range into the scheduler's full-width ordered task IDs. The adapter must derive the expected IDs from this same per-slot canonical range, not from RPC transaction indexes or observed callback order.

The canonical offline ledger adapter is now present in the pinned Agave patch. It opens the supplied ledger path with `AccessType::ReadOnly`, refuses an already-installed scheduler pool, installs the dedicated replay-only pool once, forces PoH/transaction and inter-slot verification, disallows dead-slot continuation, aborts on invalid blocks, calls the canonical `process_blockstore_from_root` path, and only finalizes a slot after `confirm_full_slot` has drained the scheduler and `process_single_slot` has verified the frozen bank hash. The sink requires the exact per-slot task-ID set derived from `progress.num_txs`; records remain slot-qualified and are exported only after the complete replay returns successfully. Trace data is not sent through transaction-status RPC metadata.

A Rust local-ledger integration regression has now been added. It creates a temporary ledger containing a known transfer, invokes the public offline adapter twice with fresh BankForks and bounded sinks, checks the slot/task/signature and non-empty trace, and compares the trace frames across runs for deterministic replay. The runtime sink also sorts the final export by `(slot, task_id)` and has a regression for out-of-order slot finalization. Missing task completion and capture failure remain fail-closed through the bounded sink tests.

**Status — exact-head confirmed:** the canonical adapter, deterministic local-ledger test, and deterministic export ordering are implemented in the pinned Agave patch. On exact head 001944f0654f84aa3f9e2b70fbaa703a395c9ff0, Agave compilation, explicit runtime trace capture, bounded Runtime Sink, Scheduler completion sink, and Local Ledger replay capture all passed. The local-ledger regression replayed the same temporary ledger twice and verified identical ordered trace frames. This confirms the code path and regression on this head; it does not prove external historical-ledger provenance, snapshot authenticity, producer identity, or trusted build provenance. All authorization flags remain false and execution remains `not-authorized`.


## 24. Exact-head confirmation — local-ledger replay integration regression

On PR #133 exact head `dc69328d083b930debcaf11d919906ca594359e0`, GitHub Actions run `47633889663` completed successfully. Its `agave-runtime-instrumentation-patch` job `146032429627` passed all of the following on the pinned Agave commit `1e809a7adad6b413f70c3e2171ab7a89b4fa9e87`:

- Exact-context patch application and validation.
- Patched SVM, Bank, RPC, Ledger, and unified scheduler crate compilation.
- Explicit opt-in runtime trace capture regression.
- Bounded Runtime Sink regressions.
- Scheduler completion sink regression.
- Local Ledger replay capture regression.

The local-ledger test creates a temporary ledger containing a known transfer, replays it through the canonical offline ledger adapter twice using fresh bank forks and bounded sinks, verifies the slot/task/signature and non-empty trace, and compares the trace frames across runs for deterministic output. The separate unsigned transaction simulation job also passed. The entire workflow completed successfully.

**Scope:** Phase 85's pinned Agave offline replay integration and repository-local deterministic regression are complete at this exact head. This is not external historical-ledger provenance, independent producer authentication, trusted snapshot/time evidence, or independent reproducible-build proof. Those remain unverified. The adapter is offline/read-only and does not sign or submit transactions. All authorization flags remain false and execution remains `not-authorized`.
