# Phase 101 — historical replay verification source audit

Status: **source audit complete; independently verified historical replay remains unproven.** Audited PR #133 head: `d87c1148988817cae0c25b340c70a1d8fe01aa68`. This phase is diagnostic/documentation only. It does not fetch ledger data, provision a snapshot trust root, alter runtime configuration, or authorize execution.

## A — Analyze: exact source findings

Reviewed:

- `solana-agave-historical-replay-evidence.js`
- `solana-agave-offline-replay-runner.js`
- `solana-agave-replay-capture-collector.js`
- `solana-agave-scheduler-completion-sink.js`
- `agave-patches/phase-62-runtime-instruction-trace.patch`
- `tests/solana-agave-historical-replay-evidence.test.mjs`
- `tests/solana-agave-offline-replay-runner.test.mjs`
- `tests/solana-agave-replay-capture-collector.test.mjs`
- `tests/solana-agave-scheduler-completion-sink.test.mjs`
- `docs/phase-62-agave-historical-replay-producer-design.md`
- `docs/phase-93-offline-capture-to-signed-artifact-integration.md`
- `docs/phase-113-historical-replay-failed-transaction-boundary-audit.md`

### 1. The artifact validator proves bounded structure and binding, not replay occurrence

The schema-v2 validator checks a pinned Agave source commit and supplied binary/feature digests; cluster/genesis, slot, block ID, transaction signature, recent blockhash and ordinal; snapshot root and provenance digest fields; a contiguous ancestor-slot range; target bank hash; historical program-version hashes; trace ancestry; exact compiled outer-instruction binding; account-index consistency; CPI account propagation; and signer/writable privilege constraints.

However, its own contract describes the result as `historical-replay-structure-valid-untrusted`. The supplied snapshot provenance digest, replay manifest digest, bank hashes, program-version hashes and trace are structurally checked and bound, not independently authenticated by this validator. It explicitly returns `historicalReplayVerified: false`.

### 2. Offline runner enforces a strong adapter contract, but the adapter is an untrusted boundary

The runner requires an explicitly offline adapter, a pinned Agave commit, a runtime binary/feature digest, a pre-target snapshot, an exact target identity, ordered task IDs, bounded completion capture, scheduler drain, target bank-hash equality, read-only canonical-ledger assertions, no RPC fallback, complete ancestor/inter-slot/target-slot assertions, and exact target transaction fields.

Crucially, `verifySnapshot()` and `replayRange()` are adapter-provided functions. The runner consumes their returned `provenanceDigest`, `manifestDigest`, `schedulerDrained`, `slotReplayVerified`, `bankHashVerified`, and `canonicalLedger` assertions. The JavaScript boundary cannot independently establish that the adapter actually read the claimed canonical ledger, verified the snapshot's provenance, completed every ancestor, or computed the asserted bank hashes. These adapter results are evidence inputs, not independently authenticated facts.

### 3. Collector and Rust scheduler sink provide capture integrity, not historical provenance

The JavaScript collector checks the caller-supplied expected task set, duplicate/missing/unexpected completions, slot-scoped identities, ordinals, outcome shape, trace bounds, resource limits and canonical export order. The pinned Agave patch adds opt-in runtime trace capture from the live transaction context and a bounded scheduler completion sink, with explicit failed/succeeded outcomes, exact task-set drain and duplicate/resource checks.

These are meaningful capture and consistency controls. They do not by themselves prove that the replay input ledger was complete and canonical, that the starting snapshot was independently trusted, that the exact deployed historical program state was sourced from an authoritative archive, or that the produced artifact came from an independently authenticated producer.

### 4. Existing tests include fixtures and a deterministic local-ledger regression

The JS offline-runner tests use an in-process adapter fixture whose `verifySnapshot` and `replayRange` methods return prepared records and boolean assertions. These tests prove fail-closed orchestration and binding behavior, not a live external historical source.

The pinned Agave patch/design and workflow also describe a deterministic local-ledger integration regression and compile/runtime checks. Those tests demonstrate that the instrumented runtime can capture traces through the scheduler/ledger path for a controlled fixture. They do not supply an independently governed snapshot/ledger provenance root, external archive completeness proof, or independent verifier attestation for arbitrary historical evidence.

### 5. Failed-transaction handling is safer, but not an authenticity proof

The scheduler sink and target-artifact assembler preserve unrelated failed transactions as explicit failed outcomes while refusing a failed exact target or a successful target with missing/partial trace. This avoids falsely treating failed execution as successful evidence. It does not upgrade producer authenticity or historical replay verification.

## B — Required evidence before Gate 5 can pass

Do not set `historicalReplayVerified` true based on structural validity, local fixtures, adapter booleans, hashes without trusted provenance, or a successful CI run. Required evidence includes:

1. Independently governed source identity for the historical ledger/archive and snapshot provider, with out-of-band trust bootstrap.
2. Authenticated snapshot manifest and provenance binding genesis, root slot, bank hash, archive object digests, creation process, and source/operator identity.
3. Canonical ledger completeness evidence for every required ancestor slot, including exact slot/entry/transaction ordering, shred/entry integrity, fork choice, skipped-slot treatment, and target-slot completeness.
4. An independently verified replay manifest binding the exact source archive/snapshot, target slot/block/transaction ordinal/signature, all ancestor inputs, and the resulting target bank hash.
5. Independently authenticated Agave binary/build identity, feature set, patch set, program deployment history and upgradeable ProgramData state for the target slot.
6. A verifier-owned execution path that actually performs the replay and derives scheduler-drain, completeness, inter-slot and bank-hash outcomes from the replay implementation—not booleans supplied by an arbitrary adapter.
7. Independent replay reproduction or a separately governed verifier attestation, with canonical positive/negative test vectors for missing ancestors, fork substitution, incomplete target slot, altered entries, wrong bank hash, missing account state, program upgrade substitution, failed target, partial trace, and archive outage.
8. Signed evidence binding the final artifact digest to the independently authenticated source, replay process, runtime build and verifier identity.

All trust roots, archive credentials and signing keys must be independently governed and remain outside caller-controlled request data, repository constants, test fixtures, Worker bindings and ordinary CI variables. No such endpoint, key, provider or archive identity is invented by this audit.

## C — Build disposition

No safe code-only change can convert caller-supplied adapter results or structural digests into independent historical truth. Existing fail-closed behavior remains correct:

- `historicalReplayVerified: false`
- `producerAuthenticityVerified: false`
- privilege and deployed-program reconciliation flags remain false
- `execution: not-authorized`

The bounded validator, capture collector, scheduler sink, target binding and deterministic local-ledger regression remain useful implementation foundations. Gate 5 remains blocked until the independent ledger/snapshot provenance and verifier evidence above are supplied and reviewed.

## D — CI and safety checkpoint

At audit start, PR #133 was Open/Draft/unmerged at `d87c1148988817cae0c25b340c70a1d8fe01aa68`. Exact-head observations for that SHA:
- Agave Historical Replay Evidence Tests — success.
- Live Order Policy Tests — success.
- Live Order Reconciliation Tests — success.
- Cloudflare Worker Preview — skipped.
- Live Order Execution Simulation Tests — still in progress; unsigned transaction simulation succeeded while pinned Agave patch compilation remained in progress.
- Worker state initialization tests — still in progress.
- Manual funded Devnet workflow — workflow success; explicit-confirmation and funded-lifecycle jobs were skipped.

These results apply only to the audited parent SHA. CI for this new documentation commit must be checked independently; no previous-head results are reused.

No merge, Production/Preview deployment, Mainnet activation, signing, transaction submission, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret/state mutation, or live-state migration occurred. Deno remains outside this workstream and was not inspected.
