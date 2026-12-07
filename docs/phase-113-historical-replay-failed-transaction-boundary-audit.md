# Phase 113 — Historical replay failed-transaction boundary audit

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133
- Branch: `security/settlement-proof-ledger-enforcement`
- Audited PR head: `9d7cb6440b847ce920b856d5810ddd311b0293f0` (2026-12-07)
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

## B — Build: safe disposition

No runtime behavior was changed in this audit. Do not weaken the current fail-closed behavior by silently skipping failed records or converting errors to empty traces.

A future implementation must first bind the capture request to an exact target signature and canonical transaction ordinal, then define explicit per-transaction outcomes. It must preserve the failed target as non-authorizing, allow unrelated historical failures to remain represented as non-target replay outcomes, and still require complete scheduler task accounting, full slot replay, and bank-hash verification. It must also test:
1. A successful target alongside an unrelated failed transaction in the same slot.
2. A failed target transaction.
3. A target with a partial/missing runtime trace.
4. Duplicate signatures/task identities and missing scheduler completions.
5. Deterministic replay output across repeated local-ledger runs.

Until that design and its tests are implemented, this replay adapter must be described as a narrow successful-transaction diagnostic collector, not a generally usable historical trace exporter.

## C — Confirm

At this audited PR head, the existing local-ledger test verifies deterministic capture of one successful transaction and rejects non-root BankForks. It does not establish mixed-success/failure slot behavior. The exact-head Agave Historical Replay Evidence workflow completed with 174 tests passed and 0 failed. The separate Live Order Execution Simulation workflow is still in progress: unsigned-transaction simulation passed, but the pinned Agave compile/instrumentation job has not yet completed. These results do not establish the missing mixed-outcome behavior.

No production deployment, Mainnet activity, signing, transaction submission, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret mutation, or live-state migration is authorized by this audit.

## Safety disposition

Keep PR #133 Open, Draft, and unmerged. Keep live execution `not-authorized`. Preserve Paper Trading and Dashboard. Do not weaken fail-closed handling to make the replay fixture pass.
