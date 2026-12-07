# Phase 113 — Historical replay failed-transaction boundary audit

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133
- Branch: `security/settlement-proof-ledger-enforcement`
- Original audited PR head: `b969985b1136031b70dd839325cc8c9b36a2a914` (2026-12-07)
- Follow-up implementation candidate parent: `1075ef7e293b76b3ac5b6eecfa995a08ae1dde37`
- Current validation disposition: the mixed-outcome implementation is validated by the exact-head Agave Historical Replay Evidence workflow at PR head `fbd7cd9a6789dad2b725bd780393ef4f2c5c1a2e` (2026-12-07); see the current checkpoint below.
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

The candidate must not be described as production-ready: the exact-head workflow validates the offline replay implementation and its regression suite only. It does not authenticate the producer or historical evidence, verify provider completeness, or authorize execution.

## C — Confirm

At the current audited PR head `fbd7cd9a6789dad2b725bd780393ef4f2c5c1a2e`, the Agave Historical Replay Evidence Tests workflow completed successfully (run `47827989921`). The exact-head regression `artifact assembly retains a successful target when an unrelated ancestor transaction failed` passed. The test confirms that the unrelated failed record remains explicit, the exact successful target is assembled, and the result still reports `producerAuthenticityVerified: false`, `historicalReplayVerified: false`, and `execution: not-authorized`. The companion regression also rejects a failed exact target.

The same exact PR head also passed Live Order Execution Simulation Tests (run `47827990093`), Live Order Reconciliation Tests (run `47827989824`), Live Order Policy Tests (run `47827989915`), and Worker State Initialization Tests (run `47827989967`). These are repository-local tests and build checks, not independent trust or live execution evidence.

Cloudflare Worker Preview (run `47827989803`) was skipped. The external Deno Deploy combined-status context remains failed; no deployment was attempted.

No production deployment, Mainnet activity, signing, transaction submission, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret mutation, or live-state migration is authorized by this audit.

## Safety disposition

Keep PR #133 Open, Draft, and unmerged. Keep live execution `not-authorized`. Preserve Paper Trading and Dashboard. Do not weaken fail-closed handling to make the replay fixture pass.


## Current safety disposition — exact PR head 2026-12-07

The mixed-outcome target-bound replay implementation is validated at the exact PR head stated above. This closes the prior *implementation-candidate validation pending* statement only; it does not close the independent trust gate. Failed unrelated transactions remain explicit in the capture record, while a failed target remains ineligible for positive artifact assembly.

Producer authenticity, historical replay trust, provider completeness, deployed AMM/CPI semantics, and execution authorization remain unverified. Keep PR #133 Open/Draft/unmerged and preserve Paper Trading and Dashboard. No signing, submission, Mainnet activation, funded Devnet lifecycle, Production deployment, Cloudflare resource/secret/state mutation, or live-state migration is authorized.
