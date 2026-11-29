# Jupiter Security Readiness — PR #79 baseline

## Latest review update — Jupiter v1 Router /build foundation

- Latest implementation snapshot: `2729e98f93089035df59a493b60859984a748fcb` (PR #79, Draft/open; follow-up test-title-only commit: `b882d1c4d8e3ba8afba2acaf45de45dea3878d2b`).
- Added `getJupiterBuild()` in `live-trading.mjs` as a fail-closed retrieval client for Jupiter Swap API V2 `/build`.
- The client reuses server-side live-policy and eligibility gates, requests `transactionVersion=1`, accepts only `ExactIn`, and validates requested mints/input amount, response envelope, minimum-output consistency, and the exact Jupiter V6 aggregator program ID `JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4` on the main swap instruction.
- The program-ID pin is a structural check only. It does not decode the Jupiter instruction, prove the route, validate DEX CPI programs, or trust any account meta.
- The v1 validator preserves `computeUnitPrice` after strict canonical u64-decimal validation; malformed numeric, noncanonical, missing, or out-of-range values fail closed. This is a raw micro-lamports-per-CU quote value, **not** an approved fee budget; no fee cap or compute-unit simulation has been implemented.
- v1 build response shape requires no compute-budget instructions and no ALTs. The current client returns raw instruction data only; it does not assemble a v1 message, simulate, sign, or submit. Jupiter's v1 build/sign documentation requires `@solana/kit` v8 or later; this repository has not added v1 transaction composition or signing.
- `semanticInstructionVerification` remains `false`; `routeVerification` remains `build-envelope-only`.
- Exact-head Node tests passed: 232/232 (run 46210959354). Exact-head Cloudflare Worker build-only validation passed (run 46210959360; no deployment). Devnet identity/read-only preflight was still in progress at documentation time; funded Devnet lifecycle remains skipped.
- External Deno Deploy status `deploy/hesamtanya75-stack/solana-smart-bot-17` remains a separate failure from GitHub Actions.
- The old `/order` client remains present and unchanged; no live caller has been switched to `/build`.


## Jupiter API architecture finding

- Jupiter Swap API V2 `/order` is the Meta-Aggregator path. It can route through Metis, JupiterZ, Dflow, and OKX; `maxSupportedTransactionVersion=1` is a ceiling, not a force.
- Jupiter Swap API V2 `/build` is the Metis-only Router path. It returns raw instructions, setup/cleanup instructions, compute-budget fields, and lookup-table data for an integrator that composes, simulates, signs, and submits its own transaction.
- The current repository integration still calls `/order`, excludes non-Metis routers, and accepts only `router === "metis"`. It has **not** been migrated to `/build`.
- Because the bot's intended safety model requires inspecting every instruction and controlling transaction composition, the Router `/build` path should be evaluated as the target integration before implementing a production instruction allowlist. Do not infer that a Metis `/order` transaction is equivalent to the raw `/build` instruction bundle.
- The official Jupiter V6 instruction-parser IDL is useful reference material for route instruction variants, but its documented parser package is specifically versioned for the V6 contract. Pin and verify the exact program/IDL version against the Swap V2 Router response before using it as an allowlist. Provider labels and `program-id-to-label` responses are descriptive data, not a trust root.
- References: [Jupiter Swap API V2 overview](https://developers.jup.ag/docs/swap), [Jupiter /build API](https://developers.jup.ag/docs/api-reference/swap/build), [Jupiter V6 instruction parser](https://github.com/jup-ag/instruction-parser), [Solana transaction versions](https://solana.com/docs/core/transactions/versioned-transactions).


## Verified baseline
- PR: #79 (Draft; do not merge)
- Branch: fix/pr44-scan-retry-cooldown
- Reviewed source snapshot: `fa7a10450ce9ffdf889f617f24291e114db1c058`
- Exact-snapshot Node tests: passed (run 46203597342).
- Exact-snapshot Cloudflare Worker build validation: passed (run 46203597349; build only, no deploy).
- Exact-snapshot Devnet identity/read-only preflight: passed (run 46203597338).
- Follow-up documentation commit `a5077733a6ac5ed8e51f11092760c6e97694f40b`: exact-head Node tests passed (run 46203689188); Cloudflare Worker build passed (run 46203689186; build only, no deploy); Devnet read-only job passed (run 46203689249).
- Funded Devnet lifecycle: skipped on both reviewed snapshots; no funded transfer was attempted.
- The exact-head runs above validate commit `a507773`. Any subsequent commit must receive fresh exact-head CI before its validation is claimed.
- Latest implementation snapshot reviewed before this documentation follow-up: `75a24ef301ea458ac3cf8be536cb0fe42af3f58b` (PR #79 head at review time). Exact-head Node tests passed (run 46204039220), Cloudflare Worker build validation passed (run 46204039228; build only, no deploy), and Devnet identity/read-only preflight passed (run 46204039242); funded Devnet lifecycle was skipped. These results validate `75a24ef`, not this documentation follow-up commit.
- External Deno Deploy status `deploy/hesamtanya75-stack/solana-smart-bot-17` reports failure; this is separate from the passing Node tests, Worker build, and read-only Devnet job.

## Findings

### Blocking: semantic instruction verification is not implemented
- `validateJupiterBuildResponse()` validates the /build envelope and records `semanticInstructionVerification: false`.
- `validateUnsignedJupiterTransaction()` parses message structure and ALT descriptors, but deliberately returns semantic verification false.
- `getJupiterOrder()` returns `routeVerification: "unsigned-structure-and-alt-only"`.
- `fetchTrustedSellRoute()` performs quote-only route availability checks and returns `routeVerification: "quote-only-no-transaction"`.
- The coordinator blocks reservations unless production evidence explicitly attests `semanticInstructionVerification: true` and `routeVerification: "semantically-verified"`.

### Partially implemented: account/program and ALT checks
- ALT resolver fetches tables at finalized commitment and checks Address Lookup Table Program ownership, table state, deactivation, warmup, selected index bounds, duplicates, and static-key collisions.
- The resolved message still lacks an instruction-level policy proving that each program ID and each account role/privilege is expected for the selected swap route.
- Build-envelope program IDs and account metas are syntactically validated but not trusted semantically.

### Blocking: all-in settlement costs are not attested
- `verifyFinalizedJupiterSettlement()` verifies finalized status, transaction signature, fee payer, and owner-scoped SPL token balance deltas.
- It checks the transaction metadata fee exists, but the returned proof does not include a verified cost breakdown.
- The coordinator requires exact independently verified values for compute-unit price/limit, priority fee, base fee, tip, rent, other outflows, total fees, and total lamports.
- Therefore production settlement confirmation remains blocked. Unit-test helpers that synthesize costs must not be treated as production evidence.

### Execution remains intentionally disabled
- `executeLiveOrder()` throws and states that no transaction is signed or submitted.
- No signing or submission should be added as part of this review.
- Worker has no public live execution route wired to the coordinator.

## Required safe work before live trading can be considered
1. Define and independently review a strict instruction allowlist for each supported Jupiter route/program version.
2. Decode every value-moving instruction, including token transfers, ATA setup/close, compute budget, tips, and any other SOL/token outflows.
3. Resolve every static and ALT-loaded key, then enforce program ownership, account ownership, signer/writable privileges, authority, destination, and mint constraints.
4. Validate exact route topology against the trusted quote/build response; never use provider labels or route metadata as program trust.
5. Derive the complete all-in fee/outflow budget from transaction metadata and decoded instructions; compare it exactly with the reservation and configured ceilings.
6. Strengthen settlement checks to include account-index-correlated pre/post balances, native lamport delta, fees, rent, tips, and all token outflows at finalized commitment.
7. Add adversarial tests for unknown programs, unexpected writable accounts, malicious destinations, account aliasing, missing/duplicate token balance rows, native SOL leakage, fee manipulation, ALT substitution, and inconsistent route metadata.
8. Keep all execution paths fail-closed until production evidence passes the same checks used by the coordinator.

## Explicit safety constraints
- Keep PRs Draft; never merge.
- Do not deploy to Production.
- Do not enable Mainnet signing, submission, or trading.
- Do not mutate/delete Cloudflare namespaces, KV, Durable Objects, secrets, or live state.
- Do not run funded Devnet lifecycle without explicit, separately scoped authorization.
