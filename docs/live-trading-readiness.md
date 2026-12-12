# Live Trading Readiness — Working Preparation

This branch is preparation only. It is not a live-trading release and does not enable signing, swap submission, automatic trading, or deployment.

## Verified current behavior

- The Worker is the Cloudflare runtime (`worker.js`).
- The discovery and risk pipeline is in `inspectMint()`; it checks market liquidity/volume, mint and freeze authority, holder concentration, RugCheck, and selected Token-2022 extensions.
- `autoBuy()` currently subtracts a fixed simulated amount and records `mode: "paper"`. It does not request a Jupiter swap quote, build a swap transaction, sign it, or submit it.
- `refreshTrades()` closes simulated positions using price thresholds and updates the paper balance. It does not execute an on-chain sell.
- State is coordinated through the `PAPER_STATE_COORDINATOR` Durable Object. This paper state must not be treated as a real wallet balance or real position ledger.
- `/health` currently reports `mode: "paper-trading"`.
- The authorized `/api/state` interface can update paper-state fields, including the simulated balance. This is not a wallet balance endpoint and must remain isolated from any future live ledger.
- The scheduled handler only calls the paper `refreshTrades()` and `autoBuy()` paths. It must not be repurposed to submit live orders until a separate execution and authorization design is implemented.

## Scope of the current policy helper

The branch's `validateLiveOrderPolicy()` is a local fail-closed input validator only. It checks the shape and freshness of supplied evidence; a `trusted: true` flag or `passed: true` value does not prove who produced that evidence or that it was tamper-resistant. The helper also checks that an idempotency key is present and bounded, but it does not store keys or prevent replay by itself. Before any execution path exists, quote/risk provenance must be authenticated server-side and idempotency must be enforced with durable, atomic order-state storage and reconciliation.

## Implementation acceptance checklist

A live execution implementation is not complete until all of these are implemented and tested:

1. Separate real-wallet positions and accounting from paper state; never infer wallet funds from the paper balance.
2. Define explicit operator-configured limits: per-order spend, daily spend, open positions, slippage, estimated total transaction fee, and emergency pause.
3. Require fresh, trusted quote and token-risk evidence at order time; reject stale, missing, malformed, or inconsistent evidence.
4. Build and validate the swap transaction from a trusted provider; verify input/output mints, amount, recipient, minimum output, and fee bounds before signing.
5. Keep signing material out of Worker source, KV, logs, GitHub, and browser storage. Use a supported secure signing boundary or explicit wallet approval; never accept a seed phrase/private key through the dashboard.
6. Simulate where supported, then submit only under the configured authorization policy; record signature and confirmation state idempotently.
7. Handle timeout/unknown submission status without blindly resubmitting; reconcile signatures and balances before retrying.
8. Implement real sell execution and reconciliation, not price-only paper closures.
9. Add unit tests, mocked provider integration tests, failure/replay/idempotency tests, and isolated Preview validation.
10. Keep live mode disabled by default. No production deployment, merge, or live order is performed by this preparation branch.

## Safe operational sequence

- Continue implementation and automated tests on this branch.
- Validate in isolated Preview with no funded wallet and no production state migration.
- Review all limits, wallet/signing model, and transaction authorization before any funded test.
- Production activation and actual trades require a separate explicit operation approval.


## Numeric and address validation boundaries

The policy helper now converts its daily-spend ledger, order amount, estimated fee, and configured daily cap to integer lamports before summing and comparing. This avoids floating-point boundary drift in daily spend checks, and values that cannot be represented safely at lamport precision fail closed. The quote-input comparison still uses a numeric tolerance and remains a preparation-only check, not execution-grade amount binding. The eventual execution path must use `live-order-units.js` decimal-string conversion end-to-end for SOL and token atomic units; it must not use floating-point values as authoritative transaction or accounting amounts.

The Base58 mint check currently verifies only a plausible character set and string length. It does not decode the address to confirm exactly 32 bytes, prove that the account exists, or verify its on-chain owner and token-program type. Those checks must be performed against trusted chain data before any live order is authorized.


## Evidence provenance is not established by this validator

The policy helper only validates fields supplied to it. In particular, `quote.trusted === true` and `riskEvidence.passed === true` are caller-provided assertions, not cryptographic or server-side proof of origin. Do not connect this helper directly to transaction signing or submission. A future order service must fetch or independently verify the quote and risk response from approved server-side sources, bind the evidence to the exact mints and amount, and prevent client-side replacement between validation and execution. The helper's freshness checks are necessary but not sufficient for live authorization.


## Exact amount conversion helper (isolated)

The branch now includes `live-order-units.js`, which converts plain decimal strings to integer atomic units using explicit decimals, and converts integer units back to a canonical decimal string. SOL helpers use 9 decimals (lamports). The module rejects JavaScript Number inputs, signs, exponent notation, excess fractional precision, invalid decimal counts, and negative/non-BigInt atomic values. It is covered by `tests/live-order-units.test.mjs` and included in the dedicated Node 20 policy-test workflow. This utility is not yet wired into the Worker, quote provider, order ledger, or transaction path; it does not authorize or execute trades.


## Order lifecycle and retry safety (isolated rules)

The branch includes a pure lifecycle helper with the statuses `created`, `validated`, `submitted`, `reconciliation_required`, `confirmed`, `failed`, and `rejected`. It disallows skipping directly from validation to terminal confirmation, requires a signature once submission is recorded, and blocks blind resubmission for submitted or uncertain orders. An uncertain submission must be reconciled by signature before it can be marked confirmed or failed. This is only a state-transition validator: it is not a durable ledger, does not enforce unique idempotency keys across requests, and is not wired to the Worker or any RPC/signer. Durable atomic storage and actual chain reconciliation remain required before execution.


## Strict order-record schema

The lifecycle validator now rejects unsupported top-level order fields and validates optional finalization timestamps and failure-reason length. This prevents arbitrary caller-supplied fields (including accidental secret-bearing properties) from being accepted into the isolated ledger record. It is a schema boundary, not a substitute for authenticated request construction or secret scanning.

## Isolated transactional ledger adapter

An additional `live-order-ledger.js` adapter uses a Durable Object-style transactional storage interface to atomically create an order record, reject reuse of an idempotency key with a different request fingerprint, and compare-and-swap status transitions by version. Its unit tests use a serialized in-memory storage stub only; they do not prove Cloudflare runtime behavior or cross-instance production guarantees. The adapter remains unbound and unwired, does not independently authenticate or calculate the request fingerprint, and cannot sign, send, or confirm a transaction. It is groundwork, not live trading readiness.


## Daily-spend precision regression and CI

The policy regression suite now includes an exact daily-limit boundary and a just-over-limit case. The validator compares spend in integer lamports rather than adding JavaScript floating-point SOL values. The dedicated `Live Order Policy Tests` workflow passed on the current preparation head (`531a79bc2bea63e0b75e6c4ab5abe049e5ac8e73`). This confirms the isolated Node test suite only; it does not certify a wallet, signer, transaction builder, live buy/sell, or Mainnet readiness.


## Terminal lifecycle requires explicit reconciliation metadata

The lifecycle validator now requires a terminal confirmed or failed record to carry a positive reconciliation timestamp and a reconciliation result matching that terminal status, in addition to its signature and finalization timestamp. This prevents the pure state helper or ledger transition API from marking an order terminal with only a generic status change. The metadata is still caller-supplied: it does not prove an RPC lookup occurred and is not an authenticated chain receipt. Actual server-side signature/balance reconciliation and trusted provenance remain prerequisites before execution.


## Read-only Solana signature reconciliation adapter

Added `solana-signature-reconciler.js`, an injected-RPC read-only adapter using `getSignatureStatuses` with transaction-history search. It reports `confirmed` or `failed` only when the signature is finalized; absent or non-final statuses remain `pending`. RPC transport and malformed responses fail closed. Unit coverage is included in the dedicated policy CI workflow. This adapter does not submit transactions, authenticate a provider's response, persist lifecycle state, or independently prove that an authorized execution path sent the transaction; integration with trusted ledger records and server-side evidence is still pending.


## Server-side ledger reconciliation gate (isolated)

The LiveOrderLedger now rejects direct confirmed/failed transitions. Terminal updates must use its reconcile(orderId, expectedVersion) method with a server-injected signature reconciler. The method reads the stored signature from the uncertain order, calls the injected read-only RPC adapter outside the storage transaction, requires evidence to echo the exact signature, and leaves non-final statuses pending. For finalized outcomes it performs a version-checked transactional commit and stores the reconciled terminal state. Stale versions, mismatched signatures, malformed evidence, RPC failures, and missing finalized slots fail closed.

The adapter/ledger integration is still an isolated library boundary and is not wired to a Worker route or live order submission. The injected reconciler must be constructed only in trusted server code; never expose it as a client-controlled callback or accept reconciliation metadata from dashboard/API input. These tests use mocked RPC/storage and do not constitute a funded-chain or production Durable Object integration test.


## HMAC evidence binding (isolated preparation)

Added `live-order-evidence-attestation.js` to HMAC-SHA-256 attest a server-constructed evidence envelope. The signed payload binds an idempotency key, exact input/output mints, atomic input amount, the quote response, and the risk snapshot; verification checks the expected order binding, signature, and expiry. The helper rejects unsupported quote provenance, stale/failed risk data, malformed bindings, and modified payloads. Tests are included in the dedicated Node 20 workflow.

This is an integrity/authentication primitive only when its signing secret is held exclusively by trusted server code and signing is performed only after independently obtaining and validating provider/risk evidence. It is not yet called by a Worker route, does not establish that the underlying quote/risk source is correct, and does not authorize a transaction. Keep the HMAC secret out of browser code, KV state, logs, and source control. No transaction signing or submission was added.


## Read-only finalized wallet balance and position reconciliation

The Worker exposes `POST /api/wallet/reconcile` behind the shared authenticated `/api/*` session guard. A missing, expired, or stale-auth-generation session is rejected before the reconciliation route runs. The endpoint accepts exactly one field: a public Solana owner address. It validates the base58 address as a 32-byte public key, reads native SOL balance and SPL Token + Token-2022 accounts at `finalized` commitment, and aggregates raw token atomic amounts with `BigInt` to avoid floating-point loss. Empty/zero token accounts are omitted; malformed or oversized token-account responses fail closed rather than return a partial portfolio. The endpoint reports the RPC context slots and explicitly notes that these separate reads are not an atomic single-slot snapshot.

No wallet secret or signing capability is accepted. This endpoint does not mutate paper state, open positions, the live-order ledger, or execute trades. The capability is surfaced in the dashboard wallet panel: after dashboard login, the operator can enter a public wallet address and request a balance/portfolio check. The UI accepts the response only when `execution: "not-authorized"`, displays SOL and verified token-account positions, and warns that the separate finalized reads are not an atomic snapshot. The panel does not request a wallet signature, accept private keys, or expose transaction actions. CI includes mocked tests proving unauthenticated access is rejected before RPC access and that an authenticated session can receive a mocked finalized snapshot without paper-state mutation. A configured Cloudflare Preview RPC integration test remains outstanding; dashboard code and mocked tests do not establish that a deployed Worker is reachable or configured for Mainnet RPC.

## Authenticated evidence preparation + Durable Object reservation (isolated)

The authenticated Worker route `POST /api/live-order/evidence` accepts only the idempotency key, input/output mint, and positive atomic-unit amount. The Worker independently inspects the output token and obtains a Jupiter quote using server-side configuration; `LIVE_ORDER_EVIDENCE_HMAC_SECRET` binds that evidence and `JUPITER_API_KEY` remains server-only.

Before returning success, the Worker forwards the binding and HMAC attestation to the internal `LIVE_ORDER_LEDGER` Durable Object. The isolated SQLite Durable Object verifies the HMAC again and atomically reserves the idempotency key through `LiveOrderLedger.create()`. The ledger stores a request fingerprint, `created` status, evidence digest, and evidence issue/expiry times—not the raw provider payload, transaction, or signature. A repeated identical request returns the existing reservation; key reuse with a different binding conflicts. Concurrent duplicate requests are covered by a serialized transaction test. The ledger also refuses to advance evidence-only records from `created` into `validated` or any later execution lifecycle; an explicit `rejected` transition remains available.

The response remains `mode: read-only-evidence` and `execution: not-authorized`. This is a durable **evidence reservation**, not a submitted or executable trade. It does not build a swap transaction, accept a wallet/private key, sign, submit, change paper balance, or create a real position. The Worker and Durable Object bindings are declared in `wrangler.jsonc`; syntax and 71 Node tests passed on the last verified test run. Wrangler configuration dry-run validation is now in CI; it is not a deployment. Cloudflare Preview integration with configured secrets remains outstanding. Keep this branch undeployed and live execution disabled.


## Evidence reservation collision guard (latest preparation)

The ledger now treats evidence-bearing and non-evidence reservations as distinct immutable records. If a duplicate idempotency key has the same request fingerprint but one record carries an evidence digest and the other does not (or the digests differ), it returns a conflict rather than reporting a duplicate success. Regression coverage checks both evidence-to-plain and plain-to-evidence reuse. This prevents a pre-existing plain reservation from being mistaken for a verified evidence reservation. The change is branch-only; its newest CI run is being checked. It does not enable execution.

## Holder concentration gate (implemented; complete enumeration still required)

The Worker uses a tested fail-closed helper to aggregate validated parsed token-account amounts by wallet owner with BigInt. It verifies mint, token-program owner (SPL Token or Token-2022), unique account address, and equality between largest-account RPC amount and parsed account amount. It only treats the distribution as complete when the validated sample sums exactly to the mint's raw total supply. If the RPC's top-20 sample is partial, or account data is missing/inconsistent, inspection rejects the mint rather than trusting an understated concentration result. Owner concentration thresholds use exact integer comparisons.

CI run [45537712305](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/45537712305) passed: 136 tests, 136 passed, 0 failed; Worker/DO syntax and Wrangler dry-run also passed. The current conservative gate can reject tokens whose full supply is not represented in the top-20 response. A future live-readiness step must implement full mint/token-program-aware account enumeration with pagination and slot consistency, reconcile the complete supply, and retain both token-program support. This is still preparation only; no live order is authorized.

## Full token-account holder enumeration (implemented, bounded and fail-closed)

The Worker now queries `getProgramAccounts` for both the legacy SPL Token program and Token-2022, filtering by mint at the base token-account mint offset and requesting only the owner+atomic-balance data slice. It requests finalized commitment with context for both enumerations and mint supply, and requires all three context slots to match exactly. The parser validates account program ownership, data encoding/slice size, unique public keys, and sums every enumerated raw balance with BigInt; the total must equal the RPC mint supply. Zero-balance accounts are excluded from concentration ranking. The validated full set is then aggregated by owner and checked against the existing concentration thresholds.

This is bounded to 50,000 accounts per mint to avoid unbounded response/memory processing. If an RPC provider truncates or caps a response, the slot contexts differ, the account count exceeds the limit, malformed data is returned, or the total does not reconcile, the mint is rejected (fail-closed). RPC providers must support context-wrapped `getProgramAccounts` and the data-slice request. Unit tests cover both token programs, exact-slot requirement, supply reconciliation, malformed slices and duplicate accounts. CI run #102 passed 140/140 tests; Worker and Durable Object syntax checks and Wrangler deployment dry-run (no deployment) also passed. This does not prove the user's configured Preview RPC providers support these query sizes or response formats. A configured read-only Preview integration test remains required before this evidence can be relied upon. No transaction signing or submission is enabled.

## Quote provider allowlist is a consistency check, not provenance proof

The evidence attestation now requires the quote object's provider label to be exactly `jupiter-swap-v2`, matching the current server-side quote client, and a regression test rejects unexpected provider labels. This prevents an arbitrary provider label from being accepted by the attestation shape. It does **not** authenticate the upstream response or prove quote correctness: the quote remains explicitly classified `provider-response-unverified`. Do not interpret HMAC integrity as external-provider authenticity or live execution authorization.

The pure order-policy gate was tightened to require `quote.evidenceClass === "provider-response-authenticated"` in addition to the caller's `trusted` flag and freshness checks. Regression tests confirm that a `trusted: true` boolean cannot promote `provider-response-unverified` or missing provenance. The current Jupiter client still emits only `provider-response-unverified`, so **no current quote can satisfy this stricter gate**; this is intentional fail-closed behavior until upstream authenticity/verification is implemented and independently tested. The authenticated class is a reserved policy contract, not a claim that such verification exists today.

## Fail-closed complete holder concentration calculation

The Worker now uses a separate tested helper to aggregate parsed token-account balances by wallet owner with BigInt. It verifies each account's mint, token-program owner (SPL Token or Token-2022), unique account address, and equality between the largest-account RPC amount and parsed account amount. Concentration is considered complete only when the validated account sample sums exactly to the mint's raw total supply; if the RPC returns only a partial top-20 sample, missing account data, mismatched fields, or an incomplete total, the inspection fails closed and no paper purchase is recorded for that mint. The thresholds are compared using integer parts-per-million to avoid floating-point boundary drift.

This conservative check may reject tokens whose supply is distributed across more than the RPC's 20 largest-account entries. It intentionally does not claim a full distribution in that case. A future complete owner aggregation must enumerate all token accounts for the mint with pagination/slot consistency, handle both token programs, and reconcile the full supply before relaxing this blocker. Tests cover multiple token accounts belonging to one owner, SPL Token and Token-2022, partial supply, duplicate accounts, mismatched mint/program, and amount inconsistencies. This is risk-evidence preparation only; it does not authorize or execute trades.

## Current Worker evidence endpoint wiring (latest branch audit)

The `POST /api/live-order/evidence` route parses a bounded request, runs server-side `inspectMint()` risk checks, obtains the quote through `fetchJupiterQuote()`, creates the HMAC attestation, and asks the Durable Object to reserve the evidence/idempotency binding. The route returns evidence and reservation metadata only. It does not call the live-order policy to authorize an execution, construct a transaction, access a signer, or submit an RPC transaction. A successful reservation is therefore **not** an order approval or a trade.

The quote client uses a server-side HTTPS request to the configured Jupiter Swap API v2 endpoint, rejects redirects, validates requested mint/amount consistency, and deliberately labels its result `provider-response-unverified`. HTTPS transport protects the connection to the endpoint under the runtime's TLS validation; the current implementation has no independently verifiable, provider-signed quote payload. Do not upgrade the evidence class merely because the response arrived over HTTPS or because the Worker HMAC attests the response envelope. Keep the strict policy gate rejecting it until the threat model, provider-origin verification, tamper/replay tests, and exact quote-to-order binding are reviewed and demonstrated.

Audit conclusion: this endpoint is read-only evidence preparation plus durable reservation. It is not a live-order execution endpoint. Keep the live path disabled and do not treat its success response as permission to sign or submit.


## Worker evidence boundary regression tests (2026-11-25)

The authenticated Worker routing test suite now includes direct endpoint checks for the live-evidence boundary: an absent/undersized server HMAC secret returns a fail-closed service error without initializing paper state, and client-supplied quote/risk assertions are rejected before any quote-provider call. These are mocked/unit-level tests; they do not call Jupiter, a live RPC, or Cloudflare Preview. CI run [45540739188](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/45540739188) passed **154/154 tests** (0 failures), including the two new endpoint regressions. No deployment or live-order execution occurred.

Still outstanding: authenticated, read-only Cloudflare Preview integration against configured RPC/provider behavior; independently verifiable quote provenance and exact quote-to-order binding. Until those are demonstrated, the current quote class remains unverified and policy rejects it. Do not merge/deploy or enable Mainnet execution as part of this preparation.


## Preview isolation and provider-error fail-closed checks (2026-11-25)

The policy CI now explicitly runs `tests/wrangler-preview-isolation.test.mjs`. The test verifies the Preview KV namespace is distinct, the paper-state and authentication Durable Object bindings are present, the SQLite migration history declares each class once, and Preview public assets exclude Worker source and repository diagnostics. The read-only Preview smoke-check contract is also tested: it accepts only the exact immutable Preview hostname, verifies health/version against the expected commit SHA, checks the dashboard asset, and expects private/source paths to return 404. It does not send mutating HTTP methods or perform login, state changes, Cron actions, Deno imports, or chain transactions.

The latest CI run [45541994384](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/45541994384) passed **171/171 tests** (0 failures), including Wrangler configuration dry-run and Worker/DO syntax validation. The subsequent smoke-boundary regression-test commit was verified green in run [45542283254](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/45542283254). These tests validate configuration and script behavior only; they are **not** evidence that a deployed Preview was actually contacted. An authenticated, read-only Preview runtime check against the configured RPC/provider remains outstanding.

The Worker evidence endpoint now returns HTTP 503 for provider/attestation-service failures, rather than incorrectly classifying these server-side failures as HTTP 400. The request remains fail-closed and no order is submitted. This is branch-only preparation; no Production deployment, merge, wallet signing, or Mainnet transaction occurred.


The Preview smoke-script hostname assertion was corrected and verified by CI run [45542283254](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/45542283254): **171/171 tests passed**, Worker/DO syntax passed, and Wrangler dry-run passed. The test validates source/configuration behavior only; it does not claim a Cloudflare Preview runtime deployment was exercised.


## Main-PR Preview workflow audit — 2026-11-25

Draft PR #58 (`chore/cloudflare-preview-main-trigger`, head `6310feae64d2a5c42d2890df2e1f0746612738a9`) completed its GitHub Actions run [44972326959](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/44972326959) successfully. Regression tests and the pinned Wrangler 4.135.0 dry-run passed. The workflow's credential-detection step succeeded, but its explicit `Publish isolated Cloudflare Worker Preview` step was **skipped** because the required Preview credentials were unavailable to that job. The separate Cloudflare Workers GitHub App check reported a Preview build, not evidence of an authenticated runtime smoke test.

Therefore this PR's green CI does not close the Preview runtime blocker. No Production deployment, merge, signing, transaction submission, or Mainnet trading occurred. PR #58 remains Draft.


## Latest branch CI and workflow trigger coverage — 2026-11-25

The branch commit `5dd490ea51ef5153bc70f4f2ff9b99f3aa08dccd` updated the Worker CI push path filters to include the Preview smoke-check script, Preview URL extractor, and Cloudflare Preview workflow. CI run [45543454035](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/45543454035) completed successfully: **218/218 tests passed**, migration-helper syntax passed, and the Cloudflare Worker/Durable Object Wrangler dry-run passed. This is source-level regression/build validation; it is not an authenticated Cloudflare Preview runtime test and does not establish live-trading readiness.

The authenticated read-only Preview runtime remains unverified because the workflow's Preview publishing step previously skipped when Cloudflare Preview credentials were unavailable. Keep quote provenance unverified, policy fail-closed, and all signing/order submission/Mainnet execution disabled. No merge or deployment was performed.


## Preview credential-gate regression coverage — 2026-11-25

Commit `b628b7f87b13325df9086719cd9ce572155534d1` added a regression test requiring Preview publishing to remain explicitly opted in, restricted to same-repository PRs, gated on the Cloudflare API token and account ID, and requiring a captured immutable Preview URL before the read-only runtime smoke test can run. It also asserts that this Preview workflow does not issue a Production deploy command. CI [45543697142](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/45543697142) passed all Worker state regression tests, migration-helper syntax, and Wrangler Worker/DO dry-run. Live Order Policy CI [45543605612](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/45543605612) also passed.

This verifies the source-level credential/opt-in boundaries, not the presence of credentials or an actual deployed Preview. Runtime Preview remains an external configuration prerequisite. The live quote remains unverified and the order policy stays fail-closed; no merge, Production deploy, wallet signing, or Mainnet transaction was performed.


## Final policy-gate CI confirmation — 2026-11-25

The documentation-only commit `0fc976a69faf90d0f41078ef41f6e47a7372caef` was validated by Live Order Policy CI [45543797861](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/45543797861): **success**. Worker and Durable Object syntax checks, Wrangler deployment configuration dry-run, and policy unit tests all passed. This is validation of branch code and configuration only. Preview runtime remains blocked on separately configured Cloudflare credentials/explicit opt-in, and provider quote authenticity remains unverified. No merge, Production deploy, signing, or Mainnet transaction was performed.


## Latest policy CI confirmation — 2026-11-25

Branch HEAD `acf30ee8567b71aab0f7183c54006442b7123ac5` completed Live Order Policy CI run [45543901886](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/45543901886) successfully. Worker and Durable Object syntax validation, Wrangler configuration dry-run, and policy unit tests all passed. This confirms the branch's policy/build checks only; it does not resolve the authenticated Cloudflare Preview runtime or trusted provider quote provenance blockers. Keep all execution fail-closed. No merge, Production deployment, wallet signing, or Mainnet transaction was performed.

## Worker execution boundary regression

The Worker routing regression suite now explicitly calls the authenticated `POST /api/live-order/execute` path with a deliberately invalid transaction payload and verifies that the route remains absent (404). The test also installs guarded getters for the live-order ledger and signer binding and verifies neither is accessed. This protects the current preparation-only boundary: evidence preparation and read-only reconciliation do not imply transaction execution capability. Any future execution route requires a separately reviewed authorization, signing, submission, and reconciliation design; this regression does not authorize or implement those capabilities.


## Signing safety review — 2026-12-05 (PR #133)

Reviewed the exact branch head `075e89f3107a24835bf4a8481c3ce538a32c43c0` across the Worker routes, wallet reconciliation, evidence attestation, live-order policy, lifecycle, Durable Object ledger, unsigned transaction simulator, and SDK transaction inspector.

### Wallet and signing authority
- Wallet reconciliation accepts a public owner address only; unexpected secret-like fields are rejected before RPC access. The operation is read-only and returns `execution: not-authorized`.
- Worker routes `/api/live-order/sign`, `/api/live-order/execute`, `/api/live-order/submit`, and `/api/live-order/sell` remain unavailable (404).
- Regression tests verify unavailable execution routes do not access the ledger, mutate Paper Trading state, or access the `SOLANA_SIGNER` binding.
- No private-key ingestion, signing capability, transaction submission, or live execution route is implemented by this head.

### Evidence is not authorization
- The HMAC attestation binds the server-created evidence envelope to an order request; it does not authenticate Jupiter's upstream response.
- Jupiter quote evidence remains `provider-response-unverified`. The policy gate explicitly rejects live authorization because no cryptographic quote verifier is wired into the execution boundary. Caller-controlled `trusted` flags or provenance strings cannot bypass this.
- Evidence-only reservations remain `created` / `execution: not-authorized`; the ledger blocks evidence-bearing records from advancing into the execution lifecycle (other than explicit rejection).
- Unsigned simulation is read-only and returns `execution: not-authorized`. The SDK inspector's semantic result remains incomplete for unsupported/unmapped instruction layouts, causing the simulator to fail closed.
- Finalized settlement proof is provider-parsed transaction metadata balance deltas, not cryptographic proof of provider completeness, account ownership, or swap/CPI route execution. The proof explicitly carries `execution: not-authorized`.

### Exact-head CI and external checks
For exact head `075e89f3107a24835bf4a8481c3ce538a32c43c0`, these five GitHub Actions workflows completed successfully:
- Live Order Reconciliation Tests (run 47466003594)
- Manual funded Devnet lifecycle (run 47466003431)
- Live Order Execution Simulation Tests (run 47466003493)
- Worker state initialization tests (run 47466003663)
- Live Order Policy Tests (run 47466003427)

Important qualifications:
- Within the Manual funded Devnet lifecycle workflow, both `funded-devnet-lifecycle` and `require-explicit-confirmation` jobs were **skipped**. The workflow's success does not mean a funded Devnet lifecycle was executed.
- The combined commit status reports `deploy/hesamtanya75-stack/solana-smart-bot-17` as **failure** (external Deno Deploy status). This is not a GitHub Actions test failure. No deployment was attempted; this audit does not independently establish the present root cause of that external status.

### Safety disposition
Keep PR #133 Draft/Open and unmerged. Do not enable signing, transaction submission, Mainnet trading, or Production deployment. No Cloudflare resource, KV, Durable Object, secret, or live-state changes were made during this review. Dashboard and Paper Trading remain protected.


## Phase 47 — execution-boundary audit (2026-12-05)

Audited exact head `bd2eb4bb80ff164a54a75588c46af5ddf4f3ec71` across the Worker routing boundary, live-order policy, evidence-only ledger, unsigned transaction simulator, SDK semantic inspector, and their regression tests.

### Findings
- The Worker has no live-order `/sell`, `/sign`, `/execute`, or `/submit` route. Regression tests send requests to all four paths and require HTTP 404.
- Those route probes install guarded accessors for `SOLANA_SIGNER` and `LIVE_ORDER_LEDGER`; tests assert neither capability is accessed, Paper Trading state remains uninitialized, and only the expected authentication/session reads occur.
- The unsigned simulator requires complete semantic inspection, an unsigned transaction, the exact immutable order binding, and an injected read-only simulation adapter. A transaction containing an unsupported/unmapped instruction is rejected before the simulation RPC is called.
- The live-order policy unconditionally adds the missing cryptographic quote-verifier error. A caller-provided `trusted` flag or `provider-response-authenticated` label therefore cannot independently authorize an order.
- Evidence-only ledger records remain `created` and `execution: not-authorized`; the ledger prevents them from advancing into the execution lifecycle except for explicit rejection.
- Finalized settlement proof remains based on provider-parsed transaction metadata balance deltas. It is not cryptographic proof of provider completeness, wallet ownership, or swap/CPI route execution.

### Exact-head validation
For `bd2eb4bb80ff164a54a75588c46af5ddf4f3ec71`, all five GitHub Actions workflows completed successfully:
- Live Order Reconciliation Tests
- Live Order Execution Simulation Tests
- Live Order Policy Tests
- Worker state initialization tests
- Manual funded Devnet lifecycle workflow

The funded Devnet lifecycle and explicit-confirmation jobs were skipped; no funded Devnet lifecycle ran. The combined commit status still reports the external Deno Deploy check as failed. This is separate from GitHub Actions; no deployment was attempted.

### Phase 47 disposition
The current branch remains preparation-only. Do not add a signing, execution, submission, or live-sell route until quote authenticity, transaction semantic coverage, wallet authorization, signing boundary, and submission/reconciliation design have separate verified implementations. Keep PR #133 Draft/Open. No merge, Production deployment, Mainnet activation, Cloudflare resource or secret changes, or live-state migration. Dashboard and Paper Trading remain protected.


## Phase 48 — durable reconciliation reservation and ledger integrity audit (2026-12-05)

Audited the reconciliation reservation path and its regression coverage at exact head `1756d326460488e0e7036f1c47bf621c59b8f822`.

### Verified behavior
- A reconciliation attempt is reserved inside a Durable Object storage transaction before the signature/transaction RPC adapter is called.
- The reservation is authenticated with the ledger HMAC and persists its attempt timestamp and count. Pending results and RPC errors do not silently erase the reservation.
- Concurrent requests for the same unchanged order version are serialized by the storage transaction; after one reservation is written, another request inside the cooldown is rate-limited before calling the reconciler.
- The cooldown grows exponentially and is capped at five minutes. A backwards-moving clock fails closed.
- The ledger revalidates the authenticated entry and expected version/status/signature before committing a terminal reconciliation result.
- Confirmed status requires finalized transaction evidence matching the immutable settlement binding and the finalized slot. The resulting proof remains explicitly provider-parsed and `execution: not-authorized`.
- HMAC regression tests cover wrong secrets, canonical serialization, malformed integrity envelopes, tampered settlement proof fields, attempt timestamps/counts, and legacy records without integrity metadata. Invalid records fail closed on reads and duplicate creation.

### Scope and remaining limitations
These are code-level tests using the repository's Durable Object storage test harness; they do not establish live Cloudflare Preview runtime behavior or provider completeness. The settlement verifier still does not cryptographically establish account ownership or prove swap instruction/CPI-route execution. No signing or submission path is enabled.

### Phase 48 disposition
Keep reconciliation read-only and rate-limited. Do not bypass the HMAC requirement, migrate legacy state, relax the cooldown, or turn settlement evidence into execution authorization. Keep PR #133 Draft/Open and unmerged; no Production deployment, Mainnet activation, Cloudflare resource/secret changes, or live-state migration.


## Phase 49 — Dashboard, Paper Trading, and Preview isolation audit (2026-12-05)

Audited the exact branch head `d15b0f25da3d5910bc10a6e1d52d8668a90f2e71` across Worker routing, dashboard response hardening, Paper Trading scheduler initialization, Preview configuration, and the corresponding regression tests.

### Verified boundaries
- The `/api/live-order/sell`, `/sign`, `/execute`, and `/submit` endpoints remain absent (404). Guarded test bindings confirm those requests do not access `SOLANA_SIGNER` or `LIVE_ORDER_LEDGER`, issue outbound ledger calls, or initialize/mutate Paper Trading state.
- Health/version routes continue to identify the Worker as `paper-trading`; the scheduled cycle skips when server Paper Trading state has not been initialized, preserving the legacy-state detection boundary.
- Dashboard HTML receives a fresh per-response CSP nonce for inline scripts, strict script policy without `unsafe-inline` or `unsafe-eval`, no-store caching, and baseline browser security headers. Dashboard inline scripts are syntax-checked, and wallet reconciliation remains public-address-only/read-only.
- Preview configuration tests require distinct Preview KV state and the intended Preview Durable Object bindings. Preview smoke validation is read-only, restricted to the Preview host, rejects redirects away from that origin, and checks that repository internals are not publicly exposed.
- Preview publishing requires explicit repository opt-in and credentials. A namespace-quota failure cannot be represented as a successful runtime validation; the workflow contains no Production deploy command.

### Exact-head validation
For exact head `d15b0f25da3d5910bc10a6e1d52d8668a90f2e71`, all five GitHub Actions workflows completed successfully:
- Live Order Policy Tests
- Worker state initialization tests
- Manual funded Devnet lifecycle workflow
- Live Order Reconciliation Tests
- Live Order Execution Simulation Tests

Within the Manual funded Devnet workflow, both `require-explicit-confirmation` and `funded-devnet-lifecycle` were skipped. No funded Devnet lifecycle ran. The combined commit status separately reports the external Deno Deploy check as failed; no deployment was attempted.

### Phase 49 disposition
Dashboard and Paper Trading boundaries remain protected. Keep PR #133 Draft/Open and unmerged. Do not enable signing, submission, Mainnet trading, or Production deployment. Do not modify Cloudflare resources, KV, Durable Object configuration, secrets, or live state. No migration or live transaction was performed.


## Phase 50 — finalized settlement signer-binding audit (2026-12-05)

Audited the finalized transaction settlement verifier and its ledger/runtime regression fixtures. The verifier previously accepted the expected wallet when its public key appeared anywhere in the transaction account-key list. That did not establish that the wallet was a transaction signer, even though the RPC request uses `jsonParsed` transaction encoding.

### Change and regression coverage
- Tightened `verifyFinalizedSwapSettlement()` to require the expected wallet's parsed account-key entry to explicitly carry `signer: true`. A wallet that is merely present in the message, has no parsed signer flag, or is marked non-signer now fails closed.
- Updated settlement and ledger integration fixtures to model the parsed Solana account-key shape returned by the configured `getTransaction` request.
- Added a regression test proving that an expected wallet marked `signer: false` cannot satisfy settlement verification.
- This is a read-only evidence-validation hardening. It adds no signer, transaction builder, submit route, or execution authorization.

### Exact-head validation
For exact head `6ad9306e26fde74cb34d64a30ee6a24a1ac0b112`, all five GitHub Actions workflows completed successfully:
- Live Order Reconciliation Tests — run 47469752546
- Live Order Execution Simulation Tests — run 47469752548
- Worker state initialization tests — run 47469752532
- Live Order Policy Tests — run 47469752662
- Manual funded Devnet lifecycle — run 47469752514

The funded Devnet lifecycle and explicit-confirmation jobs were skipped; no funded Devnet lifecycle ran. Wrangler configuration validation was dry-run only, and the Worker build did not deploy.

### Remaining proof limitations and disposition
Settlement evidence remains provider-parsed transaction metadata. The signer flag is a consistency check on the RPC response; it does not cryptographically prove provider completeness, token-account ownership, or swap-program/CPI-route execution. The verifier continues to report `execution: not-authorized`, `providerCompletenessVerified: false`, and `swapInstructionVerified: false`.

Keep PR #133 Draft/Open and unmerged. Do not enable signing, transaction submission, Mainnet trading, or Production deployment. Do not modify Cloudflare resources, KV, Durable Objects, secrets, live state, Dashboard, or Paper Trading configuration. No migration or live transaction was performed.


## Phase 51 — finalized token-account identity integrity (2026-12-05)

Hardened the finalized settlement balance-delta verifier so token-balance rows are bound to the transaction's decoded account-key list.

### Change and regression coverage
- Each pre/post token-balance row must use an in-range account index that resolves to a valid Solana public key.
- Duplicate balance account indexes, malformed account keys, invalid mint/owner keys, and malformed amount/decimal data fail closed.
- When a token account index appears in both pre- and post-token balances, its mint and owner must remain identical. A mint or owner change at the same transaction account index is rejected.
- Added regression coverage for pre/post mint or owner identity changes and invalid/out-of-range account indexes.
- This is a consistency check over provider-parsed transaction metadata. It does not establish RPC-provider completeness, independently prove token-account ownership from on-chain account data, or verify the swap/CPI route.

### Exact-head validation
For exact head `08d363b67a715016263d0cd3ec4d302d6930dc49`, all five GitHub Actions workflows completed successfully:
- Live Order Execution Simulation Tests — run 47469981886
- Live Order Reconciliation Tests — run 47469981743
- Manual funded Devnet lifecycle — run 47469981799
- Live Order Policy Tests — run 47469981770
- Worker state initialization tests — run 47469981771

Within the Manual funded Devnet workflow, `require-explicit-confirmation` and `funded-devnet-lifecycle` were skipped; no funded Devnet lifecycle ran. The combined commit status separately reports the external Deno Deploy check as failed. No deployment was attempted.

### Phase 51 disposition
Keep settlement verification read-only and fail-closed. Keep PR #133 Draft/Open and unmerged. No signing, transaction submission, Mainnet activation, Production deployment, Cloudflare resource/secret changes, or live-state migration. Dashboard and Paper Trading remain protected.


## Phase 52 — Jupiter route and CPI evidence audit (2026-12-05)

Started a read-only audit of the Jupiter v6 transaction inspector, pinned AMM layout manifest, semantic/layout verifiers, and regression tests at exact head `08d363b67a715016263d0cd3ec4d302d6930dc49`.

### Verified behavior
- The SDK inspector recognizes a pinned subset of Jupiter v6 route instruction discriminators and decodes route-plan steps, amounts, slippage, fixed Jupiter account roles, and remaining-account candidates. Unknown route discriminators and malformed/trailing payload data fail closed.
- Route-plan AMM names and hop indexes are decoded, but this does not identify the inner CPI instruction for each hop.
- Remaining-account inspection only identifies an allowlisted AMM program ID when it appears unambiguously in the remaining-account list. It does not derive or verify the AMM account slice for a hop; hop account mappings remain `amm-layout-required` and route verification remains `unverified`.
- The pinned AMM layout verifier checks a caller-supplied role/account array against a manifest. The semantic verifier additionally compares caller-supplied expected role keys and an instruction discriminator. Neither verifier discovers Jupiter CPI boundaries or proves that the supplied account slice is the actual inner instruction emitted by the finalized transaction.
- The manifest pins upstream source commits and blob identifiers, but explicitly records that the layouts have not been reconciled against deployed on-chain program data.
- The SDK inspector's tests intentionally preserve remaining-account slices as declared-but-unmapped and leave semantic verification incomplete. Token-account state checks are read-only and do not close the CPI evidence gap.

### Findings and remaining requirements
- Current evidence is sufficient only for bounded decoding and partial route/account inspection; it is not transaction-level proof of Jupiter hop execution or AMM CPI account semantics.
- A future implementation must bind finalized transaction metadata's inner-instruction groups to the exact outer Jupiter instruction index, verify each inner program ID and instruction payload, map the exact account indexes (including loaded addresses) to a pinned per-AMM layout, and reject missing, ambiguous, unsupported, or inconsistent CPI evidence.
- Any such implementation must separately validate the deployed program/layout version and preserve the provider-completeness limitation. Caller-provided account maps or untrusted labels must never be treated as proof.
- Until that work is implemented and tested, the route/CPI result must remain unverified and must not authorize signing, submission, or live execution.

### Phase 52 disposition
This is an audit record, not a completed CPI verifier. Continue with a narrowly scoped, read-only inner-instruction evidence design and regression tests. Keep PR #133 Draft/Open and unmerged. No signing, transaction submission, Mainnet activation, Production deployment, Cloudflare resource/secret changes, or live-state migration. Dashboard and Paper Trading remain protected.


### Phase 52 — inner-instruction program-presence inspection
- Added `inspectJupiterInnerInstructionPrograms()` to inspect only the `meta.innerInstructions` group whose index exactly matches the selected outer Jupiter instruction.
- The helper rejects missing/duplicate outer groups, malformed program IDs, malformed account metadata, invalid route-hop ordering, and unsupported input bounds.
- It reports allowlisted AMM program-ID observations per route hop, but deliberately labels matches as `program-id-observed-hop-unbound`. Repeated observations remain ambiguous and are never assigned to individual hops.
- Added regression tests for exact outer-index isolation, missing/duplicate groups, repeated AMM program ambiguity, unsupported AMM families, and malformed metadata.
- This is a narrow diagnostic improvement only. It does not decode/verify inner instruction data, prove the AMM CPI account slice, bind a CPI to a route hop, establish on-chain program/IDL parity, or cryptographically prove RPC-provider completeness. `routeCpiVerified` remains `false`; execution remains `not-authorized`.

### Exact-head validation for Phase 52 implementation
For exact head `42ace84a7312743f13c68bc40953d472a27de436`, all five GitHub Actions workflows completed successfully:
- Live Order Policy Tests — run 47470473800
- Live Order Execution Simulation Tests — run 47470473828
- Live Order Reconciliation Tests — run 47470473814
- Worker state initialization tests — run 47470473846
- Manual funded Devnet lifecycle — run 47470473870

The Manual funded Devnet workflow's `funded-devnet-lifecycle` and `require-explicit-confirmation` jobs were skipped; no funded lifecycle ran. Worker build and Wrangler validation were non-deploying checks only. The external Deno Deploy combined status remains failed; no deployment was attempted.


## Phase 52 — bounded Jupiter inner-CPI diagnostics (read-only)

The finalized Jupiter inner-instruction evidence helper now additionally decodes the provider-parsed inner instruction's bounded base58 data field and exposes only its byte length, first-eight-byte discriminator, and validated account public keys. Missing data remains explicitly unavailable; malformed or oversized data fails closed. The helper still scopes observations to the exact outer Jupiter instruction index and reports this material as diagnostic-only evidence.

This does **not** verify the CPI discriminator against a deployed AMM program, prove IDL/on-chain parity, map route hops to CPI invocations, validate dynamic remaining-account slices, establish provider completeness, or authorize execution. The routeCpiVerified and instructionDataVerified fields remain false, and execution remains not-authorized. The caller-supplied AMM layout/semantic verifiers remain offline cross-checks and are not promoted to transaction-derived proof.

Regression coverage includes valid base58 diagnostic decoding, malformed and oversized data rejection, exact outer-instruction isolation, duplicate/missing groups, ambiguous repeated AMM program observations, and unsupported AMM families. Validation is pending for the resulting exact PR head; no funded Devnet lifecycle, signing, submission, merge, or deployment is part of this phase.


## Phase 52 diagnostic decoder regression and exact-head CI

A regression in the new bounded inner-instruction data diagnostic was identified from exact-head CI: the helper referenced its base58 decoder before the decoder implementation had been added. The missing bounded decoder is now implemented. It accepts only bounded base58 strings, rejects invalid alphabet/oversized decoded payloads, and reports the decoded bytes solely as diagnostic metadata; it does not assert AMM instruction semantics.

Exact-head validation on commit `fb4f737576899b2e9926c111601752e39dfb0aaf` completed successfully for all five GitHub Actions workflows: Live Order Reconciliation Tests, Live Order Execution Simulation Tests (including the new Jupiter inner-CPI diagnostic tests), Live Order Policy Tests, Worker State Initialization Tests, and Manual funded Devnet lifecycle. In the Manual Devnet workflow, `funded-devnet-lifecycle` and `require-explicit-confirmation` were skipped; validation/build/test jobs passed without a funded lifecycle. This is CI evidence only, not proof of live readiness or deployment.


## Phase 52 — inner CPI stack-height validation hardening

The read-only finalized inner-instruction inspector now rejects an explicitly supplied `stackHeight` below 2. Solana inner instructions represent CPI frames; a top-level height of 1 is inconsistent with their placement in `meta.innerInstructions`. Missing/null stack-height metadata remains unavailable rather than inferred. A regression test covers rejection of height 1 and confirms that the result remains unverified and not authorized.

This hardening does not bind CPI calls to Jupiter route hops, verify AMM discriminators or account layouts, reconcile pinned IDLs with deployed program data, or prove RPC provider completeness. `routeCpiVerified` and `instructionDataVerified` remain false; execution remains `not-authorized`. Exact-head CI for the updated branch is pending. PR #133 remains Open/Draft; no merge, deployment, signing, submission, Mainnet activation, Cloudflare changes, or live-state migration is permitted.


## Phase 52 — pinned Raydium CLMM inner-CPI layout diagnostics (read-only)

The finalized inner-instruction inspector now recognizes a deliberately narrow fixed-layout subset for the pinned Raydium CLMM program. For an observed inner instruction, it checks the program ID, matches the first eight data bytes to exactly one discriminator in the pinned manifest, requires the exact fixed account count, and labels the actual provider-parsed account pubkeys by their manifest positional roles. Unknown discriminators and account-count mismatches remain diagnostic failures. Layouts with optional/dynamic account positions are not inferred by this first vertical slice.

The result is explicitly classified as pinned-layout-positional-match-unreconciled: the manifest's deployed on-chain parity has not been reconciled. Provider-parsed inner-instruction data does not expose per-CPI signer/writable privileges, so those are not claimed or verified. The helper still does not bind an AMM invocation to a specific Jupiter route hop, prove RPC-provider completeness, or authorize execution. routeCpiVerified and instructionDataVerified remain false; execution remains not-authorized.

Regression coverage includes a matching Raydium CLMM swap discriminator and 10-account positional layout, wrong account-count rejection, and unknown-discriminator rejection. Exact-head CI is pending. PR #133 remains Open/Draft and unmerged. No signing, submission, Mainnet activation, Production deployment, Cloudflare resource/secret changes, or live-state migration is part of this work.


## Phase 52 — nested CPI parent-tree diagnostics from stack height

The read-only Jupiter inner-instruction inspector now derives a conservative parent relationship when every provider-parsed inner instruction includes a valid stackHeight. The first inner frame must be a direct child of the outer instruction (height 2); deeper frames may increase by only one level, and each nested frame must have an observed parent at the immediately preceding height. Returning to a shallower level prunes stale descendants. Impossible jumps or missing parents fail closed.

If stack-height metadata is incomplete, the inspector does not guess parent relationships and reports unavailable-incomplete-stack-height-metadata. Derived parent indexes describe only the provider-parsed instruction nesting; they do not identify which Jupiter route hop caused a CPI, verify AMM semantics, prove provider completeness, or authorize execution. routeCpiVerified remains false and execution remains not-authorized.

Regression tests cover sibling/nested calls, returning to a parent level, impossible depth jumps, a missing root frame, and incomplete metadata. Exact-head CI is pending. PR #133 remains Open/Draft and unmerged; no signing, submission, Mainnet activation, Production deployment, Cloudflare changes, or live-state migration is permitted.

## Phase 53 — nested CPI stack-height boundary audit and regression hardening (2026-12-05)

### A — Audit
Reviewed the Phase 52 parent-tree derivation and its call boundary. Parent indexes are derived only from the exact outer Jupiter instruction group's inner-instruction order and complete provider-supplied stack heights. The implementation rejects a first frame other than height 2, depth jumps greater than one, missing intermediate parents, and explicit heights outside the supported range. If any height is absent or null, it reports the tree as unavailable rather than inferring relationships.

The parent tree remains diagnostic metadata only. It is not joined to the serialized SDK transaction inspector, does not prove CPI-to-route-hop attribution, and does not establish provider completeness or deployed AMM semantics. No caller is allowed to promote this output into signing or submission authorization.

### B — Build
Added regression coverage for malformed, fractional, non-numeric, non-finite, and out-of-range stack heights, plus explicit null metadata. Every malformed explicit height must fail closed; null metadata must leave all parent relationships unavailable. Tests also assert that neither case can set route CPI verification or execution authorization.

### C — Confirm
Exact-head GitHub Actions validation completed successfully for final head `d9e83344c1d9d14eb95d7ad3247951ff9b93bf0e`:
- Manual funded Devnet lifecycle — run 47472486366
- Live Order Reconciliation Tests — run 47472486364
- Live Order Execution Simulation Tests — run 47472486381
- Live Order Policy Tests — run 47472486376
- Worker state initialization tests — run 47472486374

These workflow results are CI evidence only; inspect the Manual Devnet job-level result separately before describing any lifecycle as executed.

### Phase 53 disposition
Keep the inner-CPI tree read-only and diagnostic. Do not connect it to signing, submission, or live execution. PR #133 remains Open/Draft and unmerged. No Production deployment, Mainnet activation, Cloudflare/KV/Durable Object/Secrets changes, or live-state migration. Dashboard and Paper Trading remain protected.


## Phase 54 — execution and signing safety audit (2026-12-05)

### A — Audit
- Confirmed the Worker exposes authenticated read-only `/api/live-order/reconcile` and `/api/live-order/evidence` routes only. The evidence route prepares a bounded HMAC-attested quote/risk snapshot and reserves it as `created`; it does not build, sign, or submit a Solana transaction.
- Confirmed `/api/live-order/sell`, `/api/live-order/sign`, `/api/live-order/execute`, and `/api/live-order/submit` remain unavailable (404). Existing route tests assert these probes do not access `SOLANA_SIGNER`, the live-order ledger, outbound ledger calls, or Paper Trading state.
- The HMAC `crypto.subtle.sign` operation in the evidence module signs only a server-side SHA-256 HMAC evidence envelope; it is not a Solana transaction signature and must not be treated as transaction authorization.
- `simulateUnsignedSwap` requires an unsigned transaction, exact signer/order/program bindings, complete semantic verification, and a read-only simulation adapter. Its output remains `execution: not-authorized` and `submitted: false`.
- The current SDK inspector emits `partial` or `incomplete` semantic verification, while the simulator requires `complete`. Therefore the real SDK inspection path currently fails closed before RPC simulation; this is a readiness gap, not a reason to weaken the gate.
- `live-order-policy.js` intentionally rejects every order at the execution boundary until quote authenticity has a cryptographic verifier. Provider-response HMAC binding does not authenticate Jupiter's quote source.
- The Durable Object exposes only evidence reservation and read-only reconciliation handlers; it has no public transition, sign, execute, or submit handler. Evidence-only ledger entries cannot advance into the execution lifecycle.

### B — Build
Added regression coverage proving that `partial`, `incomplete`, and missing SDK semantic-verification results are rejected before the simulation RPC adapter is called. Existing tests also cover signed-transaction rejection, signer/order/program mismatches, unavailable execution routes, and zero signer/ledger access from those routes.

No production signing, transaction building, submission, or execution code was added.

### C — Confirm
Exact-head GitHub Actions validation completed successfully for Phase 54 head `ccfc72eaa4d1590b0cdfeec81fa56fccca96dd90`: Live Order Reconciliation Tests, Live Order Execution Simulation Tests, Live Order Policy Tests, Worker state initialization tests, and Manual funded Devnet lifecycle all completed successfully. The Manual Devnet workflow's `require-explicit-confirmation` and `funded-devnet-lifecycle` jobs were skipped, so no funded lifecycle ran. The separate external Deno Deploy status remains failed because the organization is suspended; no deployment was attempted.

### Phase 54 disposition
Keep execution and signing unavailable. Do not relax the semantic-verification gate. Keep PR #133 Open/Draft and unmerged. No Production deployment, Mainnet trading/signing/submission, Cloudflare/KV/Durable Object/Secrets changes, or live-state migration. Preserve Dashboard and Paper Trading.


## Phase 55 — semantic-verifier evidence boundary hardening (2026-12-05)

### A — Audit
- Reviewed the pinned AMM IDL layouts and the offline layout/semantic verifier helpers. The helpers compare caller-provided instruction bytes, account keys, roles, and privilege flags to a pinned manifest; they do not discover CPI boundaries or derive the account-role map from a serialized transaction.
- Confirmed the semantic verifier's positive result is explicitly `caller-supplied-instruction-and-role-map`, with `onchainReconciliation: not-performed` and `execution: not-authorized`. The pinned manifest itself records deployed on-chain reconciliation as not performed for the reviewed AMM sources.
- Confirmed the Jupiter inner-instruction inspector's Raydium CLMM result is only `pinned-layout-positional-match-unreconciled`; provider-parsed inner instructions do not expose CPI signer/writable privileges. It does not establish route-hop attribution, provider completeness, or transaction authorization.
- Confirmed the SDK transaction inspector never emits `semanticVerification: complete` today. Even decoded token/Jupiter instructions retain unresolved semantic requirements; the simulator rejects anything other than `complete` before calling its read-only simulation adapter. This is an intentional fail-closed readiness gap and must not be weakened.

### B — Build
Added a regression test that exercises a successful offline AMM semantic cross-check and explicitly asserts its caller-supplied evidence class, absent on-chain reconciliation, not-authorized execution state, and absence of route-CPI, provider-completeness, cryptographic, signing, or submission authorization claims.

No transaction signing, building, submission, or live execution code was added.

### C — Confirm
Exact-head GitHub Actions validation completed successfully for Phase 55 head `a8cf6f6b224ce2c3d4acda80a190c376cbcfab3e`: Live Order Reconciliation Tests, Live Order Execution Simulation Tests, Live Order Policy Tests, Worker state initialization tests, and Manual funded Devnet workflow all completed successfully. The manual workflow's `require-explicit-confirmation` and `funded-devnet-lifecycle` jobs were skipped; no funded lifecycle ran. The separate Deno Deploy combined status remains failed because the organization is suspended; no deployment was attempted.

### Phase 55 disposition
Keep AMM layout and semantic helpers offline and diagnostic-only. Do not promote caller-supplied role maps or provider-parsed CPI observations into transaction-derived proof. Keep the simulator's `semanticVerification === complete` gate unchanged. PR #133 remains Open/Draft and unmerged. No Production deployment, Mainnet activation, Cloudflare/KV/Durable Object/Secrets changes, or live-state migration. Preserve Dashboard and Paper Trading.


## Phase 56 — pinned AMM IDL manifest integrity guard (2026-12-05)

### A — Audit
- Reviewed the three pinned AMM protocol entries (Raydium CLMM, Meteora DLMM, and Orca Whirlpool). Each source identifies an immutable upstream commit and artifact/blob reference, and each explicitly records `onchainReconciliation: not-performed`.
- Confirmed that the manifest is documented as read-only offline regression data, not proof that Jupiter remaining accounts map to a CPI invocation.
- Identified a maintenance gap: the verifier consumes this JSON manifest directly, but no dedicated test enforced the manifest's source pin formats, unique program IDs, discriminator shape/uniqueness, unique account roles, or explicit unreconciled status.

### B — Build
Added `tests/amm-idl-layouts-integrity.test.mjs` to enforce:
- Read-only/not-proof manifest purpose and supported schema version
- Canonical, unique Solana program IDs
- Immutable 40-character source commit and blob SHA references, plus source artifact/version metadata
- Exactly eight-byte instruction discriminators, unique within each protocol
- Four-field account-role tuples with unique non-empty roles and boolean privilege/optional flags
- Explicit `not-performed` on-chain reconciliation status for every protocol

This is a static regression guard only. It does not fetch upstream sources, compare deployed program data, infer CPI boundaries, or authorize execution.

### C — Confirm
Exact-head CI is pending for the Phase 56 test/documentation commit. The Manual Devnet workflow must keep its explicit-confirmation and funded-lifecycle jobs skipped. No funded Devnet lifecycle is requested.

### Phase 56 disposition
Keep the manifest and its verifiers offline and diagnostic-only. Do not change the simulator's fail-closed semantic gate. PR #133 remains Open/Draft and unmerged. No Production deployment, Mainnet trading/signing/submission, Cloudflare/KV/Durable Object/Secrets changes, or live-state migration. Preserve Dashboard and Paper Trading.


## Phase 57 — read-only account ownership, PDA derivation and on-chain program identity audit (2026-12-05)

### A — Audit
- Reviewed the finalized token-account and address-lookup-table RPC adapters, wallet reconciliation boundary, and pinned AMM IDL manifest.
- Identified that the existing token-account resolver validates the SPL Token/Token-2022 program owner but does not itself bind parsed token authority and mint to independently expected values.
- Confirmed the AMM manifest pins program IDs and immutable source artifacts but explicitly marks deployed on-chain reconciliation as not performed.
- Identified the missing standalone PDA derivation and upgradeable-loader Program/ProgramData identity verification boundary.

### B — Build
- Added `solana-account-ownership-audit.js` with bounded deterministic PDA derivation, canonical associated-token-account derivation, and explicit token-account authority/mint/ATA comparison.
- Added a read-only upgradeable-loader identity resolver checking configured cluster genesis hash, finalized program account owner/executable state, canonical ProgramData PDA, ProgramData owner/state, deployment slot, and optional expected upgrade authority.
- ProgramData reads request only the first 46 bytes via `dataSlice`; no program bytecode is downloaded or executed.
- Added regression tests for PDA seed/address mismatch, token authority/mint/ATA mismatch, wrong cluster, RPC envelope mismatch, wrong loader ownership, executable ProgramData, ProgramData PDA mismatch, slot regression, and upgrade-authority mismatch.
- All outputs remain diagnostic-only, explicitly mark RPC evidence as non-cryptographic, and retain `execution: not-authorized`.

### C — Confirm
- Exact-head CI must be checked on the new commit SHA. Prior-head workflow results are not evidence for this phase.
- On pull requests, the manual funded Devnet workflow runs only its unit/build validation jobs; `funded-devnet-lifecycle` and `require-explicit-confirmation` must remain skipped.
- No funded Devnet lifecycle, signing, submission, Mainnet action, Production deployment, Cloudflare/KV/Durable Object/Secrets mutation, or live-state migration is permitted.

### Phase 57 disposition
Keep account ownership, PDA derivation, and upgradeable program identity checks read-only and diagnostic-only. Provider-reported RPC account data is not cryptographic proof of provider honesty or deployed program bytecode. Do not connect these results to transaction signing or submission. Preserve Paper Trading and Dashboard. PR #133 remains Open/Draft and unmerged.


### Phase 57 follow-up — Mainnet genesis fixture correction
- Corrected the program-identity test fixture to use the canonical Solana Mainnet Beta genesis hash `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`, rather than a syntactically valid but unrelated public key.
- Official Solana cluster documentation identifies `https://api.mainnet-beta.solana.com` as the Mainnet Beta RPC endpoint and publishes this genesis hash.
- This is a test-fixture correction only. It does not claim a live RPC request has been completed. Direct finalized RPC verification of the three AMM programs remains an explicit open confirmation item until independently observed from RPC.


### Phase 57 — direct finalized Mainnet RPC audit job
- Added `scripts/verify-mainnet-program-identities.mjs`, a strictly read-only integration audit for the three pinned AMM program IDs.
- The script calls only `getGenesisHash` and finalized `getAccountInfo` through the existing bounded resolver. It records Program/ProgramData loader ownership, executable flags, canonical ProgramData PDA, deployment slot and upgrade authority.
- Added this audit to the reconciliation GitHub Actions workflow. It uses the public Mainnet Beta RPC by default; an explicit `SOLANA_READONLY_RPC_URL` may override the endpoint. No wallet, signer, funded account, transaction, or secret is used.
- The integration result is provider-reported evidence, not a cryptographic proof of bytecode/source equivalence. A network/provider failure must remain a failed audit, not be converted to a pass or silently skipped.


## Phase 58 — CPI program-ID candidate ambiguity hardening (2026-12-05)

### A — Audit
- Reviewed the Jupiter route-hop diagnostic against provider-parsed inner instructions and stack-height parent metadata.
- Found a specific ambiguity not surfaced in the per-hop status: one observed CPI program ID could be listed as a match for multiple route hops when the same AMM family repeats, or when distinct route variants share one deployed program ID (Whirlpool / WhirlpoolSwapV2).
- The prior status could say `program-id-observed-hop-unbound` independently for each hop, which was technically unbound but did not expose the cross-hop candidate collision.

### B — Build
- Added `candidateRouteHopIndexes` to each diagnostic route-hop result. It lists other route hops whose allowlisted program-ID candidates overlap.
- Added the explicit status `program-id-candidate-shared-across-route-hops` whenever an observed program ID could correspond to multiple route hops.
- Added regression tests for repeated Raydium hops and the shared Whirlpool / WhirlpoolSwapV2 program ID.
- This remains candidate-collision diagnostics only. It does not infer CPI-to-hop attribution from ordering or stack height, does not verify account groups, and leaves `routeCpiVerified: false`, `hopAccountMapping: not-performed`, and `execution: not-authorized`.

### C — Confirm
- Exact-head CI must run on the resulting commit SHA; no prior-head results are carried forward.
- The execution-simulation workflow includes the inner-instruction evidence module and its tests. No signing, submission, funded Devnet lifecycle, Mainnet activation, Production deployment, Cloudflare/KV/Durable Object/Secrets mutation, or live-state migration is part of this phase.
- PR #133 must remain Open/Draft/unmerged. Preserve Paper Trading and Dashboard.

## Phase 63 — producer authenticity and trust-root audit (2026-12-06)

### A — Audit
- Rechecked the detached Ed25519 verifier and historical replay evidence boundary at base PR head `2bfda1226783d67178dc92d50d0905a2147eac5a`.
- The verifier accepts a caller-supplied `trustedKeys` map. A successful signature therefore proves only that the supplied public key matches the supplied signature; it does not establish independent approval, producer identity, key custody, or registry governance.
- No signed trust-root/registry version, key purpose, cluster scope, validity interval, revocation, or rollback policy is implemented.
- The detached verifier accepts generic canonical JSON and is not composed with a single artifact-validation path that verifies the complete replay artifact and binds its digest, replay manifest, runtime identity, and cluster/transaction context to the signature.
- The Rust local-ledger replay regression establishes deterministic capture from a temporary fixture ledger; it does not prove external ledger provenance or isolated producer operation.
- All current attestation results correctly retain `producerAuthenticityVerified: false`, `historicalReplayVerified: false`, and `execution: not-authorized`.

### B — Build
- Added `docs/phase-63-producer-authenticity-trust-root-audit.md` with the required trust-root, key lifecycle, artifact-binding, independent replay, and negative-test design gates.
- Added a regression proving that a caller-selected Ed25519 key can verify a signature over payloads containing forged positive trust/authorization fields, while the verifier still reports an untrusted signature and `execution: not-authorized`.
- Added the Phase 63 design document to the Agave historical replay workflow path filter so the focused regression workflow runs for this audit change.
- No producer keys, signing service, execution authorization, or live transaction capability was added.

### C — Confirm
- Exact-head CI for the resulting Phase 63 commit must be checked against that exact SHA; prior-head workflow results are not reused.
- The separate Deno Deploy status is not a GitHub Actions test result. No deployment is part of this phase.

### Phase 63 disposition
Treat caller-supplied public keys as untrusted test/configuration input until an independently governed trust root and registry are implemented. Do not promote signature validity to producer authenticity or historical replay verification. Keep all outputs `execution: not-authorized`; keep PR #133 Open/Draft and unmerged. No signing, transaction submission, Mainnet activation, Production deployment, Cloudflare/KV/Durable Object/Secrets changes, or live-state migration.

## Phase 64 — runtime CPI privilege evidence integrity audit (2026-12-06)

- Audited the pinned Agave trace patch. Runtime account records carry a transaction-account index represented as Rust `u16`, alongside public key and effective signer/writable flags obtained from the live `InstructionContext`.
- Found a schema gap: the JS runtime-trace validator did not require or bound the transaction-account index and did not enforce stable index-to-public-key identity. The historical replay validator enforced non-negative indexes and stable identity but did not enforce the source-level u16 upper bound.
- Hardened both validators to require indexes in [0, 65535]. The runtime validator now also rejects a transaction-account index that maps to conflicting public keys across trace frames.
- Added regression coverage for missing, negative, fractional, non-finite, and over-range indexes; the maximum valid u16 boundary; and conflicting index-to-key mappings.
- Added `docs/phase-64-runtime-cpi-privilege-evidence-audit.md` and included the runtime trace validator/tests in the focused historical replay evidence workflow.
- This closes a bounded schema-integrity gap only. It does not authenticate the producer, independently prove the replay, reconcile account privileges to the canonical transaction message, bind CPI frames to Jupiter route hops, or verify deployed AMM semantics. Provider-parsed inner instructions still do not expose per-CPI signer/writable privileges.
- Keep `signerPrivilegesVerified`, `writablePrivilegesVerified`, `routeCpiVerified`, `producerAuthenticityVerified`, and `historicalReplayVerified` false. Keep `execution: not-authorized`.

Phase 64 safety: PR #133 remains Open/Draft and unmerged. No signing, submission, Mainnet activation, Production deployment, Cloudflare/KV/Durable Object/Secrets changes, or live-state migration.


## Phase 65 — transaction account keys, lookup tables, signer/writable privileges, and Jupiter account groups (2026-12-06)

- Added per-transaction-account signer/writable evidence from the SDK-decoded message after lookup-table resolution, with explicit `compiled-transaction-message` source and message-only privilege scope.
- Added ordered per-instruction account-meta records preserving instruction-local positions, resolved transaction indexes, and duplicate account references.
- Added Jupiter fixed-prefix account groups for authorities, token accounts, mints, programs, fee accounts, and ledger accounts. Remaining AMM accounts and route-hop AMM account groups remain explicitly unassigned pending pinned layouts.
- Added regression coverage for legacy message privileges, v0 loaded writable lookup addresses, and Jupiter account-group boundaries. Phase 65 documentation: `docs/phase-65-transaction-account-privilege-groups.md`.
- Do not treat message-level privileges as effective CPI invocation privileges. Keep `signerPrivilegesVerified`, `writablePrivilegesVerified`, and `routeCpiVerified` false; producer authenticity and historical replay remain unverified; `execution: not-authorized`.
- CI must be checked against the exact Phase 65 head. No prior-SHA result is evidence for a later commit.

Phase 65 safety: PR #133 remains Open/Draft and unmerged. No signing, transaction submission, Mainnet activation, Production deployment, Cloudflare/KV/Durable Object/Secrets changes, or live-state migration.


## Phase 67 — exact-head evidence and structural rebuild contract (2026-12-06)

### A — Audit / boundary
- Continued the Phase 67 trust-anchor and reproducible-build work. The root public key, registry rollback floor, and verification time remain caller-supplied; no independently governed trust provider or persistent anti-rollback store exists.
- Structural two-build digest comparison is implemented, but builder identifiers and records are still caller-provided and unauthenticated. This does not establish reproducible producer builds, signed provenance, producer identity, or authenticity.

### B — Build
- Added `solana-agave-reproducible-build-evidence.js` and `tests/solana-agave-reproducible-build-evidence.test.mjs`.
- The validator requires two distinct builder IDs, source/material binding, immutable workflow revision identifiers, byte-identical output digest/size, and exact binding to the replay artifact runtime binary digest.
- Added the validator and regression test to the focused Agave evidence workflow and documented its explicitly untrusted status in Phase 67.

### C — Exact-head confirmation
- Exact tested head: `232c65c0b98c8a761a4a3396f286bac1bd3e3840`.
- GitHub Actions succeeded on this exact SHA for Agave Historical Replay Evidence Tests, Live Order Reconciliation Tests, Live Order Policy Tests, Worker state initialization tests, Cloudflare Worker Preview, Manual funded Devnet lifecycle validation, and Live Order Execution Simulation Tests.
- The Agave workflow executed the bounded historical replay evidence test command including `tests/solana-agave-reproducible-build-evidence.test.mjs`.
- The Live Order Execution Simulation workflow completed exact pinned Agave patch validation, SVM/Bank compile, explicit runtime trace capture regression, bounded Runtime Sink tests, Scheduler completion sink test, Local Ledger replay capture test, and read-only unsigned transaction simulation.
- The Cloudflare workflow completed isolated Preview publication and read-only runtime/public-asset boundary verification. This was not a Production deployment.
- In the manual Devnet workflow, `validate-workflow`, `test`, and `validate-new-worker` passed; `funded-devnet-lifecycle` and `require-explicit-confirmation` were skipped. No funded Devnet lifecycle ran.
- Combined commit status still reports the external Deno deployment check as failed. It is separate from GitHub Actions; no Deno deployment was attempted.

### Phase 67 disposition
- Exact-head GitHub Actions are green for the seven workflows listed above. Do not reinterpret the external Deno deployment status as a unit-test failure or as a successful deployment.
- Structural rebuild comparison remains untrusted. Independent trust-anchor governance, persistent anti-rollback policy, authenticated builders, signed build provenance, and independently executed reproducible builds remain outstanding.
- Keep producer authenticity, historical replay trust, signer/writable privilege verification, route CPI verification, and execution authorization false. Keep `execution: not-authorized`.
- PR #133 remains Open/Draft/unmerged. No merge, Production deployment, Mainnet activation, signing, transaction submission, funded Devnet lifecycle, manual Cloudflare/KV/Durable Object/Secrets mutation, or live-state migration.


### Phase 67 follow-up — bind rebuild digests into artifact attestation
- Extended `verifyAgaveReplayArtifactAttestation` with optional `reproducibleBuildEvidence`.
- When supplied, the two-build structural evidence must match the replay artifact's exact `runtime.binarySha256`; malformed or mismatched evidence fails the composed artifact-attestation path closed.
- Added regressions for matching binary digest binding and mismatched independent-build output.
- The result may expose `rebuildDigestsMatch` and `artifactBinaryBound` only. `buildProvenanceVerified`, `producerAuthenticityVerified`, `historicalReplayVerified`, privilege flags, and execution authorization remain false. Builder identities and provenance signatures are still unauthenticated.
- The Agave evidence workflow already includes the artifact-attestation source and test paths, plus the reproducible-build validator/test. Exact-head CI is required for this new code SHA; no prior-head result is reused.

## Phase 68 — settlement verifier public hostile-input boundary (2026-12-06)

### A — Audit
- The finalized swap settlement verifier used destructured function parameters. A caller-controlled top-level Proxy can throw during parameter destructuring before the verifier's internal catch block begins.
- Although the exception would not create a positive settlement result, it escaped the verifier's documented fail-closed result contract and could interrupt a reconciliation caller.

### B — Build
- Changed the public verifier to accept one input parameter and destructure it only inside the existing catch boundary.
- Added regressions for a hostile top-level Proxy and an accessor-backed expected binding. Both must return an invalid result without granting settlement, trust, or execution authority.

### C — Safety boundary
- This is exception containment only. Provider-parsed transaction metadata remains untrusted evidence; provider completeness, account ownership, swap instruction/CPI execution, and independent transaction provenance are not cryptographically verified.
- Execution remains not-authorized. No signer, transaction submission, funded Devnet lifecycle, Mainnet activation, merge, Production deployment, Cloudflare resource/secret mutation, or live-state migration is enabled.
- PR #133 remains Open/Draft/unmerged. Exact-head CI must run on the resulting commit SHA; previous SHA results are not reused.


## Non-authorizing live sell order specification

The isolated `live-sell-order-spec.js` module validates a future token-to-wrapped-SOL sell intent using exact atomic-unit strings, token decimals, wallet and mint addresses, a positive minimum SOL output, an explicit fee ceiling, a bounded idempotency key, and a fresh quote bound to the exact token mint and amount. The quote remains classified as `provider-response-unverified`; no provider authenticity is inferred. A successful validation result explicitly returns `execution: "not-authorized"`, `authorization: false`, `transactionBuilt: false`, `signed: false`, and `submitted: false`.

This module is a pure specification boundary for mock/unit tests only. It has no RPC, wallet, signer, transaction builder, storage, or submission dependency and is not wired into the Worker, scheduler, paper trading, or Durable Object. The new `tests/live-sell-order-spec.test.mjs` suite covers malformed amounts, mint/owner binding, minimum proceeds, fee limits, quote freshness, idempotency, unexpected fields, and fail-closed behavior. Passing these tests does not implement or authorize a live sell.


## Phase 78 — Non-authorizing sell lifecycle and read-only reconciliation

Added `live-sell-lifecycle.js` and mock-only coverage in `tests/live-sell-lifecycle.test.mjs`. A validated sell specification creates a lifecycle record with an immutable token-mint → wrapped-SOL settlement binding (exact atomic token debit, minimum lamport credit, and maximum actual transaction fee). The pure lifecycle helper can record a signature observed externally, but explicitly reports `submissionPerformed: false`; it has no transaction builder, signer, submitter, scheduler, or storage adapter.

Reconciliation is read-only: it checks signature finality, fetches the finalized transaction, verifies the exact primary signature, owner signer, token debit, wrapped-SOL credit, minimum proceeds, and actual transaction fee ceiling, then returns a terminal in-memory lifecycle result. Pending status, RPC errors, mismatched debit, insufficient proceeds, and malformed evidence fail closed. The resulting settlement proof continues to disclose that provider completeness, account ownership, and swap/CPI instruction execution are not cryptographically verified.

The Phase 77 sell specification test was missing from the policy workflow command and its path filter had been malformed. The workflow now includes the Phase 77 specification test and Phase 78 lifecycle/reconciliation mock tests in both relevant path filters and the dedicated test command.

This phase is an isolated library and mock-test boundary only. It is not wired to Worker routes, the Durable Object ledger, the dashboard, or the scheduler; it does not persist lifecycle state or perform transaction construction, signing, submission, retry, Mainnet activity, or funded Devnet activity. `Execution = not-authorized`. GitHub Actions and exact-head validation are required before considering this phase complete.



## Phase 79 — exact-head Agave runtime trace and settlement CI confirmation (2026-12-06)

### A — Analyze
- Rechecked PR #133 and all GitHub Actions runs against exact head `28fccdc186af4db1ed10f7d871fe61f970854fe1`.
- Confirmed the sell lifecycle and durable ledger fee-ceiling regressions remain in the policy/reconciliation suites. Settlement proof continues to be provider-parsed metadata, not cryptographic proof of provider completeness, account ownership, or swap/CPI execution.

### B — Build
- No runtime, Worker, ledger, signing, or execution code was changed in this phase.
- Recorded the completed exact-head validation evidence here so the Agave runtime-trace gate is not left marked pending.

### C — Confirm — exact head `28fccdc186af4db1ed10f7d871fe61f970854fe1`
- Live Order Policy Tests — run `47627899259`: success; 354 tests passed, 0 failed.
- Live Order Reconciliation Tests — run `47627899216`: success.
- Worker state initialization tests — run `47627899529`: success.
- Agave Historical Replay Evidence Tests — run `47627899214`: success.
- Live Order Execution Simulation Tests — run `47627899286`: success. Pinned Agave patch validation and compilation, explicit opt-in runtime trace capture, Runtime Sink, Scheduler completion sink, Local Ledger replay capture, and unsigned transaction simulation all passed.
- Manual funded Devnet lifecycle — run `47627899218`: workflow success; `funded-devnet-lifecycle` and `require-explicit-confirmation` jobs were skipped. No funded Devnet lifecycle ran.
- Cloudflare Worker Preview — run `47627899205`: skipped by the PR safety guard; no Preview publication or Production deployment is claimed.
- Combined commit status separately reports the external Deno Deploy context as failed. It is not a GitHub Actions test failure; no deployment was attempted.

### Phase 79 disposition
- The six GitHub Actions validation workflows that ran to completion passed on the exact head; the Cloudflare Preview workflow was intentionally skipped.
- Keep PR #133 Open/Draft and unmerged. Keep `Execution = not-authorized`.
- Do not enable signing, transaction submission, Mainnet trading, funded Devnet operations, Production deployment, Cloudflare resource/secret/state changes, or live-state migration.


## Gate 2.4 follow-up — AMM semantic verifier hostile-input containment (2026-12-07)

### A — Analyze
- Rechecked the public `verifyAmmCpiAccountSemantics` boundary. Its destructured parameter read caller-controlled properties before any exception boundary, so a hostile top-level Proxy or accessor-backed nested evidence could throw out of the verifier instead of returning its documented fail-closed result.
- The offline semantic verifier remains a caller-supplied instruction/account-role cross-check only. It does not discover CPI boundaries, authenticate provider data, reconcile deployed AMM program layouts, or authorize execution.

### B — Build
- Moved caller-controlled property reads inside a `try/catch` boundary and made malformed/hostile inputs return a frozen negative result.
- Added regressions for a hostile top-level Proxy and an accessor-backed expected account map.
- No decoder completeness state was promoted, no simulator gate was weakened, and no RPC, signer, transaction builder, submission, Worker, ledger, or Cloudflare behavior was changed.

### C — Confirm
- Exact-head CI is required for the resulting commit. Prior-head workflow results are not reused.
- The semantic verifier remains offline diagnostic evidence with `execution: not-authorized`. The SDK transaction inspector still does not emit `semanticVerification: complete`; Gate 2.4 remains incomplete pending independently derived CPI/account semantics, deployed-layout reconciliation, and provider/producer trust evidence.

### Safety disposition
Keep PR #133 Open/Draft/unmerged. No merge, Production deployment, Preview publication, Mainnet trading, signing, submission, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret/state mutation, or live-state migration. Preserve Paper Trading and Dashboard.

## Phase 160 — authenticated atomic coordinator reservation (preparation only)

The Worker now exposes `POST /api/live-order/coordinator/reserve` as a server-side, authenticated preparation route. Its strict request contains only the order idempotency key, wrapped-SOL input mint, output mint, atomic input amount, public wallet owner, and the server-issued evidence attestation. Client-supplied session bindings, quote output floors, fees, and slippage values are not accepted.

The route verifies the HMAC attestation against the exact order binding, then derives the settlement floor from the attested server-fetched Jupiter quote using integer arithmetic:

`minimumOutputAtomic = floor(quotedOutputAtomic * (10000 - LIVE_ORDER_MAX_SLIPPAGE_BPS) / 10000)`

`LIVE_ORDER_MAX_SLIPPAGE_BPS` is a required server-side policy value in the range 1–3000 bps. `LIVE_ORDER_MAX_FEE_LAMPORTS` is also required and is reserved conservatively as the fee ceiling. Missing or malformed policy fails closed. No Cloudflare configuration or production secret was changed as part of this code commit.

The authenticated bearer token is hashed server-side to produce the session binding. The Worker sends the derived owner/session-bound order and budget payload to the internal Durable Object coordinator. In the coordinator's shared SQLite transaction, the budget ledger verifies the durable wallet-ownership proof for that exact owner and session, reserves the fee-inclusive SOL budget, and the order ledger creates the immutable evidence-bound order. The existing coordinator transaction tests cover concurrent idempotent reservation, conflicting order rollback, and invalid fee/proof cases.

This is a reservation and accounting boundary only. It does not sign, build, submit, or authorize a Solana transaction. `execution` remains `not-authorized`. Jupiter responses are still explicitly classified as `provider-response-unverified`; the HMAC proves that the Worker attested the fetched evidence and bound it to the request, not that Jupiter cryptographically signed its quote. Do not treat this phase as execution readiness or Mainnet authorization.
