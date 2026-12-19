# Phase 92 — Runtime capture to historical replay schema-v2 artifact bridge

Status: **target-transaction artifact assembly implemented; source authentication and replay trust remain unverified**.

## A — Analyze

The pinned Agave offline replay adapter returns slot-qualified scheduler completion records containing the exact runtime trace and transaction signature. The offline JavaScript runner previously collected these records but returned only a generic `records` envelope. The schema-v2 historical replay validator consumed a separate artifact shape. Without an explicit bridge, a caller could accidentally reconstruct the trace from another source, select the wrong task, or omit the runtime signer authorization records.

## B — Build

Added `buildAgaveHistoricalReplayArtifactFromCapture({ captureResult, expected, programVersions })` to `solana-agave-offline-replay-runner.js`.

The bridge:
1. Accepts only a successful bounded result from `runAgaveOfflineHistoricalReplay`.
2. Selects exactly one completion by the expected slot, canonical transaction ordinal/task ID, and exact transaction signature.
3. Rejects missing, duplicate, wrong-slot, wrong-ordinal, or wrong-signature completion records.
4. Carries the exact captured frame array forward unchanged, including runtime-owned `signerAuthorizations` records; it does not synthesize signer records.
5. Carries the pinned Agave runtime identity, cluster genesis hash, snapshot provenance, contiguous replay range, manifest digest, target bank hash, and canonical program-version records into schema v2.
6. Runs `validateAgaveHistoricalReplayArtifact` against the caller's independently SDK-decoded expected transaction binding before returning the artifact.
7. Returns the artifact only as `historical-replay-structure-valid-untrusted`; producer, replay, signer, writable, and execution trust flags remain false.

The runner now preserves a bounded, exact-field copy of the historical program-version records returned by the canonical replay adapter. The schema-v2 artifact bridge requires this manifest; it does not fabricate program hashes.

Regression coverage exercises successful target capture assembly, missing/duplicate/wrong-slot/wrong-signature target completions, missing program-version evidence, and malformed outer-instruction binding. The existing historical replay workflow includes the offline runner tests and will validate this work on the exact PR head.

## C — Confirm / limits

This bridge closes a data-shape and selection gap between the offline runtime capture collector and schema-v2 validator. It does not prove that an adapter is the pinned Agave implementation merely because it claims the correct mode or identity. The runtime and replay outputs still require an independently governed producer identity, authenticated build provenance, trusted verifier context, trusted time, external anti-rollback state, and independent ledger/snapshot provenance.

The following remain false:
- `producerAuthenticityVerified: false`
- `historicalReplayVerified: false`
- `signerPrivilegesVerified: false`
- `writablePrivilegesVerified: false`
- `routeCpiVerified: false`
- `deployedProgramReconciliationVerified: false`
- `execution: not-authorized`

## Safety

PR #133 remains Open/Draft/unmerged. No signing, transaction submission, Mainnet activation, Production deployment, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret/state mutation, or live-state migration. Paper Trading and Dashboard remain preserved.
