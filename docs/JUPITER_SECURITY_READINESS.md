# Jupiter Security Readiness — PR #79 baseline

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
