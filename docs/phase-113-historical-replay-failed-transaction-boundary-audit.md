# Phase 113 — Historical replay failed-transaction boundary audit

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133
- Branch: `security/settlement-proof-ledger-enforcement`
- Original audited PR head: `b969985b1136031b70dd839325cc8c9b36a2a914` (2026-12-07)
- Follow-up implementation candidate parent: `1075ef7e293b76b3ac5b6eecfa995a08ae1dde37`
- Current validation disposition: pending exact-head CI for the implementation candidate
- Scope: pinned Agave runtime completion sink and canonical read-only ledger replay adapter
- Disposition: diagnostic-only; no execution authorization

## A — Analyze

The bounded replay completion sink currently treats every non-success outcome as a fatal capture error:

- A `TransactionCommitResult::Err` sets the sink-wide `failed` flag and returns the transaction error.
- A committed transaction whose `status` is an error also sets `failed` and returns that error.
- Missing/empty runtime trace, a capture diagnostic, duplicate task/signature identity, and resource-limit overflow also poison the sink.
- The scheduler callback propagates sink errors, and the scheduler regression explicitly expects a sink error to abort the scheduler result.
- The offline ledger adapter installs this sink for the replay operation and returns the sink's exported records only after slot replay and bank-hash verification.

This is fail-closed, but the sink currently has no target-signature/target-ordinal filter. It is asked to capture every transaction in every replayed slot. Consequently, an unrelated historical transaction that failed on-chain can poison the entire replay even when the requested target transaction executed successfully. The current local-ledger regression contains one successful transfer only; it does not test a slot containing both a successful target and an unrelated failed transaction.

The producer design correctly states that a failed or partially executed *target transaction* must not receive a positive evidence artifact. That requirement does not, by itself, require unrelated failed transactions to invalidate a successful target capture.

## B — Build: candidate implementation on the PR branch

The follow-up candidate changes the replay capture contract without treating a failed transaction as successful evidence:

- The Agave sink now stores an explicit `ReplayTransactionOutcome::Succeeded` or `ReplayTransactionOutcome::Failed(reason)` per scheduler completion.
- A committed transaction with an execution error is retained as a failed outcome with no trace. It no longer poisons the entire slot merely because it is an unrelated on-chain failure.
- A successful transaction still requires a non-empty runtime trace and no capture diagnostic. Missing/partial trace on a successful transaction remains fatal.
- Each completion carries both the full-width scheduler task ID and the explicit transaction ordinal taken from `TransactionBatchWithIndexes`. The pinned scheduler path verifies the ordinal equals the task ID, rejects duplicate ordinals, and drains in canonical ordinal order.
- The offline JS collector requires explicit outcome and ordinal fields, bounds failure reasons and total identity/trace bytes, and preserves failed outcomes as non-success records.
- Artifact assembly selects the exact slot, canonical ordinal, and signature. It refuses a failed target or a target without a complete trace. A successful target may be assembled while unrelated failed transactions remain explicit in the replay record set.
- Scheduler drain, complete task accounting, read-only ledger access, full ancestor replay, slot verification, and target bank-hash verification remain mandatory.

The candidate adds Rust and JS regressions for mixed success/failure, failed-target rejection, ordinal mismatch, duplicate task/signature identities, missing traces, and deterministic replay. These changes remain diagnostic-only; they do not authorize signing, submission, or trading.

Until the exact-head Agave patch-apply/compile and the full exact-head replay evidence workflow pass, the candidate must not be described as validated or production-ready.

## C — Confirm

At original head `b969985b1136031b70dd839325cc8c9b36a2a914`, the exact-head Agave patch workflow compiled the pinned SVM/Bank/ledger crates and passed the existing PDA, trace, bounded sink, scheduler, and deterministic local-ledger tests. The exact-head replay evidence workflow passed 174 tests. Those results predate the mixed-outcome candidate and are not validation for it.

The candidate has since been iterated against exact-head GitHub Actions. An intermediate replay-evidence run exposed fixture/adapter integration failures; those were corrected by explicitly carrying slot-qualified task references and by updating the scheduler bridge to pass outcome and ordinal. The latest available replay-evidence run before this audit update is not a passing candidate result and must not be reused as validation. Await a fresh run on the final head SHA.

The Deno Deploy external status remains failed; no deployment was attempted. Cloudflare Preview remains non-deploying/skipped.

No production deployment, Mainnet activity, signing, transaction submission, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret mutation, or live-state migration is authorized by this audit.

## Safety disposition

Keep PR #133 Open, Draft, and unmerged. Keep live execution `not-authorized`. Preserve Paper Trading and Dashboard. Do not weaken fail-closed handling to make the replay fixture pass.
