# Historical capture trust-anchor provisioning

## Phase 1 implementation contract

`historical-token-account-capture-trust.mjs` reads the operator identity and initial rooted-chain anchor from server-side Worker environment bindings. It never reads the manifest, HTTP request, browser state, or capture-store data. It does not generate or accept private keys.

Required bindings:

| Binding | Purpose |
| --- | --- |
| `HISTORICAL_CAPTURE_TRUST_CONFIG_VERSION` | Must be `1` |
| `HISTORICAL_CAPTURE_OPERATOR_KEY_ID` | Auditable operator-key identifier |
| `HISTORICAL_CAPTURE_OPERATOR_PUBLIC_KEY` | Canonical base58 Ed25519 public key |
| `HISTORICAL_CAPTURE_STREAM_ID` | Exact configured capture stream |
| `HISTORICAL_CAPTURE_ROOT_ANCHOR_ID` | Auditable bootstrap-anchor identifier |
| `HISTORICAL_CAPTURE_ROOT_ANCHOR_SLOT` | Canonical non-negative decimal slot |
| `HISTORICAL_CAPTURE_ROOT_ANCHOR_BLOCKHASH` | Canonical base58 32-byte blockhash |

The loader returns a frozen trust-anchor object only when every binding is present and valid. Missing or malformed configuration returns `configured: false`; it never falls back to manifest-supplied values. The result deliberately reports `verified: false`: syntax validation is not proof that the operator key belongs to an authorized organization or that the root anchor is canonical.

## Operational provisioning requirements (not performed by this PR)

1. Obtain the operator's Ed25519 public key through an independently authenticated operator/key-management channel. Keep the corresponding private key outside this repository and outside the Worker runtime.
2. Review and approve the key ID, public key, stream ID, and rotation/revocation policy through the project's independent change-control process.
3. Obtain the bootstrap root slot and blockhash from an independently trusted finalized Solana source. Record the source, observation time, cluster identity, and reviewer approval alongside the anchor ID in the operator's external audit record.
4. Configure these non-secret trust values as server-side Worker environment bindings through the authorized deployment/change process. This code change does not edit Wrangler bindings, Cloudflare resources, secrets, namespaces, KV, Durable Objects, or production state.
5. Verify the values independently before enabling any consumer. Until all bindings are provisioned and reviewed, the loader remains unconfigured and all manifest authentication consumers must fail closed.

The root anchor is not self-authenticating merely because it is configured. Cluster identity and canonicality remain external trust decisions. Key rotation or anchor replacement must be explicit, reviewed, and auditable; never silently accept a new key or anchor from a submitted manifest.

## Separation from later phases

This module does not create the durable stream cursor, expected next sequence, or previous-manifest digest. Those belong to Phase 2's separately protected atomic cursor. It is not wired into the historical evidence validator, settlement, cost reconciliation, coordinator, or any live route. A successful configuration load alone must never set historical evidence `verified`, semantic CPI verification, settlement readiness, or live-trading readiness.

No private key is committed. No merge, deployment, signing, submission, Mainnet activation, or live-state mutation is part of this phase.


## Loader input-boundary review — 2026-12-01

The Worker-environment loader now bounds Base58 input length before BigInt decoding. A 32-byte Ed25519 public key or blockhash cannot require more than 44 Base58 characters; longer values are rejected as an invalid trusted-anchor encoding before numeric conversion. Regression coverage includes oversized operator-key and root-blockhash bindings.

The manifest verifier was also reviewed at source level: it snapshots hostile input through own data descriptors before validation or canonicalization, rejects accessors/proxies that cannot be safely inspected, enforces exact envelope/payload/trust shapes, verifies the pinned Ed25519 signature over canonical JSON, binds stream sequence and previous-manifest digest, and checks rooted parent-slot/blockhash continuity including the exact target transaction slot and blockhash.

The loader's configured result and the manifest's authenticated-operator-attestation result deliberately remain `verified: false`. These checks do not prove operator authorization beyond the independently provisioned key pin, Geyser event completeness, event-range digest recomputation, bootstrap-anchor canonicality, or historical account-state provenance. No downstream evidence or live-trading gate may be promoted from these results.

The trust-loader and manifest-authentication test files currently declare 6 and 20 Node tests respectively (26 total, counted from source). The new oversized-input regression has been added but has not been executed in this review. Exact-head GitHub Actions validation remains required.

No Worker binding, Cloudflare resource, secret, cursor storage, deployment, signing, submission, Mainnet setting, or live state was changed.


## Isolated cursor integration review — 2026-12-01

A source-level review of `historical-token-account-capture-cursor.mjs` and its test file found the cursor boundary remains isolated and fail-closed:

- Reads do not initialize state; initialization is a separate authenticated POST with no body.
- Commits require an existing cursor, an exact one-field JSON envelope, bounded streamed body size, fatal UTF-8 decoding, duplicate-key rejection at every object depth, and valid JSON media type.
- Cursor records are checked against the currently provisioned operator key, stream ID, root anchor, and exact field set. Configuration rotation does not silently reset persisted state.
- Manifest authentication occurs before state advancement. The transaction re-reads the record and compares revision, next sequence, and predecessor digest before atomically writing the next cursor.
- Identical concurrent commits cannot advance the cursor twice. A lost successful response can be recovered only when the exact manifest digest and resulting sequence match the current persisted cursor.
- Sequence/revision exhaustion, malformed records, invalid manifests, and storage errors remain fail-closed. Responses retain `verified: false`.

The cursor test file currently declares 29 Node tests by source inspection. This count is not an execution result. The class comment and Worker configuration confirm it is not yet bound in `wrangler.jsonc` or invoked from `worker.js`; therefore these source-level properties do not establish deployed Durable Object behavior, real storage transaction semantics, configured secrets, or operational readiness.

No concrete cursor defect was established in this read-only pass, so no cursor source change was made. The cursor must remain isolated until the production trust-provisioning, authenticated server-side invocation, durable-state lifecycle/backup, and exact-head CI requirements are independently addressed. No Cloudflare resource, binding, secret, deployment, signing, submission, Mainnet setting, or live state was changed.


## Bootstrap-anchor, event-digest, and account-provenance boundary review — 2026-12-01

Reviewed the manifest verifier, Worker trust-anchor loader, authenticated evidence composer, structural account-state validator, and their test sources.

### Confirmed source-level boundaries

- The configured root anchor is loaded from Worker environment bindings (anchor ID, slot, and blockhash) and bound into the manifest's parent-slot/parent-blockhash chain. The code does not independently prove that this provisioned checkpoint is a canonical finalized Solana ledger checkpoint. That proof must come from an independent trusted bootstrap procedure/provider and be audited before any trust state is initialized.
- `eventRangeDigest` is syntax-checked as a 32-byte hex digest and covered by the operator's Ed25519 signature, but the verifier does not recompute it from the underlying ordered event records. Therefore it authenticates the operator's digest assertion, not the completeness or contents of the event range.
- The account-state validator recomputes SHA-256 over each supplied account's `dataHex`, enforces account/program/state shape, and checks transaction/write ordering plus post-state consistency. Those checks establish internal integrity and structural consistency only; they do not independently obtain account bytes from a canonical historical ledger source or prove that the listed writes are complete.
- The composite verifier binds the evidence transaction signature, slot, transaction index, and blockhash to the signed manifest, and binds stream/rooted-tip fields. The provider ID and capture completeness assertions remain operator-supplied attestations, not independent provider identity or event-completeness proofs.
- All reviewed verifier results deliberately retain `verified: false`; no downstream settlement, reservation, principal-evidence, or live-trading authorization may treat these artifacts as independently verified historical state.

### Required before any trust promotion

1. Establish and record the bootstrap root from an independently trusted finalized-ledger source, with an explicit policy for provider quorum, finality, slot/blockhash confirmation, and key rotation.
2. Define a versioned, deterministic event serialization and ordering contract, then recompute the signed event-range digest from the actual retained event records; reject missing, duplicated, reordered, or out-of-range events.
3. Independently corroborate transaction signature, slot, transaction index, blockhash, account write versions, and pre/post account bytes against a canonical historical ledger/archive source.
4. Bind provider identity and capture-stream identity to separately provisioned trust, and prove startup snapshot plus notification continuity without relying solely on booleans asserted by the same operator.
5. Preserve the current fail-closed boundary until all independent checks and exact-head CI have evidence.

The five directly relevant test files currently declare 6 trust-loader tests, 20 manifest tests, 29 cursor tests, 11 composite authenticated-evidence tests, and 15 structural evidence tests (81 source-declared tests total). This is a source count only; none is represented as executed or passed in this review.

No concrete source defect was established in this pass, so no verifier or evidence code was changed. This review changed documentation only. No Worker binding, Durable Object, KV, namespace, secret, cursor/live state, deployment, signing, submission, Mainnet setting, or PR merge was changed.


## Worker and live-trading isolation review — 2026-12-01

Reviewed the current Worker entrypoint, authenticated API dispatch, live-route boundary regression tests, coordinator module boundary, and Mainnet release-gate documentation.

### Observed integration boundary

- The Worker entrypoint imports only the RPC response helper at module load. It does not import the historical capture trust loader, manifest verifier, cursor, structural account-state validator, or authenticated evidence composer.
- The Worker exports `LiveTradeCoordinator` for an isolated Durable Object namespace, but the Worker fetch handler contains no coordinator dispatch. The live API route boundary test injects a throwing getter for `LIVE_TRADE_COORDINATOR` and verifies it is never read.
- The same route tests cover unauthenticated requests, malformed bearer tokens, expired sessions, valid sessions hitting an unknown live route, and cross-origin mutations. They assert no coordinator access and no KV writes/deletes on those blocked paths.
- The live coordinator independently requires internal bearer authentication. Its reservation path requires trusted semantic instruction verification and all-in cost evidence; the documented production provider currently does not supply either, so reservations remain blocked.
- The live-trading module's execution function explicitly throws that live execution is not implemented; it does not sign or submit a transaction.
- The authenticated historical evidence composition remains a standalone API. Its documentation says no Worker route or scheduled handler invokes it, and its result remains `verified: false`.

### Security conclusion and limits

This source review found no path connecting historical capture evidence to a live reservation, signing, submission, or settlement decision. It also found no public Worker route dispatching to the coordinator. This is a source-level conclusion, not a runtime deployment proof: the exact-head CI workflow runs are still required to execute the regression tests, and no Cloudflare preview or production runtime was invoked.

The Worker does contain paper-trading scheduled behavior and Mainnet RPC endpoints for market observation; this review does not describe those read-only market data requests as live transaction execution. The repository's Mainnet gate documentation continues to prohibit deployment as a live trader and states that signing/submission are not implemented.

No code change was made because no integration defect was established. No bindings, namespaces, Durable Objects, KV, secrets, live state, deployment, signing, submission, Mainnet setting, or PR merge were touched.


## Funded Devnet workflow trusted-ref hardening — 2026-12-01

A workflow-dispatch trust-boundary issue was found during source review: the funded Devnet job required an explicit boolean opt-in, but it did not restrict the selected ref to a trusted branch. A maintainer dispatching the workflow on an untrusted PR branch could have caused the job to check out PR-controlled lifecycle code while exposing the dedicated Devnet RPC secret.

The workflow now requires all three conditions before the funded job can run:
- event is `workflow_dispatch`;
- selected ref is exactly `refs/heads/main`;
- `run_funded_devnet_lifecycle` is explicitly `true`.

The funded job now checks out only `github.sha` from that selected trusted ref. Its secret remains scoped to the funded job; the pull-request/read-only job continues to use the public Devnet RPC endpoint and receives no repository RPC secret. Regression assertions require the trusted-ref condition and checkout SHA and reject PR-head checkout in the funded job.

This is a workflow configuration hardening only. The funded job was not dispatched; no faucet request, signing, transaction submission, Devnet transfer, Mainnet action, Cloudflare change, or deployment was performed. Exact-head CI must still execute the regression tests before this change is considered validated.


## CI workflow least-privilege hardening — 2026-12-01

Reviewed the Node test, Worker dry-run validation, frontend syntax, and Devnet preflight workflows. The Worker and Devnet workflows already declare read-only repository permissions. The Node test and frontend syntax workflows did not explicitly constrain the Actions token permissions or job duration.

Both now declare top-level `permissions: contents: read` and bounded job timeouts (20 minutes for Node tests; 5 minutes for frontend syntax validation). This reduces the authority of code executed in those jobs and bounds runaway jobs without changing their test commands or deployment behavior.

The Worker validation remains a Wrangler dry-run only; no deployment command without `--dry-run` was introduced. The Devnet funded job remains restricted to explicit workflow dispatch on `refs/heads/main`, with no funded job run in this review.

These are configuration-level source changes. Exact-head CI must still execute before any test result is considered passed. No secrets, Cloudflare resources, bindings, namespaces, Durable Objects, KV, live state, deployment, signing, submission, Mainnet action, or PR merge was performed.


## Devnet workflow regression-test source correction — 2026-12-01

A source inspection found two literal escaped newline sequences embedded in the Devnet workflow trust-boundary test assertions. They were intended to be ordinary source line breaks, but the literal backslash-n text would make the JavaScript test source invalid. Corrected the two sequences so the assertions are separate JavaScript statements. The assertions still enforce the funded job's trusted `main` ref, exact `github.sha` checkout, and rejection of PR-head checkout.

This is a source correction only. The test suite has not been executed in this environment; a passing result must come from CI on the exact resulting commit SHA. No funded Devnet lifecycle, faucet request, signing, transaction submission, Mainnet action, deployment, Cloudflare resource change, or PR merge was performed.


## Paper-trading idempotency intent binding — 2026-12-01

Source review found that `PaperTradingState` previously recorded only the mint as the intent for a `paper-buy` request ID. A replay using the same request ID and mint but a different price could therefore be accepted as an idempotent replay even though the simulated trade inputs differed. The request now validates the mint and positive finite price before replay lookup and binds the idempotency intent to both values. A regression test covers changed-price and invalid-price replays and confirms that neither changes the original paper position or balance.

This is a paper-trading state correctness fix only. The Node test suite has not been executed here; CI evidence must match the resulting exact commit SHA. It does not enable live trading, signing, or transaction submission.


## PaperTradingState transaction rollback test fidelity — 2026-12-02

The PaperTradingState test storage previously wrote directly to its backing map from inside a simulated transaction. If a callback failed after a write, the test double retained the partial mutation, unlike the atomic commit/rollback contract expected from Durable Object storage transactions. The test double now stages writes in a private map and publishes them only after the callback completes successfully. A one-shot commit-failure injection regression test verifies that a failed automation-state transaction returns an error without changing the persisted state or revision.

This improves unit-test fidelity; it is not a real Cloudflare Durable Object runtime test and does not prove platform crash-recovery behavior. The Node suite has not been run in this environment. Exact-head CI remains required. No live state, KV, Durable Object, namespace, binding, secret, deployment, signing, submission, Mainnet setting, or PR merge was touched.


## Dependency audit reproducibility — 2026-12-02

The Node test workflow previously ran `npm audit fix --ignore-scripts --no-fund || true` before its enforced audit. That step could silently rewrite the temporary dependency tree and lockfile to newer semver-compatible versions, making the audit describe an automatically modified resolution rather than the initially resolved test dependency set. Removed the automatic fix step. The workflow now audits the generated temporary lockfile as resolved and fails closed when vulnerabilities or an unsuccessful audit exit are reported. Dependency remediation must be an explicit reviewed change rather than an implicit CI mutation.

This is a CI configuration change only. The Node test suite and audit have not been executed for the resulting commit; exact-head CI is required. No dependency versions in the project manifest were changed, and no deployment, signing, submission, Mainnet setting, Cloudflare resource, secret, binding, or live state was touched.


## PaperTradingState concurrent initialization regression — 2026-12-02

Added a regression test that issues three simultaneous first-read requests against an uninitialized PaperTradingState instance. It asserts that every caller observes the same imported legacy balance/trade snapshot, revision remains zero, the single persisted Durable Object record has its migration marker cleared, and the KV completion marker is complete. This covers the initialization interleaving in the serialized transaction test double; it is not a Cloudflare production-runtime or KV consistency guarantee.

The test suite has not been executed in this environment. Exact-head CI remains required. No live KV, Durable Object, namespace, binding, secret, deployment, signing, submission, Mainnet setting, or PR merge was touched.


## PaperTradingState migration failure and isolate-race regressions — 2026-12-02

Added two targeted tests: (1) two independently constructed isolate instances sharing the same Durable Object storage and KV namespace concurrently initialize, and both must observe one imported record at revision zero with a completed marker; (2) a one-shot failure writing the `initializing` KV marker must leave no partial Durable Object record, return a fail-closed error, and allow a later retry to import the unchanged legacy snapshot. Together with the existing interrupted-completion-marker and missing-DO-storage tests, these cover the principal migration interruption boundaries in the test harness.

These are deterministic unit tests using a serialized transaction test double, not a proof of Cloudflare KV consistency or production crash semantics. They have not been executed in this environment; exact-head CI remains required. No live KV, Durable Object, namespace, binding, secret, deployment, signing, submission, Mainnet setting, or merge was touched.


## PaperTradingState runtime idempotency regression — 2026-12-02

Extended the Miniflare Durable Object runtime test to issue two concurrent `paper-buy` requests with the same request ID, mint, and price. Both responses must be successful, exactly one must be marked as a replay, and the ledger must contain only one additional trade/charge. A subsequent replay using the same ID but a changed price must return HTTP 409. This exercises the transaction/idempotency behavior in the Miniflare runtime rather than only the in-memory test double.

The test has been added but not executed in this environment; exact-head CI must run it. Miniflare is still not proof of Cloudflare production behavior. No live state, KV, Durable Object, namespace, binding, secret, deployment, signing, submission, Mainnet setting, or merge was touched.


The same Miniflare runtime test also performs three concurrent first reads before any Durable Object state exists. Each must observe the one-time KV-imported balance and revision zero. This adds runtime-level concurrent initialization coverage alongside the in-memory isolate-race regression; it remains unexecuted until exact-head CI runs.
