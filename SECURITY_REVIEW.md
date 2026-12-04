# Security review — PR #27

Historical review baseline: `security/pr26-clean-main` at commit `75b0f0633f1445362caef68b5541b688632ef5f1`. The latest branch-head verification is recorded in the dated addendum at the end of this file.

## Decision

**NOT APPROVED for Mainnet, signing, transaction submission, or live trading.** This branch remains a paper-trading and security-preparation change. Keep PR #27 in Draft. No merge or production deployment is authorized by this review.

## Current implementation verified

- Paper-trading state is stored in the `PaperTradingState` Durable Object and updated with revision-based compare-and-set operations.
- Authentication state, TOTP counters, backup-code consumption, MFA challenges, and failure buckets are serialized through the `AuthGuard` Durable Object.
- AuthGuard requires an internal Bearer token of at least 32 characters, limits MFA challenges to five minutes and five attempts, and consumes backup codes atomically.
- The Worker enforces same-origin signals for mutating API requests and validates session identifiers before KV lookup.
- The live coordinator obtains SOL/USD and token-risk evidence through trusted server-side code. Browser-supplied quote timestamps, quote IDs, SOL/USD prices, and risk booleans are ignored.
- The latest paper scanner change selects only Solana DexScreener pairs whose `baseToken.address` exactly matches the requested mint.
- RPC response parsing now rejects mismatched IDs, missing results, malformed batch items, and duplicate or missing batch IDs.
- Follow-up hardening in commits `98d1c0f` and `b727605` restricts the root-directory static-assets fallback to `/` and `/index.html`, preventing repository source modules, tests, documentation, and configuration files from being served as static assets; a regression assertion covers this allowlist.
- CI on this commit passed Node tests, frontend syntax validation, and Cloudflare Worker dry-run build validation. Devnet read-only checks passed. The funded signed Devnet transfer step was skipped because `DEVNET_RPC_URL` was not configured.

## Findings blocking any live-trading use

### Critical — no end-to-end live-trade path

The Worker does not call `LiveTradeCoordinator`. There is no production route that reserves, signs, submits, or reconciles a live order. `executeLiveOrder()` deliberately throws. No transaction is signed or submitted.

### High — sell-route verification makes reservations fail closed

`fetchTrustedSellRoute()` now uses a Jupiter Swap API V2 quote-only request (no `taker`) to check whether a route is quoted without requiring the bot wallet to own the token before its first purchase. This is only a route quote: it returns no transaction and does not prove executable sellability. `validateUnsignedJupiterTransaction()` validates transaction wire structure only and explicitly returns `semanticInstructionVerification: false`; address lookup tables are not resolved or semantically verified. The risk evidence therefore cannot satisfy the coordinator's requirement for semantic instruction verification. **Reservations remain blocked by design.** Do not weaken these checks. A future implementation needs independently verified instruction/account/program decoding and address-lookup-table resolution, plus a safe exit-route verification design.

### High — settlement transitions are disabled

The coordinator's `transition()` method always rejects because independent on-chain settlement proof is not implemented. Confirm, close, and failure transitions cannot safely update state or release capacity. A future reconciler must verify transaction signatures and finalized chain state, or cryptographically establish non-submission, before changing reservation status.

### High — coordinator is isolated and has no trusted caller

The coordinator requires `COORDINATOR_INTERNAL_TOKEN`; the Worker does not call it and the Wrangler file does not configure that secret. This is fail-closed. Any future integration must use a dedicated secret, enforce operator authorization for kill-switch changes, and keep the coordinator inaccessible to browser-controlled requests. Do not expose a public coordinator route.

### High — no funded signed Devnet lifecycle test

The current workflow ran unit/runtime tests and read-only Devnet checks, but skipped the ephemeral signing and faucet-funded transfer step because `DEVNET_RPC_URL` was absent. The workflow's overall success must not be described as proof that a signed transfer or transaction lifecycle was tested.

### Medium — holder concentration and market feeds remain bounded evidence

Trusted live evidence requires paginated Alchemy token-account data and reconciles holder balances to supply before considering concentration. Missing or incomplete data fails closed. DexScreener and RugCheck remain external signals, not proof of safe liquidity, fair price, ownership, or executable exit liquidity. The scanner's top-account concentration estimate in the paper-trading path must not be represented as a complete wallet-level holder census.

### Medium — reservation history is capped but still requires an archival design

The coordinator now enforces `MAX_RESERVATIONS = 1000` and rejects new reservations at capacity without deleting historical idempotency records. A regression test verifies the capacity guard and preserves duplicate-request handling. This bounds growth and fails closed, but it is not a complete long-term retention solution: before any live integration, design and test an indexed/archival strategy with safe idempotency retention, migration, recovery, and long-running growth behavior.

## Authentication review

The reviewed AuthGuard implementation serializes state changes transactionally. Concurrent tests cover one-time backup-code use, one-time TOTP counter acceptance, MFA challenge completion, attempt limits, bounded failure buckets, and one-time legacy initialization. The internal endpoint rejects missing or malformed Bearer credentials and oversized bodies. Runtime secrets and bindings in the deployed Cloudflare environment have not been independently inspected; repository configuration alone does not prove that production secrets are present or correct.

## Deployment and configuration boundary

The checked-in Wrangler configuration declares KV `BOT_STATE`, Durable Objects `LIVE_TRADE_COORDINATOR`, `AUTH_GUARD`, and `PAPER_TRADING_STATE`, plus their migration tags and the `ASSETS` binding. CI validates the configuration and performs a dry-run build only. It does not inspect live Cloudflare account settings or prove that production secrets, namespace bindings, migrations, or cron settings are correctly applied.

## Release gate

Do not merge this PR or enable Mainnet/live trading. Before any separate live-trading proposal, resolve the blocking findings above, verify deployed Cloudflare configuration without exposing secret values, run a dedicated Devnet-only signed lifecycle test with a disposable wallet, test recovery and ambiguous submissions, and obtain independent review of transaction decoding, signing, submission, and settlement reconciliation. Any Mainnet enablement requires separate explicit user approval.


## Review update — 2026-11-15

The earlier review target above is historical. The current code review was refreshed against branch `security/pr26-clean-main` at code commit `a55a90110c93c8beaf9f3a71671b641642207a48`. This documentation update does not change application code.

### Additional hardening verified on the refreshed code

- Static asset requests are configured with `run_worker_first: true`, so requests pass through the Worker before assets can be served. The Worker fallback permits only `/` and `/index.html`; other static paths return 404. A regression test covers the allowlist.
- The dashboard's Token Program field now escapes RPC-derived program-owner metadata before HTML rendering. A regression test checks the safe rendering expression in `index.html`.
- The latest test run completed **103 tests: 103 passed, 0 failed, 0 skipped**.
- Cloudflare Preview reported Build Success and Deployment Success for this code revision. The Preview URL could not be independently reached for runtime verification, so this is not evidence of end-to-end runtime behavior.
- The Devnet workflow's signed/funded transfer step remains skipped because `DEVNET_RPC_URL` is not configured. Read-only Devnet checks and local/runtime tests do not prove a signed transaction lifecycle.

### Outstanding CI and release warnings

- The test job installs Miniflare with `npm install --no-save --ignore-scripts --package-lock=false miniflare@3`. npm reported **5 high-severity vulnerabilities** in the temporary 64-package install. The job log did not include the detailed audit report, so affected packages, advisories, reachability, and remediation are not yet established. Do not run `npm audit fix --force` or claim this warning is resolved without identifying the advisories and validating a compatible fix.
- A legacy Deno Deploy integration status remains failed. The project has moved to Cloudflare; this status is not proof of a Cloudflare Preview failure, but it remains an unresolved repository status check.
- The Preview deployment result does not verify live Cloudflare production secrets, KV namespace bindings, Durable Object migrations, or cron configuration. Those remain outside this repository-only review.

### Refreshed decision

**Still NOT APPROVED for Mainnet, signing, transaction submission, or live trading.** Keep PR #27 in Draft. Do not merge or deploy to production. Paper-trading and the successful CI test suite do not establish live-trading readiness. The blocking findings above, the missing funded Devnet lifecycle test, and the outstanding dependency audit must be addressed in a separately reviewed change before any release decision.


## CI review update — 2026-11-15 (commit 67b0e6f0ffb86a1db5342fc363e058d09c397dd6)

This update supersedes the earlier dependency-audit warning for the exact commit named above; it does not erase the historical findings recorded above.

### Verified GitHub Actions results for this commit

- Node tests: **103 tests, 103 passed, 0 failed**.
- npm audit for the isolated Miniflare test dependency installation: **0 vulnerabilities reported**.
- Cloudflare Worker build validation: **success** (Wrangler dry-run validation; not a production deployment).
- Frontend syntax validation: **success**.
- Devnet read-only cluster/RPC validation: **success**.
- Funded signed Devnet transfer: **skipped**, because `DEVNET_RPC_URL` was not configured. No signed Devnet transaction lifecycle is claimed.
- The workflow job completed successfully; this does not prove production Cloudflare secrets, bindings, migrations, or runtime behavior.

### Current release decision

The successful tests and clean npm audit resolve the specific CI test-runtime audit warning for this commit. They do **not** resolve the live-trading blockers documented above. Keep PR #27 in Draft. No merge, production deployment, Mainnet signing, transaction submission, or live trading is approved. The funded Devnet lifecycle and independent review of live transaction decoding and settlement remain outstanding.


## CI review update — 2026-11-15 (documentation commit deada9618c20590c859dbed4292610fc327f9be3)

The security-review documentation was refreshed after the CI results for application-code commit `67b0e6f0ffb86a1db5342fc363e058d09c397dd6` had been recorded. The documentation-only commit `deada9618c20590c859dbed4292610fc327f9be3` was then independently checked by GitHub Actions:

- Node tests: **103 passed, 0 failed**.
- npm audit for the isolated Miniflare test dependency installation: **0 vulnerabilities reported**.
- Cloudflare Worker build validation: **success** (Wrangler dry-run; no deployment).
- Frontend validation: **success**.
- Devnet read-only validation: **success**.
- Funded signed Devnet transfer: **skipped** because `DEVNET_RPC_URL` is not configured.

This documentation-only commit does not change application behavior and does not resolve the previously recorded live-trading blockers. A source review of the current branch confirms the coordinator remains uncalled by the public Worker, its internal secret is not configured in checked-in Wrangler configuration, semantic Jupiter instruction/address-lookup verification is explicitly false, and settlement transitions remain disabled. The funded Devnet lifecycle and independent verification of deployed Cloudflare secrets, bindings, migrations, and cron remain outstanding.

**Release decision unchanged:** PR #27 remains Draft. No merge, production deployment, Mainnet signing, transaction submission, or live trading is approved.


## CI and source-review update — 2026-11-15 (branch head 204ed569fac242c3a6495d4fc6c37c758f593d88)

The documentation-only commit above was checked against the current branch head. All five GitHub check runs completed successfully:

- JavaScript syntax validation: success.
- Node test job: success; the isolated Miniflare dependency audit enforcement step and the safety/Durable Objects runtime test step both passed.
- Devnet read-only job: success; the Devnet identity and read-only RPC validation step passed.
- Funded signed Devnet transfer: **skipped**, because `DEVNET_RPC_URL` was not configured. The workflow explicitly reported the lifecycle test as skipped; no signed transfer is claimed.
- Cloudflare Worker validation: success; Wrangler build without deploying passed.
- Cloudflare Workers Preview Build check: success. This is a Preview build result, not a production deployment or proof of deployed runtime configuration.

The current source was also rechecked. The Worker still does not call the Durable Object live coordinator; the coordinator's reservation path requires semantic instruction and lookup-table verification that the current transaction parser does not provide; settlement transitions still reject because independent on-chain proof is not implemented; and `executeLiveOrder()` still throws without signing or submitting. The coordinator remains fail-closed and is not an end-to-end live-trading path.

The earlier dependency-audit warning was superseded for commit `67b0e6f0ffb86a1db5342fc363e058d09c397dd6` by a clean isolated audit, and the current branch-head audit-enforcement step passed again. Historical warnings above are retained as history, not current claims of an unresolved audit finding.

**Current release decision: unchanged.** PR #27 remains Draft and unmerged. Do not merge, deploy to production, sign or submit Mainnet transactions, or enable live trading. Remaining gates include full semantic Jupiter instruction/account and address-lookup-table verification, independent settlement/recovery design, an authenticated emergency-stop integration, bounded reservation retention, a funded signed Devnet lifecycle test using a disposable wallet, and independent review of any future signing/submission implementation. Production Cloudflare secrets, bindings, migrations, and cron settings have not been independently inspected.


## CI completion update — 2026-11-15 (documentation commit b76ef1c5d287a364770b644977e31d17d03295a8)

GitHub checks for the documentation commit completed:

- JavaScript syntax: success.
- Node test job: success, including isolated dependency audit enforcement and safety/Durable Objects runtime tests.
- Devnet read-only job: success, including cluster identity and read-only RPC validation.
- Cloudflare Worker validation: success; Wrangler build ran without deployment.
- Cloudflare Workers Preview Build: success.
- Funded signed Devnet transfer: **skipped** because `DEVNET_RPC_URL` was not configured. The successful read-only job is not a signed transaction lifecycle test.

This commit changes documentation only. It does not remove the transaction semantic-decoding, lookup-table, settlement, emergency-stop, reservation-retention, funded Devnet lifecycle, or production-configuration verification gates. PR #27 remains open, Draft, and unmerged. No production deployment or Mainnet activity is approved.


## CI completion and source re-review — 2026-11-15 (documentation commit 1c0a7181530b028ef393c39c8e4ac6ca9a0444e4)

GitHub Actions for documentation commit `1c0a7181530b028ef393c39c8e4ac6ca9a0444e4` completed with all five check runs successful:

- JavaScript syntax validation: success.
- Node test job: success.
- Cloudflare Worker validation: success (dry-run validation; no production deployment).
- Cloudflare Workers Preview Build: success.
- Devnet read-only validation: success, including the Durable Objects runtime test step.
- Funded signed Devnet transfer: **skipped** because `DEVNET_RPC_URL` was not configured. No signed Devnet transaction lifecycle is claimed.

A further source review confirms the release blockers remain intentional and fail-closed:

- The public Worker routes and scheduled job operate the paper-trading state; the Worker exports but does not invoke `LiveTradeCoordinator`.
- The Jupiter transaction parser validates wire structure and indexes only. It returns `semanticInstructionVerification: false`; it does not resolve lookup-table addresses or semantically approve program IDs, account roles, or instruction data.
- The trusted sell-route probe requires the pinned bot wallet to already hold enough of the output token. This cannot establish an initial buy's exit path for a token the wallet does not yet own.
- Coordinator settlement transitions still reject because independent on-chain proof of confirmation, closure, or non-submission is not implemented.
- The coordinator has no trusted production caller or configured internal token in checked-in Wrangler configuration. No public coordinator route should be added.
- The funded signed Devnet lifecycle remains untested, and deployed Cloudflare production secrets, bindings, migrations, and cron settings have not been independently inspected.

**Release decision unchanged:** PR #27 remains Draft and unmerged. These successful checks validate the CI gates listed above; they do not authorize merge, production deployment, Mainnet signing, transaction submission, or live trading. Keep the application paper-trading only until the blocking items receive a separately reviewed implementation and explicit approval.


## Emergency-stop control-plane review — 2026-11-15 (source commit 8404bac17fe587a5557cd7618d9d203eb109cdab)

A focused re-review of `LiveTradeCoordinator`, its tests, the Worker route dispatcher, and Wrangler bindings confirms:

- The coordinator starts with `killSwitch: true`; reservations check it before external evidence retrieval and again inside the atomic reservation transaction. The regression test confirms activating the stop blocks subsequent reservations.
- The `/kill-switch` endpoint is protected by the coordinator's internal Bearer token and rejects malformed or missing credentials. There is no browser-facing Worker route or call site for the coordinator; the Worker only exports the Durable Object class. This keeps the current feature isolated.
- **Control-plane gap for any future integration:** the same internal Bearer credential authorizes both `enabled: true` and `enabled: false`. There is no separate operator/MFA authorization for re-arming, no role distinction, and no append-only audit trail for stop/re-arm events. This is not a currently reachable public exploit because the Worker does not expose or invoke the coordinator. Before a future live-trading integration, keep emergency activation available to trusted automation, but require a distinct, strongly authenticated operator approval to disable the stop; record actor, timestamp, reason, and previous/new state in durable audit evidence. Do not add a public route or weaken the current fail-closed default.
- Settlement remains deliberately blocked: the transition method rejects every confirm/fail/close request until independent chain proof or cryptographic proof of non-submission exists. Existing regression tests confirm caller-supplied booleans and explanations cannot release a pending reservation.
- The tests cover stop activation and credential rejection, but do not constitute an operator control-plane or settlement implementation.

**Decision unchanged:** this review found no safe reason to enable the live path. PR #27 remains Draft and unmerged; paper-trading only. No production deployment, signing, submission, or Mainnet activity was performed.


## Emergency-stop retry precedence fix — 2026-11-15

A focused review found that the coordinator's idempotent fast path returned an existing reservation before checking the emergency-stop state. Although this path did not itself sign or submit a transaction, a future trusted caller could incorrectly interpret the successful duplicate response as permission to continue processing while the stop was active.

The coordinator now checks the kill switch inside the same serialized state transaction before returning any duplicate reservation. An active stop therefore blocks both new reservations and retries of existing reservations. The reservation-history regression test now asserts that a duplicate retry receives HTTP 409 while the stop is active, then separately verifies the capacity guard after the stop is explicitly disabled.

This hardening does not implement signing, transaction submission, semantic Jupiter instruction verification, settlement, or a trusted production caller. The coordinator remains isolated and fail-closed. PR #27 remains Draft; no merge, production deployment, or Mainnet activity is authorized.


A follow-up race review found a second idempotency path inside the final reservation transaction: an in-flight request could finish evidence retrieval after another request had created the same reservation and the operator had activated the emergency stop. The final transaction now checks the stop before returning an existing reservation, matching the fast path. A regression test holds one evidence fetch, lets a concurrent same-key request reserve, activates the stop, then releases the in-flight request and verifies it is rejected with HTTP 409. This closes the duplicate-return race without weakening fail-closed behavior.

## Evidence freshness hardening — 2026-11-15 (commit c6eb4d8ffba37cbd2b0a0d0e5065c1be5420ef6b)

A source review found that trusted token-risk evidence previously received its `fetchedAt` timestamp only after all upstream requests, including paginated holder enumeration and the Jupiter sell-route probe. A slow evidence collection could therefore make earlier market, RugCheck, RPC, or holder responses appear newer than they were. The timestamp is now captured at the start of `fetchTrustedTokenRisk()`, before upstream requests begin. The coordinator's existing 30-second freshness check consequently measures age conservatively from the beginning of evidence collection and rejects a slow/stale collection instead of refreshing its apparent age at completion.

CI for `c6eb4d8ffba37cbd2b0a0d0e5065c1be5420ef6b`: Node tests **success**, frontend validation **success**, Cloudflare Worker dry-run build **success**, Devnet workflow **success**. The Devnet read-only checks passed; the funded signed transfer step was **skipped** because `DEVNET_RPC_URL` is not configured. This is not a signed transaction lifecycle test.

This is a freshness hardening change only. It does not implement semantic Jupiter instruction/lookup-table verification, settlement proof, a trusted production caller, or signing/submission. PR #27 remains Draft and unmerged. No production deployment, Mainnet signing, transaction submission, or live trading is approved.


## 2026-11-15 branch-head verification

Code head reviewed before this documentation-only addendum: `8cfded179336148f31925b0ddcceca7789409d02` (base `main`; PR was open and Draft). The addendum itself is a documentation-only change; it does not alter application code. This head adds a coordinator regression test that advances the clock by 31 seconds while trusted evidence is collected and verifies reservation rejection with HTTP 409 for stale risk evidence.

GitHub Actions for this exact head completed successfully:
- Validate frontend — run `43664419266`: success.
- Node tests — run `43664419210`: success.
- Cloudflare Worker build validation — run `43664419208`: success.
- Devnet signed lifecycle validation — run `43664419235`: overall job success, but the step “Verify ephemeral signing and submit a faucet-funded Devnet test transfer” was **skipped** because `DEVNET_RPC_URL` is not configured. The read-only Devnet checks and Durable Objects runtime tests passed; no signed Devnet transfer is claimed.

This is CI validation, not release approval. The code still reports `semanticInstructionVerification: false`; the coordinator requires semantic verification and therefore fails closed. Independent settlement proof remains unimplemented and coordinator state transitions remain disabled. The public Worker does not expose or invoke the live coordinator, and `executeLiveOrder()` still refuses to sign or submit transactions. Full Jupiter instruction and address-lookup-table verification, settlement/recovery proof, emergency-stop operator separation/integration, and a funded signed Devnet lifecycle remain release blockers.

**Decision unchanged:** keep PR #27 Draft and unmerged. No production deployment, Mainnet signing, transaction submission, or live trading is authorized by this review.

- Documentation addendum commit: `025834ee3f83a561354f422ea8a5978045941c81`. No application code changed in that commit. The workflow lookup for this documentation-only commit returned no PR-triggered runs; the four run results above apply to the reviewed code head `8cfded...`.


## Authentication rate-limit capacity fail-open fix — 2026-11-15

A source review found that AuthGuard.isRateLimited() checked only whether the requested scope had its own failure record. When all 1,000 bounded failure buckets were occupied, recordFailure() correctly reported a new scope as limited, but the pre-authentication isRateLimited() check returned false for that unrecorded scope. This meant rotating source scopes could bypass the intended pre-check while the table was full.

The guard now prunes expired buckets and fails closed for an unknown scope whenever the bounded table is full. Existing recorded scopes continue to use their own counters; after buckets expire, new scopes are evaluated normally. The capacity regression test now checks both the unknown-scope denial and recovery after expiry.

Validation for the code head before this documentation addendum, commit 3e41b68d2b87793ecf894e76168010c49c595e7e:
- Node tests: **111 passed, 0 failed**.
- Frontend syntax validation: **success**.
- Cloudflare Worker dry-run build: **success**.
- Devnet workflow: **success**; read-only checks passed, but the funded signed transfer step was **skipped** because DEVNET_RPC_URL is not configured.

The Devnet result does not establish a signed transaction lifecycle. This fix does not resolve semantic Jupiter instruction/ALT verification, settlement proof, emergency-stop operator separation, or the absence of a trusted production caller. PR #27 remains Draft and unmerged. No production deployment, Mainnet signing, transaction submission, or live trading is approved.


## AuthGuard hardening and branch-head verification — 2026-11-15

Reviewed the current AuthGuard and Worker authentication routes after the MFA challenge-state hardening.

- AuthGuard MFA challenge records now fail closed when persisted attempt counters are missing, non-integer, negative, or outside the supported range. Challenge creation also prunes malformed counters rather than retaining them.
- Added a regression test proving a malformed persisted attempt counter invalidates the challenge and cannot complete MFA.
- Re-reviewed Worker route ordering: same-origin protection runs before login and private API routes; private API session authorization precedes private handlers; TOTP setup and confirmation remain behind session authorization. No authentication bypass was identified in this source review.
- Current branch head: `f3463de50b89467a116a85f70e3b92f1b80b8095`.
- GitHub checks for this exact commit completed successfully: Node tests, JavaScript syntax, Cloudflare Worker validation, Devnet read-only checks, and Cloudflare Workers Preview build. These are CI/Preview results, not a production deployment.
- The funded signed Devnet transfer step remains skipped because `DEVNET_RPC_URL` is not configured. No signed transaction lifecycle is claimed.

The authentication hardening does not resolve the independent live-trading blockers: Jupiter instruction/account semantics and Address Lookup Table resolution remain unverified; settlement/recovery transitions remain disabled; the emergency stop is not integrated into the production Worker; and the coordinator remains isolated from the Worker. Production Cloudflare secrets, bindings, migrations, and cron settings have not been independently inspected.

**Decision unchanged: NOT APPROVED for Mainnet, signing, transaction submission, or live trading. PR #27 remains Draft and unmerged. No production deployment or Mainnet action is authorized.**


## Jupiter signer-set restriction — 2026-11-15

The unsigned Jupiter transaction structural parser now requires exactly one required signer, matching the dedicated expected bot wallet. Transactions that declare additional required signers are rejected rather than being treated as within the reviewed authorization model. A regression test covers the extra-signer case.

Validation for code commit `c3230a694f5aca5625270a6045263249c5ef5fea`:
- Node tests: **success**.
- JavaScript syntax: **success**.
- Cloudflare Worker build validation (dry-run; no deploy): **success**.
- Devnet read-only checks and Durable Objects runtime tests: **success**.
- Funded signed Devnet transfer step: **skipped** because `DEVNET_RPC_URL` is not configured.

This narrows the accepted transaction structure; it does **not** semantically decode or approve Jupiter instructions, resolve and verify Address Lookup Tables, or establish settlement/recovery proof. The coordinator continues to require semantic verification and remains fail-closed. The live coordinator remains isolated from the public Worker, and the emergency stop is not integrated into a production live-trading path.

**Decision unchanged: NOT APPROVED for Mainnet, signing, transaction submission, or live trading. PR #27 remains Draft and unmerged. No production deployment or Mainnet action is authorized.**


## Solana transaction format v1 compatibility gate — 2026-11-15

A compatibility review against the current Solana transaction documentation found that transaction format v1 is active on Mainnet, Devnet, and Testnet. The current parser in `trusted-live-evidence.mjs` intentionally accepts legacy and v0 message layouts only; its version-prefix check rejects v1 (and any unsupported future version) with an explicit error. The existing regression test for an unsupported versioned message exercises this fail-closed behavior.

This is safe rejection, not semantic verification or full current-format support. Solana v1 has a different message layout and does not use Address Lookup Tables; the current v0 ALT parser must not be reused as if it verified v1. Any future support must separately decode v1 configuration/resource fields, validate the complete instruction/account authorization model, and add official-format fixtures and regression tests before enabling any coordinator path. Until then, a Jupiter order encoded as v1 must remain unsupported and blocked.

Reference: current Solana documentation states v1 is active on Mainnet, Devnet, and Testnet, with a 4,096-byte limit and no Address Lookup Tables. This review does not change application code or authorize signing, submission, Mainnet activity, deployment, or merge.

**Decision unchanged:** PR #27 remains Draft and unmerged. Keep the live path disabled and fail-closed.


## Solana SDK candidate assessment — 2026-11-15

The current application dependency manifest contains no Solana SDK or transaction-introspection package; its only declared runtime dependency is `better-sqlite3`. The custom `validateUnsignedJupiterTransaction()` parser accepts legacy and v0 wire layouts and rejects v1 before interpreting its message. This is a fail-closed compatibility limitation, not evidence that v1 is semantically verified.

The official Solana documentation now describes `@solana/kit` and `@solana/transaction-introspection` as supporting legacy, v0, and v1 decoding. The introspection package resolves ALT-loaded addresses and outer/inner instructions from a `getTransaction` RPC response. However, that API shape is for confirmed transaction responses (including metadata/loaded addresses); it is not, by itself, a drop-in verifier for an unsigned Jupiter order before signing. It must not be wired into the pre-sign gate on the assumption that it independently proves the unsigned transaction's ALT contents or economic intent.

A safe implementation study must separately establish how to retrieve and validate each referenced ALT account at an appropriate commitment, resolve writable/readonly indexes with bounds and ownership/deactivation checks, decode the exact Jupiter and downstream program instructions, and prove that all accounts, amounts, destinations, fees, and token program operations match immutable order intent. The selected SDK version must be pinned with a reproducible lockfile and exercised in the Cloudflare Worker Preview build/runtime. No dependency or application code was changed in this assessment.

Cloudflare's current documentation says the project's `compatibility_date` of 2026-11-06 is after the 2026-08-04 Node.js compatibility default date. That is a favorable compatibility baseline, but does not prove this SDK bundle works in the Worker; Preview/runtime verification remains required.

References: Solana Versioned Transactions and Transaction Introspection documentation; Cloudflare Workers Node.js compatibility documentation. 

**Decision unchanged:** no semantic verification or settlement proof is implemented; coordinator stays fail-closed and isolated. PR #27 remains Draft and unmerged. No production deployment, signing, transaction submission, or live trading is approved.

## v0 instruction account-index bounds with ALT-loaded addresses — 2026-11-15

A parser review found that the v0 wire parser previously checked every compiled-instruction account index against the static account-key count only. Valid v0 instructions may also reference addresses loaded from lookup tables. The parser now counts writable and readonly loaded-address indexes across the lookup descriptors and validates instruction account indexes against the complete key-space size (static keys plus loaded addresses). Program-ID indexes remain restricted to static keys, consistent with the Solana v0 message rules. A regression fixture exercises an instruction account index that points to an ALT-loaded key.

This remains structural validation only: the parser does not fetch or authenticate the on-chain ALT accounts, resolve the actual public keys, validate lookup-table ownership/activation/deactivation, or decode Jupiter and downstream instruction semantics. Therefore it does not satisfy the coordinator's semantic-verification gate and must not enable reservation or signing.

Validation at code head `17d543f6690c96b6dfd895da9d11d521e2bf1eff`:
- Node tests: **success**.
- JavaScript syntax: **success**.
- Cloudflare Worker build validation (dry-run): **success**.
- Devnet read-only validation: **success**; funded signed Devnet lifecycle remains unverified unless the separate signed-transfer step runs with `DEVNET_RPC_URL`.

References: Solana's current v0 format documentation describes the full account-key vector as static keys followed by loaded writable and then loaded readonly addresses; the Solana protocol specification states instruction account indexes must be within that combined vector and program-ID indexes must refer to static keys.

**Decision unchanged:** PR #27 remains Draft and unmerged. No production deployment, Mainnet signing, transaction submission, or live trading is approved.


## Settlement evidence and ALT integration update — 2026-11-15

Reviewed the current application code at commit `3e7b504438515ed1d5417feb5a83227c311623c6` (PR #27 head at the time of this update is `b6cd2302d2a0f988b663eb31d99cc2edfc845699`; this commit contains documentation changes only).

### Implemented and tested

- The unsigned Jupiter transaction path now calls `validateAndResolveUnsignedJupiterTransaction()`. For transaction-bearing legacy/v0 orders it performs wire-structure validation and resolves supplied ALT descriptors against finalized on-chain account data, checking ALT ownership, deactivation/warm-up state, index bounds, and compiled-key ordering.
- The Jupiter quote-only request deliberately omits `taker`. That response has `transaction: null`; consequently it cannot exercise transaction parsing or ALT resolution and is not proof of executable sellability.
- If an order response does contain an unsigned transaction, the evidence status is explicitly `unsigned-structure-and-alt-only`. It continues to report `semanticInstructionVerification: false`; no router or downstream program instruction is treated as approved.
- `verifyFinalizedJupiterSettlement()` now checks signature status at finalized commitment, transaction success, signature inclusion, bot-wallet fee-payer position, and exact owner-scoped input/output token balance deltas for the requested mints and amounts. Wrapped SOL input is checked through its SPL token balance delta rather than a lamport delta that could be confounded by fees or rent.
- The coordinator's `confirmed` transition requires that independent proof to match the pending reservation and pinned bot wallet. Duplicate confirmation with the same signature is idempotent; a different signature is rejected. Failure and close transitions remain blocked because independent proofs for those states are not implemented.
- Regression tests cover valid settlement evidence, mismatched output, non-finalized status, a different fee payer, coordinator proof matching, and replay protection.

### Remaining blockers and validation boundary

- Semantic instruction verification is **not implemented**. Program IDs, instruction discriminators/types, account roles, token mints, amounts, destination, and downstream operations are not yet decoded and matched against immutable intent. The coordinator therefore remains fail-closed for new reservations.
- Quote-only Jupiter evidence contains no transaction. The transaction-bearing order path has structural/ALT resolution only; neither path establishes semantic route safety.
- Funded signed Devnet lifecycle validation was skipped because `DEVNET_RPC_URL` was absent. The successful Devnet workflow performed read-only checks only; logs state signing was not performed and zero transactions were submitted.
- CI for code commit `3e7b504438515ed1d5417feb5a83227c311623c6`: Node tests **139 passed, 0 failed**; frontend validation **success**; Cloudflare Worker dry-run build **success**; Devnet read-only workflow **success**, with funded transfer skipped. These results do not prove production runtime configuration or a signed transaction lifecycle.

**Decision unchanged:** PR #27 remains Draft and unmerged. No production deployment, Mainnet signing, transaction submission, or live trading is approved. Keep all semantic-verification gates and the disabled execution path fail-closed.

## Jupiter V2 router coverage and semantic-verification boundary — 2026-11-15

The current Jupiter V2 documentation was checked against the transaction parser and order integration. It confirms an important constraint on any safe semantic decoder:

- `/swap/v2/order` without `taker` is quote-only and returns no assembled transaction. Supplying `taker` is required to receive a transaction. The current sell-route probe intentionally omits `taker`, so it remains a price/route quote only and cannot prove that a wallet-specific executable exit transaction is safe.
- The Meta-Aggregator `/order` path can select among **Metis, JupiterZ RFQ, Dflow, and OKX**. The response identifies the selected router. Its transaction version is not uniform: v1 is currently limited to eligible non-gasless Metis orders when requested as a supported ceiling; other routers and gasless orders return v0.
- The alternative `/build` path returns raw instructions and ALT data but is **Metis-only**; it is not interchangeable with the multi-router `/order` path. Jupiter documents `/execute` for signed `/order` transactions, not `/build` transactions.
- Consequently, a decoder that assumes one Jupiter program/discriminator/account layout, or that trusts `routePlan`/router labels without decoding the returned compiled instructions and resolved account keys, would not cover the advertised order surface. The current parser's structural validation and finalized ALT resolution are useful prerequisites, but do not prove instruction intent.

### Current safe state

- Legacy/v0 structural parsing and finalized ALT resolution are integrated for transaction-bearing order responses. V1 parsing is structural and has no ALT vector.
- Resolved ALT keys remain untrusted as instruction semantics until each compiled instruction is decoded against a pinned, versioned allowlist for the actual selected router and every permitted downstream program.
- The verifier must bind the decoded instruction sequence to immutable order intent: exact input/output mints and raw amounts, pinned taker/receiver, token-account owners, allowed token programs, fees/tips, and permitted account roles. Unknown routers, programs, discriminators, account layouts, or extra value-moving instructions must reject.
- No trustworthy, complete, version-pinned decoder/allowlist for all four Meta-Aggregator router families is present in this repository. Therefore `semanticInstructionVerification` must remain `false`, route status must not be promoted to semantically verified, and the coordinator must continue rejecting new reservations. No heuristic or router-label-only shortcut is acceptable.

Official references checked:
- Jupiter Order & Execute: https://developers.jup.ag/docs/swap/order-and-execute
- Jupiter Swap API overview (Meta-Aggregator versus Metis-only Router path): https://developers.jup.ag/docs/swap
- Jupiter /order API reference: https://developers.jup.ag/docs/api-reference/swap/order
- Jupiter /build API reference: https://developers.jup.ag/docs/api-reference/swap/build

**Decision unchanged:** this is a documentation-only security clarification. No transaction signing, submission, live-trading path, merge, or production deployment is authorized. PR #27 remains Draft and unmerged.

## CI verification for Jupiter router review — 2026-11-15 (commit `7006781f60ff1e4fef9cd4e8c5bdab4afe1c3542`)

GitHub Actions completed successfully for this exact documentation commit:

- Frontend JavaScript syntax validation: success.
- Node tests: **139 passed, 0 failed, 0 skipped**.
- Cloudflare Worker build validation: success (dry-run only; no deployment).
- Devnet read-only validation: success; the workflow identified Devnet and completed read-only RPC checks.
- Funded signed Devnet lifecycle: **skipped** because `DEVNET_RPC_URL` was empty. The job log explicitly reports `signing: not performed` and `transactionsSubmitted: 0`.

These results verify repository tests and build checks only. They do not complete the funded Devnet lifecycle, semantic Jupiter instruction verification, or independent verification of production Cloudflare configuration. The Jupiter semantic gate remains false; the coordinator remains fail-closed. PR #27 remains Draft and unmerged. No production deployment, Mainnet signing, transaction submission, or live trading is authorized.

## Narrowing Jupiter V2 order routing to Metis — 2026-11-15

The transaction-bearing `/order` request now explicitly sets `receiver` to the pinned taker wallet and `excludeRouters=jupiterz`, then rejects any response whose `router` is not exactly `metis`. This is based on Jupiter's documented routing-impact matrix: `receiver` disables Dflow and OKX, and `excludeRouters=jupiterz` disables JupiterZ, leaving Metis as the only eligible router. The same wallet is used for taker and receiver; no alternate destination is accepted.

A focused unit test asserts both query parameters and rejects a syntactically valid transaction response labeled `dflow`. This narrows the semantic-decoder scope, but does **not** establish semantic safety: Metis instructions, all downstream AMM CPI programs, account roles, token mints, amounts, fees, and destination effects still require decoding and verification. `semanticInstructionVerification` therefore remains `false`, and no route is marked semantically verified. Unknown or unexpected router responses fail closed.

Official Jupiter routing matrix: https://developers.jup.ag/docs/swap/order-and-execute#routing-impact-matrix

The code commits are `23a85a9bb1585683fa1931f1587f3872d49814b0`, `723771ce503da8076dbb1c311ef2e265955c7b59`, and `49f53e6ebffb6404e2e74fe77f5c76842a9b0aa6`. CI for the latest code commit has not yet reported. No signing, transaction submission, merge, or production deployment was performed; PR #27 remains Draft and unmerged.

## Jupiter v0 order-to-ALT integration regression coverage — 2026-11-15

The live-order preparation path now has end-to-end unit coverage for a Jupiter Metis v0 order that references an Address Lookup Table. The test verifies that the unsigned order is passed through structural parsing, that the referenced ALT account is fetched with getMultipleAccounts at finalized commitment, and that the resolver returns the expected writable and readonly public keys. A companion negative test proves the order is rejected when the ALT account is owned by the wrong program. The existing fail-closed status remains unchanged: semanticInstructionVerification is false; resolving ALT addresses is not instruction authorization or economic-intent verification.

Validation at code head f4a6357019066db034a1c46a203d7893b20d97a8:
- Node tests: 142 passed, 0 failed, 0 skipped.
- Frontend JavaScript syntax validation: success.
- Cloudflare Worker build validation: success, build-only with no deployment.
- Devnet read-only validation: success.
- Funded signed Devnet lifecycle: skipped because DEVNET_RPC_URL is not configured; logs explicitly report signing not performed and zero transactions submitted.

PR #27 remains Draft, Open, and Unmerged. No production deployment, Mainnet signing, transaction submission, or live trading was performed or authorized.


## Correction: Jupiter receiver must differ from taker — 2026-11-15

A follow-up check against the current official `/order` API reference found that `receiver` is explicitly required to differ from `taker`. The earlier request populated both with the same pinned bot wallet; that was invalid and could cause Jupiter to reject the order request.

The request now omits `receiver` to preserve the single-wallet model and pinned settlement destination. It retains `excludeRouters=jupiterz`, but this parameter alone does **not** guarantee Metis-only routing: Dflow and OKX may still be eligible. The code therefore accepts only a response whose actual `router` field is exactly `metis` and rejects all other router responses. This is a fail-closed selection check, not semantic instruction verification and not a claim that only Metis was eligible upstream.

Regression tests now assert that `taker` is the pinned bot wallet, `receiver` is absent, JupiterZ is excluded, and non-Metis responses are rejected. Node tests: 142 passed, 0 failed, 0 skipped; frontend validation, Cloudflare Worker build-only validation, and Devnet read-only validation completed successfully on code commit `43bceacd631472929659c60e0703ca219e0cbffc`. Funded signed Devnet lifecycle remained skipped because `DEVNET_RPC_URL` is empty; no signing or transaction submission occurred.

Semantic instruction verification remains false. The coordinator remains fail-closed. PR #27 remains Draft and unmerged. No production deployment, merge, Mainnet signing, transaction submission, or live trading was performed.


## Semantic-verification source audit — 2026-11-15

A source audit was performed before attempting to add a Jupiter instruction decoder.

- Jupiter's current developer documentation states that the legacy Metis Swap API V1 is superseded by Swap API V2 and links the Jupiter Swap Program IDL through its own documentation to the on-chain Jupiter v6 program account: `https://developers.jup.ag/docs/swap/v1/common-errors`.
- The checked-in `jup-ag/instruction-parser/src/idl/jupiter.ts` snapshot contains the older route instruction family and does not define the newer `routeV2`, `sharedAccountsRouteV2`, `exactOutRouteV2`, or `sharedAccountsExactOutRouteV2` instructions. It is therefore not sufficient as the sole schema for a current V2 order verifier.
- A third-party IDL mirror contains the v2 discriminators and a large `Swap` enum, but a mirror is not accepted as the sole authority for a security-critical allowlist. The exact on-chain IDL/version must be pinned and independently reconciled before code is written.
- Jupiter's own documentation also notes that DEX programs invoked by a route may return errors and that some DEXes do not publish an IDL or open-source code. A complete verifier must therefore validate each supported route variant and its actual downstream program/account semantics, not merely the Jupiter top-level discriminator or the API `routePlan`.

No semantic decoder was added from incomplete or mirrored data. `semanticInstructionVerification` remains false and the coordinator remains fail-closed. This source audit changes documentation only; it does not authorize signing, submission, deployment, or live trading.

References:
- Jupiter Swap V2 overview: `https://developers.jup.ag/docs/swap/index`
- Jupiter Swap Program IDL pointer and DEX-IDL limitations: `https://developers.jup.ag/docs/swap/v1/common-errors`
- Jupiter instruction parser IDL snapshot: `https://github.com/jup-ag/instruction-parser/blob/main/src/idl/jupiter.ts`
- Third-party current IDL mirror used only for comparison: `https://github.com/solana-foundation/surfpool/blob/main/crates/core/src/scenarios/protocols/jupiter/v6/idl.json`

## Jupiter Router / transaction-version follow-up — 2026-11-15

The current official Jupiter Build and Transaction Versions documentation was checked against the repository's transaction parser and the existing V2 /order integration.

- /swap/v2/build is the Metis Router path and returns raw instruction objects (programId, account metas, and base64 instruction data), routePlan, otherAmountThreshold, and address-lookup-table address lists for v0. It does not return the serialized transaction used by the current /order parser, and /build transactions cannot use /execute.
- /build supports the case-sensitive dexes filter. This can narrow routing to explicitly selected DEX labels, but the label and API routePlan are not proof of on-chain program identity or safe account semantics. A verifier must decode the actual returned instructions and validate all relevant account addresses, pool state, mints, amounts, fees, and downstream program behavior.
- For v0 /build, the API supplies lookup-table address lists; these must not be trusted as finalized on-chain ALT state. The existing resolver's owner, activation, deactivation, warm-up, and index checks remain relevant only after the exact lookup-table accounts and compiled indexes are independently tied together.
- Jupiter's October 2026 documentation defines Solana transaction v1 as a distinct 4,096-byte format with up to 64 inline accounts and no ALTs. /build forces it with transactionVersion=1; /order only requests it as a ceiling with maxSupportedTransactionVersion=1, and may still return v0. The current code does not request that ceiling, so the existing /order path remains on the default v0 unless its request is deliberately changed. The parser's v1 structural branch is not semantic verification.
- A future /build-based verifier would need a separate raw-instruction evidence path; passing a /build response into validateAndResolveUnsignedJupiterTransaction is not valid because that helper accepts a serialized unsigned transaction, not the raw instruction response.

No application code was changed in this follow-up. No API endpoint was switched, no DEX allowlist was enabled, and no new transaction path was created. semanticInstructionVerification remains false; reservations/signing/submission remain blocked. PR #27 remains Draft and unmerged.

References:
- Jupiter Build: https://developers.jup.ag/docs/swap/build
- Jupiter Transaction Versions: https://developers.jup.ag/docs/swap/advanced/transaction-versions
- Jupiter October 2026 changelog: https://developers.jup.ag/changelog/2026-10

## Review update — 2026-11-15 (latest Devnet attempt)

- The Devnet workflow now attempts the signed lifecycle test on every PR run. It uses `DEVNET_RPC_URL` when configured and otherwise falls back to the official public Devnet RPC; it no longer silently skips the funded test just because the secret is absent.
- On commit `31ed776088639140bf40b3aff91e11477747f721`, Node/runtime tests passed **152/152**, the Devnet cluster identity and read-only RPC checks passed, and the Cloudflare Worker dry-run build passed.
- The funded lifecycle was actually attempted, but the public Devnet RPC faucet returned HTTP **410 Gone**. The workflow correctly failed the funded step and reported that offline signature verification is not an on-chain lifecycle pass. No funded transfer was submitted.
- To complete this test, configure a dedicated Devnet RPC endpoint with working faucet/airdrop support as the GitHub Actions repository secret `DEVNET_RPC_URL`. Never put the endpoint or API key in source code or chat.
- Semantic instruction verification is still **not implemented**. The transaction parser and ALT resolver prove wire structure and lookup-table resolution only. Jupiter's current V2 `/order` path is a multi-router endpoint; accepting a response labelled `metis` is not a substitute for decoding the Jupiter instruction, every downstream AMM CPI, and all account/mint/amount roles against pinned, versioned schemas. The coordinator therefore continues to reject reservations unless `semanticInstructionVerification === true` and `routeVerification === "semantically-verified"`.
- No Mainnet signing, submission, live trading, merge, or production deployment was performed. Keep PR #27 Draft and unmerged.


## CI follow-up — 2026-11-15 (Devnet workflow correction; verified head 54b6f187ce9c03611697ddf93fe5ac23811903bb)

The preceding attempt on commit `928494c59fa545b1ae26678ba41bb92259ee8bc7` ran the funded lifecycle against the public Devnet RPC because `DEVNET_RPC_URL` was empty. The faucet returned HTTP 410, so the funded lifecycle failed; this was an unavailable external faucet, not a failed unit test or a Mainnet interaction.

The workflow was corrected on branch `security/pr26-clean-main`:
- The funded signing/transfer step now runs only when the dedicated `DEVNET_RPC_URL` secret is present.
- When the secret is absent, GitHub Actions marks the funded step **skipped** and emits an explicit summary with `signing: not performed` and `transactionsSubmitted: 0`.
- A regression test in `tests/devnet-lifecycle-gate.test.mjs` verifies the conditional gate and the explicit skipped result.
- A follow-up shell-quoting issue in the summary text was corrected and covered by an assertion; the final job log contains no shell command-substitution error.

Verified GitHub Actions for head `54b6f187ce9c03611697ddf93fe5ac23811903bb`:
- Node tests: **153 passed, 0 failed, 0 skipped**.
- Frontend JavaScript syntax validation: success.
- Cloudflare Worker build: success (dry-run only; no deployment).
- Devnet read-only cluster/RPC validation: success.
- Funded signed Devnet lifecycle: **skipped**, because `DEVNET_RPC_URL` is not configured. No signing or transaction submission occurred.
- The read-only Devnet output still warns that public RPC rate-limited holder enumeration; holder concentration was not validated.

The combined commit status still includes the legacy `deploy/hesamtanya75-stack/solana-smart-bot-17` Deno Deploy failure. This is separate from the four current GitHub Actions workflows above and is not evidence of a Cloudflare Worker build failure.

The release decision is unchanged: semantic Jupiter instruction verification remains false, settlement transitions remain disabled, and the Worker still does not provide an enabled end-to-end live-trading path. Production Cloudflare secrets/bindings/migrations have not been independently verified. Keep PR #27 Draft and unmerged; paper-trading only. No production deployment, Mainnet signing, transaction submission, or live trading was performed.

## CI and Jupiter routing review — 2026-11-15 (verified PR head `1f8b20d62fa564870e95e43c7dab71d955719a6e`)

Fresh GitHub Actions results for this PR head:
- Frontend validation: passed.
- Cloudflare Worker build validation: passed (build/dry-run only; no deployment).
- Node tests: passed.
- Devnet workflow job: passed, but the funded signed-transfer step was **skipped** because `DEVNET_RPC_URL` is not configured. Devnet read-only checks passed. A green job therefore does not establish a funded on-chain lifecycle pass.

The current official Jupiter Swap API V2 documentation clarifies an important routing limitation:
- `/order` is the Meta-Aggregator path. Metis, JupiterZ RFQ, Dflow, and OKX compete; setting `excludeRouters=jupiterz` does not make the endpoint Metis-only. The application rejects a returned router unless it is labelled `metis`, so non-Metis responses fail closed after selection, but the request is not an upstream Metis-only route restriction.
- `/build` is the Metis-only Router path, but it returns raw instruction objects and address-lookup-table address lists rather than the serialized unsigned transaction consumed by the current `validateAndResolveUnsignedJupiterTransaction` helper. A `/build` integration therefore requires a separate raw-instruction evidence parser and independent validation of the compiled account indexes, every program ID, all relevant account roles, token mints, amounts, fees, and downstream AMM/CPI semantics. The current serialized-transaction parser cannot be reused as if it verified a `/build` response.
- The official `program-id-to-label` endpoint is descriptive metadata, not a security allowlist or proof of program identity/version. A production verifier still needs pinned, authoritative schemas and verified program deployments for Jupiter and each supported downstream AMM, plus adversarial tests.

Official references reviewed:
- https://developers.jup.ag/docs/swap/index
- https://developers.jup.ag/docs/swap/build
- https://developers.jup.ag/docs/api-reference/swap/order
- https://developers.jup.ag/docs/api-reference/swap/program-id-to-label

No application execution path was enabled by this review. `semanticInstructionVerification` remains false for live evidence; the coordinator rejects reservations without an independently verified semantic attestation; `executeLiveOrder()` still throws; the Worker has no enabled end-to-end live-trading path. Do not treat this documentation update or green CI as Mainnet approval. Keep PR #27 Draft and unmerged. No deployment, signing, transaction submission, or live trading was performed.

## Devnet RPC resilience update — 2026-11-15 (code commit `efa75d773a64687582de63043fcb8e29819474f1`; regression test commit `c4f99ad6e5caa63ce9187b9d31d8ae4e979075bc`)

- The read-only Devnet preflight now retries transient fetch/network failures and timeouts, in addition to retryable HTTP statuses, with bounded attempts and backoff.
- It validates the JSON-RPC 2.0 envelope, response ID, JSON shape, and presence of the result before consuming RPC data.
- Error messages avoid printing the configured RPC URL, which may contain a provider API key.
- Added a regression test asserting these retry, envelope-validation, and no-URL-logging guards.
- These changes improve preflight resilience only. They do not provide the missing dedicated faucet-capable Devnet endpoint, and they do not establish a funded signed transaction lifecycle.
- No Mainnet signing, transaction submission, live trading, production deployment, or merge was performed. PR #27 remains Draft and unmerged.


## Jupiter program provenance and upgradeability review — 2026-11-15

A follow-up source-provenance check found that Jupiter's own legacy Metis error documentation links the Jupiter Swap Program IDL to the on-chain program account on Solscan. The explorer currently identifies `JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4` as Jupiter Aggregator v6 and reports the program as upgradeable, with an upgrade authority. This is important: a program ID alone does not pin immutable executable behavior.

Current third-party generated decoder references expose V2 instruction families (including `routeV2` and `sharedAccountsRouteV2`) and typed route-plan fields. These are useful cross-checks for research, but they are not accepted as the sole authority for a security-critical verifier. The checked-in Jupiter instruction-parser snapshot remains an older schema and is not sufficient to authorize the current V2 order path.

Before any semantic verifier can be considered, a separate review must:
- obtain and pin the authoritative on-chain IDL and its exact hash/version;
- record and verify the deployed Jupiter program's ProgramData/deployment identity and define how upgrades invalidate or renew the allowlist;
- reconcile instruction discriminators, argument layouts, account order/flags, and optional/remaining-account behavior against independent official or on-chain evidence;
- decode and constrain every permitted downstream AMM CPI and every value-moving setup, cleanup, token, system, compute-budget, and tip instruction;
- bind the decoded sequence to the immutable order intent, including exact mints, raw amounts, token-account owners, destination, fee recipients and maximum fees.

The explorer's current upgradeability/authority metadata is evidence about the program's mutability, not evidence that any particular instruction is safe. No decoder, allowlist, or execution capability is enabled by this review. `semanticInstructionVerification` remains false; the coordinator remains fail-closed; PR #27 remains Draft and unmerged. No signing, submission, Mainnet activity, merge, or production deployment is authorized.

References:
- Jupiter documentation linking the Swap Program IDL: https://developers.jup.ag/docs/swap/v1/common-errors
- Jupiter Aggregator v6 program account and current upgradeability metadata: https://solscan.io/account/JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4
- Jupiter's current Swap API V2 routing and build/order distinction: https://developers.jup.ag/docs/swap


## Solana v1 resource-configuration validation — 2026-11-15

A review against Solana's current v1 transaction-format documentation found that v1 transactions must explicitly include both a non-zero compute-unit limit and a non-zero loaded-account-data-size limit. Omitted fields default to zero, which makes the transaction non-executable. The unsigned-message parser previously accepted v1 envelopes with these required fields absent.

The parser now rejects v1 messages unless config-mask bits 2 and 3 are both present, and validates the decoded values against the supported transaction resource bounds: compute units 1..1,400,000 and loaded account data 1..64 MiB. Existing optional priority-fee and heap-size parsing remains in bit order; heap requests retain the protocol's 32..256 KiB, 1 KiB-alignment validation. Regression coverage now includes missing limits, zero limits, valid configured v1 fixtures, and the instruction-header offset after config values.

This is stricter structural/executability validation only. It does not decode program instructions, establish account roles or economic intent, authenticate any Jupiter or downstream program behavior, or promote semantic trust. `semanticInstructionVerification` remains false; the coordinator remains fail-closed.

References:
- Solana Versioned Transactions: https://solana.com/docs/core/transactions/versioned-transactions
- Solana Compute Budget: https://solana.com/docs/core/fees/compute-budget
- SIMD-0385 transaction v1 proposal: https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md

CI must pass on the final branch head before this change is considered validated. PR #27 remains Draft and unmerged. No production deployment, signing, transaction submission, or Mainnet activity is authorized.


## Solana v1 optional priority-fee config regression coverage — 2026-11-15

The official v1 wire-format documentation specifies that config bits 0 and 1 must be set together for the optional u64 total-priority-fee field, and that config values follow ascending bit order. Added regression fixtures that include the optional priority fee, verify that a single priority-fee mask bit is rejected, and verify the combined priority-fee + compute-limit + loaded-data-limit + heap-size layout. This protects the parser's offset calculation from silently shifting the instruction section.

The priority-fee field is only structurally consumed; no fee policy or economic approval is inferred. Semantic instruction verification remains false and live execution remains blocked.

Reference: https://solana.com/docs/core/transactions/versioned-transactions

## CI completion and V1 boundary-test update — 2026-11-15 (code commit 996ecaab59aab41fe64745b10b815ab34b2489fc)

GitHub Actions for the current branch head completed successfully:

- Frontend JavaScript validation: success.
- Node safety and Durable Objects runtime tests: **189 passed, 0 failed, 0 skipped**.
- Isolated Miniflare dependency audit: **0 vulnerabilities reported**.
- Cloudflare Worker validation: success; Wrangler dry-run only, no deployment.
- Devnet read-only cluster identity/RPC checks: success.
- Funded signed Devnet transfer: **skipped**, because `DEVNET_RPC_URL` is not configured. No signing or transaction submission occurred.

The test log specifically confirms the V1 compute-unit and loaded-data upper-bound test and the inclusive 256 KiB heap-size boundary test passed. The parser continues to reject values outside its configured supported ranges. These are structural resource checks only; they do not validate instruction semantics or economic intent.

The PR remains Draft, Open, and unmerged. `semanticInstructionVerification` remains false; live reservations/signing/submission remain blocked. No production deployment, Mainnet activity, or real transaction was performed.


## External provider response-size hardening — 2026-11-15 (verified code head `c4d80ba996a62dd99c47a2e4909706105085d402`)

A final Worker-path review found that the scanner's external Solana RPC and DexScreener calls still parsed provider bodies with unbounded `response.json()`, even though the trusted-live-evidence module already enforced a response-size ceiling. This gap is now closed:

- Added a shared bounded JSON response reader in `rpc-response.mjs` with a 2 MiB maximum.
- The reader rejects an oversized declared Content-Length before consuming the body, counts streamed bytes and cancels once the limit is exceeded, rejects invalid UTF-8 and malformed JSON, and releases the stream reader lock.
- Worker single RPC, batched RPC, generic provider JSON, and DexScreener response parsing now use the bounded reader. The remaining direct `response.json()` calls in `worker.js` are only for internal Durable Object responses, not external provider bodies.
- Added regression tests for valid bounded JSON, declared-size rejection before body reads, streamed-size rejection, malformed JSON, and invalid UTF-8. Updated the Worker VM integration harness to inject the shared reader.

Verified GitHub Actions on code head `c4d80ba996a62dd99c47a2e4909706105085d402`:
- Node safety and Durable Objects runtime tests: **196 passed, 0 failed**.
- Dependency audit: **0 vulnerabilities reported**.
- Frontend JavaScript validation: success.
- Cloudflare Worker build validation: success (dry-run only; no deployment).
- Devnet cluster identity and read-only RPC validation: success.
- Funded signed Devnet transfer: **skipped**, because `DEVNET_RPC_URL` is not configured. No signing or transaction submission occurred.

The change hardens provider response handling; it does not alter the paper-trading rules or enable live trading. `semanticInstructionVerification` remains false, the coordinator remains fail-closed, and the Worker still has no enabled end-to-end live-trading path. PR #27 remains Draft, Open, and unmerged. No production deployment, merge, Mainnet signing, transaction submission, or live trading was performed.


## Jupiter bounded-response regression and latest CI — 2026-11-15 (code head `fb1caeba228e8dcf2ddd12eb3ee48209dc5cb928`)

The Jupiter `/order` response now uses the shared 2 MiB bounded JSON reader. A regression test initially used a native `Response` whose stream implementation precluded asserting that an oversized declared Content-Length is rejected before body consumption. The test fixture was corrected to expose a minimal readable-body interface and headers, preserving the intended pre-read assertion without changing production behavior.

GitHub Actions on this exact head completed successfully:
- Node test suite: **198 passed, 0 failed, 0 skipped**.
- Dependency audit: no dependency vulnerabilities reported.
- Frontend JavaScript validation: passed.
- Cloudflare Worker build validation: passed (Wrangler dry-run only; no deployment).
- Devnet read-only cluster/RPC preflight: passed.
- Funded signed Devnet lifecycle: **skipped**, because `DEVNET_RPC_URL` is not configured. No signer was created, no signing occurred, and no transaction was submitted.

These results validate the current automated checks and response-size regression. They do not establish Jupiter instruction semantics, wallet signing safety, a funded Devnet transaction lifecycle, or Mainnet readiness. `semanticInstructionVerification` remains false; live coordinator and Worker execution remain fail-closed. PR #27 remains Draft, Open, and unmerged. No deployment, merge, Mainnet access, signing, or real-money transaction occurred.


## Wallet, spend-cap, and current Jupiter V2 build review — 2026-11-15

Latest code head `6ff76a8e8d64290f1424eaa891288ace3c6d76cc` passed all four required CI workflows: Node tests, frontend validation, Cloudflare Worker dry-run build, and Devnet workflow. The Node suite includes the newly added exact per-trade-cap boundary, over-cap rejection, invalid amount rejection, and exact remaining daily-budget boundary tests. No deployment or transaction submission occurred.

Wallet custody review:
- The live-trading module pins a dedicated public wallet address and rejects a mismatched configured public key.
- The unsigned transaction parser requires the pinned wallet as the sole required signer/fee payer.
- There is no signer implementation: `executeLiveOrder()` always throws, and the Worker does not call the live coordinator. No private key, seed phrase, or signing bytes are accepted through a request.
- This verifies fail-closed preparation code, not an operational wallet custody design. A dedicated signer, secure key custody, rotation/revocation, signer authorization policy, and independent review remain unimplemented.

Important spend-cap gap identified: the coordinator's $3 per-trade and $5 daily accounting currently derives USD cents from the SOL input amount. It does not yet reserve a verified all-in cost that includes priority fees, base transaction fees, tips, account rent/creation, and any other SOL/token outflows. Jupiter's current v1 documentation explicitly requires integrators to validate `computeUnitPrice` against their own ceiling before converting it into a priority fee. Until every possible value-moving instruction and fee is decoded and included in the same atomic daily budget, the selected $5 daily cap cannot be represented as a complete maximum-loss/spend limit. This is an additional Mainnet blocker; do not infer a fee ceiling or enable execution.

Current official Jupiter Swap V2 documentation was checked:
- `/build` returns raw instructions and ALT address lists; the app's `validateJupiterBuildResponse` validates the response envelope and resource bounds only. It does not semantically authorize any program, instruction, account role, transfer, fee, or CPI.
- For v1, Jupiter returns no compute-budget instructions or ALTs and supplies `computeUnitPrice` as a string; compute-unit and loaded-account-data limits must be explicitly configured. The API documentation warns that `computeUnitPrice` must be checked against an integrator-defined ceiling.
- The existing v1 parser structurally validates the resource configuration but does not establish instruction semantics or a maximum all-in transaction cost.

References:
- https://developers.jup.ag/docs/swap/build.md
- https://developers.jup.ag/docs/swap/advanced/transaction-versions.md
- https://developers.jup.ag/changelog/2026-10

Next safe work: design and test an all-in cost reservation model that includes every fee and outflow, without enabling signing or submission; continue the independent program/instruction provenance review. PR #27 remains Draft, Open, and unmerged. No Mainnet access, signing, deployment, or real-money transaction was performed.


## Explicit priority-fee ceiling enforcement — 2026-11-15

The coordinator now requires an explicitly configured `LIVE_MAX_PRIORITY_FEE_LAMPORTS` value before it can reserve a live order. The value must be a non-negative safe integer; missing, malformed, or exceeded ceilings fail closed. This prevents the compute-unit price from being accepted solely because the aggregate trade amount happens to remain below the per-trade USD cap. Regression tests cover a missing ceiling and an order exceeding the configured ceiling.

No production ceiling has been selected or configured in this change. The test fixture uses a test-only value and is not a recommended operational limit. The production Worker therefore remains unable to reserve a live order until an operator reviews and explicitly configures a suitable ceiling. In addition, production `fetchTrustedLiveEvidence` does not yet provide verified all-in fee evidence, and Jupiter instruction semantics remain unverified; those independent gates continue to block reservations. No signing, submission, deployment, or Mainnet activity is enabled.


## Focused Jupiter and ALT re-review — 2026-11-15 (code head 904bf4b534646b4b97f4f04eaf3ed94fa6633e1d)

This update corrects older review notes that described address lookup table (ALT) resolution as not implemented. At this code head, `validateAndResolveUnsignedJupiterTransaction` does resolve v0 ALT descriptors against finalized RPC account state. The resolver checks table ownership by the Address Lookup Table program, account-data bounds and layout, initialized state, metadata option/padding bounds, non-deactivation, extension-slot warmup, requested index bounds, duplicate indexes, duplicate loaded addresses, and duplicate collisions with static message keys. Regression tests cover successful resolution and rejection cases including malformed descriptors, foreign ownership, oversized data, deactivated tables, not-yet-warmed addresses, and out-of-range indexes.

**This is address resolution, not semantic transaction approval.** The parser still returns `semanticInstructionVerification: false`. It does not decode and authorize the full instruction sequence, program IDs, account roles and writable/signer flags, instruction data, downstream CPI effects, token/system transfers, tip recipients, or immutable order-intent bindings. The Jupiter /build response validator also remains envelope/resource validation only. Historical statements above that say ALT resolution itself is missing are superseded by this focused source review; the semantic instruction-verification blocker remains current.

The latest GitHub Actions runs for this exact code head report:
- Node tests: success (203 passed, 0 failed, 0 skipped, as recorded by the run).
- Frontend validation: success.
- Cloudflare Worker dry-run build validation: success; no deployment.
- Devnet workflow: overall success for read-only/runtime checks. Its ephemeral signing and faucet-funded transfer step was **skipped** because `DEVNET_RPC_URL` is not configured. No signed Devnet lifecycle is claimed.

Other release blockers remain unchanged: production all-in fee evidence and a reviewed production priority-fee ceiling are absent; the coordinator is not called by the Worker and settlement transitions remain disabled; no secure signer implementation exists; deployed Cloudflare production configuration has not been independently verified. PR #27 remains Draft, Open, and unmerged. No merge, production deployment, signing, transaction submission, or Mainnet activity was performed or authorized.


## Exact PR #27 head verification — 2026-11-16 (head `e6810893d0148e96b5458f9f949691e404a512d7`)

GitHub Actions and the Cloudflare preview were checked against the exact current PR head:
- Node safety and Durable Objects runtime suite: **220 passed, 0 failed, 0 skipped**.
- Isolated test-runtime dependency audit: no vulnerabilities reported.
- Frontend JavaScript validation: success.
- Cloudflare Worker validation: success using Wrangler `--dry-run`; this is not a production deployment.
- Devnet read-only preflight: official Devnet genesis hash, RPC health, confirmed slot, reference mint, and supply checks passed.
- Devnet public RPC rate-limited the largest-account owner lookup (HTTP 429); holder concentration was therefore **not validated** in this run. The preflight emitted an explicit warning and left holder metrics null.
- Funded signed Devnet lifecycle: **skipped** because the workflow requires explicit manual opt-in and a dedicated `DEVNET_RPC_URL` secret. No signer was created, no faucet airdrop was requested, and no transaction was submitted. The manual funded-lifecycle workflow's transfer job was also skipped; its overall workflow success must not be interpreted as an on-chain lifecycle pass.
- Cloudflare PR preview build and deployment: success for the preview environment only.

The latest source review confirms the live path remains deliberately blocked: production `fetchTrustedLiveEvidence()` returns quote and risk evidence but no verified `costs` object; the coordinator requires complete trusted all-in cost evidence and rejects a reservation when it is absent. Jupiter transaction/build parsing still sets `semanticInstructionVerification: false`; `executeLiveOrder()` still throws; the Worker does not invoke the live coordinator; and settlement transitions remain fail-closed. Do not synthesize fee values or weaken these gates to make tests pass.

PR #27 remains **Open, Draft, and unmerged**. No production deployment, merge, Mainnet access, wallet signing, transaction submission, or live trading was performed or authorized. The next safe engineering work is independent, authoritative Jupiter instruction/program decoding and a complete trusted all-in cost model, followed by regression tests; the Devnet funded lifecycle remains a separate operator-authorized prerequisite.


## Verification on documentation-only PR head — 2026-11-16 (head `7fc9ec753f65409419775a08fc45f68d7bcfcd60`)

The documentation update was pushed to PR #27 and the workflows associated with this exact head were inspected:
- Node safety and Durable Objects runtime tests: **220 passed, 0 failed, 0 skipped**.
- Dependency audit: **0 vulnerabilities reported**.
- Frontend validation: success.
- Cloudflare Worker build validation: success (Wrangler build/dry-run only; no production deployment).
- Devnet read-only workflow: 248 tests passed, 0 failed; official Devnet identity and basic read-only RPC checks passed. The largest-account owner enumeration was still rate-limited (HTTP 429), so holder concentration remains unvalidated and the output correctly reports a warning.
- Funded Devnet lifecycle: **skipped** on the pull-request event; the manual opt-in was not supplied. No signer was created and no transaction was submitted.
- Deno Deploy commit status: failure remains present for the `solana-smart-bot-17` deployment check. This is a separate deployment gate; the GitHub Actions and Cloudflare preview validations above passed. The Deno failure does not mean the Node tests or Cloudflare dry-run failed.

The current PR head remains Draft, Open, and unmerged. The all-in cost evidence and semantic Jupiter instruction verification gaps described above remain unresolved. No merge, production deployment, Mainnet access, signing, transaction submission, or live trading was performed.



## Exact-head Jupiter security blockers — 2026-11-30 (PR #109 head `eb949df91e2e8c0c496b56818984090eebd1f877`)

Focused source review of `security/jupiter-build-route-probe` confirms the following boundaries:

- **Pool ownership:** the Raydium CPMM decoder checks the expected cluster-specific program owner, exact PoolState discriminator/layout, derived authority/vault/LP-mint/observation PDAs, decoded vault mint/authority, and mint decimals. However, `verifyRaydiumCpmmPoolVaultSnapshot` accepts caller-supplied RPC response objects; the normalizers explicitly report `finalizedCommitmentIndependentlyVerified: false` and `rpcProviderAuthenticated: false`. The generic `evaluatePoolVaultEvidence` is consistency-only. This is not independently authenticated pool provenance or route approval.
- **DEX binary identity:** `inspectFinalizedBpfProgramBinaryIdentities` derives and checks the upgradeable-loader ProgramData PDA, loader ownership/state, deployment slot, authority option, and hashes the deployed binary bytes. The result is explicitly `finalized-bpf-binary-observed-unreviewed`, with `binaryIdentityVerified: false` and `approved: false`. No independently reviewed expected binary digest is matched.
- **CPI privileges/semantics:** Jupiter V6 top-level account-role checks and resolved compiled program-address inventory are structural checks only. The inventory explicitly reports `accountPrivilegesVerified: false`; settlement reports `cpiVerification: false` and `semanticInstructionVerification: false`. No DEX CPI-specific account-role and value-flow allowlist is established.
- **Settlement/native outflow:** finalized owner-scoped token input/output deltas and base fee are checked. The fee-payer native delta is reported, but priority fees, rent/close refunds, tips, and other native transfers are not fully classified and reconciled. Keep `nativeCostReconciliationComplete: false` and `allInCostsVerified: false`.
- **Registry:** the approved CPI registry remains empty. Do not promote route labels, AMM keys, observed program IDs, or binary hashes into trusted entries without independent source/binary, pool, variant, and privilege review.

Exact-head GitHub Actions inspection: **0 check runs, 0 pull-request workflow runs** for this SHA. The only commit status is the unrelated Deno Deploy context, failed because organization billing is suspended. That is not a CI pass and does not validate this commit.

Release posture is unchanged: PR #109 stays Open and Draft; no merge, deployment, Mainnet activation, signing, submission, or Cloudflare/live-state mutation. Exact-head Node tests, Worker dry-run build, and Devnet read-only preflight must complete before CI can be claimed. This review is not an approval to populate the registry or enable trading.


## Exact-head CI follow-up — 2026-11-30 (PR #109 head `7017a305546bf38574f8ce8c17180879724ce327`)

This section supersedes the earlier statement in the preceding Exact-head Jupiter security blockers section that reported zero PR workflow runs. A later Actions page inspection found three completed pull-request workflows associated with PR #109 whose associated `pull_requests[].head.sha` is exactly `7017a305546bf38574f8ce8c17180879724ce327`. GitHub's workflow run `head_sha` is the synthetic PR merge ref, so it differs from the branch head SHA; the PR association is the evidence tying these runs to this exact head.

- **Node tests:** success — [run 46428345239](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/46428345239). The `test` job and safety/Durable Objects runtime test step completed successfully.
- **Cloudflare Worker build validation:** success — [run 46428345356](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/46428345356). Wrangler target verification and build without deployment passed.
- **Devnet signed lifecycle validation workflow:** success — [run 46428345240](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/46428345240). The `devnet-read-only` job passed unit/runtime and Devnet identity/read-only RPC checks. The `funded-devnet-lifecycle` job was skipped because explicit opt-in was not supplied; no funded signed lifecycle is claimed.

These CI results do not close the security blockers above: RPC/provider provenance, independently reviewed DEX binary identity, DEX CPI privilege/semantic verification, and complete native-cost reconciliation remain unverified. The approved CPI registry remains empty and all approval/trading gates remain fail-closed.

PR #109 remains Open, Draft, and unmerged. No production deployment, Mainnet activation, signing, transaction submission, or Cloudflare/live-state mutation was performed.


## Exact-head CI verification correction — 2026-11-30 (PR #109 head `c621d083ce4a900b59971bd9d260b91ba42996ac`)

Correction to the preceding CI follow-up: the latest three successful workflow runs are associated with the PR's exact branch head `c621d083ce4a900b59971bd9d260b91ba42996ac` (the workflow run's `head_sha` is GitHub's synthetic merge ref, while its `pull_requests[].head.sha` is the branch head). The successful runs are:

- Node tests: [46428345239](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/46428345239), job `test`, success; isolated dependency audit and safety/Durable Objects runtime tests passed.
- Cloudflare Worker build validation: [46428345356](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/46428345356), job `validate-new-worker`, success; Wrangler target check and Worker build without deploy passed.
- Devnet signed lifecycle validation: [46428345240](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/46428345240), `devnet-read-only` success; unit/runtime tests and Devnet identity/read-only RPC checks passed. `funded-devnet-lifecycle` was skipped, so no funded signed lifecycle or transaction submission is claimed.

These results are CI evidence only; they do not establish RPC provenance, reviewed DEX binary identity, CPI semantic/privilege verification, complete native-cost reconciliation, or route approval. The approved CPI registry remains empty and all live-trading gates remain fail-closed. PR #109 remains Open, Draft, and unmerged.


## CI provenance correction — 2026-11-30

The prior “Exact-head CI verification correction” section over-attributed the three successful workflow runs to the then-current PR branch head. GitHub's `pull_requests[].head.sha` in a workflow-run response reflects the PR's current head when queried; it is not a reliable historical snapshot of the head that triggered the run. The workflow runs were created at 13:26 UTC, while documentation commits `c621d083` and `053713d1` were created later at 14:07 and 14:08 UTC respectively. Their synthetic run head `22258c563358557d398263c0474d2146ec2187ba` has parent `d5aee396c4ba8a1210e9459966efb8e3e449cb9d`, not either documentation commit. Therefore these runs **do not validate** `c621d083` or `053713d1`, and must not be presented as exact-head CI for the current PR head.

The runs remain useful historical evidence for the earlier source snapshot represented by their synthetic merge commit only:
- Node tests: [46428345239](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/46428345239) — success.
- Worker build without deploy: [46428345356](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/46428345356) — success.
- Devnet read-only: [46428345240](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/46428345240) — success; funded lifecycle skipped.

Fresh workflow runs whose triggering source snapshot is demonstrably based on the current PR head are still required before claiming exact-head CI. Security blockers remain unchanged; no approval or live trading authorization is implied.

## Finalized RPC redirect hardening — 2026-11-30

- Finalized Solana RPC requests used for address-lookup-table resolution, ProgramData observation, and settlement evidence now set Fetch `redirect: "error"`. This prevents an HTTPS RPC endpoint response from silently redirecting the request to a different origin before account evidence is consumed.
- Regression assertions require redirect rejection on address-lookup-table resolution, ProgramData observation, and finalized settlement RPC paths.
- This is transport hardening only. It does **not** authenticate the RPC operator, independently verify the provider's finalized commitment, or establish pool ownership/provenance. Those evidence fields remain explicitly unverified and must not be promoted into CPI approval.
- The approved CPI registry remains empty; `cpiVerification`, `semanticInstructionVerification`, `nativeCostReconciliationComplete`, and `allInCostsVerified` remain false. No route approval or live-trading readiness is implied.
- Exact-head GitHub Actions validation for the resulting commit is pending; the unrelated Deno Deploy status remains a failure and is not a GitHub Actions test result.
- PR #109 remains Open, Draft, and unmerged. No production deployment, Mainnet signing/submission, or Cloudflare/live-state mutation was performed.

## Finalized settlement slot consistency — 2026-11-30

- Settlement verification now rejects a fetched transaction when the getSignatureStatuses result includes a slot that is invalid or differs from the getTransaction slot.
- The check is conditional because some existing RPC-compatible responses omit the status slot; absence is not treated as independent provenance.
- This is a cross-response consistency check against one RPC endpoint only. It does not authenticate the RPC provider, prove the provider's finalized commitment independently, or close any CPI, DEX, pool, or all-in cost gaps.
- Regression coverage was added for a finalized status/transaction slot mismatch. Exact-head test execution remains pending.
- APPROVED_CPI_PROGRAM_REGISTRY remains empty; all signing, submission, Mainnet activation, deployment, and live-state changes remain prohibited.

## Finalized status-slot input validation — 2026-11-30

- Added regression cases for zero, negative, fractional, and string-valued signature-status slots. These malformed values must be rejected before the transaction fetch is attempted.
- Together with the preceding mismatch test, the settlement path checks both status-slot shape and equality with the fetched transaction slot whenever the RPC supplies a slot.
- A missing slot is still tolerated for compatibility and is not independent RPC provenance; provider authentication and finalized-state trust remain unresolved.
- Exact-head test execution remains unverified. The CPI registry remains empty and the live execution gates remain closed.

## Signature-status response shape validation — 2026-11-30

- Settlement verification now requires the getSignatureStatuses result to contain exactly one array entry for the one requested signature, and that entry must be a non-array object with successful finalized status.
- Regression cases cover object-shaped pseudo-arrays and arrays containing extra entries; both reject before getTransaction is requested.
- This prevents malformed response envelopes from being treated as a valid signature status. It does not authenticate the RPC provider or establish independent finality.
- Exact-head test execution remains pending; no production or Mainnet capability is enabled.

## Trusted upstream redirect rejection — 2026-11-30

- The shared bounded JSON fetch helper now forces `redirect: "error"` for trusted upstream requests, not only direct Solana RPC calls.
- This includes requests to providers where credentials may be embedded in an endpoint URL, such as the Alchemy token-account endpoint, and avoids forwarding credential-bearing requests through redirects.
- A Coinbase SOL/USD quote regression assertion verifies the shared fetch policy. This is request hardening only; it does not authenticate upstream data or establish provider independence.
- Exact-head test execution remains unverified.

## Redirected response object rejection — 2026-11-30

- In addition to requesting `redirect: "error"`, the shared trusted-provider fetch helper now rejects any response object explicitly marked `redirected: true`.
- A regression test supplies a redirected response object and confirms the provider payload is rejected before JSON parsing.
- This is defense in depth for injected/custom fetch implementations; it does not replace provider authentication or independent data verification.
- Exact-head test execution remains unverified.

## Program / ProgramData snapshot-slot consistency — 2026-11-30

- Upgradeable-BPF observation reads the Program account and its derived ProgramData account in separate finalized RPC calls. The verifier now requires both response context slots to match exactly.
- A newer or older ProgramData context is rejected, preventing a program upgrade between reads from producing a mixed-version observation.
- This is a consistency guard on one RPC provider, not independent provider authentication or binary approval. Observations remain explicitly unreviewed and unapproved.
- Exact-head test execution remains unverified.

## Fee-payer base-fee balance invariant — 2026-11-30

- Finalized settlement verification now rejects a transaction when the reported base fee exceeds the fee payer's pre-transaction native lamport balance.
- The regression test exercises an impossible fee/balance combination and confirms rejection.
- This is a narrow metadata consistency invariant. It does not reconcile priority fees, tips, rent, refunds, or all native transfers; all-in cost verification remains false.
- Exact-head test execution remains unverified.


## PR #109 exact-head CI provenance — 2026-11-30 (source SHA `a412524095582655541f4821a3b2c75a79500fc8`)

A fresh read-only check reconfirmed PR #109 is Open, Draft, unmerged, and its branch head is exactly `a412524095582655541f4821a3b2c75a79500fc8`.

- Exact commit metadata: `a412524095582655541f4821a3b2c75a79500fc8` was authored/committed at 2026-11-30 16:58:14Z and changes documentation only (`docs/JUPITER_SECURITY_READINESS.md`).
- The exact source commit has **0 GitHub check runs**. Its combined status contains only the unrelated Deno Deploy billing-suspension failure.
- Three successful PR workflow runs (Node tests `46428345239`, Worker build-only `46428345356`, and Devnet read-only `46428345240`) were created at 13:26:03Z, several hours before the 16:58:14Z source commit. Their workflow `head_sha` is synthetic merge commit `22258c563358557d398263c0474d2146ec2187ba`; the current PR head SHA in the PR association is not sufficient historical proof that those runs tested this later source commit. Therefore they are **not exact-head CI evidence** for `a412524...`.
- Older PR runs include failures as well as successes; none should be substituted for exact-head evidence.
- The current PR workflow definitions are configured to run Node tests and Devnet read-only validation on pull requests, and Cloudflare Worker build validation when relevant paths (including `SECURITY_REVIEW.md`) change. A new documentation-only commit to this branch should trigger those checks; inspect the resulting run's source provenance and job steps before claiming success.

Security invariants rechecked at this source snapshot: `APPROVED_CPI_PROGRAM_REGISTRY` is still empty; `executeLiveOrder()` still throws before signing/submission; Jupiter V2 build probing remains envelope-only; CPI and semantic instruction verification remain false. RPC/provider provenance, reviewed DEX binary identity, CPI privilege/value-flow semantics, and complete native-cost reconciliation remain blockers.

No merge, production deployment, Mainnet activation, signing, transaction submission, or Cloudflare namespace/KV/Durable Object/secret/live-state mutation was performed.

## PR #109 current-head correction — 2026-11-30 (head `bcc75cfa9a6054002bd3f664a913fc8262c23036`)

A fresh PR metadata inspection confirms branch `security/jupiter-build-route-probe` is Open, Draft, and unmerged, with current head `bcc75cfa9a6054002bd3f664a913fc8262c23036`. This is a documentation-only commit updating this security review. A workflow-run lookup for this exact commit returned zero pull-request workflow runs. Therefore none of the older successful workflow runs documented above validates this exact head. Node tests, Cloudflare Worker dry-run validation, and Devnet read-only validation must be triggered and inspected against a subsequent source snapshot before exact-head CI can be claimed.

The reviewed source at this head retains the following fail-closed properties: `APPROVED_CPI_PROGRAM_REGISTRY` is an empty frozen array; both registry evaluators report `approved: false`, `cpiVerification: false`, and `semanticInstructionVerification: false`; Jupiter V2 build inspection reports `routeVerification: "build-envelope-only"`; trusted sell-route availability requires semantic instruction verification; and `executeLiveOrder()` throws before signing or submission. The registry Proxy snapshot regression test confirms the supported-variant property descriptor is read once and that the resulting mapping is consistent, while still leaving approval and semantic verification false.

Outstanding blockers remain independent RPC/provider provenance, independently reviewed DEX binary identity, DEX CPI account-privilege and value-flow semantics, and complete native-cost reconciliation. Do not populate the approved registry from provider labels, route metadata, AMM keys, observed program IDs, or unreviewed binary hashes.

PR #109 remains Open and Draft. No merge, production deployment, Mainnet activation, signing, transaction submission, or Cloudflare namespace/KV/Durable Object/secret/live-state mutation was performed.

## PR #109 exact current-head CI status — 2026-11-30 (head `827edfe7e40fe717324c0318259c56d21ed953d7`)

A fresh read-only check confirms PR #109 remains Open, Draft, and unmerged on branch `security/jupiter-build-route-probe`, with exact head `827edfe7e40fe717324c0318259c56d21ed953d7`. The commit message is `docs(security): correct PR109 current-head CI provenance`; its diff changes only this file.

For this exact SHA, GitHub reports **0 check runs** and the commit-specific pull-request workflow-run lookup returns **0 runs**. Its only combined commit status is the separate Deno Deploy context, failing with `Organization suspended - resolve billing to deploy`. This infrastructure status is not Node test, Cloudflare Worker dry-run, or Devnet read-only CI evidence. Earlier successful workflow runs predate this exact source head and must not be represented as validating it. Exact-head CI remains unverified.

The source invariants remain unchanged: `APPROVED_CPI_PROGRAM_REGISTRY` is empty; registry evaluation never approves evidence or sets CPI/semantic verification true; ProgramData and DEX binary observations remain unreviewed (`binaryIdentityVerified: false`); finalized settlement evidence still reports `nativeCostReconciliationComplete: false` and `allInCostsVerified: false`; and `executeLiveOrder()` throws before signing or submission. The coordinator remains isolated from the public Worker and fail-closed.

No merge, production deployment, Mainnet activation, signing, transaction submission, or Cloudflare namespace/KV/Durable Object/secret/live-state mutation was performed.

## Follow-up provenance — documentation head `d928acfc9b1c98e446a5e3dda44472a1caa49cce`

The preceding section records the exact CI state for source head `827edfe7e40fe717324c0318259c56d21ed953d7`. This follow-up is a documentation-only commit that records that provenance; it does not change application code. The new documentation head itself has 0 pull-request workflow runs and only the unrelated Deno Deploy billing-suspension status. It therefore also has no exact-head Node, Worker, or Devnet CI evidence. Re-run and inspect the relevant workflows against a later source snapshot before making any CI pass claim.


## Token-2022 confidential-transfer, proof-instruction, and authority-position audit — 2026-12-01 (exact source head `46687c606a2a0dc37ee0679a63295c161a80713f`)

This is a source/documentation audit only. It does not add a decoder, approve an extension, change execution behavior, or claim any on-chain transaction was exercised.

### Official Solana evidence reviewed

- Confidential Balances overview: https://solana.com/docs/tokens/extensions/confidential-transfer
- Confidential transfer sequence and proof requirements: https://solana.com/docs/tokens/extensions/confidential-transfer/transfer-tokens
- Confidential account layout and wallet/integration requirements: https://solana.com/docs/tokens/extensions/confidential-transfer/integration-guide
- Confidential account configuration and PubkeyValidity proof flow: https://solana.com/docs/tokens/extensions/confidential-transfer/create-token-account
- Token-2022 transfer-fee lifecycle: https://solana.com/docs/tokens/extensions/transfer-fees
- The Solana documentation links to Token-2022 source at commit `efd0c957fefbd79882d77df5fb2dac88c001249c` for confidential-transfer processing. Treat source revision as part of the decoder evidence; do not silently track a moving branch.

### Confidential balance and transfer findings

- A ConfidentialTransferAccount contains encrypted pending and available balances, an ElGamal public key, an AES-encrypted `decryptable_available_balance`, credit controls, and pending-credit counters. Public token-account balance rows are not the complete token balance for such an account.
- Routine owner display uses the owner's AES key to decrypt `decryptable_available_balance`. Pending amounts and ElGamal ciphertexts are not plaintext token amounts. When keys are unavailable, an integration must report the confidential balance as locked, not as zero.
- A confidential transfer requires three distinct proof statements: ciphertext/commitment equality, grouped ciphertext validity (source, destination, and optional auditor), and range validity. Solana's documented flow verifies these with the ZK ElGamal Proof program into proof context-state accounts, passes those contexts to the Token-2022 confidential transfer instruction, and closes the proof accounts afterward to reclaim rent.
- The optional mint auditor ElGamal key adds an encrypted copy for audit viewing; it is not a token-transfer authority. Confidential account configuration normally requires the token-account owner to sign and prove ownership of the ElGamal key. The registry-based configuration path is a separate mechanism and must not be conflated with ordinary owner-authorized configuration.
- A transaction parser must therefore recognize (at minimum) proof verification, context-state account creation/closure, confidential token transfer, and their transaction/invocation ordering. A proof instruction observed by itself is not proof that the token transfer consumed that context, and a transfer instruction observed by itself is not proof that its required proofs were verified or that the encrypted balances reconciled.
- Transaction v1 may allow a different proof transport/inline arrangement than legacy/v0 transactions. Any implementation must decode the actual supported instruction form and version, not assume every proof is represented by a context account.

### Transfer-fee authority and account-position findings

- Solana documents that transfer fees are withheld on the destination token account. `TransferCheckedWithFee` carries a caller-supplied expected fee, but that instruction payload alone does not prove the amount ultimately withheld or withdrawn.
- `HarvestWithheldTokensToMint` is permissionless and moves withheld amounts from source token accounts into the mint's withheld accumulator. `WithdrawWithheldTokensFromAccounts` and `WithdrawWithheldTokensFromMint` require the mint's `withdraw_withheld_authority` to sign; this authority is distinct from the transfer authority and the transfer-fee configuration authority.
- Current `collectObservedToken2022TransferFeeManagementEvidence()` records mint/destination/source candidates from positional account keys, but leaves `authorityVerified: false`, `semanticVerification: false`, `withheldTokenAmountRaw: null`, and `token2022TransferFeeManagementObservationsComplete: false`. It does not emit or independently verify the authority pubkey, signer privilege, writable privilege, mint's configured withdraw authority, token-account mint/owner relationships, or finalized withheld-balance movement.
- In particular, the present positional extraction (mint/destination candidates and source-account tail) is an observation heuristic, not a reviewed account-role contract. Do not promote indexes to verified roles until the exact pinned Token-2022 instruction constructor and processor account iteration/authority checks are cross-checked for every supported variant, including multisig signer tails and optional/remaining accounts.
- A CloseAccount observation must not be treated as withheld-fee clearance. Account closure, rent refund, withheld fee harvest/withdrawal, and confidential EmptyAccount requirements are separate state transitions and require their own finalized evidence.

### Current PR source boundary

At `trusted-live-evidence.mjs` on the exact head above:

- Token-2022 TransferCheckedWithFee and three transfer-fee management variants are structurally decoded, but all are explicitly semantic-unverified.
- No confidential-transfer instruction decoder or ZK ElGamal proof-program instruction decoder is present in the reviewed path.
- `token2022ExtensionInstructionCoverageComplete`, `token2022ExtensionAccountBalancesVerified`, `confidentialTransferSemanticsVerified`, and `interestBearingUiAmountsVerified` remain false.
- CloseAccount records only observed account/destination/authority positions; `accountClosureVerified`, `rentRefundVerified`, and `withheldTransferFeeClearanceVerified` remain false.

### Required next implementation gate

1. Pin the exact Token-2022 and ZK ElGamal proof interface/source revisions used as the decoder contract.
2. Extract every supported confidential-transfer and proof instruction's wire discriminator, data layout, exact ordered account metas, signer/writable requirements, context-state authority, and close-account authority from the pinned official source.
3. Add pure decoders and immutable observation records only; preserve outer-instruction index, CPI parent/invocation ancestry, transaction version, and exact account-key positions.
4. Bind each proof context to its verifier instruction, context-state account, authority, subsequent consuming confidential instruction, and eventual close. Reject missing, duplicated, reordered, mismatched, or reused contexts.
5. Verify transfer-fee authority against the mint's finalized TransferFeeConfig state; verify each source/destination token account's mint, Token-2022 program ownership, and required privileges. Treat multisig signers and optional accounts explicitly.
6. Keep encrypted amount semantics, proof correctness, withheld amounts, account closure, rent refunds, and all economic effects unverified until finalized state/balance evidence independently reconciles them.
7. Add adversarial fixtures for wrong program IDs, malformed/truncated proof payloads, wrong proof types, wrong context authority, swapped/aliased accounts, missing signers, writable escalation, wrong mint/fee receiver, mismatched source counts, duplicated contexts, close-before-consume, missing close, and unsupported transaction versions.

No confidential-transfer or proof decoder was added in this pass because the full ordered account-meta/authority contract has not yet been independently extracted and cross-checked. No speculative decoder was added.

### Validation and safety status

- Exact branch head was re-fetched as `46687c606a2a0dc37ee0679a63295c161a80713f`.
- Exact-head PR workflow-runs lookup returned zero runs. The combined commit status contains only the separate failed Deno Deploy billing/integration context; it is not Node tests, Worker build validation, or Devnet validation.
- No tests were executed or claimed as passing in this audit.
- PR #109 remains Open and Draft. No merge, production deployment, Mainnet trading/signing/submission, Cloudflare resource/secret/KV/Durable Object mutation, live-state change, or Dashboard/UI redesign was performed.


## Agave builtin / Core-BPF migration and default-CU classification audit — 2026-12-01 (source head `6b823f29f2c7a53894db54457c5a498760725725`)

This pass compared the PR's instruction-program inventories and Compute Budget observation code with the current official Solana documentation and the Anza Agave runtime implementation. It is a source audit only; no runtime FeatureSet is inferred from transaction data and no compute-cost attestation is created.

### Official runtime contract reviewed

- Solana Core Programs: https://solana.com/docs/core/programs/builtin-programs
- Solana Compute Budget/default CU rules: https://solana.com/docs/core/fees/compute-budget
- Agave's `ComputeBudgetInstructionDetails` implementation: https://github.com/anza-xyz/agave/blob/master/compute-budget-instruction/src/compute_budget_instruction_details.rs
- Agave's builtin catalogue crate documentation: https://docs.rs/solana-builtins/latest/solana_builtins/
- Agave's FeatureSet source: https://github.com/anza-xyz/agave/blob/master/feature-set/src/lib.rs

The Agave implementation does not classify every instruction using a static public-key allowlist. It uses `BuiltinProgramsFilter` to distinguish `Builtin`, `NotBuiltin`, and `MigratingBuiltin`. For migrating builtins, it records the migration feature index and consults the runtime `FeatureSet::is_active(...)` when deriving the default compute-unit limit. The source's default-limit calculation uses 3,000 CUs for non-migrated builtin instructions and 200,000 CUs for non-builtin instructions and builtins whose Core-BPF migration feature is active, then clamps the result to the transaction maximum. An explicit valid SetComputeUnitLimit overrides that default. The exact implementation must be pinned to a specific Agave release/commit before it is used as a decoder or cost oracle; a moving `master` URL is provenance for this audit, not a production dependency pin.

Solana's current Compute Budget documentation also identifies Stake, Config, and Address Lookup Table as migrated Core-BPF programs (loader-v3-owned), which are treated as non-builtin for the default-CU calculation. Therefore, a program's historical identity as a builtin is not enough to infer its current runtime category or CU allocation. Feature activation and the validator/runtime version matter.

### Findings in the PR source

- `live-trading.mjs` defines `IDENTIFIED_CORE_PROGRAM_IDS` as a fixed set containing System, Compute Budget, SPL Token, Token-2022, Associated Token, and Jupiter V6. SPL Token, Token-2022, Associated Token, and Jupiter V6 are not equivalent to Agave's runtime builtin classification. The derived `knownCoreProgramId` / `allProgramIdsKnownCore` fields are address-inventory labels only; they must not be read as a FeatureSet-backed builtin verdict, a Core-BPF migration verdict, or a compute-cost classification.
- That static set also does not represent the complete Agave builtin catalogue or the migrating-builtin table. It omits core IDs such as Vote, Stake, Config, Address Lookup Table, ZK ElGamal Proof, and loader/precompile programs, while including application programs. This makes it unsuitable for classifying the runtime's builtin/non-builtin/migrating-builtin categories.
- `trusted-live-evidence.mjs` decodes the four supported Compute Budget instruction wire layouts and records top-level candidate settings. It deliberately keeps `semanticVerification: false`, ignores CPI settings as effective transaction settings, and does not calculate the transaction's default CU limit.
- `collectObservedComputeBudgetEvidence()` correctly does not treat an observed SetComputeUnitLimit/Price as proof of the final fee or of runtime acceptance. It does not possess an authenticated Agave `FeatureSet`, a pinned Agave build identity, or the complete builtin/migration catalogue required to reproduce the default CU calculation.
- The small `KNOWN_NON_DEX_CPI_PROGRAM_IDS` set is only an exclusion list for candidate DEX review. Entries omitted from it can appear as unclassified review candidates; that is not an approval. Do not repurpose this list as a runtime builtin catalogue.

### Security and accounting conclusion

No reproducible exploit or unsafe execution path was established in this pass: the relevant evidence remains observational, and semantic/CPI/cost gates remain false. The concrete issue is a classification/provenance limitation: the current fixed ID set cannot establish Agave runtime builtin status or effective default CU allocation. In particular, never derive a priority-fee or all-in-cost proof from the static set or from an assumed universal 3,000/200,000 CU rule.

### Required next gate

1. Pin an exact Agave release/commit and the corresponding `solana-builtins`, `solana-builtins-default-costs`, `agave-feature-set`, and compute-budget source revisions as one compatible source set.
2. Extract the exact builtin and migrating-builtin catalogue, feature IDs, and `ProgramKind` classification contract from that pinned source. Do not hand-maintain a guessed allowlist.
3. Obtain authenticated cluster/runtime provenance and a finalized-slot-consistent active FeatureSet/feature-account snapshot, or keep the runtime classification unavailable. Transaction instructions alone do not reveal the validator's active FeatureSet.
4. Reproduce Agave's classification and default-CU algorithm only when both the pinned runtime build and the applicable FeatureSet are known. Preserve explicit SetComputeUnitLimit precedence, duplicate/invalid instruction behavior, the 1,400,000 CU clamp, and the legacy/v0/v1 transaction-version rules applicable to the pinned runtime.
5. Add golden fixtures for native builtins, ordinary SBF programs, each migrating builtin before and after its feature activation, unsupported/unknown program IDs, stale or mismatched feature snapshots, and transactions with/without explicit CU limits.
6. Keep priority-fee calculation and `nativeCostReconciliationComplete` / `allInCostsVerified` false until finalized transaction metadata and every relevant native debit/credit are reconciled independently.

No application-code change was made: a static allowlist expansion would create false confidence rather than reproduce Agave's runtime classification. No tests were executed or claimed as passing in this audit.


## Pinned Agave release source and Core-BPF feature-ID correction — 2026-12-01

This follow-up pins the runtime-source baseline and clarifies the distinction between actual Core-BPF program migrations and the special Vote-program compute-cost migration entry. It supersedes any broad interpretation of the previous section that might treat every `MigratingBuiltin` cost-table entry as an on-chain Core-BPF migration.

### Release and source provenance

- Agave stable release used as the audit baseline: `v4.4.2`, release commit `1def29ed73e3b6ab84dae0a0df02658b412ae67a` (published 2026-11-27; GitHub release page marks the release commit verified).
- The Agave feature-gate tracker page last edited 2026-11-30 lists `v4.4.1` as the current version floor for Testnet, Devnet, and Mainnet Beta. This is a cluster minimum, not proof that every validator is running that exact build.
- The relevant source blobs are byte-identical between tags `v4.4.1` and `v4.4.2` for the files below; the workspace version in `Cargo.toml` changes to `4.4.2`.
- Exact pinned source links:
  - `compute-budget-instruction/src/compute_budget_instruction_details.rs`: https://github.com/anza-xyz/agave/blob/1def29ed73e3b6ab84dae0a0df02658b412ae67a/compute-budget-instruction/src/compute_budget_instruction_details.rs (blob `54c1f18e87d039c126aeeb91f747101e8ee1a708`)
  - `compute-budget-instruction/src/builtin_programs_filter.rs`: https://github.com/anza-xyz/agave/blob/1def29ed73e3b6ab84dae0a0df02658b412ae67a/compute-budget-instruction/src/builtin_programs_filter.rs (blob `5bb7e9bb5ed425b6bb222bfaf00b3085b7cd8a12`)
  - `builtins-default-costs/src/lib.rs`: https://github.com/anza-xyz/agave/blob/1def29ed73e3b6ab84dae0a0df02658b412ae67a/builtins-default-costs/src/lib.rs (blob `f44cb2121f8fa406e3a7b98d27731f3be855c1a6`)
  - `feature-set/src/lib.rs`: https://github.com/anza-xyz/agave/blob/1def29ed73e3b6ab84dae0a0df02658b412ae67a/feature-set/src/lib.rs (blob `9ac6eb1395eb47929c61503251ff31f1d3d7296b`)
  - `builtins/src/lib.rs`: https://github.com/anza-xyz/agave/blob/1def29ed73e3b6ab84dae0a0df02658b412ae67a/builtins/src/lib.rs (blob `67605d116d023543a65b13c23e94229c0a312ce1`)
  - `compute-budget/src/compute_budget_limits.rs`: https://github.com/anza-xyz/agave/blob/1def29ed73e3b6ab84dae0a0df02658b412ae67a/compute-budget/src/compute_budget_limits.rs (blob `c689afb3c1e777e8eb3f2f27b4b3222e6f772eb8`)

### Exact pinned behavior and correction

- In this release, `MIGRATING_BUILTINS_COSTS` has one entry: Vote Program. The source comment explicitly says Vote is **not** migrating to on-chain BPF; its entry uses `bls_pubkey_management_in_vote_account` so SIMD-0387 can remove Vote from builtin-program cost modeling. The corresponding feature ID is `AnAP9zPV4KL7czAPQbFhpDKV2tx7g4UGNbK9wvXwjaRo`. Therefore, the `MigratingBuiltin` enum label in the cost classifier must not be interpreted as proof of an actual Core-BPF migration for Vote.
- The pinned `MIGRATING_BUILTINS_COSTS` table is consensus-sensitive. The source warns that changing this map can cause consensus failure. Never reproduce it as an independently maintained hand-written allowlist or mutate it in this project.
- The pinned `NON_MIGRATING_BUILTINS_COSTS` contains System, Compute Budget, three BPF loaders, Loader V4, secp256k1 precompile, and ed25519 precompile. Other IDs are not builtin entries in this cost table. In particular, SPL Token, Token-2022, Associated Token, Jupiter V6, and ordinary DEX programs must not be labelled Agave builtins merely because the bot has a static "known core" list.
- The separate `builtins/src/lib.rs` runtime catalogue registers System, Vote, the loader programs, Compute Budget, ZK Token Proof, and ZK ElGamal Proof. It is a different source surface from the builtin-cost table; neither list should be substituted for the other.
- The FeatureSet source declares actual Core-BPF migration feature IDs for Feature Gate (`4eohviozzEeivk1y9UbrnekbAFMDQyJz5JjA9Y6gyvky`), Config (`2Fr57nzzkLYXW695UdDxDeR5fhnZWSttZeZYemrnpGFV`), Address Lookup Table (`C97eKZygrkU4JxJsZdjgbUY7iQR7rKTr4NyDWo2E5pRm`), and Stake (`6M4oQ6eXneVhtLoiAr4yRYQY43eVLjrKbiDZDJc892yk`). These are actual migration feature gates, distinct from the Vote cost-model feature above.
- In the pinned Compute Budget implementation, default CU calculation runs only when no SetComputeUnitLimit was supplied. It computes 3,000 CU per non-migrating builtin and per migrating-builtin instruction whose migration/cost-eviction feature is inactive; it computes 200,000 CU per non-builtin and per migrating-builtin instruction whose feature is active; then caps the total at 1,400,000 CU. An explicit SetComputeUnitLimit is used instead, capped at 1,400,000. Duplicate Compute Budget instruction variants are rejected; malformed/unsupported variants are rejected. This is runtime behavior, not something inferable solely from Jupiter's build envelope.
- `FeatureSet::is_active` consults the active feature map. The default FeatureSet in this source has all features disabled. A program ID or a static route inventory cannot tell us which feature set was active for a particular bank/slot.

### Required evidence before any project-side calculation

1. Identify the actual validator/runtime release and commit for the target cluster and relevant slot; do not assume the current version floor equals every node's running build.
2. Obtain a trusted, slot-consistent feature activation snapshot for the runtime's active FeatureSet, including the activation slot for each relevant feature. If that cannot be independently established, leave the runtime classification unavailable.
3. Use the pinned Agave source algorithm and its exact source tables only as a version-specific reference. Do not create a consensus-sensitive clone as a project-side authority.
4. Add tests for the Vote cost-model feature both inactive and active; the actual Core-BPF migration feature gates listed above; ordinary application/DEX IDs; explicit CU limit precedence; duplicate/invalid Compute Budget instructions; and the 1,400,000 CU cap.
5. Keep effective CU, priority fee, native-cost reconciliation, and all-in-cost verification unapproved until finalized transaction metadata and all native debits/credits are independently reconciled.

No application-code changes or runtime classifier were added. No validator identity, live FeatureSet, or cluster activation status was queried or inferred. No tests were executed or claimed as passing.


## Compute Budget v1 message-config and legacy/v0 decoder compatibility audit — 2026-12-01

This pass compared the PR's finalized settlement parser with the official Solana v1 transaction/Compute Budget documentation and the pinned Agave v4.4.2 implementation. It is a source review only; no transaction was submitted or simulated.

### Protocol behavior confirmed

- Official references: https://solana.com/docs/core/transactions/versioned-transactions and https://solana.com/docs/core/fees/compute-budget
- Legacy/v0 transactions obtain compute-unit limit, loaded-account-data limit, heap size, and priority fee through Compute Budget instructions. Duplicate variants reject. A missing CU limit is a runtime default derived from instruction kinds and, for migrating-cost entries, the active FeatureSet.
- V1 transactions carry resource settings in `message.transactionConfig`. Compute Budget instructions, if present, are no-ops for configuration (they still consume an instruction slot and 150 CUs). Priority fee is an absolute lamport amount, not micro-lamports per CU. Unset compute-unit and loaded-account-data limits are zero, not legacy/v0 defaults.
- Agave v4.4.2's Compute Budget parser uses `try_from_slice_unchecked`, which deserializes a known variant without requiring the entire byte slice to be consumed. The PR's local fixed-layout decoder intentionally requires exact 5-byte/u32 or 9-byte/u64 forms. Thus a payload with trailing bytes that the pinned runtime deserializer could parse is conservatively reported as unrecognized by this project. This is a false-negative/availability limitation, not evidence that the project accepts extra bytes or approves the instruction.

### Current PR implementation review

- `collectObservedComputeBudgetEvidence()` only marks outer instructions as effective candidates for legacy/v0 (numeric version 0 or legacy); v1 observations are not treated as settings. This matches the v1 no-op rule.
- `verifyFinalizedJupiterSettlement()` reads v1 settings from `message.transactionConfig`, interprets `priorityFee` as an absolute lamport amount, and does not multiply it by the CU limit. It requires the config fields and checks nonzero/bounded compute and loaded-data limits plus heap-size shape.
- For legacy/v0, settlement fee derivation requires all top-level Compute Budget instructions to be recognized and unique, and requires an explicit valid SetComputeUnitLimit before deriving a nonzero priority fee. It does not try to guess the runtime default CU allocation from a program-ID allowlist or unknown FeatureSet. This is appropriately fail-closed.
- The code leaves `baseFeeLamports` unavailable (`null`), so `priorityFeeVerified` and `feeBreakdownVerified` remain false even when a v1 config is structurally valid or a legacy/v0 priority fee can be derived. A valid config shape is not independent fee reconciliation.
- Existing regression tests include exact wire layouts, truncation/trailing-byte rejection, u64 precision, duplicate settings, CPI observations not becoming effective transaction settings, and v1 observations being treated as no-ops. These tests were inspected, not executed in this pass.

### Assessment and remaining boundary

No new exploitable bypass was identified in the reviewed Compute Budget settlement branch. The strict decoder may withhold evidence for runtime-deserializable trailing-byte payloads; that conservative behavior should remain explicit and must not be loosened without a pinned compatibility contract and adversarial tests.

This does not close Compute Budget or economic verification: no authenticated validator build/FeatureSet snapshot is available; the legacy/v0 default CU algorithm is not reproduced by the bot; base-fee amount is not independently established; and native transfers, rent/refunds, tips, and all-in costs are not fully reconciled. Keep `computeBudgetObservationsComplete`, `nativeCostReconciliationComplete`, and `allInCostsVerified` false.

No application-code changes were made. No tests were executed or claimed as passing.


## Token-2022 transfer-fee authority and ordered account-meta audit — 2026-12-01

This pass cross-checked the current positional observations against the pinned Token-2022 source revision `efd0c957fefbd79882d77df5fb2dac88c001249c`. This is a source audit only; no instruction was submitted or executed.

### Pinned upstream source

- Instruction contract/builders: https://github.com/solana-program/token-2022/blob/efd0c957fefbd79882d77df5fb2dac88c001249c/program/src/extension/transfer_fee/instruction.rs
- Processor and state checks: https://github.com/solana-program/token-2022/blob/efd0c957fefbd79882d77df5fb2dac88c001249c/program/src/extension/transfer_fee/processor.rs
- Shared authority/multisig validation: https://github.com/solana-program/token-2022/blob/efd0c957fefbd79882d77df5fb2dac88c001249c/program/src/processor.rs

### Exact ordered account roles

- `WithdrawWithheldTokensFromMint` (`[26, 2]`): index 0 writable mint with `TransferFeeConfig`; index 1 writable fee receiver with `TransferFeeAmount` and the same mint; index 2 withdraw-withheld authority. For a single authority, index 2 must sign. For a multisig authority, index 2 is the Token-2022 multisig account (not itself a signer) and indices 3 onward are signer accounts. Processor checks the mint's configured `withdraw_withheld_authority`, destination mint equality, and destination not frozen, then moves the mint's withheld accumulator into the destination amount.
- `WithdrawWithheldTokensFromAccounts` (`[26, 3, N]`): index 0 readonly mint; index 1 writable fee receiver; index 2 withdraw-withheld authority (single signer or multisig account); next `M` accounts are multisig signers when applicable; the final `N` accounts are writable source token accounts. The processor computes the signer prefix as `tail_account_count - N`, validates it against the configured withdraw authority, then treats the last `N` as sources. It checks the destination mint and frozen state. It also explicitly supports a source account aliasing the destination (self-harvest).
- `HarvestWithheldTokensToMint` (`[26, 4]`): index 0 writable mint; all remaining accounts writable source token accounts. It is permissionless; there is no authority account. Each source is independently checked for Token-2022 ownership, matching mint, and `TransferFeeAmount` extension. Importantly, a malformed or mismatched source is logged and skipped; the processor can return success after skipping individual sources. A successful instruction status therefore does not prove every supplied source was harvested.
- The transfer-fee instruction interface encodes the `WithdrawWithheldTokensFromAccounts` source count in the third byte after the outer Token-2022 TransferFeeExtension discriminator. Harvest has no encoded source count; its source candidates are the accounts after the mint.

### Comparison with the PR's current decoder/collector

- The collector's use of the last `N` account keys for `WithdrawWithheldTokensFromAccounts` is consistent with the pinned processor's multisig-prefix/source-tail split. The first-key mint and second-key destination candidates for the two withdraw variants, and mint-plus-remainder candidates for harvest, are also consistent with the instruction interface.
- The implementation deliberately does **not** record the authority at index 2, the signer-tail range, or any signer/writable flags. It does not verify that the index-2 authority equals the mint's finalized `withdraw_withheld_authority`, that a single authority signed, that multisig signer accounts meet the configured threshold, or that the mint/destination/source account data and program owners match the required Token-2022 state.
- The collector only checks a minimum account count and canonical public-key strings. It does not prove the number or roles of signer-tail accounts. For harvest, it cannot infer successful per-source processing from the overall instruction success because the processor explicitly skips invalid sources.
- Source/destination aliasing, duplicate source keys, wrong mint, wrong token-program owner, absent extension, frozen destination, missing authority, and multisig signer threshold must remain separate semantic checks. A raw account-key position is not an authority or privilege proof.
- Current output correctly retains `authorityVerified: false`, `semanticVerification: false`, null withheld amount, and incomplete observation status. Keep those values false.

### Required implementation/test gate

1. If this observation is ever promoted beyond inventory, preserve exact account indices and message signer/writable privileges for every outer/CPI instruction.
2. Parse the mint's finalized `TransferFeeConfig` and compare its `withdraw_withheld_authority` to index 2; distinguish a direct signer from a Token-2022 multisig account and validate signer membership/threshold from its finalized multisig state.
3. Validate mint, destination, and each source account owner/program, mint relationship, extension presence, frozen state, and writable/signer privileges against the pinned processor contract.
4. Model `WithdrawWithheldTokensFromAccounts` as a signer-prefix followed by exactly the final `N` sources; explicitly test self-harvest and duplicate/aliased accounts. Do not infer that every source was processed merely because the instruction succeeded.
5. For `HarvestWithheldTokensToMint`, reconcile each source's pre/post withheld amount and the mint accumulator at the same finalized slot; account for skipped invalid sources.
6. Add adversarial fixtures for wrong authority, wrong multisig owner, missing/extra/duplicate signers, insufficient multisig threshold, signer flag false, writable flag false, swapped account positions, wrong mint, wrong Token-2022 owner, absent TransferFeeAmount extension, frozen destination, self-alias, duplicate sources, and partial source skip.

No decoder change was made because the reviewed collector is explicitly observational and a correct verifier needs account privilege and finalized extension-state evidence, not a guessed positional authority. No tests were executed or claimed as passing.


## Confidential-transfer and ZK proof context authority/account-meta audit — 2026-12-01

This pass reviewed the Token-2022 confidential-transfer instruction interface and processor at pinned source commit `efd0c957fefbd79882d77df5fb2dac88c001249c`, plus the matching Agave/Solana ZK ElGamal proof SDK/program v2.2.0 source. No decoder or transaction execution was added.

### Pinned dependency/source provenance

- Token-2022 source: https://github.com/solana-program/token-2022/tree/efd0c957fefbd79882d77df5fb2dac88c001249c
- Token-2022 confidential-transfer instruction interface: https://github.com/solana-program/token-2022/blob/efd0c957fefbd79882d77df5fb2dac88c001249c/program/src/extension/confidential_transfer/instruction.rs
- Token-2022 confidential-transfer processor: https://github.com/solana-program/token-2022/blob/efd0c957fefbd79882d77df5fb2dac88c001249c/program/src/extension/confidential_transfer/processor.rs
- Token-2022 proof extraction call path: https://github.com/solana-program/token-2022/blob/efd0c957fefbd79882d77df5fb2dac88c001249c/program/src/extension/confidential_transfer/verify_proof.rs
- Token-2022 `Cargo.lock` pins `solana-zk-sdk 2.2.0` (crate checksum `26f66acae4f01a718825ae0201ea0a05ae3c9a3afb27a7eed6f0803b96da639b`) and `spl-token-confidential-transfer-proof-extraction 0.2.1` (checksum `eff2d6a445a147c9d6dd77b8301b1e116c8299601794b558eafa409b342faf96`).
- Matching SDK/program source: Agave/Solana v2.2.0 tag resolves to commit `8b11c7d5bf529ed690f4954cb1f96c8be66bb8e8`; workspace version is `2.2.0`. Exact source:
  - https://github.com/anza-xyz/agave/blob/8b11c7d5bf529ed690f4954cb1f96c8be66bb8e8/zk-sdk/src/zk_elgamal_proof_program/instruction.rs (blob `dd44b8f57d478a274b663c2b59360b0bad1da595`)
  - https://github.com/anza-xyz/agave/blob/8b11c7d5bf529ed690f4954cb1f96c8be66bb8e8/zk-sdk/src/zk_elgamal_proof_program/state.rs (blob `04583ffcb48304ae8d5d95574b929718c4dd7c88`)
  - https://github.com/anza-xyz/agave/blob/8b11c7d5bf529ed690f4954cb1f96c8be66bb8e8/programs/zk-elgamal-proof/src/lib.rs (blob `519d3d54ffd0cec2e62f7382cfe70c25900e8eba`)

### Confidential-transfer ordered account roles

Account positions below are zero-based positions in the actual instruction account vector. The source comments label them starting at 1, while the builders and processors consume the first account at index 0.

- **Transfer without fee:** index 0 writable source token account; index 1 readonly mint; index 2 writable destination token account. If any proof uses an instruction offset, index 3 is the readonly Instructions sysvar. Then proof-location accounts are appended in fixed order: equality proof, batched grouped-ciphertext-3 validity proof, range-U128 proof. Each location contributes a readonly context-state account when offset is zero, a readonly record account when an instruction-offset proof is stored in a record account, or no account when proof bytes are inline in the sibling proof instruction. The source token-account owner/delegate authority follows all proof-location accounts; it is a signer for a single authority, or a readonly multisig account followed by required signer accounts.
- **Transfer with fee:** indices 0-2 are the same source/mint/destination roles. Optional Instructions sysvar is next if any proof offset is nonzero. Proof-location accounts are appended in this order: equality; transfer-amount grouped-ciphertext-3 validity; percentage-with-cap fee sigma; fee grouped-ciphertext-2 validity; range-U256. The source owner/delegate authority and any multisig signer tail follow all proof-location accounts. The instruction data contains five signed relative proof-instruction offsets; zero means a context-state account is supplied instead.
- **Withdraw from confidential available balance:** index 0 writable token account; index 1 readonly mint; optional Instructions sysvar if any proof offset is nonzero; equality and range-U64 proof-location accounts in that order; then the token-account owner/delegate authority (single signer or multisig account plus signer tail). The instruction data contains amount, decimals, new decryptable available balance, and the two relative proof offsets.
- **ConfigureAccount:** writable token account, readonly mint, then Instructions sysvar or PubkeyValidity context state, optional record account, then single owner signer or multisig owner and signer tail. `ConfigureAccountWithRegistry` is a distinct path: the registry account is checked against the token-account owner and can bypass the ordinary owner signature/proof path; do not conflate the two.
- **EmptyAccount:** writable token account, Instructions sysvar or VerifyZeroCiphertext context state, optional record account, then owner signer or multisig owner and signer tail. Emptying the available ciphertext is distinct from applying/clearing pending balance; a close-account path must not infer either from an observed EmptyAccount instruction alone.

### ZK proof-program instruction/account contract

- The v2.2.0 `ProofInstruction` discriminants are: 0 CloseContextState; 1 VerifyZeroCiphertext; 2 VerifyCiphertextCiphertextEquality; 3 VerifyCiphertextCommitmentEquality; 4 VerifyPubkeyValidity; 5 VerifyPercentageWithCap; 6 VerifyBatchedRangeProofU64; 7 VerifyBatchedRangeProofU128; 8 VerifyBatchedRangeProofU256; 9 VerifyGroupedCiphertext2HandlesValidity; 10 VerifyBatchedGroupedCiphertext2HandlesValidity; 11 VerifyGroupedCiphertext3HandlesValidity; 12 VerifyBatchedGroupedCiphertext3HandlesValidity.
- An inline proof instruction has data `[discriminator || typed proof data]`. If it creates a context state, the account metas are writable context-state account then readonly context-state authority (not a signer). A proof-from-account instruction has data `[discriminator || u32 little-endian byte offset]`; its accounts start with the writable proof-data record account, optionally followed by writable context-state account and readonly context-state authority.
- The proof program treats an instruction payload of exactly 5 bytes as proof-from-account and reads the typed proof at the supplied offset. Otherwise it parses inline proof data and verifies the cryptographic proof. When context creation is requested, it requires the context account to be owned by the ZK proof program, uninitialized, and exactly the expected size, then stores the context authority, proof type, and verified public context.
- The context-state authority is **not required to sign during proof verification/context creation**. It is stored in the context state and must sign a later CloseContextState instruction. CloseContextState account order is index 0 writable context account, index 1 writable lamport destination, index 2 signer authority; the signer must equal the authority stored in the context state. The close path drains lamports, clears data, and reassigns the account to the System Program.
- Therefore, three different authority concepts must remain distinct: (1) token-account owner/delegate that authorizes the confidential transfer, (2) proof-context authority that can close/reclaim the temporary proof account, and (3) optional auditor ElGamal public key that receives an encrypted audit ciphertext but does not authorize token movement.
- For a no-fee confidential transfer, Token-2022 consumes typed contexts for equality, grouped ciphertext validity with three handles, and range-U128; the `TransferProofContext::verify_and_extract` step checks their cross-proof consistency. For transfer-with-fee, it additionally consumes percentage-with-cap, grouped ciphertext validity with two handles, and range-U256. The fee proof is checked against the mint's current-epoch TransferFeeConfig parameters; the proof context's withdraw-withheld-authority ElGamal key is compared to the mint's confidential transfer-fee configuration. This is not the token-account transfer signer.
- Token-2022 also checks the source and destination account owners/programs, mint match, frozen/credit state, source ElGamal key, auditor key, and computed encrypted-balance transitions. An observed proof program ID or proof discriminator alone proves none of these consumer-side checks.

### Current PR boundary and outstanding exact-source gap

- The PR still has no ConfidentialTransfer or ZK ElGamal proof instruction decoder. It does not parse dynamic proof-location account lists, signed relative instruction offsets, proof-record accounts, context-state account owner/proof type/authority, or the token-owner/multisig signer tail.
- The Token-2022 lockfile pins proof-extraction crate 0.2.1 by version and checksum, but the exact source for that crate artifact was not independently retrieved in this pass. Its `verify_and_extract_context` implementation is a required additional source pin before implementing offset/record/context binding. Do not substitute the newer 0.3.x source without an explicit compatibility review.
- No decoder should be added until the pinned helper contract is checked for Instructions-sysvar offset resolution, proof-program ID and discriminator matching, record-account owner/data validation, context-state owner/proof-type validation, and proof-context consumption ordering.
- Preserve `confidentialTransferSemanticsVerified: false`, `token2022ExtensionInstructionCoverageComplete: false`, `token2022ExtensionAccountBalancesVerified: false`, `accountClosureVerified: false`, and all live approval gates as false.

### Required adversarial tests before implementation approval

Wrong proof program ID; unknown proof discriminator; wrong proof type; malformed/truncated/oversized inline proof; proof-record offset out of bounds; record account wrong owner; context account wrong owner, wrong proof type, uninitialized/reused context; context authority changed; close by non-authority; wrong Instructions sysvar; zero/negative/reordered/duplicated proof offsets; proof instruction before/after wrong consumer; context account aliasing; missing proof slot; swapped proof contexts; wrong token owner; missing signer or multisig threshold; writable escalation; wrong source/destination mint; mismatched source ElGamal key; wrong auditor key; wrong fee-parameter proof; wrong withdraw-withheld ElGamal key; apply-pending/empty/close ordering errors; and unsupported transaction versions.

No application-code change was made. No tests were executed or claimed as passing. No confidential proof was generated, verified, or submitted on-chain.


## Confidential proof-record account binding gap — security finding requiring upstream resolution — 2026-12-01

This is a source-level security finding from the exact proof-extraction crate version pinned by Token-2022. It is **not** a reproduced exploit or a claim that PR #109 currently accepts such a transaction. The project has no confidential-proof decoder and its confidential semantic verification flags remain false.

### Exact source provenance

- Token-2022 revision: `efd0c957fefbd79882d77df5fb2dac88c001249c`.
- Its `Cargo.lock` pins `spl-token-confidential-transfer-proof-extraction 0.2.1`; lockfile blob: `8b7e274c8a45d6147b66c7c9f59dfac6823f9e66`.
- Exact helper source: https://github.com/solana-program/token-2022/blob/efd0c957fefbd79882d77df5fb2dac88c001249c/confidential-transfer/proof-extraction/src/instruction.rs (blob `c5565087f293580b8e1ad77cc6672b0b2f8f5de2`).
- Consumer call path: https://github.com/solana-program/token-2022/blob/efd0c957fefbd79882d77df5fb2dac88c001249c/program/src/extension/confidential_transfer/verify_proof.rs.
- Proof-program verifier: https://github.com/anza-xyz/agave/blob/8b11c7d5bf529ed690f4954cb1f96c8be66bb8e8/programs/zk-elgamal-proof/src/lib.rs.

### Observed binding behavior

For a nonzero proof-instruction offset, `verify_and_extract_context()`:
1. Reads the referenced instruction from the Instructions sysvar using `get_instruction_relative`.
2. `decode_proof_instruction_context()` checks that the referenced instruction has the ZK ElGamal proof program ID and expected proof discriminator.
3. If the proof instruction data is exactly five bytes (proof-record mode), it consumes the **next AccountInfo from the Token-2022 consumer's account iterator** and reads proof bytes from that account at the supplied offset.
4. The helper does not compare that consumed AccountInfo public key with the first account meta in the referenced ZK proof instruction.

The ZK proof program independently consumes its own first instruction account as the record account and verifies the proof bytes found there. Thus, on the reviewed source path, the proof program's record account and the Token-2022 consumer's record account are not explicitly bound to the same public key. The helper also does not validate the record account's owner; the proof-program record path reads the account data and verifies the proof bytes without an owner check. Owner validation is therefore not the correct missing invariant to assert here.

### Security impact hypothesis — not yet proven by an executable PoC

If an attacker can supply distinct accounts A and B:
- The referenced proof instruction could verify a valid proof stored in A.
- The Token-2022 consumer could extract public proof-context fields from B at the same offset.
- The Token-2022 proof-context consistency checks and ciphertext/account-state arithmetic would then operate on B-derived values, even though the cryptographic proof was verified against A.

This appears to create a potential proof-substitution / context-binding gap. The practical impact depends on whether a coherent attacker-chosen context in B can satisfy all consumer-side checks and produce an unauthorized confidential balance transition. That impact has **not** been demonstrated in a local validator or regression harness; do not label it a confirmed exploit until such a PoC is independently reproduced.

### Required next validation and mitigation

1. Build a minimal isolated program-test/local-validator reproduction using the exact pinned Token-2022 0.2.1 helper and matching ZK proof program. Construct proof instruction A referencing record A, while the Token-2022 instruction supplies distinct record B with same-layout attacker-controlled bytes. Test both matching and mismatched public keys.
2. Establish whether the Token-2022 instruction rejects the mismatch at any layer not visible in the helper path; capture the exact transaction result and account state before/after.
3. If reproduced, report upstream with the exact crate checksum, source commit, and minimal test. The invariant should bind the consumer-supplied record account key to the referenced proof instruction's record-account meta, or use another protocol-safe mechanism that guarantees the same bytes are cryptographically verified and consumed.
4. Add negative tests for A != B, wrong offset, wrong proof discriminator, wrong program ID, truncated record data, and matching A == B. Verify no account state changes on every rejected case.
5. Until resolved, do not implement a local permissive decoder or mark confidential proof semantics verified. Any project-side route policy must fail closed for confidential-transfer instructions using record-account proofs unless the exact binding is independently established.

### Correction to the prior adversarial checklist

The previous section listed “record account wrong owner” as a required test. The pinned upstream implementation does not impose an owner check on the proof-record account; a record can be read by data bytes and cryptographically verified by the proof program. Replace that test emphasis with the **proof-record public-key binding test (consumer account B must equal referenced proof instruction account A)**. Continue to test wrong owner for context-state accounts, where the helper explicitly requires ownership by the ZK ElGamal proof program.

No application-code changes were made. No exploit PoC or validator test was run. No test is claimed as passing. Keep `confidentialTransferSemanticsVerified: false`, `token2022ExtensionInstructionCoverageComplete: false`, and all live approval gates false.


### Later upstream API comparison — 2026-12-01

A later Token-2022 source snapshot at commit `274160052d8bac88135fbd8513b0b0124e236bf4` pins `spl-token-confidential-transfer-proof-extraction 0.6.1` (Cargo.lock blob `22508c5a57d2756cc3ec712572d17b6dfc2dfcfc`, checksum `0c1a845ec724e807643a04f1d43439ee3571dd913848112ac76aa90b850eaf7c`). Its proof-extraction API differs materially:
- `ProofLocation` supports inline instruction-offset proof data or a context-state account; the older `RecordAccount(&Pubkey, u32)` variant is absent.
- `decode_proof_instruction_context()` consumes an `IntrospectedInstruction` and extracts typed proof data directly from its instruction data; it no longer accepts a separate account iterator for proof-record bytes.
- `verify_and_extract_context()` reads the referenced instruction from the Instructions sysvar and extracts proof context from that same introspected instruction. The old separate record-account A/B binding surface is therefore absent in this later API.

This is a source-level API comparison only. It does not establish why or when the record-account path was removed, does not prove the 0.2.1 behavior was exploitable, and does not prove that a particular deployed Token-2022 program uses 0.6.1. Runtime/deployed program provenance is still unknown. It strengthens the requirement to keep this PR fail-closed and to resolve the exact 0.2.1 concern with a reproducible test or authoritative upstream disposition before claiming confidential-proof verification.



### Proof-record A/B PoC construction refinement — 2026-12-01

A further review of the pinned 0.2.1 helper's instruction-construction path narrows the reproduction:

- The official `process_proof_location()` builder handles `ProofData::RecordAccount(address, offset)` by adding `address` to the Token-2022 consumer's account metas and passing the same `address` to `encode_verify_proof_from_account()` for the ZK proof instruction. Transactions produced by this builder therefore use A == B.
- The suspected mismatch is consequently not demonstrated by a normal SDK-generated instruction. A meaningful negative test must deliberately bypass the official builder and hand-assemble the two instructions/account-meta lists: the ZK proof instruction's record-account meta is A, while the Token-2022 transfer's corresponding proof-record AccountInfo is B.
- Keep the Instructions sysvar offset, proof discriminator, proof record byte offset, account ordering, and all other proof contexts valid. Use an actually generated valid proof in A; do not substitute arbitrary proof bytes or mock the cryptographic verifier.
- First establish the control: A == B succeeds and produces the expected confidential account state. Then run A != B with B containing a deliberately different but correctly sized proof-context payload. Record the exact transaction error/result and before/after source, destination, and mint state.
- A mismatch that is rejected by another Token-2022 invariant is evidence against exploitability for that construction. A mismatch that merely passes proof extraction is not yet an impact PoC. A security impact is established only if the full Token-2022 processor accepts the mismatched transaction and commits a confidential balance transition that the proof in A did not authorize.
- If the A != B case is accepted, add a regression asserting rejection before any state mutation, and verify A == B remains accepted. If it fails for another reason, preserve the failing transaction logs and revise the hypothesis rather than claiming an exploit.

### Execution status and environment limitation

- The source review above confirms the helper-level missing key comparison and the official builder's A == B behavior. It does not establish an unauthorized balance transition.
- A local `git ls-remote` attempt for the exact upstream Token-2022 source revision failed because this execution environment could not resolve `github.com`. No Rust workspace, `solana-program-test`, or local validator execution was available in this session.
- Therefore no PoC was built or run, no A/B runtime outcome is claimed, and no regression test is claimed as passing. Do not create a placeholder test that asserts only the helper's account-iterator behavior and label it a Token-2022 exploit reproduction.
- The next executable step requires a local Rust toolchain and the exact Token-2022 revision `efd0c957fefbd79882d77df5fb2dac88c001249c`, with the pinned proof-extraction crate 0.2.1 and matching ZK proof program. Keep all confidential-transfer semantic and live approval flags false until the full processor test resolves the impact.



### Published 0.6.1 API comparison — confirmed from crate source

Compared the published `spl-token-confidential-transfer-proof-extraction 0.6.1` source at docs.rs with the pinned 0.2.1 source:

- In 0.2.1, `ProofData::RecordAccount(&Pubkey, u32)` exists. `process_proof_location()` adds the record account to the Token-2022 instruction and encodes the same address into the proof-program instruction. The decoder later consumes the Token-2022 instruction's next AccountInfo and reads proof-context bytes at the encoded offset; it does not compare that AccountInfo key with the proof instruction's record-account meta.
- In 0.6.1, `ProofData` / `RecordAccount` is absent from this API. `ProofLocation::InstructionOffset` carries proof data directly (`&T`), and `decode_proof_instruction_context()` extracts context from the proof instruction data. The proof extraction helper no longer accepts a record-account path for instruction-offset proofs.
- Thus 0.6.1 removes the specific record-account A/B mismatch surface by removing that record-account proof-data mode from the public builder/decoder API. This is a source/API-level comparison, not proof that every deployed Token-2022 program or every 0.2.1 consumer is vulnerable.
- The 0.6.1 source does not demonstrate a direct A/B equality check; rather, the relevant record-account A/B pair no longer exists in this flow. Do not describe this as an explicit key-binding check added in 0.6.1.

Primary source: https://docs.rs/spl-token-confidential-transfer-proof-extraction/0.6.1/src/spl_token_confidential_transfer_proof_extraction/instruction.rs.html

Impact remains unproven. The full processor A != B PoC described above is still required before assigning exploitability or adding a security regression test.



### Exact-head CI trigger discrepancy — 2026-12-01

Rechecked the workflow definitions against the current PR head `356c816f184d51f85c260ded07c536a5458ac92c` and the exact changed path:

- `.github/workflows/test.yml` declares an unfiltered `pull_request` trigger.
- `.github/workflows/devnet-preflight.yml` also declares an unfiltered `pull_request` trigger. Its pull-request path runs Node/runtime tests and the read-only Devnet identity/RPC preflight; the faucet-funded signing/transfer job is excluded unless an explicit `workflow_dispatch` opt-in is supplied.
- `.github/workflows/cloudflare-worker-validation.yml` has a path filter that explicitly includes `SECURITY_REVIEW.md`. The current head changes that file, so this path also matches the Worker build-only workflow.
- Despite all three trigger conditions matching, the exact-head PR-workflow-runs query returns zero runs. The combined commit status contains only the separate failed Deno Deploy integration context; it is not a substitute for any of the three GitHub Actions workflows.

This is an unresolved Actions event/visibility/connector-query discrepancy, not evidence that tests passed or failed. The available connected GitHub actions in this session do not expose a safe workflow-dispatch operation, so no manual dispatch was attempted. Do not dispatch the funded Devnet lifecycle or alter workflow triggers merely to manufacture a green status. Recheck the new head after this review note; if runs remain absent, inspect repository Actions settings/event delivery and the GitHub Actions UI with repository-owner access.

No workflow, runtime, deployment, binding, secret, or state configuration was changed. No test execution is claimed. Keep PR #109 Open and Draft; no merge, deployment, signing, submission, Mainnet activation, Cloudflare resource mutation, or live-state mutation.



### Pinned Raydium CPMM ObservationState lifecycle cross-check — 2026-12-01

Compared the PR's observation decoder and pool/vault snapshot tests with the exact pinned upstream Raydium CP-Swap revision `3d69122790e97cd6aff24e8ba95940793773f58c`:

- `states/oracle.rs` defines each observation as a 40-byte record: an 8-byte timestamp and two 16-byte cumulative-price values. The state layout is discriminator (8), initialized flag (1), observation index (2), pool ID (32), 100 observations (4,000), last-update timestamp (8), and three padding u64 values (24), for 4,075 bytes total.
- `instructions/initialize.rs` allocates the observation account with `load_init()` and sets its `pool_id`; it does not mark the oracle initialized at pool creation.
- The first `ObservationState::update()` writes the initial observation and changes `initialized` to true. Therefore, an uninitialized observation account can be legitimate for a newly created pool that has not yet had its first qualifying observation update.
- The PR decoder's 4,075-byte bound, field offsets, circular-buffer record width, and test that preserves `initialized: false` as an observation rather than treating it as malformed are consistent with this pinned source.
- This is a source/layout compatibility confirmation, not price freshness, market safety, authenticated RPC provenance, or trading approval. The helper correctly leaves those claims false.

No code change was warranted. No local Node test execution is claimed. Keep the pool/CPI/semantic approval gates closed and PR #109 Open and Draft; no merge, deployment, signing, submission, Mainnet activation, or live-state mutation.



### Pinned Raydium CPMM PoolState layout and signer-created pool boundary — 2026-12-01

Compared `raydium-cpmm-pool-state.mjs`, `raydium-cpmm-pda.mjs`, and the pool/vault snapshot wrapper with the exact upstream CP-Swap revision `3d69122790e97cd6aff24e8ba95940793773f58c` (`states/pool.rs`, `instructions/initialize.rs`):

- The upstream PoolState declares the same 637-byte account size and field order used by the decoder: ten 32-byte public keys after the 8-byte discriminator; authority bump and status/decimal bytes; seven u64 accounting/time fields; creator-fee mode/flag and padding; creator-fee counters; then reserved padding. The decoder's offsets for `auth_bump` (328), status (329), decimals (330–332), LP supply (333), creator-fee mode/flag (389–390), and creator-fee balances (397/405) match that layout.
- The upstream seed strings match the PDA helper's recipes for authority, pool, vault, LP mint, and observation addresses.
- The upstream initializer permits either the deterministic pool PDA or a non-PDA pool account that signs creation. The helper deliberately allows the signer-created case, but the current finalized snapshot does not fetch/verify the historical pool-creation transaction or its signer. A non-matching deterministic pool address must therefore remain unresolved evidence, not an independently verified signer-created pool.
- The PoolState decoder exposes swap/deposit/withdraw status and `openTime`; the higher-level pool/vault snapshot is a structural account-consistency result, not a trading-readiness verdict. Its output must not be interpreted as proof that swapping is enabled, the pool's open time has arrived, or the pool is safe/liquid.
- No current production callsite was found for the pool/vault snapshot helper in the reviewed PR files. It remains unapproved, with RPC provenance, historical pool-creation signer proof, price freshness, and semantic CPI verification false.

No code change was warranted. No local Node tests were executed or claimed. Keep PR #109 Open and Draft and all live approval gates closed.



### Finalized pool snapshot, RPC envelope, and settlement cost-gate re-review — 2026-12-01

Re-reviewed the PR's `finalized-pool-vault-snapshot.mjs`, `raydium-cpmm-rpc-snapshot.mjs`, `raydium-cpmm-pool-vault-snapshot.mjs`, and the settlement/cost-reconciliation path in `trusted-live-evidence.mjs`:

- The finalized pool/vault fetcher makes one `getMultipleAccounts` call with `commitment: finalized`, validates the three-account response shape, enforces a common context slot, bounds pool and token-account payload sizes separately, and requires the pool owner to equal the supplied DEX program ID. Token vault owners are restricted to SPL Token or Token-2022. It still explicitly reports `authenticatedRpcProvenance: false`, `poolStateLayoutVerified: false`, vault mint/authority matching false, and approval/CPI/semantic verification false. The injected RPC transport is a caller trust boundary, not authenticated provider evidence.
- The Raydium account-response normalizer requires JSON-RPC 2.0 and an `id` field, but has no request-ID input with which to correlate that ID. Its output explicitly keeps `responseIntegrityVerified: false`; it is a pure caller-supplied response normalizer, not the production `rpc()` transport. The separate trusted `rpc()` helper in `trusted-live-evidence.mjs` sends request ID 1 and rejects any response whose `payload.id !== 1`. Do not conflate these two paths or describe the normalizer as response-integrity verification.
- The higher-level Raydium snapshot checks the supplied pool/vault/mint/observation responses share a slot, decodes the PoolState, verifies derived vault/LP/observation PDA relationships, vault mint and authority, mint decimals, LP mint authority/freeze state, and observation pool ID. It still does not prove the caller fetched those responses from the claimed addresses/provider, and correctly returns an explicitly unverified/unapproved result.
- The settlement verifier may establish finalized signature status and owner-scoped input/output token balance deltas, but it does not currently reconcile all native costs. It leaves `baseFeeLamports` null, `nativeCostReconciliationComplete` false, and `allInCostsVerified` false. The coordinator requires those fields plus semantic CPI verification to be true before confirming a reservation. Since the verifier currently returns semantic/CPI verification false, confirmation is blocked. This is intentional fail-closed behavior, not a completed settlement implementation.
- The settlement cost model must not infer base fee from a hard-coded lamports-per-signature rate or treat fee-payer native balance delta as all-in cost; rent refunds and other incoming/outgoing movements can offset one another. The current code preserves those movements as observations only.

No new exploitable defect was established in these paths; no code change was warranted. The Node test suite was not executed in this session. No test or CI success is claimed. Keep semantic CPI, native cost reconciliation, and settlement approval false; keep PR #109 Open and Draft.


### Confidential Transfer proof-record account binding — pinned source review — 2026-12-01

A deeper comparison of the pinned Token-2022 source and matching Agave ZK proof processor confirms a concrete account-binding gap in the legacy `RecordAccount` proof-location path. This is a source-level security concern; end-to-end exploitability and deployed-version applicability remain unproven.

Pinned source revisions reviewed:
- Token-2022: `efd0c957fefbd79882d77df5fb2dac88c001249c`
- Agave ZK ElGamal proof processor: `8b11c7d5bf529ed690f4954cb1f96c8be66bb8e8`
- Token-2022 proof extraction helper: `confidential-transfer/proof-extraction/src/instruction.rs`
- Token-2022 proof-context consumers: `program/src/extension/confidential_transfer/verify_proof.rs`, `processor.rs`, and `proof-extraction/src/transfer.rs`.

Observed control flow:
1. Agave's ZK proof processor interprets a five-byte proof instruction as record-account mode and reads proof data from account index 0 of the ZK proof instruction's own account list. It verifies that data cryptographically and returns the context embedded in that verified record.
2. Token-2022's `verify_and_extract_context()` independently loads the referenced proof instruction from the Instructions sysvar, checks its program ID and proof discriminator, then calls `decode_proof_instruction_context()`. In five-byte record mode, that helper consumes the next account from the Token-2022 instruction's own AccountInfo iterator and extracts context bytes at the offset. It does not compare that consumed account key with the record-account key in the referenced ZK proof instruction.
3. The SDK constructor `process_proof_location()` places the same address in both account lists, so SDK-built instructions preserve A == B. A manually assembled transaction can potentially supply record A to the ZK proof instruction and a different record B to the Token-2022 instruction.
4. Token-2022's transfer proof-context constructors perform structural cross-context checks (for example, matching source public keys and Pedersen commitments/bit lengths), and later transfer processing checks source/destination ElGamal keys, source ciphertext arithmetic, mint/account state, and source authority. These checks do not themselves rerun the ZK proof verification over context bytes extracted from B.

Security significance:
- The ZK program's successful verification of A does not, by itself, establish that Token-2022 consumed the same context bytes from B.
- This creates a potential proof-context substitution boundary. It could undermine the range/validity guarantees expected by confidential transfer processing if an attacker can construct a B context that passes Token-2022's downstream consistency and ciphertext checks while A contains an unrelated valid proof.
- Source-account authority checks remain present; this observation is not evidence of a direct authority bypass or theft from an arbitrary victim.
- No A != B transaction was executed, no valid-proof fixture was constructed, no Token-2022 processor state transition was reproduced, and no balance inflation/underflow impact was demonstrated. Do not label this a confirmed exploitable vulnerability or assign severity until a differential processor-level PoC demonstrates it.

Required validation before any stronger conclusion:
- Build a control transaction using the SDK path with A == B and prove it succeeds.
- Hand-assemble the otherwise identical transaction with A != B while preserving instruction offsets, proof discriminators, record offsets, account ordering, signer privileges, and all required accounts.
- Confirm whether Token-2022 accepts the mismatched transaction and compare source available-balance ciphertext, destination pending-balance ciphertexts, withheld-fee state (where applicable), and decrypted values before/after.
- Repeat for no-fee transfer, transfer-with-fee, and withdraw paths as applicable; the helper is shared but account iteration differs.
- Check the exact deployed Token-2022 program build/version before making any production applicability claim.

The later proof-extraction 0.6.1 API reviewed previously removes the legacy `RecordAccount(&Pubkey, u32)` variant in favor of inline `InstructionOffset` proof data. That API difference is not proof that every deployed Token-2022 binary has the newer behavior.

No project runtime decoder, exploit PoC, or speculative fix was added. Keep confidential semantic verification and all live-trading gates false pending processor-level evidence. No test execution or CI success is claimed.


### Legacy RecordAccount integration-test coverage refinement — 2026-12-01

The Token-2022 test suite at pinned revision `efd0c957fefbd79882d77df5fb2dac88c001249c` does exercise the legacy RecordAccount mode; it would be inaccurate to describe that mode as wholly untested.

Verified test evidence in `clients/rust-legacy/tests/confidential_transfer.rs`:
- `ConfidentialTransferOption` includes `InstructionData`, `RecordAccount`, and `ContextStateAccount` (declared in `clients/rust-legacy/tests/program_test.rs`).
- The `confidential_transfer_with_option` helper creates separate record accounts for equality, ciphertext-validity, and range proofs, then passes those ProofAccount values through the high-level SDK transfer builder.
- The `confidential_transfer_with_fee_with_option` helper similarly creates record accounts for equality, transfer ciphertext-validity, fee sigma, fee ciphertext-validity, and range proofs before invoking the SDK transfer-with-fee builder.
- The `confidential_transfer_withdraw_with_option` helper creates record accounts for equality and range proofs before invoking the SDK withdraw builder.
- The corresponding test entry points invoke the RecordAccount option as well as inline instruction data and context-state-account modes.

Important boundary of that coverage:
- These tests validate supported SDK-generated RecordAccount flows and expected confidential balance outcomes.
- They do not construct a deliberately mismatched transaction where the ZK proof instruction references record A while the Token-2022 instruction's account iterator supplies record B.
- The SDK builder's normal path derives both account references from the same `ProofAccount::RecordAccount(pubkey, offset)` value, so these positive tests preserve A == B by construction.
- Thus the existing integration tests are useful compatibility/control cases, but they do not refute the account-substitution concern or establish that A != B is accepted.

Next validation should extend the existing ProgramTest harness with a hand-assembled mismatched-account transaction and compare it against the existing SDK-generated A == B control. Keep this as an isolated test-only investigation; do not alter live runtime behavior or claim impact until the processor-level result and before/after confidential state are observed.


### Token-2022 0.2.1 RecordAccount processor binding — source-level result (2026-12-01)

Inspected the pinned Token-2022 source at `efd0c957fefbd79882d77df5fb2dac88c001249c`:

- `program/src/extension/confidential_transfer/verify_proof.rs` calls the proof-extraction helper sequentially for each proof context.
- In `confidential-transfer/proof-extraction/src/instruction.rs`, `decode_proof_instruction_context()` validates the referenced instruction's ZK proof program ID and proof discriminator. For the 5-byte record-account form, it then consumes the next `AccountInfo` from the Token-2022 instruction's account iterator and reads the requested byte range.
- That extraction path does not compare the consumed account's public key with the record-account meta in the referenced ZK proof instruction, and does not check the consumed account's owner before reading the bytes.
- The ZK proof instruction independently references its own record account through its own account metas. Thus the Token-2022 context-extraction path and the proof program's proof-record input are not explicitly bound by a key-equality check in this helper.

The downstream checks are material and limit what can be claimed:
- `TransferProofContext::verify_and_extract()` checks source-key agreement between context structures, commitment correspondence, and expected bit lengths.
- The Token-2022 processor checks the source and destination ElGamal keys against the actual token-account extensions, recomputes the encrypted source-balance subtraction, and requires it to equal the supplied new-source ciphertext.
- The processor also validates the token-account owner/authority signature. The source-level mismatch observation therefore does not establish an authority/signature bypass, a successful unauthorized transfer, or a practical theft path.
- The downstream context consistency checks validate relationships between extracted context fields; they are not themselves a cryptographic verification of the proof bytes read from the Token-2022-side record account.

Assessment: a concrete missing record-account identity/owner binding exists in this pinned 0.2.1 source path. Exploitability and security impact remain unproven. A decisive test still needs a hand-assembled transaction with proof-program record A and Token-2022-side record B, using the real ProgramTest processor and comparing success/failure plus confidential account state against an A == B control. It must also establish what an attacker can achieve without the source authority signature. Do not mark the issue as confirmed exploitable or change live program behavior based on source inspection alone.

Version boundary: the separately reviewed proof-extraction 0.6.1 API uses inline `InstructionOffset` proof data and no longer exposes the old `RecordAccount(&Pubkey, u32)` variant. This 0.2.1 finding must not be generalized to 0.6.1 or to an unspecified deployed Token-2022 binary.


### Matching ZK proof-program record read — owner-check refinement (2026-12-01)

A further read of the matching Agave ZK ElGamal proof processor at commit `8b11c7d5bf529ed690f4954cb1f96c8be66bb8e8`, file `programs/zk-elgamal-proof/src/lib.rs`, refines the account-owner assessment:

- In the 5-byte proof-account mode, `process_verify_proof()` borrows instruction account index 0, reads the requested byte range, parses the proof data, and calls `verify_proof()`.
- That proof-record read path does not check the record account's owner or compare its key against any account supplied to Token-2022.
- The Token-2022 proof-extraction helper independently consumes its next account from the Token-2022 instruction's account iterator and reads the context bytes; it also has no owner or key-equality check at that point.
- The only explicit owner check in the shown ZK processor code is for the separate context-state-account creation path, not the five-byte record-account read path.

Impact hypothesis requiring a PoC: because the proof program verifies bytes from A while Token-2022 extracts its proof context from B, a transaction author may be able to supply a valid proof in A and a deliberately constructed, internally consistent but unproven context in B. If the context constructors' structural checks and Token-2022's account-key/ciphertext arithmetic checks can all be satisfied, this could bypass the intended proof-to-state binding for a source-authorized confidential transfer, potentially allowing an overlarge confidential debit/credit. This is a hypothesis, not a demonstrated exploit: no valid A/B pair, accepted transaction, confidential-balance change, or inflation/overdraw result has been reproduced.

The required differential ProgramTest must therefore test more than simple A != B rejection:
1. Build a valid SDK-generated A == B control transaction.
2. Hand-assemble A != B with a valid proof record A and a forged-but-structurally-consistent context record B.
3. Sign with the legitimate source authority and compare the processor result plus source available, destination pending, and decrypted balances.
4. Demonstrate whether the forged context can exceed the source's actual encrypted balance while the unrelated proof A still verifies.
5. Keep the no-authority-signature case separate; the source-owner signature check remains present in the reviewed processor path.

Do not assign severity or describe token inflation/overdraw as confirmed until the processor-level test proves the state transition. This source observation applies only to the pinned legacy code path; verify deployed program provenance/version before assessing live exposure.


### RecordAccount mismatch — proof-vs-context validation boundary (2026-12-01)

The source comparison now supports a more precise threat model for the legacy 0.2.1 path:

- The Agave proof processor verifies the proof bytes in the proof instruction's record account A and obtains that proof's context internally. It does not export that context to Token-2022 or bind A to the Token-2022 instruction's separate account list.
- Token-2022's helper reads context bytes from its own next account B. The returned context is then passed to `TransferProofContext::verify_and_extract()`.
- That constructor does not verify a cryptographic proof. It performs structural cross-context checks: equality/validity source-key agreement, equality commitment matching the commitments embedded in the transfer ciphertexts, and expected range bit lengths.
- The token processor subsequently checks the source/destination account ElGamal keys and recomputes source ciphertext subtraction. It does not independently prove that the B-derived transfer ciphertexts encode a nonnegative amount bounded by the source's actual plaintext balance; that security property is intended to come from the verified ZK proof context.

This makes the mismatch more than a cosmetic owner-validation concern: a transaction author who can obtain a valid source-authority signature may be able to pair an unrelated valid proof in A with a deliberately constructed B context whose fields satisfy the structural checks, thereby removing the intended cryptographic range/balance assurance. A plausible impact to test is an authority-authorized confidential transfer that debits beyond the source's true balance or credits an amount not justified by the proof in A.

Still unproven: constructing all B context records for the real processor, meeting the source/destination/auditor ciphertext-key and commitment relationships, passing every processor check, and observing a successful state transition with an overdrawn/deceptively credited plaintext amount. No such transaction has been generated or run. This remains a high-priority security hypothesis, not a confirmed vulnerability or assigned severity.

The issue is not currently evidenced as an arbitrary third-party/no-signature theft path: the reviewed processor still calls `Processor::validate_owner()` for the source token account. Keep source-authority signature requirements explicit in any PoC and impact statement. Do not change runtime code or enable trading pending reproducible ProgramTest evidence and deployed-binary applicability review.


### RecordAccount A/B mismatch — ciphertext construction feasibility (2026-12-01)

A further review of the pinned 0.2.1 source narrows the PoC construction requirements:

- `PodTransferAmountCiphertext::try_extract_ciphertext()` delegates to grouped-ciphertext handle extraction; it is not a proof verifier.
- The grouped ElGamal SDK exposes encryption of an amount under the source, destination, and auditor public keys. Thus a context record B can, in principle, contain well-formed grouped ciphertexts for attacker-chosen low/high transfer components, with valid curve points and handles for all three public keys.
- The pinned `subtract_with_lo_hi()` implementation performs homomorphic group operations: multiply the high ciphertext by 2^16, add low and high components, then subtract the combined ciphertext from the source available-balance ciphertext. It does not decrypt the balance or compare plaintext amounts. For well-formed group points, the arithmetic itself is not a range/balance proof.
- The equality context in B can carry the resulting new-source ciphertext and its commitment; the range context in B can repeat the corresponding commitments and expected bit-length metadata. The reviewed `TransferProofContext::verify_and_extract()` checks these structural relationships but does not cryptographically verify a range proof for B.
- Destination processing adds the B-derived destination ciphertext components to pending balance after checking the destination ElGamal key.

This makes the A/B substitution hypothesis materially more plausible and gives a concrete construction outline: obtain a valid unrelated proof record A; construct B using SDK-generated grouped ciphertexts for a chosen transfer amount; derive the new-source ciphertext by homomorphic subtraction from the actual source ciphertext; populate B's equality/range contexts consistently; then submit with the legitimate source authority signature. No source plaintext balance or source ElGamal secret key is required for the homomorphic subtraction itself.

Important limitations: this is a source-derived construction outline, not an executed exploit. It does not yet establish that all instruction account ordering, record offsets, proof-data POD layouts, transaction sanitization, runtime syscalls, and processor checks can be satisfied together. It also does not establish the exact observable decrypted result, nor applicability to a deployed program. A differential ProgramTest remains mandatory before claiming a confirmed vulnerability or assigning severity. The no-authority-signature case remains separately blocked by the reviewed `Processor::validate_owner()` call.


### RecordAccount differential PoC — processor/account-order refinement (2026-12-01)

The exact legacy processor path was re-read to avoid overstating what the existing checks do:

- For a no-fee transfer, Token-2022 consumes source, mint, and destination accounts first. Because the three proof offsets are nonzero in RecordAccount mode, it then consumes the Instructions sysvar once, followed by three Token-2022-side record accounts in order: equality context B1, grouped-ciphertext-validity context B2, and range context B3. The authority account is consumed after those proof contexts.
- For each proof, verify_and_extract_context() obtains the referenced ZK proof instruction from the Instructions sysvar, validates that instruction's program ID and proof discriminator, and for the five-byte record-account instruction form consumes the next Token-2022 account and reads the requested POD context byte range from that account. It does not compare the Token-2022-side record account key with the proof instruction's record-account key and does not check that record account's owner in this branch.
- The proof program independently reads/verifies its A record. Therefore the mismatch is per proof type: equality A1/B1, validity A2/B2, and range A3/B3; the differential harness must intentionally keep each A/B pair distinct and preserve correct offsets/layouts.
- The processor does perform important downstream checks: B's source key must match the actual source account ElGamal key; B's destination key must match the actual destination account key; B's auditor key must match the mint auditor key; and the auditor ciphertext values in Token-2022 instruction data must match the auditor handles extracted from B.
- It recomputes new_source_available_balance = available_balance - (source_lo + 2^16 * source_hi) and requires bytewise equality with B's new_source_ciphertext. This binds B's claimed new ciphertext to the arithmetic result, but does not by itself prove the transfer amount is nonnegative or bounded by the source's plaintext balance. That bound is the intended role of the ZK range/equality/validity proof combination.
- Destination pending ciphertexts are updated using B's destination handles. No independent plaintext amount check is possible in this encrypted path.

PoC must therefore create three independently valid proof records A1/A2/A3 and three deliberately different, correctly encoded context records B1/B2/B3. B2 must contain grouped ciphertexts whose source/destination/auditor handles correspond to the actual three public keys; the instruction's auditor ciphertext fields must be copied from B2's auditor handles. B1 must contain the actual source key and the arithmetic-derived new-source ciphertext/commitment. B3 must be internally consistent with B1 and B2's commitments and expected bit lengths. Then run the actual transfer processor with the legitimate source authority signer and compare account state against the standard SDK A=B control.

This is a more exact test recipe, not an exploit result. The legacy tests cover SDK-generated RecordAccount happy paths, but those builders populate both sides from the same proof-location value and do not exercise the deliberate A/B split. No ProgramTest has been run here; the current Solana Smart Bot repository does not contain the required Rust Token-2022 ProgramTest workspace. Do not claim exploitability, severity, or deployed exposure until that differential transaction is executed against the pinned processor and the deployed binary/version is identified.

### AuthGuard persisted-state corruption hardening — 2026-12-01

- AuthGuard now rejects internal bearer credentials outside the 32–256 character range; the Worker applies the same bound before dispatch.
- Corrupted authentication failure roots, buckets, global recovery markers, and negative reset timestamps fail closed with a bounded temporary lockout rather than silently removing throttling.
- Persisted MFA challenge collections and challenge records are validated before use. Malformed collections cannot create or complete a challenge; malformed entries are pruned, and completion preserves backup-code state on rejection.
- Persisted session generations, TOTP replay counters, MFA enabled flags, TOTP secrets, pending enrollment timestamps, and backup hashes are validated before profile use. Corrupted state prevents login/session authorization; MFA enrollment cannot normalize a damaged generation or replay counter.
- Worker authorization now denies sessions when AuthGuard is unavailable or returns invalid state. Integration coverage checks that malformed MFA flags cannot produce a password-only session.
- Regression tests were added for negative timestamps, malformed challenge maps/records, corrupted session generations and replay counters, malformed MFA profile state, oversized internal credentials, and Worker fail-closed behavior.
- Static source and test-file inspection only. These tests have not been executed locally or confirmed by exact-head CI. PR #109 remains Open and Draft; no merge, deployment, signing, transaction submission, Mainnet activation, Cloudflare resource mutation, or live-state migration.


### Native movement account-owner/authority provenance — finalized-slot boundary — 2026-12-01

A targeted review of the production settlement evidence path confirms that `verifyFinalizedJupiterSettlement()` receives one finalized `getTransaction` response and derives the static + ALT account-key order, native pre/post lamport balances, instruction metas, and inner-instruction trace from that response. These fields do not include the historical account program-owner, account data, token authority/delegate, or stake/vote authority state for every account at the transaction slot.

The existing generic `getAccountInfo` / `getMultipleAccounts` calls elsewhere in this module request `commitment: "finalized"`. The official Solana RPC `getAccountInfo` contract describes `minContextSlot` as a minimum evaluation slot and returns the context slot at which the node evaluated the request; it does not define a historical point-in-time state selector. A later finalized account read therefore cannot be treated as the account state at an earlier transaction slot. Reference: https://solana.com/developers/docs/rpc/http/getaccountinfo

Implications:
- Transaction message account keys and lamport deltas prove account positions and observed native balance changes, not account program ownership or authority semantics.
- Token-balance metadata owner fields are limited to token-balance rows and do not supply complete historical owner/delegate/multisig/extension state for every token account involved in CPI.
- A `minContextSlot` constraint would only require the response to be evaluated no earlier than that slot; it would not recreate the account state at the transaction slot.
- Historical account archive services may offer provider-specific point-in-time parameters, but no such provider contract, request/response authentication, coverage guarantee, or slot-exact integration is implemented in this production evidence path. Do not silently treat a vendor-specific extension as standard Solana RPC.

Fail-closed code clarification:
- `nativeCostEvidence.accountOwnershipEvidence` and `accountAuthorityEvidence` are explicitly `null`.
- The blocker `native-account-owner-and-authority-at-transaction-slot-not-verified` is emitted.
- `principalEvidence`, `classifiedMovements`, and `coverage` remain null; native-cost completion and all-in cost verification remain false.
- Tests assert the absent ownership/authority evidence and the explicit blocker.

Required next implementation before any promotion:
1. Select and pin a historical-state source with documented point-in-time semantics and coverage for the target transaction slots; authenticate the provider/response and bind every result to the requested pubkey and exact slot.
2. Retrieve account owner, raw data, lamports, executable flag, and relevant token/mint/stake/vote authority state as of the transaction slot, including closed/created account lifecycle boundaries.
3. Decode each relevant program's account state using version-pinned layouts and validate token account owner/delegate, mint relationship, multisig threshold/signers, Token-2022 extensions, and native program account roles.
4. Correlate every account-state proof with the same signature, slot, blockhash, and resolved account-key index used by the finalized instruction trace; reject missing, ambiguous, unsupported, or provider-inconsistent records.
5. Add adversarial tests for later account mutation, closure/recreation, mismatched historical slot, provider response substitution, missing account history, and authority/delegate changes between the transaction slot and the latest finalized state.

No account-ownership or authority verification was fabricated from transaction metadata or current account reads. No runtime trust gate was promoted. Static source/test inspection only; no test execution or pass is claimed. PR #109 remains Open and Draft. No merge, deployment, signing, submission, Mainnet activation, or Cloudflare/live-state mutation.


### Historical capture manifest and stream-cursor audit — 2026-12-01

Reviewed `historical-token-account-capture-trust.mjs`, `historical-token-account-capture-manifest.mjs`, `historical-token-account-capture-cursor.mjs`, `historical-token-account-state-evidence.mjs`, `authenticated-historical-token-account-state-evidence.mjs`, and their regression suites.

**Controls confirmed by static source inspection**
- Trust anchors (operator public key, stream ID, root anchor, initial sequence and prior digest) are loaded from server-side Worker environment bindings, not from submitted manifests.
- Manifest verification binds the operator signature to a canonicalized, allowlisted payload; checks the pinned key and stream; requires the exact next sequence and previous-manifest digest; validates contiguous sequence range arithmetic; and checks the supplied rooted parent-slot/blockhash chain from the configured root anchor through the target transaction blockhash.
- The cursor requires an internal bearer token, limits the request body, rejects extra body fields, and uses a Durable Object storage transaction with a compare-against-snapshot check before advancing the sequence/digest/revision. Replayed or concurrent stale commits cannot both advance the same cursor snapshot.
- Persisted cursor records are exact-shape checked against the configured stream/operator/root anchors; configuration rotation does not silently reset persisted state.
- The historical account-state validator checks bounded account/write collections, account-key uniqueness, token-program owner allowlisting, account-state SHA-256 consistency, target transaction/write identity and monotonically increasing write versions, and post-state equality to the final ordered write. The authenticated composition binds transaction signature, slot, transaction index, blockhash, stream, and rooted tip to the signed manifest.

**Important boundary — these are not independent historical-ledger proofs**
- `eventRangeDigest` is signed and format-checked, but is not recomputed against a retained canonical event log by the verifier.
- Completeness flags, gap-free sequence claims, account update events, transaction notifications, and write-version ordering remain operator-attested; the verifier has no independently authenticated Geyser event stream or validator ledger feed.
- The configured root anchor is trusted configuration; the verifier checks parent linkage from it but does not independently establish that the anchor is canonical.
- Account-state SHA-256 proves consistency of submitted bytes, not that the bytes came from the claimed account at the claimed historical point. Token-program owner allowlisting and structural write ordering do not prove the provider emitted every relevant state transition.
- The authenticated composition deliberately returns `verified: false`. It is not wired into the Worker, finalized settlement, native-cost reconciler, coordinator, or live route. The Durable Object cursor is documented as isolated and is not bound in `wrangler.jsonc` or called by `worker.js`.

**Disposition:** no new code defect was established in this focused pass, so no runtime behavior or trust gate was changed. Do not describe the capture pipeline as independently authenticated historical state or complete event provenance. Before integration, require an independently authenticated event/ledger source or a documented provider attestation model with verifiable coverage, canonical root-anchor provenance, recomputed event-range digest, account lifecycle/write correlation, and adversarial missing/duplicated/reordered-event tests. Then integrate behind a separate fail-closed gate and retain `verified: false` until those properties are actually established.

Static source/test inspection only. No test suite or Worker build was executed in this pass, and no test/CI success is claimed. PR #109 remains Open and Draft. No merge, deployment, signing, transaction submission, Mainnet activation, or Cloudflare namespace/KV/Durable Object/secret/live-state mutation.


### Transaction write-provenance correlation audit — 2026-12-01

A focused static review compared the signed manifest schema, historical account-state evidence schema, authenticated composer, and finalized Jupiter transaction parser.

**Additional correlation gaps confirmed**
- The manifest authenticates `streamId`, transaction signature/slot/index/blockhash, event-count/range digest, coverage assertions, and rooted-chain assertions. It has no independently pinned Geyser provider identity or provider-key attestation. The evidence's `capture.providerId` is only a non-empty string checked by the structural validator; the authenticated composer does not bind it to a verifier-owned provider identity.
- The historical evidence transaction envelope contains signature, slot, transaction index, and blockhash, but not the finalized transaction's resolved message account-key list or a digest/proof of that ordered list.
- Each `accounts[]` record names a pubkey, while each `writes[]` record carries slot, signature, transaction index, writeVersion, and state. There is no account-key index, event sequence, transaction instruction/CPI index, or authenticated event identifier linking an individual write to the matching pubkey's exact position and role in the finalized transaction message/trace.
- The structural validator checks that supplied writes claim the target signature/slot/index and have increasing writeVersion values, then compares the final supplied state with postState. It cannot establish that those writes were actually emitted for that account by the target transaction, that the list is complete, or that no relevant writes were omitted. The signed manifest's eventCount and eventRangeDigest are not reconciled with the per-account write set.
- The finalized Jupiter parser independently resolves static and address-lookup-table account keys and inspects outer/inner instruction metadata, but this output is not cryptographically joined to the historical capture bundle. Merely matching transaction signature/slot/index/blockhash does not prove each submitted historical account write belongs to the same resolved account layout or CPI execution.

**Disposition and required design before integration**
1. Keep `verified: false` and all production settlement/native-cost/coordinator gates closed. Do not infer transaction write provenance from operator-supplied account pubkeys, writeVersion ordering, or transaction identifiers alone.
2. Pin provider identity separately from the operator signing key (or document and validate an explicit provider/operator identity model); authenticate provider-origin event records and coverage commitments.
3. Bind the evidence to a canonical finalized transaction artifact: signature, slot, transaction index, blockhash, message version, complete resolved account-key order including loaded addresses, and a digest of the relevant message/metadata/trace. Verify this binding against an independently obtained finalized transaction.
4. Give every account write an authenticated event identity/sequence, pubkey and resolved account-key index, slot, transaction signature/index, writeVersion, and where available instruction/CPI correlation. Validate index-to-pubkey equality and reject writes for keys absent from the transaction layout unless a separately proven account-lifecycle rule applies.
5. Recompute the event-range digest from retained canonical event bytes; reconcile eventCount, sequence range, per-account writes, account create/close transitions, and the transaction's observed instruction/inner-instruction trace. Missing, duplicated, reordered, conflicting, or unexplained writes must fail closed.
6. Add adversarial tests for substituted provider IDs, a write attached to the wrong pubkey/index, an account absent from the transaction key list, forged or reused writeVersion values, omitted intermediate writes, and eventCount/digest disagreement.

This is a missing cross-source provenance link, not a defect that can safely be repaired by trusting additional fields from the same operator-supplied bundle. No runtime behavior or verification claim was promoted. Static inspection only; no tests/build were run. PR #109 remains Open and Draft; no merge, deployment, signing, submission, Mainnet activation, or Cloudflare/live-state mutation.


### Native Cost Reconciler arithmetic and trust-boundary audit — 2026-12-01

Reviewed `native-cost-reconciler.mjs`, its colocated regression coverage in `tests/trusted-live-evidence.test.mjs`, and the production `verifyFinalizedJupiterSettlement()` hand-off.

**Arithmetic/structural controls confirmed by static inspection**
- Canonical unsigned decimal strings and bounded u64 arithmetic are used for lamport inputs; output conversion rejects values beyond JavaScript's safe-integer range.
- The priority fee is recomputed from micro-lamports-per-compute-unit and the compute-unit limit using ceiling division; base plus priority fee must equal the finalized transaction fee.
- The native balance inventory must cover every transaction account index exactly once, contain unique pubkeys, and place the fee payer at index zero. Optional pre/post balances must reconcile to each supplied delta.
- Movement records require unique evidence IDs, recognized kinds, non-zero amounts, distinct source/destination accounts present in the balance inventory, and a `verified: true` assertion. The aggregate movement deltas must reconcile against every supplied native balance delta.
- Wrapped-SOL principal and its native funding leg are separately required exactly once and must match the supplied principal proof, payer, source token account, destination token account, and amount.
- Rent refunds must refer to an earlier identified deposit, reverse the same account pair, and not exceed the deposit. Fees, tips, net rent, and other outflows are separately tallied.
- The twelve required coverage flags are checked as own data properties; inherited or accessor-backed flags do not satisfy coverage. Missing flags return null costs and explicit blockers.

**Critical trust boundary — arithmetic consistency is not evidence provenance**
- The reconciler receives `nativeBalanceDeltas`, `movements`, `principalEvidence`, and `coverage` as arguments. It verifies their internal arithmetic and shape, but does not itself fetch or authenticate the finalized transaction, resolve each supplied movement's account index against the finalized message, decode instruction/CPI semantics, authenticate account ownership/authority at the transaction slot, or prove completeness of the movement inventory.
- A movement's `verified: true`, principal's `verified: true` / `semanticVerification: true`, and the twelve coverage booleans are caller assertions. The function does not cryptographically verify the issuer or provenance of those assertions. Caller-authored fixtures that set them true prove arithmetic behavior only, not independent settlement provenance.
- `baseFeeRateVerified`, `computeBudgetVerified`, and the other coverage flags are not independently derived by this function. In particular, fee arithmetic consistency does not prove the base-fee rate/signature count or that the supplied compute-budget price/limit were decoded from the exact finalized transaction.
- The helper does not bind a movement's source/destination pubkeys to instruction account roles or an authenticated transaction write/event record. Therefore a fabricated but internally balanced movement inventory could satisfy the arithmetic layer if a caller also supplies all true attestations. This is an explicit caller trust boundary, not a standalone proof of costs.

**Production integration status**
- `verifyFinalizedJupiterSettlement()` currently publishes `nativeCostEvidence.status = observation-only-incomplete`, `verified: false`, and null `accountOwnershipEvidence`, `accountAuthorityEvidence`, `principalEvidence`, `classifiedMovements`, and `coverage`.
- The production provider does not call `reconcileNativeCosts()`; it keeps `nativeCostReconciliationComplete` and `allInCostsVerified` false and emits blockers. This is the correct fail-closed state while provenance is missing.
- The reconciler's positive fixture result must not be interpreted as production readiness or permission to enable settlement/coordinator gates.

**Required next work before any production integration**
1. Construct the reconciler inputs only inside a trusted adapter from the exact finalized transaction artifact and independently authenticated transaction-slot account/event evidence; do not accept caller-supplied booleans as proof.
2. Bind every movement to canonical resolved account indexes/pubkeys and decoded outer/CPI instruction roles, with explicit handling for address lookup tables and transaction account lifecycle.
3. Derive base fee from the finalized fee schedule/signature facts and derive compute-budget price/limit from the exact finalized instruction trace; cross-check against metadata.
4. Authenticate historical account ownership, authority, rent lifecycle, WSOL principal, tip destination, and all other outflows; prove the movement inventory is exhaustive and reconcile unknown residuals to zero.
5. Add adversarial integration tests for internally balanced but fabricated movements, swapped account roles/indexes, false fee-rate and compute-budget claims, omitted/duplicated outflows, and substituted principal/movement evidence.

**Disposition:** no arithmetic defect was established in this static pass, so no runtime code or trust gate was changed. The unresolved issue is the missing trusted provenance adapter and independent evidence, not a need to loosen the reconciler. No tests or build were executed in this pass. PR #109 remains Open and Draft. No merge, deployment, signing, transaction submission, Mainnet activation, or Cloudflare namespace/KV/Durable Object/secret/live-state mutation.

### CPI and semantic-instruction verification audit — 2026-12-01 (exact head `ce02856d4e2b2bfb9e6ae9764bc9d1ce9154bc0e`)

Reviewed the current `trusted-live-evidence.mjs` CPI trace parser, instruction decoder dispatch, Jupiter V6 route-payload checks, `cpi-program-registry.mjs`, `native-cost-reconciler.mjs`, and the associated regression-test inventory on `security/jupiter-build-route-probe`.

**Controls confirmed by static source inspection**
- The finalized transaction parser validates every top-level compiled instruction's program/account indexes and bounded canonical base58 data before route identification.
- Inner-instruction groups must reference valid, unique, strictly increasing outer-instruction indexes. The trace requires stack-height metadata for every inner instruction, bounds the supported stack depth, rejects impossible stack-height jumps, and records the observed parent program ID for each invocation.
- The settlement trace requires exactly one top-level Jupiter V6 route instruction and its corresponding inner-instruction group. It decodes the finalized route payload and binds the one-hop/100-percent route, input/output account indexes, zero platform fee, and exact reserved input/output amounts.
- The observation decoder recognizes a bounded set of System Program, SPL Token, Token-2022, Associated Token, Compute Budget, Vote, and Stake instruction layouts. Unknown instructions remain explicitly unrecognized. Decoder outputs and account-layout minimums are observations, not role/authority attestations.
- The registry validator checks record shape and one-to-one program/variant consistency but always returns `approved: false`, `cpiVerification: false`, and `semanticInstructionVerification: false`. The production approved registry remains empty.
- The native-cost reconciler requires complete explicit coverage flags, a fee-payer-bound balance inventory, exact movement-to-delta reconciliation, and verified wrapped-SOL principal/funding evidence. The production settlement path does not currently supply the independent historical account-owner/authority and complete semantic-CPI evidence needed to satisfy those requirements.

**Blocking semantic and trust-boundary gaps**
- Program IDs observed in a finalized CPI trace, including direct Jupiter children, are candidate identifiers only. They are not independently matched to reviewed deployed binary hashes or an authenticated release/upgrade-authority policy.
- The Jupiter route payload does not prove which pool accounts were used, that the pool accounts are owned by the expected DEX program, or that the invoked DEX program's deployed binary is the reviewed implementation.
- Current decoder account-layout checks do not prove signer/writable privileges, token-account/mint/authority relationships, multisig/delegate authority, Token-2022 extension state, or complete instruction-specific value flow.
- The recognized instruction set is intentionally incomplete. An unrecognized outer or inner instruction cannot be treated as economically inert. The trace and native-movement collectors expose incomplete-coverage flags; they must remain blockers rather than be promoted to complete.
- A later finalized account read is not historical account state at the transaction slot. Account owner, data, authority, delegate, and lifecycle state must be obtained from a pinned historical source with documented point-in-time semantics and bound to the exact transaction slot/blockhash.
- Structural stack ancestry and matching instruction amounts do not independently authenticate the RPC provider's trace or prove execution semantics beyond the returned finalized transaction evidence.

**Required next implementation and regression scope**
1. Build an explicit per-program semantic policy layer for the supported Jupiter V6 route variants and each supported System/SPL Token/Token-2022 instruction. Bind every instruction account position to signer/writable privilege, owner, mint, authority/delegate/multisig, and value-flow expectations; reject unsupported variants and extensions.
2. Authenticate DEX program identity using independently reviewed release hashes and finalized Program/ProgramData evidence, including upgrade-authority policy. Do not populate the registry from route labels, `ammKey`, or observed CPI IDs.
3. Add version-pinned pool/account decoders and prove pool ownership and vault/mint relationships against the same transaction-slot historical-state evidence.
4. Reconcile every outer and inner native/token movement to finalized per-account deltas without double-counting wrapped-SOL funding, rent deposits/refunds, tips, fees, Token-2022 withheld fees, or unrelated inflows.
5. Add adversarial fixtures for unknown instructions, forged program IDs, wrong pool owner, signer/writable privilege mismatch, token authority/delegate substitution, Token-2022 extension paths, CPI sibling/nested ancestry, and historical-state slot/provider substitution.

**Validation and decision**
- PR #109 was confirmed Open and Draft at exact head `ce02856d4e2b2bfb9e6ae9764bc9d1ce9154bc0e`; it is not merged.
- The exact-head GitHub Actions workflow-runs query returned zero runs. Combined status contains only the separate failed Deno Deploy context. No Node test, Worker build, or Devnet test pass is claimed for this head.
- This pass is static source inspection and documentation of the remaining trust boundary. No production semantic/CPI approval was added because independent program identity, pool ownership, account-role, and historical-state evidence are not yet available.
- Keep `semanticInstructionVerification`, `cpiVerification`, `sellRouteAvailable`, and live reservation gates false. Keep the PR Open and Draft. No merge, deployment, signing, transaction submission, Mainnet activation, Cloudflare resource mutation, or live-state mutation.

### CPI semantic blocker diagnostics — 2026-12-01 (implementation on exact prior head `7304d9df2bbcf4cbafac44be6b39dbf2836b2ee8`)

**Code change**
- `inspectFinalizedInnerInstructions()` now emits a frozen, sorted `semanticInstructionBlockers` inventory alongside its observation-only CPI trace.
- The inventory explicitly names the still-unverified deployed program binary identity, invocation account privileges/authorities, transaction-slot account state, pool ownership/vault-mint relationships, complete native/token value flow, Token-2022 extension lifecycle, and independent CPI trace authenticity.
- Any unrecognized instruction or decoder result whose `semanticVerification` is not explicitly true adds `instruction-semantic-decoder-incomplete`.
- Any invoked program not in the known non-DEX observation set adds an unclassified-program blocker; direct Jupiter child candidates receive a separate blocker.
- Regression assertions cover the immutable blocker list and ensure unclassified invoked programs never promote `semanticInstructionVerification`.

**Safety invariant**
- This is diagnostic evidence only. It does not mark any instruction semantically verified, does not approve a DEX program, and does not set `cpiVerification`, `semanticInstructionVerification`, or live-trading gates to true.
- No signer/writable, historical account, pool ownership, binary identity, or value-flow proof has been fabricated. The approved CPI registry remains empty.
- Tests were updated but have not been executed in this environment. No CI result is claimed for the resulting commit.
- PR #109 remains Open and Draft. No merge, deployment, signing, transaction submission, Mainnet activation, Cloudflare resource mutation, or live-state mutation.

### CPI blocker implementation follow-up — 2026-12-01

- Follow-up source review caught and corrected the initial diagnostic wiring so the unclassified-program blocker checks use the same locally computed, sorted program-ID inventories that are returned in the trace. The returned arrays remain frozen.
- The test changes assert the standard trust-boundary blockers and the additional unclassified-program/Jupiter-child blockers. They also assert the blocker array is immutable and that semantic verification remains false.
- Source and test files were re-fetched from the branch after the correction. This is a static consistency check only; no Node test execution or CI pass is claimed.
- Current implementation remains observation-only. It does not approve any DEX identity or authorize a trade.

### Transaction account privilege ceilings — 2026-12-01

- Added a bounded, immutable privilege inventory derived from the finalized message header and the resolved static / address-lookup account ordering.
- Each outer and inner instruction account reference now carries its account index, pubkey, and the transaction-level signer/writable privilege ceiling plus its source (static message header, lookup writable, or lookup readonly).
- Added regression assertions for the fee payer's signer+writable ceiling, a readonly static program account, and a readonly ALT-loaded account. The CPI instruction evidence carries the corresponding account-reference ceiling.
- **Critical boundary:** these values are transaction-message ceilings only. They do not prove the effective privileges passed to a particular CPI, authority ownership, runtime signer status, or permission to mutate an account. The explicit blocker `effective-cpi-privileges-not-exposed-by-finalized-rpc` remains present, as does the broader account-privilege/authority blocker.
- No account role is approved and no live-trading gate is changed. Static source/test review only; tests and CI have not been executed here.

### SPL token account-role observations — 2026-12-01

- Added positional candidate-role observations for decoded SPL Token / Token-2022 `Transfer`, `TransferChecked`, and `CloseAccount` instructions: source, destination, mint, authority, closed account, lamport destination, and appended multisig signer candidates.
- Each role row is linked to the resolved account index and transaction-level signer/writable ceilings. The role list and each row are immutable.
- These are decoder-position observations only. They do **not** prove token-account ownership, mint account state, delegate or multisig configuration, authority validity, or effective CPI privileges. All role/owner/authority verification flags remain false.
- Added a persistent semantic blocker `token-account-roles-and-authority-not-verified` and regression assertions for CloseAccount role ordering and fail-closed flags.
- Static source/test consistency reviewed; tests and CI have not been executed here. No live-state or deployment action was taken.

### Latest finalized token-account raw snapshot observation — 2026-12-01

- Added a bounded read-only helper for 1-64 unique token-account public keys using one finalized `getMultipleAccounts` request with base64 data.
- For exact 165-byte base SPL layouts, it records the raw mint, token authority, u64 amount, delegate, close authority, and initialized/frozen state. It records the RPC context slot and freezes the returned evidence.
- The helper is explicitly a latest-finalized snapshot, not historical state at a transaction slot. Every row and the aggregate keep `accountOwnerVerified`, `authorityVerified`, `historicalAtTransactionSlotVerified`, and `verified` false. It is not wired into settlement or native-cost reconciliation.
- Extended Token-2022 account layouts are rejected as unsupported rather than partially decoding TLV extensions. COption empty-key encodings, native-reserve options, delegated-amount consistency, account state, malformed encodings, wrong owners, oversized data, and invalid context are checked fail-closed or produce explicit unavailable/unsupported statuses.
- Regression fixtures cover base-layout decoding, delegate/close-authority extraction, immutable outputs, Token-2022 extension rejection, invalid context, and duplicate input keys. Tests have not yet been executed in this environment.

### Mint authority snapshot-slot provenance — 2026-12-01

- The mint-risk path reads raw mint bytes with getAccountInfo at finalized commitment. That is a latest finalized observation, not historical account state at the slot of a separate swap transaction.
- The parser now requires a positive, safe-integer RPC context slot and returns it as mintAccountContextSlot, together with the explicit scope label latest-finalized-mint-account-observation-not-transaction-slot-history.
- This makes the observation's freshness context visible without treating it as transaction-slot proof. It does not verify historical mint/freeze authority at the swap slot, and it does not promote token-account ownership, delegate/multisig authority, Token-2022 extension lifecycle, CPI semantics, or native-cost verification.
- Regression fixtures now provide explicit context slots and assert that the scope label is retained. Missing/invalid context is rejected by the parser.
- This change is a provenance clarification only. All existing fail-closed trade and settlement gates remain unchanged.

### Token account balance metadata linkage — 2026-12-01

- Candidate token-account roles for decoded `Transfer` and `TransferChecked` are now linked to the exact matching account-index pre/post token-balance rows.
- The linked observation records pre/post owner and mint, stable-owner/stable-mint observations, token program ID when consistent, raw amounts, balance delta, and metadata completeness.
- Authority and mint-role rows without a matching token-balance record explicitly expose `null` metadata rather than inheriting another account's data.
- These fields are RPC token-balance metadata observations, not independent account-data reads. They do not verify account owner program from raw account state, delegate/multisig authority, mint authority, freeze authority, or effective CPI permissions. Verification flags remain false.
- Regression assertions cover source/destination metadata linkage and ensure authority is not assigned token-account metadata. Tests/CI have not been executed here.


### PR #109 exact-head CI verification — 2026-12-02

- Exact source head reviewed: `fd95a6d6953d4951f4ace962f4a238fc89dd41fc` on `security/jupiter-build-route-probe`.
- GitHub Actions PR-triggered runs for this exact SHA completed successfully:
  - Node tests: 635 passed, 0 failed; includes the top-level accessor-backed native-cost input regression.
  - Frontend JavaScript syntax validation: passed.
  - Cloudflare Worker build validation: passed; Wrangler target check and build-only step completed without deployment.
  - Devnet signed-lifecycle validation workflow: passed its read-only job; funded lifecycle remained skipped/not opted in.
- The combined commit status still reports the separate `deploy/hesamtanya75-stack/solana-smart-bot-17` Deno Deploy integration context as failed. This is not one of the four GitHub Actions validations above and must not be represented as a Node, Worker, or Devnet test failure. The external Deno billing/integration issue remains unresolved.
- PR #109 remains Open and Draft, unmerged. This exact-head CI result does not clear the substantive live-trading blockers: independent historical RPC/account-state provenance, a slot-coherent holder census, independently reviewed DEX executable identity, semantic CPI/account-role/value-flow verification, complete finalized native all-in cost attribution, and the production evidence-provider/coordinator contract.
- The approved CPI registry remains empty; `executeLiveOrder()` remains an unconditional throw before signing/submission; reservations must remain blocked. No Mainnet activation, signing, submission, Production deployment, funded Devnet lifecycle, Cloudflare resource/binding/secret change, or live-state mutation was performed.
