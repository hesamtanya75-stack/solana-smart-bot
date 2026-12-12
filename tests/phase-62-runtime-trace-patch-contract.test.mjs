import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const patch = await readFile(resolve(root, "agave-patches/phase-62-runtime-instruction-trace.patch"), "utf8");
const applier = await readFile(resolve(root, "scripts/apply-phase-62-agave-runtime-trace-patch.py"), "utf8");
const workflow = await readFile(resolve(root, ".github/workflows/live-order-execution-simulation-tests.yml"), "utf8");

test("runtime trace capture failures are preserved instead of collapsed into None", () => {
  assert.match(patch, /runtime_instruction_trace_capture_error/);
  assert.match(patch, /Err\(error\) => \(None, Some\(format!\("\{error:\?\}"\)\)\)/);
  assert.doesNotMatch(
    patch,
    /capture_runtime_instruction_trace\(&invoke_context\.transaction_context\)\.ok\(\)/
  );
});

test("trace capture stays opt-in and disabled by default", () => {
  assert.match(patch, /enable_runtime_instruction_trace_recording: false/);
  assert.match(patch, /if config\.recording_config\.enable_runtime_instruction_trace_recording/);
});

test("capture failure diagnostics propagate through the internal Bank commit result", () => {
  assert.match(patch, /runtime_instruction_trace_capture_error = executed_tx\.runtime_instruction_trace_capture_error/);
  assert.match(patch, /runtime_instruction_trace_capture_error,/);
  assert.match(patch, /runtime_instruction_trace_capture_error: None/);
});

test("the opt-in success regression requires a trace and no capture error", () => {
  assert.match(patch, /runtime_instruction_trace\.expect\("explicit trace opt-in captures live frame"\)/);
  assert.match(patch, /assert!\(executed_tx\.runtime_instruction_trace_capture_error\.is_none\(\)\)/);
});

test("all non-executed commit-result paths initialize both trace fields", () => {
  const noOp = patch.match(/ProcessedTransaction::NoOp\(no_op_tx\) => Ok\(CommittedTransaction \{([\s\S]*?)\}\),/);
  assert.ok(noOp, "NoOp commit-result constructor exists");
  assert.match(noOp[1], /runtime_instruction_trace: None/);
  assert.match(noOp[1], /runtime_instruction_trace_capture_error: None/);

  const feesOnly = patch.match(/ProcessedTransaction::FeesOnly\(fees_only_tx\) => Ok\(CommittedTransaction \{([\s\S]*?)\}\),/);
  assert.ok(feesOnly, "FeesOnly commit-result constructor exists");
  assert.match(feesOnly[1], /runtime_instruction_trace: None/);
  assert.match(feesOnly[1], /runtime_instruction_trace_capture_error: None/);
});


test("all pinned Agave integration-test recording configs initialize the new opt-in field", () => {
  assert.match(patch, /diff --git a\/svm\/tests\/integration_test\.rs b\/svm\/tests\/integration_test\.rs/);
  assert.match(patch, /enable_cpi_recording: false,[\s\S]*?\+                enable_runtime_instruction_trace_recording: false,[\s\S]*?enable_transaction_balance_recording: false,/);
  assert.match(applier, /"svm\/tests\/integration_test\.rs"/);
});


test("all Bank recording configurations explicitly disable runtime trace capture by default", () => {
  const simulationConfig = patch.split("@@ -4058,6 +4058,7 @@")[1]?.split("\n@@ ")[0] ?? "";
  assert.ok(simulationConfig.includes("+                    enable_runtime_instruction_trace_recording: false,"));
  assert.ok(simulationConfig.includes("enable_transaction_balance_recording: true,"));

  const processingConfig = patch.split("@@ -4875,6 +4875,7 @@")[1]?.split("\n@@ ")[0] ?? "";
  assert.ok(processingConfig.includes("+                enable_runtime_instruction_trace_recording: false,"));
  assert.ok(processingConfig.includes("enable_transaction_balance_recording: false,"));
});


test("runtime test fixtures initialize trace fields and keep capture disabled", () => {
  assert.ok(patch.includes("diff --git a/runtime/src/account_saver.rs b/runtime/src/account_saver.rs"));
  assert.ok(patch.includes("diff --git a/runtime/src/bank/tests.rs b/runtime/src/bank/tests.rs"));
  assert.ok(patch.split("runtime_instruction_trace: None,").length - 1 >= 9);
  assert.ok(patch.split("runtime_instruction_trace_capture_error: None,").length - 1 >= 9);
  assert.ok(patch.split("enable_runtime_instruction_trace_recording: false,").length - 1 >= 7);
  assert.ok(applier.includes('"runtime/src/account_saver.rs"'));
  assert.ok(applier.includes('"runtime/src/bank/tests.rs"'));
});


test("successful runtime trace payload is moved into the internal committed transaction", () => {
  assert.match(patch, /let runtime_instruction_trace = executed_tx\.runtime_instruction_trace;/);
  assert.match(patch, /runtime_instruction_trace,[\s\S]{0,100}runtime_instruction_trace_capture_error,/);
  assert.match(patch, /pub runtime_instruction_trace: Option<Vec<RuntimeInstructionFrame>>/);
  assert.match(patch, /pub runtime_instruction_trace_capture_error: Option<String>/);
});

test("runtime trace remains an internal replay channel, not RPC status metadata", () => {
  assert.match(patch, /Runtime trace is an internal replay-capture channel/);
  assert.match(patch, /Internal diagnostic only; never serialize into ordinary transaction-status RPC/);
  assert.match(patch, /runtime_instruction_trace: None/);
  assert.match(patch, /runtime_instruction_trace_capture_error: None/);
});


test("pinned scheduler completion sink is opt-in and carries the full-width task identity", () => {
  assert.match(patch, /pub trait ReplayTransactionCompletionSink: Send \+ Sync \+ Debug/);
  assert.match(patch, /pub fn new_with_replay_completion_sink/);
  assert.match(patch, /replay_completion_sink: Option<Arc<dyn ReplayTransactionCompletionSink>>/);
  assert.match(patch, /\.map\(\|sink\| \(sink, task_id\)\)/);
  assert.match(patch, /sink\.record\(task_id, transaction_index, bank\.slot\(\), &transaction_signature, commit_result\)\?/);
});

test("replay trace capture is enabled only when the dedicated completion sink is present", () => {
  assert.match(patch, /recording_config\.enable_runtime_instruction_trace_recording =\s*\n\+\s*replay_completion_sink\.is_some\(\)/);
  assert.match(patch, /execute_batch_with_replay_completion_sink/);
  assert.match(patch, /execute_batch_with_replay_completion_sink\([\s\S]*?None,/);
});


test("pinned Agave scheduler tests prove trace delivery and fail-closed callback errors", () => {
  assert.match(patch, /test_replay_completion_sink_receives_exact_task_id_and_live_trace/);
  assert.match(patch, /test_replay_completion_sink_failure_aborts_scheduler_result/);
  assert.match(patch, /explicit replay opt-in must capture the live trace/);
  assert.match(patch, /Err\(TransactionError::AccountNotFound\)/);
});

test("canonical offline ledger adapter opens read-only and refuses an existing scheduler pool", () => {
  assert.match(patch, /process_offline_ledger_from_root_with_replay_capture/);
  assert.match(patch, /Blockstore::open_with_options\([\s\S]*?access_type: AccessType::ReadOnly/);
  assert.match(patch, /if forks\.has_scheduler_pool\(\)/);
  assert.match(patch, /forks\.install_scheduler_pool\(scheduler_pool\)/);
  assert.match(applier, /"ledger\/src\/blockstore_processor\.rs"/);
  assert.match(applier, /"runtime\/src\/bank_forks\.rs"/);
});

test("ledger capture export is finalized only after scheduler drain and bank hash verification", () => {
  assert.match(patch, /sink\.finalize_slot_after_scheduler\(slot, &expected_task_ids\)/);
  assert.match(patch, /expected_task_ids[\s\S]*?progress\.num_txs/);
  assert.match(patch, /freeze_and_verify_bank_hash\(\)[\s\S]*?finalize_slot_after_scheduler/);
  assert.match(patch, /sink\.exported_records\(\)/);
  assert.match(patch, /ReplayCompletionCaptureFailed/);
});


test("Agave replay completion carries an independently checked canonical transaction ordinal", () => {
  assert.match(patch, /transaction_indexes[\s\S]*?\.first\(\)/);
  assert.match(patch, /sink\.record\(task_id, transaction_index, bank\.slot\(\), &transaction_signature, commit_result\)\?/);
  assert.match(patch, /pub transaction_index: usize/);
  assert.match(patch, /u128::try_from\(transaction_index\)\.ok\(\) != Some\(task_id\)/);
  assert.match(patch, /state\.transaction_indexes\.contains\(\&\(slot, transaction_index\)\)/);
});

test("failed and successful replay outcomes are separately covered in the Agave patch", () => {
  assert.match(patch, /bounded_sink_preserves_failed_transaction_outcomes_without_poisoning_successful_target/);
  assert.match(patch, /bounded_sink_keeps_failed_target_explicit_and_never_promotes_it_to_success/);
  assert.match(patch, /ReplayTransactionOutcome::Succeeded/);
  assert.match(patch, /ReplayTransactionOutcome::Failed/);
  assert.match(patch, /pub transaction_index: usize/);
});

test("Agave replay sink preserves failed transaction outcomes without poisoning unrelated target capture", () => {
  assert.match(patch, /pub enum ReplayTransactionOutcome/);
  assert.match(patch, /ReplayTransactionOutcome::Failed\(format!\("\{error:\?\}"\)\)/);
  assert.match(patch, /outcome: ReplayTransactionOutcome/);
  assert.match(patch, /trace: Option<Vec<solana_svm::transaction_execution_result::RuntimeInstructionFrame>>/);
  assert.match(patch, /bounded_sink_preserves_failed_transaction_outcomes_without_poisoning_successful_target/);
  assert.match(patch, /bounded_sink_keeps_failed_target_explicit_and_never_promotes_it_to_success/);
});

test("bounded Rust sink export sorts by slot and canonical transaction ordinal", () => {
  assert.match(patch, /records\.sort_unstable_by_key\(\|record\| \(record\.slot, record\.transaction_index\)\)/);
  assert.match(patch, /bounded_sink_export_is_deterministically_ordered_by_slot_and_task_id/);
  assert.match(patch, /record\.transaction_index as u128 != \*expected/);
});

test("canonical offline adapter is exercised against a deterministic local ledger twice", () => {
  assert.match(patch, /test_offline_ledger_replay_capture_exports_deterministic_local_ledger_trace/);
  assert.match(patch, /process_offline_ledger_from_root_with_replay_capture/);
  assert.match(patch, /assert_eq!\(records\[0\]\.trace, second_records\[0\]\.trace\)/);
});

 
test("custom replay sinks fail closed unless they implement canonical slot finalization", () => {
  assert.match(
    patch,
    /fn finalize_slot_after_scheduler\([\s\S]*?\) -> TransactionResult<Vec<ReplayTransactionCompletionRecord>> \{[\s\S]*?Err\(solana_transaction_error::TransactionError::AccountNotFound\)/
  );
});

test("bounded replay sink validates a complete slot before consuming records and poisons failed exports", () => {
  assert.match(
    patch,
    /let mut records: Vec<_> = state\.records\.iter\(\)[\s\S]*?records\.sort_unstable_by_key\(\|record\| record\.transaction_index\)[\s\S]*?state\.failed = true;[\s\S]*?state\.drained_slots\.insert\(slot\);[\s\S]*?state\.records\.retain\(\|record\| record\.slot != slot\)/
  );
  assert.match(patch, /assert!\(incomplete\.exported_records\(\)\.is_err\(\)\)/);
});

test("offline replay adapter cannot publish statuses, notifications, snapshots, or caller slot callbacks", () => {
  const adapter = patch
    .split("+pub fn process_offline_ledger_from_root_with_replay_capture(")[1]
    ?.split("+pub(crate) fn process_blockstore_for_bank_0")[0] ?? "";
  assert.ok(adapter, "canonical offline replay adapter exists");
  assert.doesNotMatch(adapter, /transaction_status_sender: Option|entry_notification_sender: Option|snapshot_controller: Option/);
  assert.match(adapter, /capture_opts\.slot_callback = None/);
  assert.match(
    adapter,
    /process_blockstore_from_root\([\s\S]*?&capture_opts,[\s\S]*?\n\+\s*None,[\s\S]*?\n\+\s*None,[\s\S]*?\n\+\s*None,/
  );
});


test("canonical ledger adapter adds scheduler pool as a normal ledger dependency", () => {
  assert.match(patch, /diff --git a\/ledger\/Cargo\.toml b\/ledger\/Cargo\.toml/);
  assert.match(patch, /\+solana-unified-scheduler-pool = \{ workspace = true, features = \["agave-unstable-api"\] \}/);
  assert.match(applier, /"ledger\/Cargo\.toml"/);
});


test("Agave replay regression commands enable only package-owned Cargo features", () => {
  assert.match(workflow, /-p solana-runtime --lib bounded_sink_/);
  assert.match(workflow, /-p solana-unified-scheduler-pool --features agave-unstable-api --lib test_replay_completion_sink/);
  assert.match(workflow, /-p solana-ledger --lib test_offline_ledger_replay_capture/);
  assert.equal(workflow.includes("-p solana-runtime --features solana-unified-scheduler-pool/agave-unstable-api"), false);
  assert.equal(workflow.includes("-p solana-ledger --features solana-unified-scheduler-pool/agave-unstable-api"), false);
});

test("canonical local-ledger replay regression uses the Tower genesis fixture", () => {
  const replayTest = patch.split("fn test_offline_ledger_replay_capture_exports_deterministic_local_ledger_trace()")[1]?.split("fn test_offline_ledger_replay_capture_rejects_non_root_bank_forks()")[0] ?? "";
  assert.match(replayTest, /create_tower_genesis_config\(10_000\)/);
  assert.doesNotMatch(replayTest, /create_genesis_config\(10_000\)/);
});


test("runtime captures invoke-signed PDA authorization at the exact CPI privilege gate", () => {
  assert.match(patch, /pub struct RuntimeSignerAuthorization/);
  assert.match(patch, /signers\.contains\(account_key\)/);
  assert.match(patch, /runtime_signer_authorizations\.push\(RuntimeSignerAuthorization/);
  assert.match(patch, /child_trace_index/);
  assert.match(patch, /caller_program_id/);
  assert.match(patch, /callee_program_id/);
  assert.match(patch, /pub signer_authorizations: Vec<RuntimeSignerAuthorizationEvidence>/);
  assert.match(patch, /frame_signer_authorizations/);
  assert.match(applier, /"program-runtime\/src\/invoke_context\.rs"/);
});

test("runtime signer authorization evidence is bound to its exact parent, callee, and signer account", () => {
  assert.match(patch, /caller\.program_id == authorization\.caller_program_id/);
  assert.match(patch, /authorization\.callee_program_id != program_id/);
  assert.match(patch, /account\.is_signer/);
  assert.match(patch, /authorization\.child_trace_index >= trace_length/);
});

test("Phase 110 audit documentation changes trigger the exact-head pull-request workflow", () => {
  const pullRequestPaths = workflow.split("  pull_request:")[1]?.split("\npermissions:")[0] ?? "";
  assert.ok(
    pullRequestPaths.includes('"docs/phase-110-runtime-cpi-amm-evidence-boundary-audit.md"'),
    "Phase 110 audit docs must trigger this workflow on pull requests"
  );
  assert.ok(
    pullRequestPaths.includes('"docs/phase-113-historical-replay-failed-transaction-boundary-audit.md"'),
    "Phase 113 audit docs must trigger this workflow on pull requests"
  );
});

test("nested invoke_signed records distinct PDA authorizations at both CPI depths", () => {
  assert.match(patch, /MockInstruction::InvokeNestedSigned/);
  assert.match(patch, /test_native_invoke_signed_nested_runtime_authorization_evidence/);
  assert.match(patch, /both CPI depths must retain signer authorization evidence/);
  assert.match(patch, /assert_eq!\(evidence\[1\]\.child_trace_index, 2\)/);
  assert.match(patch, /assert_eq!\(evidence\[1\]\.caller_program_id, TEST_CALLEE_PROGRAM_ID\)/);
});

 
test("failed invoke_signed CPI retains accepted signer diagnostics without becoming success", () => {
  assert.match(patch, /test_native_invoke_signed_nested_failed_cpi_retains_runtime_authorization_diagnostic/);
  assert.match(patch, /MockInstruction::InvokeNestedSignedFail/);
  assert.match(patch, /MockInstruction::NoopFail/);
  assert.match(patch, /assert_eq!\(evidence\[1\]\.child_trace_index, 2\)/);
  assert.match(patch, /InstructionError::GenericError/);
  assert.match(patch, /bounded_sink_preserves_failed_execution_runtime_trace_as_diagnostic_only/);
  assert.match(patch, /ReplayTransactionOutcome::Failed\(diagnostic\), trace/);
});