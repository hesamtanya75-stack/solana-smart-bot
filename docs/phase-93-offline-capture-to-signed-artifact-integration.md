# Phase 93 — Offline capture to signed artifact verification integration

Status: **integration regression and runtime capture pipeline verified on exact PR head `a7e51349a1200b7beeabb99f41956c1e2072e13a`; independent producer trust remains unproven**.

## A — Analyze

Phase 92 added a bounded bridge that selects the exact slot/task/signature completion from the offline Agave replay capture and constructs a schema-v2 historical replay artifact. The repository already had a separate artifact-attestation verifier that validates schema-v2 transaction binding, a root-signed producer registry, and the producer's detached signature. Those modules were tested independently, but no regression proved that the artifact emitted by the offline capture bridge could be consumed unchanged by the signed-artifact verification path.

That gap risks future callers rebuilding or transforming the artifact between capture and verification, accidentally dropping runtime signer authorization evidence or changing transaction binding fields.

## B — Build

Extended `tests/solana-agave-artifact-attestation.test.mjs` with an integration regression that:
1. Supplies a bounded, slot-qualified offline replay capture result with the pinned Agave runtime identity, historical snapshot/replay fields, target transaction identity, program-version manifest, and exact captured runtime frames.
2. Calls `buildAgaveHistoricalReplayArtifactFromCapture` with the independently decoded expected transaction binding.
3. Asserts that the resulting schema-v2 artifact is byte-shape equivalent to the canonical fixture, with no manual reconstruction or field translation.
4. Sends that exact artifact directly into `verifyAgaveReplayArtifactAttestation`, using the existing ephemeral test-only root and producer keys and signed registry fixture.
5. Requires structural binding, registry signature, and producer signature checks to pass while producer authenticity, historical replay, signer/writable privilege verification, and execution authorization remain false.

The test uses ephemeral in-process test keys only. It does not provision keys, persist secrets, access a network, sign transactions, or submit transactions.

## C — Confirm / limits

Exact-head CI on PR #133 head `a7e51349a1200b7beeabb99f41956c1e2072e13a` completed for the current branch head. These results are associated with this exact SHA; no earlier-head CI is reused:

- Agave Historical Replay Evidence Tests — run `47770118217`: **success**. This includes the capture-to-schema-v2-artifact integration test, detached artifact/registry verification regressions, offline replay runner, capture collector, runtime trace validator, and Scheduler completion sink tests.
- Live Order Execution Simulation Tests — run `47770118196`: **success**. The pinned Agave runtime patch applied and compiled; invoke-signed PDA authorization, explicit runtime trace capture, inherited signer classification, bounded Runtime Sink regressions (`bounded_sink_`), Scheduler completion sink regression (`test_replay_completion_sink`), and Local Ledger replay capture regression (`test_offline_ledger_replay_capture`) all passed. Read-only unsigned transaction simulation also passed.
- Live Order Reconciliation Tests — run `47770118206`: **success**.
- Live Order Policy Tests — run `47770118163`: **success**. Wrangler validation was a dry-run only.
- Worker state initialization tests — run `47770118165`: **success**. Worker/DO build and syntax checks completed without deployment.
- Manual funded Devnet lifecycle workflow — run `47770118237`: workflow **success**; `funded-devnet-lifecycle` and `require-explicit-confirmation` jobs were **skipped**. No funded Devnet lifecycle ran.
- Cloudflare Worker Preview — run `47770118265`: **skipped** by the safety guard; no Preview publication or deployment occurred.

The bounded Runtime Sink tests verify bounded task/frame/byte capture, duplicate task/signature rejection, fail-closed capture errors, slot-scoped replay, scheduler-drain requirements, complete expected task sets, and deterministic export ordering. The Scheduler regression confirms committed-transaction completion reaches the sink with the explicit runtime trace and that sink failure aborts the scheduler result. The Local Ledger regression captures a deterministic trace from a temporary local ledger twice and rejects non-root bank forks. These are local regression tests, not a funded Devnet lifecycle or a live ledger migration.

This integration proves that the repository's capture bridge and signature-verification modules interoperate on the same schema-v2 artifact. It does not establish the caller-supplied root key's governance, provider identity, trusted time, durable anti-rollback state, producer isolation, canonical ledger provenance, or independent build provenance. Test-only keys and local fixtures are not independent trust evidence.

The following remain false:
- `producerAuthenticityVerified: false`
- `historicalReplayVerified: false`
- `signerPrivilegesVerified: false`
- `writablePrivilegesVerified: false`
- `routeCpiVerified: false`
- `deployedProgramReconciliationVerified: false`
- `execution: not-authorized`

Independent Producer Trust still requires an independently governed provider/bootstrap, authenticated transport and signed response, verifier-owned nonce/audience, trusted time, and an external durable atomic anti-rollback registry. These dependencies are not provisioned; do not replace them with mocks or repository constants.

## Safety

PR #133 remains Open/Draft/unmerged. No merge, Production deployment, Mainnet trading/signing/submission, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret/state mutation, or live-state migration. Paper Trading and Dashboard remain preserved.
