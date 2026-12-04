# Jupiter Security Readiness — PR #79 baseline

## Current branch update — Jupiter V2 raw build probe (2026-11-30)

- Branch: `security/jupiter-build-route-probe`, stacked on PR #108.
- `fetchTrustedSellRoute()` now calls the documented Jupiter Swap API V2 `/build` endpoint with the pinned bot wallet as `taker`, exact input/output mints, amount, 50 bps slippage, zero platform fee, and transaction version 0.
- The response is passed through `validateJupiterBuildResponse()`; malformed route-plan entries, instruction envelopes, lookup-table maps, and blockhash metadata fail closed.
- The probe records only bounded instruction count/program IDs and quote/build metadata. It does not compose, simulate, sign, or submit a transaction.
- This is an envelope-only improvement, **not** semantic instruction or CPI verification. `semanticInstructionVerification` and `cpiVerification` remain false; `routeVerification` is `build-envelope-only`; `sellRouteAvailable` remains false and LiveTradeCoordinator reservations remain blocked.
- The production CPI registry remains empty and unapproved. Do not treat Jupiter's route-plan `ammKey`, program labels, or the fact that the API returned a build as a trust root.
- Official API contract: [Jupiter Swap API V2 Build Transaction](https://developers.jup.ag/docs/api-reference/swap/build). It documents `taker` as required and returns raw instruction components; transaction composition and execution remain integrator responsibilities.
- Exact-head CI is required for this branch before the change is considered validated. No signing, submission, Mainnet activation, Worker deployment, or live-state changes are part of this work.

## Latest review update — Jupiter V1 /build and V6 instruction decoding

- Latest implementation snapshot: `448740ef7047f865a8af64b1649f4c99ebdc08ff` (PR #79, Draft/open).
- `getJupiterBuild()` is a fail-closed retrieval client for Jupiter Swap API V2 `/build`. It reuses the live-policy and eligibility gates and requests `transactionVersion=1`.
- Added a local decoder for the version-pinned Jupiter V6 IDL source snapshot from [jup-ag/instruction-parser commit e6f77951377847c579112e6a16d8c17c5c092485](https://github.com/jup-ag/instruction-parser/tree/e6f77951377847c579112e6a16d8c17c5c092485). It recognizes only the V6 `route` and `sharedAccountsRoute` discriminators and validates the single-step exact-in route payload, input/output amounts, slippage, zero platform fee, signer authority, destination mint, and IDL-declared account privilege positions. Decoder requires complete, canonical quote context and canonical base64 instruction data.
- Decoder scope is deliberately narrow: exactly one route step with 100% flow; all other V6 instruction variants and multi-hop/branched route plans are rejected. The decoder does not verify pool account ownership/state or DEX program IDs selected for CPI.
- V1 compute price is preserved only after canonical u64 validation. A required `LIVE_MAX_PRIORITY_FEE_LAMPORTS` policy setting caps worst-case priority fee using the Solana 1.4M CU ceiling: `ceil(computeUnitPrice × 1,400,000 ÷ 1,000,000)`. The returned evidence includes `worstCasePriorityFeeLamports`. This is a conservative quote-time cap, not final fee reconciliation.
- To avoid executing unreviewed instructions, `getJupiterBuild()` rejects any non-empty setup, compute-budget, other, cleanup, or tip instruction. Swaps needing ATA creation or WSOL setup/cleanup are intentionally unsupported by this narrow path.
- V1 message composition, simulation, compute-unit-limit sizing, loaded-accounts-data-size config, signing, and submission are not implemented. V1 requires these message-config fields; no executable transaction is produced here.
- `semanticInstructionVerification` and `cpiVerification` remain `false`; route state is labeled `v6-exact-in-decoded-cpi-unverified`. Coordinator must continue to reject reservations.
- New fail-closed settlement gate (implementation `0ade0a1281e7f0c9e8396ec4eb924e4dcc49bd8a`): finalized settlement requires non-empty `meta.innerInstructions`, validates outer-instruction group indexes, program/account indexes, canonical base58 data, and bounded trace size, and requires exactly one Jupiter V6 `route`/`sharedAccountsRoute` parent invocation. It decodes the finalized Jupiter route payload and matches exact-in input/output amounts to the reservation, requiring one 100% hop, indexes 0→1, zero platform fee, and no trailing bytes. It also builds the finalized transaction key index from static message keys followed by `meta.loadedAddresses.writable` and `meta.loadedAddresses.readonly`, validating canonical addresses, uniqueness, and the 256-key cap before resolving CPI program/account indexes. Native pre/post balance arrays must also match the complete resolved key count, including ALT-loaded keys. For versioned messages, lookup descriptors must be present, each lookup-table key and index list is validated (including duplicate/index bounds), and the loaded writable/readonly counts must exactly match descriptor index counts; missing or incomplete loaded-address metadata rejects settlement. This remains a partial structural/payload check: it does **not** authenticate DEX programs/pools, decode all value-moving CPI effects, or prove account ownership/privilege semantics; it explicitly returns `cpiVerification: false` and `semanticInstructionVerification: false`. Missing, malformed, unrelated, or amount-mismatched traces reject settlement.
- Exact-head checks for `292c9e8370bc8f14af9fae96324a9868c6278146`: Node tests PASS; Cloudflare Worker build-only PASS; Devnet signed lifecycle validation PASS, including read-only checks; funded Devnet lifecycle SKIPPED without explicit opt-in. No Worker deployment was performed. This commit also validates native balance array lengths against the fully resolved static + ALT account-key layout.
- External Deno Deploy status `deploy/hesamtanya75-stack/solana-smart-bot-17` remains a separate failure from GitHub Actions.
- The existing `/order` client remains present; no live caller has been switched to `/build`.


## Jupiter API architecture finding

- Jupiter Swap API V2 `/order` is the Meta-Aggregator path. It can route through Metis, JupiterZ, Dflow, and OKX; `maxSupportedTransactionVersion=1` is a ceiling, not a force.
- Jupiter Swap API V2 `/build` is the Metis-only Router path. It returns raw instructions, setup/cleanup instructions, compute-budget fields, and lookup-table data for an integrator that composes, simulates, signs, and submits its own transaction.
- **Historical baseline (superseded for this branch):** the earlier PR #79 integration called `/order`, excluded non-Metis routers, and accepted only `router === "metis"`. That statement describes the earlier snapshot, not the current PR #109 branch.
- **Current PR #109 scope:** `fetchTrustedSellRoute()` probes `/build` and validates the raw instruction envelope, but it still does not compose, simulate, sign, or submit the transaction. The route remains `build-envelope-only`; semantic CPI verification and `sellRouteAvailable` remain false. The `/order` client may remain elsewhere in the repository, but its presence does not make it the trusted live route.
- Because the bot's safety model requires inspecting every instruction and controlling transaction composition, `/build` remains the appropriate raw-instruction path to evaluate before any production allowlist is implemented. Do not infer that a Metis `/order` transaction is equivalent to the raw `/build` instruction bundle.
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

## Latest exact-head validation — 2026-11-29

- Follow-up hardening after this snapshot adds the resolved-account-key upper bound for token-balance indexes; this follow-up requires its own exact-head CI before it can be considered validated.

- PR #79 head `5b15cc91aba15b3285f4ec7470fd14b75e8f48f5`: Node tests PASS, Cloudflare Worker build validation PASS, and Devnet signed lifecycle validation PASS.
- Devnet validation completed its read-only cluster/RPC checks; funded lifecycle remained skipped without explicit opt-in.
- External Deno Deploy status `deploy/hesamtanya75-stack/solana-smart-bot-17` remains a separate failure and is not one of the passing GitHub Actions workflows.
- These results apply only to the exact head above; any new commit requires fresh exact-head CI.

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
- `verifyFinalizedJupiterSettlement()` verifies finalized status, requires the requested signature to be the first transaction signature (the pinned bot fee payer), checks the fee-payer account key, and verifies owner-scoped SPL token balance deltas.
- Settlement request `inputAmount` and `outputAmount` must each be canonical positive decimal strings bounded to SPL `u64` (`1` through `18446744073709551615`). Zero, leading-zero forms, overflow, and oversized strings are rejected before any RPC request.
- Every transaction token-balance row must first contain a canonical mint so malformed rows cannot be silently omitted from mint filtering. For rows matching the requested mint, it requires a canonical owner public key, an explicit supported SPL Token or Token-2022 `programId`, canonical decimal-string amount bounded to the SPL token `u64` range (including zero), integer decimals in the 0–255 range, and an integer `accountIndex` in the byte range (0–255) strictly below the resolved transaction account-key count. Every token-balance row must have a valid account index, and duplicate indexes are rejected across the entire pre- or post-balance snapshot—even when conflicting rows claim different mints—before mint filtering or owner-scoped totals are accumulated. Rows for the same mint must also agree on decimals within each snapshot and across pre/post snapshots when both sides contain rows. Missing/malformed owner, program, or amount metadata can no longer be silently skipped. **Remaining gap:** the RPC-reported program ID and owner are still transaction metadata, not an independently verified historical account-state proof of token-account program ownership/authority at the transaction slot; no current-state account lookup is accepted as a substitute for historical proof. Rows for distinct account indexes are still aggregated for owners with multiple token accounts. It checks the transaction metadata fee exists, but the returned proof does not include a verified cost breakdown.
- Coordinator confirmation now independently requires all three settlement attestations: `cpiVerification === true`, `semanticInstructionVerification === true`, and `routeVerification === "semantically-verified"`, in addition to matching finalized signature/owner/mint/amount fields. Missing or downgraded values reject confirmation and retain the open reservation; tests exercise each attestation independently. The current finalized settlement verifier deliberately returns both verification flags as `false`, so this gate remains closed until reviewed DEX/CPI semantic evidence is implemented.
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

## Follow-up review — CPI program identity boundary (2026-11-29)

Reviewed the exact pinned Jupiter V6 IDL source at
`jup-ag/instruction-parser` commit
`e6f77951377847c579112e6a16d8c17c5c092485` and compared it with
`trusted-live-evidence.mjs` at the PR #79 baseline
`2bf43b5ac2e7dccfa7579f06d205fcf30c53dcf1`.

### Confirmed boundary

- The local `skipV6SwapVariant()` decoder validates the payload shape for a bounded set of V6 swap enum variants. It does not map a decoded swap enum to an independently trusted DEX program ID.
- `inspectFinalizedInnerInstructions()` validates CPI instruction index/data shape and collects a sorted set of observed inner `programIds`. It does not associate each CPI invocation with a specific Jupiter route-plan step or prove that the observed program is the expected program for that swap variant.
- The V6 IDL defines the `Swap` enum and its variants, but that enum alone is not a trust registry for deployed DEX program IDs, deployed bytecode, pool ownership, or account privileges.
- The finalized trace currently requires one supported Jupiter parent route and checks its amounts/topology, but it does not decode every inner instruction's value-moving semantics or verify a complete invocation tree.
- Therefore neither an observed CPI program ID nor a Jupiter swap enum may be promoted to trusted DEX identity by itself.

### Registry admission requirements

A DEX program entry must remain rejected unless a reviewed, versioned evidence record binds all of the following:

1. Canonical program public key and expected loader owner.
2. ProgramData address (where applicable), deployment slot, and executable account state at a finalized context.
3. Upgrade authority status and an explicit policy for upgradeable programs; unknown or changed authority rejects.
4. Reviewed deployed program binary hash and independently reproducible/verified-build evidence where available. A source/IDL hash alone is not a deployed-binary identity proof.
5. Exact supported Jupiter swap enum variants and a reviewed mapping from each variant to the expected CPI program identity.
6. Pool account owner/program relationship and the required account roles, signer/writable privileges, authorities, mints, and destinations.
7. A reviewed decoder version and negative fixtures for unknown programs, changed binaries, altered pools, account substitution, aliasing, and privilege escalation.

No production DEX entries are approved by this review. Provider labels, route-plan labels, `ammKey`, and observed CPI program IDs are descriptive inputs only, not trust roots.

### Required implementation sequence

- First add a pure, fail-closed registry contract and tests with an empty approved registry. Unknown, missing, duplicate, stale, or incomplete evidence must reject.
- Add program/ProgramData evidence acquisition as a separate read-only component; never silently fall back to current account state when finalized historical evidence is required.
- Add variant-to-program and route-step-to-inner-invocation binding only after each mapping is independently reviewed.
- Add pool/account ownership and privilege verification before allowing any registry entry to become approved.
- Keep `cpiVerification=false`, `semanticInstructionVerification=false`, reservation blocked, and signing/submission disabled until the complete chain is proven.

This is a documentation-only security boundary update. It does not approve any DEX, change runtime behavior, enable execution, or claim CPI verification is complete.

### Pure registry contract added on PR #83

- Added `cpi-program-registry.mjs` with a pure evidence-shape evaluator. It rejects missing/malformed identity, loader, ProgramData, deployment slot, binary hash, swap-variant mapping, finalized-evidence, pool-ownership, account-privilege, and review fields.
- A structurally complete record returns `evidence-complete-unapproved`; it can never set `approved`, `cpiVerification`, or `semanticInstructionVerification` to true.
- `APPROVED_CPI_PROGRAM_REGISTRY` is intentionally empty. No production DEX has been approved.
- Added isolated unit tests for empty registry, malformed entries, missing review evidence, invalid upgrade policy, duplicate variants, upgrade-authority policy, and Base58 addresses that must decode to exactly 32 bytes.
- This module is not wired into transaction parsing, settlement, coordinator, reservation, signing, or submission. It is a guardrail contract only, not proof of on-chain program/pool state.
- Public-key shape validation decodes Base58 and requires exactly 32 bytes; regex length alone is not treated as address validation.
- Exact-head CI for the current PR #83 head must pass before this code is considered validated.

### Finalized CPI invocation stack metadata — PR #83 follow-up

- The finalized inner-instruction trace now checks Solana `stackHeight` metadata when the RPC response supplies it. A group with a mixture of present and missing stack heights is rejected; supplied heights must be integers from 2 through 16, and the first observed CPI must be at depth 2 with no subsequent jump deeper by more than one level.
- Every inner-instruction group must supply `stackHeight` on every instruction. A group with all heights absent or a mixture of present/missing heights is rejected. Heights must be integers from 2 through 16, the first observed CPI must be at depth 2, and no subsequent instruction may jump deeper by more than one level. Therefore a returned trace has complete stack-height metadata; this flag is a structural assertion, not cryptographic evidence.
- This is a consistency check over RPC-reported depth values, not cryptographic evidence and not a complete reconstruction of every invocation edge. It does not bind individual Jupiter route-plan steps to DEX CPI calls, authenticate deployed DEX binaries, establish pool ownership, or verify all account privileges and value-moving effects. The CPI and semantic verification flags therefore remain false.
- Tests cover a valid nested depth sequence and reject a depth jump from 2 to 4. This change does not enable signing, submission, reservations, funded Devnet activity, or Mainnet trading.

### Finalized native lamport balance input validation — PR #83 follow-up

- Settlement verification now rejects any native pre/post balance entry that is negative, fractional, non-finite, or outside JavaScript's safe-integer range. The RPC JSON numeric representation must be exact before it can be used by future native SOL outflow and fee reconciliation logic.
- Regression tests cover both a negative balance and a value above `Number.MAX_SAFE_INTEGER`. Existing settlement checks still validate that both arrays exactly match the resolved static + address-lookup account-key count.
- This closes an input-integrity gap only. Native SOL outflow attribution, rent/tip/priority-fee decomposition, and full economic reconciliation remain unimplemented; CPI and semantic verification remain false.

### CPI registry nested-array hardening — PR #83 follow-up

- The evidence evaluator now inspects the supported swap-variant list through own property descriptors and builds a sanitized snapshot. Sparse arrays, accessor-backed elements, array subclasses, and extra own properties reject without invoking untrusted getters.
- Variant arrays are bounded to 64 entries and must contain unique, non-empty strings. This is evidence-input hardening only; the approved production registry remains empty and all CPI/semantic verification flags remain false.


### Finalized ALT descriptor and Jupiter route-decoder input hardening — PR #83 follow-up

- Finalized transaction account-key resolution rejects loaded writable/readonly addresses when the message has no lookup-table descriptors. When descriptors exist, lookup-table identities must be unique, index arrays must be dense and contain only integer indexes in the byte range, descriptor counts must match the RPC-loaded writable/readonly arrays, and the final static + loaded key list must contain only canonical, unique public keys.
- Regression tests exercise orphaned loaded addresses and sparse writable/readonly lookup-index arrays. This is metadata-shape validation; it does not independently fetch or authenticate the lookup-table account state for a historical transaction.
- The exported Jupiter V6 exact-in route decoder now bounds instruction data to 16,384 base64 characters and account metadata to 256 entries. It rejects sparse account arrays, non-canonical account public keys, and non-boolean signer/writable flags before route account-role checks.
- Regression tests cover invalid account addresses, sparse account arrays, and oversized decoder input.
- These changes harden untrusted RPC/decoder input only. They do not map swap variants to trusted deployed DEX programs, prove CPI value-flow semantics, verify pool ownership or binary identity, or change the fail-closed reservation/signing/submission boundary. `cpiVerification` and `semanticInstructionVerification` remain false; the production DEX registry remains empty.


### Coordinator fail-closed gate audit — 2026-11-29

Reviewed `live-trade-coordinator.mjs` on the current PR #83 branch after the finalized CPI/ALT input-hardening changes.

- Reservation requires trusted server-fetched risk evidence for the exact output mint, every expected risk check to be true, and an explicit `sellRoute.semanticInstructionVerification === true` plus `routeVerification === "semantically-verified"` attestation. The current trusted evidence implementation does not provide that completed semantic attestation, so reservation remains blocked.
- Reservation also requires fresh quote/risk timestamps, a reviewed priority-fee cap, internally supplied compute-budget/all-in cost evidence, and the configured per-trade, daily-spend, and open-position limits. Browser-supplied quote/risk/cost claims are not used as authority.
- Confirmation requires a finalized settlement proof bound to the reserved mints, amounts, owner, and signature, plus an independently verified all-in fee/outflow breakdown matching the reservation. The current finalized settlement verifier deliberately returns no cost breakdown and keeps CPI/semantic flags false, so confirmation cannot pass this complete gate yet.
- Failure and close transitions explicitly remain disabled because independent non-submission/exit proofs are not implemented. The coordinator does not build, sign, or submit transactions.
- This was a code-review/documentation update only. It does not change coordinator behavior, authorize a reservation, enable execution, approve a DEX, or make the bot live-ready.


### CPI registry loader and ProgramData consistency — PR #83 follow-up

- The pure evidence evaluator now recognizes only the documented BPF Loader v1, BPF Loader v2, and BPF Upgradeable Loader owner IDs. Unknown loader owners reject.
- Upgradeable-loader evidence must provide a canonical ProgramData address distinct from the Program account address. The ProgramData address cannot be replaced with the `not-applicable` sentinel.
- Legacy non-upgradeable BPF loader evidence must use `not-applicable` for ProgramData and `immutable-only` upgrade policy. It rejects pinned-authority claims and any ProgramData address.
- Regression tests cover loader/ProgramData mismatches, unknown loader IDs, and Program/ProgramData address aliasing.
- A separate read-only `solana-programdata-evidence.mjs` component now derives the canonical upgradeable-loader ProgramData PDA from the Program ID, fetches Program and ProgramData together with `getMultipleAccounts` at `finalized`, validates loader ownership/executable flags and both loader state tags, checks the embedded ProgramData pointer, deployment slot, and optional pinned upgrade-authority policy, and returns a bounded SHA-256 digest of the post-metadata ProgramData payload. The ProgramData parser preserves the loader's fixed 45-byte metadata offset for both `None` and `Some` upgrade-authority states; the 32-byte authority region remains reserved when the option is `None`. This digest is explicitly **not** a deployed ELF identity/reproducible-build proof (`binaryIdentityVerified: false`); current finalized account data is not a substitute for historical state proofs beyond the deployment-slot guard. RPC evidence is read-only. No registry entry is approved; CPI/semantic verification, reservations, signing, and submission remain disabled.


### Finalized ALT and ProgramData account metadata hardening — PR #83 follow-up

- The finalized ALT resolver now requires each lookup-table RPC account to be a non-executable account with a positive safe-integer lamport balance, the expected ALT program owner, and exactly the two-element base64 data tuple. Executable, zero/invalid-balance, and extra-field account records reject before decoding.
- Regression tests cover executable ALT accounts, invalid lamport metadata, and malformed data tuple length.
- The ProgramData parser preserves the fixed 45-byte metadata offset and ignores the reserved authority bytes when the upgrade-authority option is `None`, matching the loader's documented layout.
- These are RPC account-input integrity checks only. They do not establish historical ALT state, authenticate DEX binaries, prove pool ownership, or verify CPI semantics. CPI/semantic flags remain false; no DEX registry entry is approved, and signing/submission remain disabled.


### Bounded finalized native-fee evidence — PR #83 follow-up

- The finalized settlement verifier now exposes the exact RPC-reported transaction fee (which may include both base and prioritization components) and the signed native lamport balance delta for the pinned fee payer, using integer-safe balance inputs. It also reports the fee-payer delta after adding back the reported transaction fee; this is a diagnostic decomposition, not an attribution of rent, priority fees, tips, or swap value flows.
- The verifier explicitly returns `nativeCostReconciliationComplete: false` and `allInCostsVerified: false`. It does not infer priority fees, rent, tips, or total native outflow from the fee-payer balance delta.
- Regression tests assert the reported transaction fee, optional compute-unit usage, and signed delta values and ensure the incomplete-reconciliation flags remain false. The coordinator's existing all-in cost and semantic-CPI gates remain closed; this evidence does not authorize settlement, signing, submission, or trading.


### Explicit all-in cost attestation at settlement — PR #83 follow-up

- The coordinator confirmation gate now requires both `nativeCostReconciliationComplete === true` and `allInCostsVerified === true` from the independent finalized-transaction verifier before it will compare and accept the detailed fee/outflow fields reserved earlier.
- A verifier that merely supplies a cost-shaped object, but does not explicitly attest complete native-cost reconciliation, is rejected. Regression coverage proves that a matching-looking breakdown with both attestations false cannot confirm a reservation.
- The production settlement verifier currently returns both attestations as false, so this additional gate preserves fail-closed behavior. Test-only fixtures explicitly mark their synthetic verifier output as complete where a positive coordinator path is being exercised; this is not production evidence.

### Independent native-cost attestation regression coverage — PR #83 follow-up

- Confirmation tests now exercise each required settlement attestation independently: a false `nativeCostReconciliationComplete` is rejected even when `allInCostsVerified` is true, and a false `allInCostsVerified` is rejected even when `nativeCostReconciliationComplete` is true.
- Both negative cases use a matching-looking synthetic cost breakdown and assert that confirmation returns a conflict while the reservation remains pending/open and continues to count against spend and position limits.
- These are test-fixture assertions of the coordinator's fail-closed contract only. The production finalized verifier still returns both flags as false; no all-in native-cost proof or live execution capability is claimed.

### Positive ProgramData deployment-slot evidence — PR #83 follow-up

- The CPI registry evidence-shape validator now rejects deployment slot zero. The finalized Upgradeable Loader ProgramData reader already requires a positive deployment slot, so the registry boundary now matches the on-chain evidence parser instead of accepting an impossible zero-slot claim as evidence-complete.
- Regression coverage includes zero, negative, and unsafe-integer deployment slots. This remains evidence-shape validation only: no registry entry is approved and CPI/semantic verification remains false.

### Jupiter V6 swap-enum decoder snapshot regression — PR #83 follow-up

- The Jupiter V6 route decoder's swap-enum ordinals and variant payload lengths are regression-tested against the pinned public IDL snapshot at [jup-ag/instruction-parser commit e6f77951377847c579112e6a16d8c17c5c092485](https://github.com/jup-ag/instruction-parser/blob/e6f77951377847c579112e6a16d8c17c5c092485/src/idl/jupiter.ts).
- The regression exercises all 62 enum ordinals (0–61), including parameterized variants and the WhirlpoolSwapV2 remaining-account option, and verifies that ordinal 62 is rejected.
- This pins instruction-byte parsing to a reproducible IDL snapshot. Additional malformed-payload regression cases reject invalid boolean and side enums, invalid WhirlpoolSwapV2 option tags, oversized remaining-account slice counts, zero-length slices, and malformed slice account types.
- This does not map a swap enum to a trusted deployed DEX program, verify pool ownership or account privileges, establish binary identity, or prove CPI value-flow semantics. CPI and semantic verification remain false.

### Jupiter route-plan AMM metadata trust boundary — PR #83 follow-up

- A regression test supplies a syntactically valid `ammKey` and provider label in the Jupiter `/build` route plan. The parser retains the AMM key only as untrusted route metadata and discards the provider label; the result remains `build-envelope-only`, with `semanticInstructionVerification: false` and no CPI-verification approval claim.
- Provider-supplied AMM keys and labels are not proof of the invoked executable program, its deployed binary identity, or the pool account owner. They must not populate or approve the CPI registry. The production registry remains empty.

### PR #109 latest ProgramData parser hardening — 2026-11-30

- Follow-up commit `dd3a15f748ed2af395d58e7f574b1d90797ba81a` fixes the upgradeable-loader ProgramData parser to use the fixed 45-byte metadata region for both immutable (`None`) and upgrade-authority (`Some`) states.
- Subsequent cross-check against the loader-v3 state layout confirmed that bytes `[13,45)` are ignored when the authority option is `None`; they must not be interpreted as authority data or used to reject an otherwise valid account. Commit `4cd0a2ff443c687cb05ad53e9f86fba08ae75710` aligns the parser with that behavior and adds a regression fixture using nonzero reserved bytes while verifying that the binary hash still starts at offset 45. This correction is based on the loader's fixed metadata layout; it does not establish deployed-binary identity or approve a DEX.
- Exact-head checks for `dd3a15f748ed2af395d58e7f574b1d90797ba81a`: Node tests, Cloudflare Worker build validation (build only; no deploy), and Devnet read-only validation all passed. Funded Devnet lifecycle was skipped because no explicit opt-in was supplied.
- Deno Deploy remains failed because the Deno organization is suspended pending billing resolution; this is an external deployment-account blocker, not a passing check and not a code validation result.
- PR #109 remains open and Draft. No merge, production deployment, mainnet trading/signing/submission, or Cloudflare live-state changes were performed. The production DEX registry remains empty; CPI and semantic instruction verification remain false.


## Current PR #109 snapshot correction — 2026-11-30

This section supersedes stale "current integration" wording in the historical architecture notes above. Earlier PR #79/#83 snapshots and their CI results remain historical and must not be attributed to the current PR #109 head.

- Reviewed branch: `security/jupiter-build-route-probe`.
- Reviewed source SHA: `b6cfa782529d14faf76160c3bd8007356ba6fbcb`.
- At this snapshot, `fetchTrustedSellRoute()` calls Jupiter Swap API V2 `/build` with the pinned bot wallet as taker and validates the returned build envelope. It records instruction/program observations only; it returns `semanticInstructionVerification: false`, `cpiVerification: false`, and `routeVerification: "build-envelope-only"`.
- The separate `getJupiterOrder()` client remains in `live-trading.mjs`; its presence does not mean the sell-route risk probe still uses `/order`. The old architecture bullet saying the current integration still calls `/order` describes an earlier snapshot and is not current for the sell-route probe.
- Finalized settlement validates the signature/finality, fee-payer identity, resolved account-key/native-balance array shape, owner-scoped token deltas, CPI trace structure, and that the reported transaction fee does not exceed the fee payer's pre-transaction balance. It reports the total transaction fee, optional compute-unit usage, and signed fee-payer native delta only.
- `nativeCostReconciliationComplete`, `allInCostsVerified`, `cpiVerification`, and `semanticInstructionVerification` remain `false`. Priority fees, tips, rent/refunds, all native transfers, DEX binary identity, pool/RPC provenance, and CPI account-role/value-flow semantics are not fully proven.
- `APPROVED_CPI_PROGRAM_REGISTRY` remains empty. `executeLiveOrder()` still throws before signing or submission. Reservation and settlement gates remain fail-closed.
- Exact-head GitHub Actions check-runs query for `b6cfa782529d14faf76160c3bd8007356ba6fbcb`: **0**. Exact-head PR workflow-runs query: **0**. The only combined commit status returned is the separate Deno Deploy billing-suspension failure; it is not a passing or failing Node/Worker/Devnet test result.
- Required validation before treating this snapshot as CI-verified: Node tests, Cloudflare Worker build-only validation, and Devnet read-only preflight against the current source snapshot. Funded Devnet lifecycle remains opt-in only.

PR #109 remains Open and Draft. No merge, production deployment, signing, submission, Mainnet activation, or Cloudflare/live-state mutation is authorized by this review.


## Current PR #109 follow-up — Jupiter API credential redirect hardening — 2026-11-30

- Source snapshot reviewed before this documentation correction: `fe9e027a4044082aed96ba0d7e17f7d4a192a178` on `security/jupiter-build-route-probe`.
- The standalone `getJupiterBuild()` and `getJupiterOrder()` clients in `live-trading.mjs` send `x-api-key` through `fetchJupiterJson()`, which forces Fetch `redirect: "error"` after spreading request options and rejects responses marked `redirected === true`. The primary sell-route probe in `trusted-live-evidence.mjs` uses the separate shared `fetchJson()` helper; that helper independently enforces the same redirect policy and response check for its Jupiter `/build` request.
- `tests/live-trading.test.mjs` exercises redirect rejection and policy enforcement for both standalone clients. `tests/trusted-live-evidence.test.mjs` covers redirect rejection in the shared `fetchJson()` path and now explicitly asserts that the primary Jupiter `/build` request sets `redirect: "error"` and carries the expected API-key header to the fixed Jupiter URL. These tests verify credential/transport boundaries only; they do not verify route semantics or enable trading.
- CI provenance correction: the latest visible Node, Cloudflare Worker build-only, and Devnet read-only PR runs (#2661, #2155, and #2230) started at `2026-11-30T13:26:03Z`. The redirect regression commit `fdd8a6ec88da71d372d2def6f8f3fa5b2df55f06` was created at `2026-11-30T20:35:06Z`, and the follow-up route-probe assertion commit `fe9e027a4044082aed96ba0d7e17f7d4a192a178` followed it. Those earlier runs do **not** validate either commit. Exact-head CI must be queried again for the latest branch SHA; do not infer current-head validation from historical runs.
- External Deno Deploy status remains a separate billing-suspension failure and is not a Node, Worker-build, or Devnet test result.
- Required before this snapshot can be called validated: fresh Node tests, Cloudflare Worker build-only validation (no deploy), and Devnet read-only preflight for the updated PR head. Funded Devnet lifecycle remains disabled unless explicitly opted into through its separate workflow input.
- Safety boundary remains unchanged: `APPROVED_CPI_PROGRAM_REGISTRY` is empty; `semanticInstructionVerification` and `cpiVerification` remain false; `sellRouteAvailable` remains false; reservations remain blocked; `executeLiveOrder()` throws before signing or submission. No merge, production deployment, Mainnet activation, signing, transaction submission, or Cloudflare/live-state mutation is part of this work.

PR #109 remains Open and Draft.

## Additional fail-closed evidence gates — 2026-11-30

- **Holder concentration snapshot:** Alchemy `getTokenAccounts` pagination can provide a complete set of pages, but the provider response does not bind every page to one shared finalized Solana context slot. Supply reconciliation and duplicate-account checks do not prove that rows fetched at different times form one coherent ownership snapshot. The trusted evidence now distinguishes `holderCensusComplete: true` from `holderCensusSnapshotVerified: false`; `holderConcentrationSafe` remains false until a slot-pinned, independently verifiable census source is implemented. A low calculated concentration must not bypass this missing snapshot proof.
- **Finalized signature-status binding:** `verifyFinalizedJupiterSettlement()` now requires `getSignatureStatuses` to return a positive safe-integer `slot` exactly matching `getTransaction.slot`. Missing or mismatched status slots reject settlement evidence.
- These changes add input/evidence-integrity checks only. They do not establish DEX binary identity, CPI authority, semantic instruction/value-flow verification, priority-fee/rent/tip classification, or all-in native-cost reconciliation. `APPROVED_CPI_PROGRAM_REGISTRY` remains empty; `cpiVerification`, `semanticInstructionVerification`, `nativeCostReconciliationComplete`, and `allInCostsVerified` remain false. Reservations, signing, submission, and Mainnet activation remain blocked.
- Exact reviewed PR head at this note: `2d95dddf325ddb730adbeaf9a91fedae62660798`. Exact-head GitHub Actions workflow-runs and combined-status queries returned no results; no tests are claimed as passing for this head. PR #109 remains Open and Draft. No merge, deployment, signing, transaction submission, or live-state mutation was performed.

## PR #109 follow-up — ProgramData payload hash and CPI registry boundary — 2026-12-01

- Reviewed source branch: `security/jupiter-build-route-probe`; latest reviewed source SHA: `4653e7a6d6973336cee9e863d90e3791890fe15a`.
- The ProgramData observers expose `programDataPayloadSha256`: SHA-256 over the complete post-metadata ProgramData payload, including trailing account-capacity padding. This value is **not** an ELF-only digest, reproducible-build identity, or binary approval.
- The CPI registry's `deployedBinarySha256` field remains a distinct requirement for an independently extracted/reviewed deployed ELF digest. Never copy `programDataPayloadSha256` into that field or treat the two values as interchangeable. The registry remains empty and its evaluators always return `approved: false`, `cpiVerification: false`, and `semanticInstructionVerification: false`.
- The ZIP-215 curve check for ProgramData PDA derivation now reuses the Solana-compatible implementation already used by the Raydium PDA code. Regression coverage includes the sign-bit-set encoding for the zero x-coordinate.
- The ProgramData binary-observation regression tests now assert the payload-hash field and include trailing padding in the expected digest. No local or remote test execution is claimed for this source SHA.
- Exact-head PR workflow-runs query returned 0 runs. The only combined status is the Deno Deploy billing-suspension failure; it is not Node test, Worker build, or Devnet validation.
- PR #109 remains Open and Draft. No merge, production deployment, Mainnet trading/signing/submission, or Cloudflare/live-state mutation was performed.


## ProgramData RPC redirect rejection — 2026-12-01

- A focused cross-path audit found that the standalone `fetchFinalizedUpgradeableProgramEvidence()` helper did not set Fetch `redirect: "error"`, despite the shared trusted-evidence RPC paths already enforcing redirect rejection.
- The ProgramData `getMultipleAccounts` request now explicitly sets `redirect: "error"`. Its mock RPC helper asserts this option for every call, and a dedicated regression case verifies that a redirect rejection is propagated rather than consuming redirected account evidence.
- This closes a transport-policy inconsistency only. It does not authenticate the RPC provider, prove historical ProgramData identity, establish an ELF-only digest, or approve any DEX. `programDataPayloadSha256` remains distinct from the CPI registry's independently reviewed `deployedBinarySha256` requirement.
- Exact-head tests have not been executed or claimed as passing. PR #109 remains Open and Draft; no merge, production deployment, Mainnet signing/submission, or Cloudflare/live-state mutation was performed.

## ProgramData redirected-response defense in depth — 2026-12-01

- In addition to setting Fetch `redirect: "error"`, the finalized ProgramData RPC helper now rejects a response object with `redirected === true`. This covers injected/custom Fetch implementations that may ignore the redirect option.
- Regression coverage checks both the request's redirect policy and rejection of an already-resolved redirected response.
- This remains transport hardening only; RPC provider authentication, independently verified finality, reviewed ELF identity, DEX CPI semantics, and complete native-cost reconciliation remain open blockers.
- Exact-head test execution has not been performed or claimed. PR #109 remains Open and Draft; no merge, production deployment, Mainnet signing/submission, or Cloudflare/live-state mutation was performed.

- The redirected-response regression mock now defines the Fetch `redirected` property with `Object.defineProperty`, avoiding assignment to the platform's getter-only Response property. This is a test-fixture correction, not a production behavior change.


## PR #109 follow-up — observation-only native System transfer inventory — 2026-12-01

- Finalized settlement CPI evidence now exposes a frozen `nativeTransferObservations` inventory for decoded System Program `Transfer` instructions found in outer instructions and observed inner CPI traces.
- Each row retains its outer instruction index, CPI invocation/parent where applicable, source/destination account keys only when the minimum account layout is present, and the exact decoded lamport amount. A recognized transfer with insufficient account metas remains visible but has null source/destination fields.
- The inventory is explicitly scoped to `recognized-system-transfer-instructions-only` and `nativeTransferObservationsComplete: false`. It is not a complete native outflow ledger: System Program variants other than the currently decoded transfer, unknown/custom program behavior, account ownership/authority, rent/refunds, compute-budget pricing, tips, and CPI value-flow semantics remain unresolved.
- This is an observation aid only. It does not calculate priority fees, rent, tips, total fees, or all-in cost; it does not set `nativeCostReconciliationComplete` or `allInCostsVerified` true, does not alter coordinator gates, and does not enable reservation, signing, submission, or trading.
- Added regression coverage for outer and CPI transfer rows, insufficient account layouts, ignored unrecognized instructions, frozen output, and invalid inputs. Tests have not yet been executed for the new head; exact-head CI is required.
- PR #109 remains Open and Draft. No merge, deployment, funded Devnet activity, Mainnet activation, or Cloudflare/live-state mutation was performed.


### Native transfer observation input hardening — 2026-12-01

- The observation collector now independently requires the recognized System Program ID, a canonical unsigned-u64 lamport string (including zero), and a well-formed account-layout flag before retaining a decoded transfer.
- Source and destination are emitted only when both account keys are canonical 32-byte public keys and the decoder reports the minimum two-account layout. Malformed recognized transfer evidence rejects; insufficient account layouts remain visible with null endpoints.
- Regression tests now cover malformed amount/program binding in addition to outer/CPI inventory and incomplete account layouts. The collector remains an observation-only helper and does not mark the overall transfer inventory complete.


### Compute Budget observation inventory — 2026-12-01

- Finalized outer and CPI instruction evidence now includes recognized Compute Budget settings: `SetComputeUnitLimit`, `SetComputeUnitPrice`, `SetLoadedAccountsDataSizeLimit`, and `RequestHeapFrame`.
- The inventory preserves each instruction's scope/index and raw parameter value. It is explicitly `recognized-compute-budget-instructions-only`, with `computeBudgetObservationsComplete: false`.
- Duplicate instruction precedence, effective runtime settings, transaction-level config reconciliation, prioritization-fee rounding, and fee-payer settlement are not resolved by this observation layer. In particular, the presence of a micro-lamports-per-CU price is not itself a verified priority-fee amount.
- No priority fee, all-in cost, or spend limit is calculated or approved. Existing native-cost reconciliation flags and coordinator fail-closed gates remain unchanged.
- Regression tests cover all four exact wire layouts (including u64 priority-price decoding beyond JavaScript's safe-integer range), unknown/truncated layouts, outer/CPI scoping, zero price preservation, malformed values, and wrong-program binding. Tests have not been run on this commit until exact-head CI reports results.


### Native System CreateAccount funding observations — 2026-12-01

- Finalized instruction evidence now recognizes the fixed 52-byte System Program `CreateAccount` wire layout and records its lamport funding amount, allocated data-space size, assigned owner program, outer/CPI scope, and the new-account key when the two-account minimum is present.
- The inventory is explicitly limited to recognized `CreateAccount` instructions. It does not classify the lamports as rent, prove rent exemption, identify later closes/refunds, or cover `CreateAccountWithSeed`, `TransferWithSeed`, nonce operations, or program-specific account funding.
- Incomplete account layouts remain observable with a null new-account key. Program/account roles and economic meaning are not verified.
- `nativeAccountCreationObservationsComplete` remains false. No rent total, refund netting, tip classification, native-cost reconciliation, or all-in cost approval is produced.
- Regression tests cover the fixed wire layout, truncated/invalid inputs, outer/CPI scope, incomplete account layouts, and wrong-program binding. They have not been executed by GitHub Actions on the current head.


### Seeded System Program native funding observations — 2026-12-01

- Added observation-only decoding for System Program `CreateAccountWithSeed` (variant 3) and `TransferWithSeed` (variant 11), using their fixed bincode field order and exact payload lengths.
- Seed strings are limited to 32 UTF-8 bytes and decoded with strict UTF-8 validation. Lamport values are retained as exact decimal u64 strings; the associated owner/base keys and outer/CPI account scope are preserved.
- `CreateAccountWithSeed` rows record the created account when the minimum account layout is present. `TransferWithSeed` rows record source, base, and destination only when all three account positions are present.
- This is not proof of signer authority, source ownership, account derivation, economic payer, rent exemption, refund, or tip semantics. The inventory does not cover all System Program variants or custom-program SOL movement.
- `seededNativeObservationsComplete` remains false. No rent totals, refund netting, fee reconciliation, or all-in cost approval are produced.
- Regression coverage includes both wire layouts, malformed/truncated payloads, oversized seeds, outer/CPI scope, and incomplete account layouts. Exact-head CI has not yet executed these tests.


### SPL Token CloseAccount observations — 2026-12-01

- Correction: the System Program does not define a `CloseAccount` instruction. System enum variant 9 is `AllocateWithSeed`; the previous System Program CloseAccount interpretation was incorrect and has been removed.
- Added observation-only recognition of the one-byte SPL Token / Token-2022 `CloseAccount` instruction tag (`9`).
- The inventory records the closed token account, lamport destination, and close-authority account positions when the minimum three-account layout is present, preserving outer/CPI scope and the token program identity.
- This does not prove close-authority validity, token-account ownership, the amount of lamports reclaimed, or that the destination's net balance increase is wholly rent refund.
- `tokenCloseObservationsComplete` remains false. Finalized native balance reconciliation is still required; no refund netting, tip, priority fee, or all-in cost is approved.
- Regression tests cover classic SPL Token and Token-2022 observations, outer/CPI scope, incomplete account layouts, immutable results, and wrong-program binding. They have not been executed by exact-head CI.


### Finalized transaction fee evidence clarification — 2026-12-01

- Corrected terminology: Solana `getTransaction.meta.fee` is the transaction's total charged fee, not a base-fee-only field. The settlement proof now exposes it as `transactionFeeLamports`; the misleading `baseFeeLamports` output name was removed.
- When present, `meta.computeUnitsConsumed` is validated as a non-negative safe integer and exposed as a raw observation. Missing compute-unit usage remains null; malformed values fail closed.
- `feeBreakdownVerified` remains false. The verifier does not infer the priority-fee component from compute-unit price/limit observations, nor does it claim a base/priority split.
- The signed fee-payer native delta remains a separate observation. Adding the total transaction fee back is only an arithmetic diagnostic and does not classify rent refunds, tips, swap transfers, or other outflows.
- Native cost reconciliation and all-in cost verification remain false.


### Compute Budget scope correction — 2026-12-01

- Compute Budget instructions are transaction-level configuration. The evidence inventory continues to retain any recognized CPI-shaped records for audit, but now explicitly marks them `effectiveTransactionConfigCandidate: false`.
- Only recognized outer/top-level Compute Budget instructions are marked as candidates for transaction configuration. This flag is observational and does not assert runtime acceptance, uniqueness, effective-setting precedence, or a verified priority fee.
- Duplicate top-level settings are now detected by instruction type and conservatively disqualified as candidates; runtime rejection/acceptance semantics are still not asserted. Absent settings/defaults, requested versus consumed compute units, and the exact base/priority fee decomposition remain unresolved. No fee estimate is promoted to verified cost.
- Regression coverage now asserts that top-level observations are candidates while CPI observations are not.


### Duplicate Compute Budget setting guard — 2026-12-01

- The observation collector now counts recognized top-level settings by instruction type. If a type appears more than once, every matching row is marked `duplicateTopLevelSetting: true` and none is marked as an effective transaction-configuration candidate.
- Unique top-level instructions remain candidates only; CPI observations are retained for audit but never candidates.
- This is a conservative evidence filter, not a claim about runtime duplicate-instruction error handling or proof that a setting was accepted. No effective compute-unit price/limit or priority fee is derived.
- Regression tests cover repeated `SetComputeUnitPrice` entries and ensure neither duplicate is promoted.


### Priority-fee proof boundary — 2026-12-01

- Finalized settlement evidence now explicitly returns `computeBudgetConfigurationVerified: false`, `priorityFeeLamports: null`, and `priorityFeeVerified: false`.
- `meta.computeUnitsConsumed` remains an observed execution result only; it is not the requested compute-unit limit and is not used to derive a priority fee.
- The total RPC-reported `transactionFeeLamports` remains available as a distinct observation. No base/priority split or all-in cost claim is made.
- Regression tests assert these unresolved values both when compute-unit usage is absent and when a valid consumed-unit count is present.


### Compute Budget decoder wire-layout regression coverage — 2026-12-01

- Added regression coverage for the four recognized fixed-width variants: heap frame, compute-unit limit, compute-unit price, and loaded-account-data-size limit.
- Tests exercise maximum u32 and u64 decoding (with u64 preserved as a decimal string), exact payload lengths, truncated and trailing-byte rejection, unknown tags, invalid base58, and frozen decoder output.
- This validates the local byte-layout decoder only. It does not establish runtime acceptance, legal value ranges, effective transaction configuration, or priority-fee calculation.

### Transaction-version-aware Compute Budget evidence — 2026-12-01

- Finalized transaction evidence now passes the RPC-reported transaction version into the Compute Budget observation collector.
- Recognized top-level Compute Budget instructions are marked as effective-configuration candidates only for explicitly identified legacy or v0 transactions. CPI observations remain non-candidates, duplicate settings remain non-candidates, and unknown transaction versions fail closed.
- For v1 transactions, Compute Budget program instructions are retained only as no-op observations; they are not treated as configuration. The v1 direct priority-fee lamports value is not yet extracted from finalized RPC evidence, so `computeBudgetConfigurationVerified`, `priorityFeeLamports`, and `priorityFeeVerified` remain unresolved.
- Regression coverage includes legacy/v0, v1 no-op handling, unknown-version fail-closed behavior, CPI scoping, and duplicate settings. Exact-head CI execution is still required.
- This change is observation-only and does not alter trading, signing, submission, deployment, or live-state gates.

### Finalized V1 priority-fee extraction — 2026-12-01

- Finalized settlement now reads V1 priority fee only from the RPC-reported `message.transactionConfig.priorityFee` field. The value is an absolute lamport total; it is not multiplied by compute-unit limit and is not rounded.
- V1 configuration is marked verified only when the RPC config includes the priority-fee field (including explicit `null` for zero), a supported nonzero compute-unit limit, a supported nonzero loaded-account data limit, and a valid optional heap size.
- The fee amount is marked verified only when the finalized RPC total transaction fee is at least the configured priority fee plus the bot's minimum one-signature base fee. Missing/malformed V1 config remains unverified; an insufficient total fee does not pass the priority-fee check.
- `feeBreakdownVerified` remains false because additional precompile signature-verification fees are not yet fully reconciled. Legacy/v0 priority-fee derivation is handled separately below.
- Regression tests cover numeric and decimal-string RPC priority-fee values, missing config, and a total fee below the priority-fee-plus-minimum-base-fee threshold. Tests still require exact-head CI.
- The V1 settlement fixture also proves the precompile-aware minimum fee threshold: one Ed25519 precompile signature raises the observed base fee from 5,000 to 10,000 lamports; a total fee one lamport below base fee plus priority fee remains unverified.
- This is evidence-only accounting. It does not approve all-in costs or change any reservation, signing, submission, deployment, or trading gate.
- Finalized V1 messages are also rejected if they report address lookup table descriptors or loaded ALT addresses; V1 fixtures now use inline static account keys only.

### Legacy/v0 priority-fee derivation — 2026-12-01

- Finalized legacy/v0 settlement derives priority fee only when every top-level Compute Budget instruction is recognized and unique.
- When `SetComputeUnitPrice` is absent, the protocol default price is zero and the derived priority fee is zero. When a nonzero price is present, exactly one `SetComputeUnitLimit` is required.
- The calculation uses integer arithmetic and ceiling division: `(microLamportsPerCU × requestedComputeUnitLimit + 999,999) / 1,000,000`. It deliberately uses the requested CU limit, never `meta.computeUnitsConsumed`.
- Unknown Compute Budget instruction layouts, duplicate settings, missing required limits, or an insufficient total transaction fee leave priority-fee verification false. V1 continues to use the absolute `message.transactionConfig.priorityFee` field instead.
- Regression tests cover the default zero fee, a nonzero legacy/v0 fee with ceiling rounding, and a total fee too small to cover the derived amount plus the minimum base fee.
- Legacy/v0 `computeBudgetConfigurationVerified` is true only when every top-level Compute Budget instruction is recognized and unique, an explicit valid CU limit is present, and any explicit loaded-account-data/heap settings are valid. If the CU limit is omitted, its default depends on the top-level instruction mix and the full resource configuration remains unverified.
- The verifier counts top-level Ed25519, Secp256k1, and Secp256r1 precompile signatures from their fixed-width offset tables and includes them in the base-fee calculation (5,000 lamports per transaction signature or precompile signature). The parser requires the complete offset table but allows trailing signature/key/message payload bytes, as Solana's wire format requires; the one-byte padding field is treated as ignored rather than required to be zero; a zero-signature instruction is accepted only with its exact prefix length.
- `feeBreakdownVerified` becomes true only when the finalized RPC fee exactly equals the derived base fee plus priority fee. A larger fee may pass the minimum-fee check but does not pass exact reconciliation; malformed or unsupported precompile data keeps the fee proof closed.
- The output includes `priorityFeeSource: "legacy-v0-compute-budget"` when a value is derived, or `"v1-message-config"` for V1, plus `baseFeeLamports` and `precompileSignatureCount`. Regression fixtures cover exact V1 and legacy/v0 totals, an additional Ed25519 precompile signature, and a fee one lamport below the required total.

### Default legacy/v0 compute-unit limit and builtin classification — 2026-12-01
- Agave's `ComputeBudgetInstructionDetails` first parses and excludes Compute Budget instructions from its non-Compute-Budget instruction counter, but when no explicit CU limit is present its builtin-filter pass iterates the full top-level instruction stream, including Compute Budget program instructions. The default must therefore be based on the exact runtime builtin filter, not a simplified count that silently drops Compute Budget instructions.
- The finalized evidence now includes a bounded, ordered inventory of every top-level instruction program ID and per-program counts. Each entry is deliberately labeled `builtinClassification: unresolved`; the inventory is not a builtin allowlist and cannot derive a default CU limit. CPI invocations are not included in this top-level allocation inventory.

- Solana's default requested CU limit is not a fixed 200,000-CU value. When `SetComputeUnitLimit` is absent, Agave computes it from **top-level transaction instructions** and the runtime's builtin classification: `min(1,400,000, 3,000 × builtin instructions + 200,000 × non-builtin instructions)`, with migrating builtins counted as 3,000 or 200,000 according to whether their migration feature is active at that transaction's runtime feature set.
- The CPI trace is not a substitute for this count: inner/CPI invocations do not become additional top-level instruction allocations. `meta.computeUnitsConsumed` is actual consumption, not the requested/default limit.
- A program ID alone is insufficient to classify every instruction historically. Agave's builtin filter and migration feature set determine whether a migrating builtin receives the 3,000-CU builtin allocation or the 200,000-CU SBF allocation. This verifier does not currently possess an independently authenticated feature-set snapshot for the finalized transaction slot, so it deliberately does **not** synthesize a default CU limit from program IDs or current runtime assumptions. If the explicit limit is absent, `computeBudgetConfigurationVerified` remains false. A nonzero CU price therefore cannot be converted to a verified priority fee in that case.
- The absent `SetComputeUnitPrice` default is independently zero, so a zero priority fee can still be verified when every top-level Compute Budget instruction is recognized and unique, even while the default resource limit itself remains unresolved.
- Runtime clamp handling was aligned with Agave: an explicit `SetComputeUnitLimit` accepts its full `u32` request and the effective limit is clamped to 1,400,000 CUs; an explicit loaded-account-data-size limit must be nonzero `u32` and is clamped to 64 MiB. Priority-fee arithmetic uses the effective clamped CU limit. Regression coverage includes `u32::MAX` requests, clamped fee calculation, missing-limit/nonzero-price fail-closed behavior, and the independently verifiable zero-price case.
- References: [Solana Compute Budget documentation](https://solana.com/docs/core/fees/compute-budget) and [Agave Compute Budget instruction processing](https://github.com/anza-xyz/agave/blob/master/compute-budget-instruction/src/compute_budget_instruction_details.rs).

### Token-2022 withheld-fee lifecycle boundary — 2026-12-01

- The finalized instruction trace records recognized `TransferCheckedWithFee`, `HarvestWithheldTokensToMint`, `WithdrawWithheldTokensFromAccounts`, and `WithdrawWithheldTokensFromMint` instructions as structural observations only.
- The declared transfer fee is not proof of the fee actually charged or credited. Harvest/withdraw instruction presence and account-key positions do not establish withheld extension balances, authority, amount moved, or successful clearance.
- The evidence now exposes `token2022WithheldFeeLifecycleVerified: false` explicitly. No withheld amount is inferred from ordinary token amount deltas, and no lifecycle stage is promoted to verified.
- Completing this proof requires finalized, slot-consistent Token-2022 account/mint extension-state evidence before and after the transaction, validated account ownership/mint/authority roles, and instruction-to-state reconciliation across every relevant outer and CPI instruction. Until then, Token-2022 extension coverage, account balances, withheld-fee lifecycle, semantic instruction verification, and all-in native costs remain unverified.
- Regression coverage asserts the lifecycle flag remains false. Runtime tests and build validation still require GitHub Actions on the exact resulting commit.

### V1 priority-fee versus reservation cost-schema boundary — 2026-12-01

- Finalized V1 settlement reads the absolute lamport total from `message.transactionConfig.priorityFee`; it is not a micro-lamports-per-compute-unit price.
- The current coordinator reservation schema derives `maxPriorityFeeLamports` from `computeUnitPriceMicroLamports × computeUnitLimit` with ceiling division. It cannot faithfully represent a V1 absolute fee by substituting that amount into the per-CU price field.
- A regression test now verifies that a V1-style absolute fee cannot be smuggled into the legacy reservation schema: the reservation rejects when the declared absolute fee does not reconcile with the derived per-CU amount.
- Supporting V1 reservations requires a versioned cost schema that carries the fee source and absolute priority-fee amount, and independently validates that representation against the finalized V1 message. Until then, keep V1 all-in cost reservation/confirmation blocked; do not synthesize a per-CU price or loosen the arithmetic check.

### Explicit native all-in cost reconciliation blockers — 2026-12-01

- Finalized settlement evidence now returns a frozen `nativeCostReconciliationBlockers` list alongside the existing false completeness flags. This is diagnostic evidence only; it does not promote any cost or route verification flag.
- The current blockers identify: unverified base-fee rate; incomplete native transfer coverage; unverified System/ATA rent attribution; unverified Token-2022 withheld-fee lifecycle; incomplete semantic CPI/route value-flow verification; and unclassified tip/other native outflows.
- The observed transaction fee and residual base-fee arithmetic remain observations. They are not a complete all-in cost attestation, and account-balance deltas alone do not prove rent, tip, or other outflow semantics.
- Regression coverage asserts the exact blocker set is immutable and that `nativeCostReconciliationComplete` and `allInCostsVerified` remain false. Reservation and confirmation remain fail-closed.

### Native transfer endpoint alias rejection — 2026-12-01

- The native transfer-to-balance comparator now rejects any observed transfer whose source and destination resolve to the same public key. Previously, aggregating the debit and credit by public key could cancel the amount to a zero net movement and conceal an aliased/self-transfer observation.
- A regression fixture proves that a same-key transfer is rejected instead of being reported as a reconciled zero delta. Existing multiple-transfer aggregation for distinct endpoints remains observation-only; it does not make native-cost reconciliation complete.
- This hardening does not verify authority, instruction semantics, or rent/tip attribution. The all-in cost and semantic CPI gates remain false.

### Repeated native account-creation correlation guard — 2026-12-01

- The finalized native balance delta for a created account is now correlated to a funding observation only when exactly one recognized System CreateAccount observation names that account key in the transaction evidence set.
- If multiple creation observations name the same new-account key, each result reports `multiple-created-account-observations-ambiguous`, preserves the observed balance delta, and leaves `fundingResidualLamports` null. This avoids attributing one end-of-transaction balance delta independently to multiple creation events (including possible close/recreate sequences).
- Missing account keys remain uncorrelated. Rent debit, rent exemption, payer authority, and all-in native cost verification remain false; this is an ambiguity guard, not a rent proof.


### Production evidence-provider and coordinator contract audit — 2026-12-01

- Re-read the production `fetchTrustedLiveEvidence()` implementation, the `LiveTradeCoordinator.reserve()` path, and the coordinator's all-in cost validator together.
- The production provider currently returns only `{ quote, risk, passed }`. It does not return `costs`; the integration regression explicitly asserts that the returned evidence has no `costs` property.
- The reservation path requires a server-trusted cost record containing `computeUnitPriceMicroLamports`, `computeUnitLimit`, `maxPriorityFeeLamports`, `baseFeeLamports`, `tipLamports`, `rentLamports`, and `otherOutflowLamports`. It recomputes the priority fee with integer ceiling arithmetic and applies the configured fee cap. Missing evidence is rejected before a reservation is written.
- The finalized settlement verifier currently returns observation fields and explicit blockers, not this coordinator cost record. It keeps `nativeCostReconciliationComplete: false` and `allInCostsVerified: false`; the coordinator separately requires both attestations and an exact match to the reserved cost breakdown before confirmation.
- This means the production provider/coordinator integration is intentionally non-operational for live reservations today. The unit-test evidence factory supplies synthetic cost fields only to exercise coordinator validation; it is not production evidence and must not be reused as a provider implementation.
- A future reconciler must produce the cost record from one finalized transaction and bind every component to verified message configuration, instruction semantics, account roles, and exact per-account native balance deltas. It must account for fees, tips, rent funding, close/refund flows, wrapped-SOL funding/unwrapping, and unrelated inflows/outflows without double counting. Unknown or unclassified value-moving instructions must keep completeness false.
- Transaction-version compatibility is part of the contract: the current Jupiter sell-route probe pins version 0. The coordinator's current schema is a legacy/v0 micro-lamports-per-CU schema; finalized V1 carries an absolute `priorityFee` lamport value and cannot be represented by inventing a per-CU price. V1 reservation support requires an explicit versioned schema, or V1 must remain rejected.
- This integration audit does not resolve the independent holder-census snapshot or semantic CPI/program-identity blockers. The holder census is complete but not proven slot-coherent; Jupiter build evidence remains envelope-only. Neither reservation nor settlement gates may be relaxed.
- Static source/test inspection only. No runtime test pass is claimed. Keep PR Open and Draft; no merge, deployment, signing, submission, Mainnet activation, Cloudflare resource mutation, or live-state mutation.


### Wrapped-SOL native/token movement reconciliation blocker — 2026-12-01

- The finalized trace records recognized SPL Token and Token-2022 `SyncNative` instructions, but the observation deliberately leaves the native mint unverified, synchronized lamports unknown, and wrapped-SOL amount unverified.
- Native account lamport deltas and owner-scoped token balance deltas are separate evidence streams. Neither a `SyncNative` instruction nor a positive/negative lamport residual alone proves the amount wrapped, unwrapped, refunded, or spent by the swap.
- Added the explicit `wrapped-sol-funding-and-unwrapping-not-reconciled` native-cost blocker. This is diagnostic only; `nativeCostReconciliationComplete` and `allInCostsVerified` remain false.
- Completing this area requires identifying the exact native-mint token accounts and owners, validating token-program ownership and account state, correlating every native transfer/create/close/sync instruction with pre/post native and token balances, and distinguishing transaction-fee, rent, close-account, and swap movements without double counting. Any unclassified residual keeps the gate closed.
- Regression coverage asserts the new immutable blocker is present. No runtime test pass is claimed until GitHub Actions reports results for the exact resulting commit.


### Holder-census pagination and snapshot-coherence audit — 2026-12-01

- `fetchCompleteMintTokenAccounts()` reads Alchemy `getTokenAccounts` in numbered pages of 100, rejects malformed envelopes, non-empty indexing errors, duplicate account addresses, invalid owners/mints/amounts, and stops only on a page shorter than 100. The loop is capped at 100 pages; reaching the cap without a short page fails closed.
- The provider response consumed by this implementation has no shared finalized context slot attached to the page set. The separately fetched mint supply is not a substitute for a common slot: equal aggregate balances do not prove that every owner/account row was observed at one ledger state.
- `holderCensusComplete: true` therefore means pagination terminated and the aggregate positive account balances matched the fetched supply; it does not mean the census is slot-coherent or independently finalized.
- `holderCensusSnapshotVerified` is explicitly fixed to `false`, and `holderConcentrationSafe` requires that flag as well as the concentration threshold. The regression test checks that even a low concentration fails this gate when snapshot evidence is absent.
- No implementation change is made to weaken this gate. A future provider must return verifiable context/slot metadata for every page (or an equivalent reproducible snapshot), and the supply/account census must be pinned to that same slot before concentration can be trusted.


### Native Cost Reconciler — WSOL principal and evidence-provider boundary (2026-12-01)

- The native-cost helper models two distinct legs: (1) a verified SPL WSOL token-principal transfer between source and destination token accounts, and (2) a separate native-lamport funding transfer from the fee payer into the WSOL source account.
- These legs must not be conflated: an SPL Token transfer changes token-account data and does not itself move account lamports. The token-principal leg must be checked against independently verified token-account balance/value-flow evidence; the native funding leg is checked against finalized native lamport deltas. The WSOL source account reflects the funding deposit; a token transfer alone does not change native lamports on either token account.
- The token-principal evidence ID, WSOL mint, source/destination token accounts, owner, and exact reserved amount must match. Exactly one WSOL funding movement must originate from the pinned fee payer, target the principal source token account, and equal the reserved principal. Missing, duplicated, misdirected, or amount-mismatched legs reject reconciliation.
- The principal is counted once in all-in costs; native funding and token-principal legs are reconciliation evidence, not additional cost categories.
- Native balance/movement inventories are snapshotted from dense arrays and plain own-data records; sparse arrays, unexpected fields, accessor-backed rows, and non-rent movements carrying rent identifiers fail closed. Coverage attestations are read from own data descriptors only.
- The finalized settlement provider now publishes a frozen solana-native-cost-evidence/v1 hand-off containing signature/slot/fee-payer binding, finalized native balance deltas, and observed instruction categories. It explicitly sets verified: false, leaves principalEvidence, classifiedMovements, and coverage null, and carries the blocker list. It does not call the reconciler or manufacture trust flags.
- Regression tests cover the WSOL source/funding distinction, wrong owner/source/destination, missing or duplicate funding, and the observation-only provider contract. No production all-in cost is emitted.
- Independent CPI/program identity, token-account ownership and token-principal flow verification at the transaction slot, rent/close lifecycle proofs, base-fee rate proof, complete tip/other-outflow classification, and exact-head CI remain outstanding.
- The provider blocker list now separates `historical-token-account-state-at-transaction-slot-not-verified` from `wsol-principal-source-destination-flow-not-verified`. RPC pre/post token-balance rows are not account-state snapshots and cannot establish the token-account authority, mint/account initialization state, or exact principal transfer semantics at the transaction slot. Both blockers remain active; `semanticVerification`, principal evidence, classified movements, and coverage remain unset.
- The observation-only provider also exports recognized SPL Token/Token-2022 transfer rows with per-account pre/post token-balance records, explicitly retaining semanticVerification: false. Latest reviewed code/test head before this documentation update: c3005634220234a3fe4654ea738309d306fe3618. No runtime test pass is claimed.
- PR #109 remains Open and Draft. No merge, deployment, signing, submission, Mainnet activation, or live-state mutation.
### SPL transfer amount versus finalized token-balance delta observation — 2026-12-01

- The finalized evidence hand-off now compares each structurally decoded SPL Token or Token-2022 Transfer / TransferChecked amount with the corresponding source and destination account's RPC pre/post token-balance deltas.
- A match is reported only when both account rows are uniquely present on both sides, source and destination are distinct, mint/program/decimals remain consistent, token-account owner fields are stable across the transaction boundary, and the observed deltas equal exactly -amount and +amount.
- Missing or duplicate rows, changed owner/mint/program/decimals, malformed values, or aggregate deltas that do not equal the individual instruction amount produce a non-match observation. If another observed transfer instruction reuses either account index, the comparison is explicitly marked ambiguous and cannot match; aggregate transaction deltas cannot isolate the individual instruction amount.
- The result is explicitly scoped to RPC pre/post token-balance-delta observation and always carries verified: false. It does not establish token-account state/authority at the transaction slot, delegate or multisig authorization, CPI authorization, or semantic route value flow. semanticVerification, cpiVerification, principal evidence, classified movements, and all-in cost attestations remain false/unset.
- Regression coverage checks an exact TransferChecked source debit/destination credit, repeated instructions reusing the same token accounts, a destination delta one unit below the instruction amount, and a mismatched-mint negative case. These tests are added but are not claimed to have run until CI reports against the exact resulting commit.
- PR #109 remains Open and Draft. No merge, deployment, signing, submission, Mainnet activation, Cloudflare resource mutation, or live-state mutation.
### Historical token-account state evidence boundary — 2026-12-01

- A normal `getAccountInfo` or `getMultipleAccounts` request at `finalized` returns account state from the bank/context served by that RPC request; it does not reconstruct the account bytes as they existed at an earlier transaction slot.
- `minContextSlot` is a lower bound on the RPC context, not a request for an exact historical slot snapshot. A response context later than the transaction slot cannot be substituted for the transaction-slot state.
- Transaction `preTokenBalances` / `postTokenBalances` metadata can support the bounded balance-delta observations above, but it does not contain the full SPL Token / Token-2022 account data needed to establish initialized state, mint, token authority, delegate, delegated amount, native/close-authority fields, or extension state at the transaction slot.
- A concrete capture path is a validator Geyser stream plus a durable, independently audited account-history store. The Geyser interface exposes account updates with slot and raw account bytes; `ReplicaAccountInfoV2` adds the modifying transaction signature and monotonically increasing `write_version`, while `ReplicaTransactionInfoV2` supplies the transaction's index in the block. These fields can correlate an account write with the target transaction and order multiple writes, but Geyser callbacks alone are not a cryptographic proof or a guarantee that a particular operator captured every event. The store must attest uninterrupted startup-snapshot completion, account-update coverage, transaction notifications, rooted/finalized slot lineage, and retention for the requested slot.
- For each required token account, the verifier must reconstruct the state immediately before the target transaction from the latest complete prior account version, then apply all writes for that account attributed to the target transaction in `write_version` order to obtain its post-state. It must bind the target signature, finalized slot, block transaction index, account pubkey, account owner program, lamports, executable flag, rent epoch, raw data bytes, write versions, and capture provenance. Missing pre-state, missing update events, duplicate/conflicting writes, uncorrelated transaction signatures, slot gaps, unrooted forks, or ambiguous transaction ordering must fail closed. A transaction that does not write an account still requires a proven prior state and proof that no earlier write in the target transaction changed it.
- Deterministic replay is an alternative only if it starts from a verified prior bank/account state and replays the complete canonical transaction sequence through the target transaction, including all relevant account writes and runtime semantics; replaying only the target transaction or using a later snapshot is insufficient.
- The Solana Geyser plugin interface documents `ReplicaAccountInfoV2` transaction signatures and write versions, `ReplicaTransactionInfoV2` block indexes, and slot-tagged account updates; the upstream PostgreSQL plugin documents optional historical account auditing. These are implementation references for a capture architecture, not endorsements of any external archive provider or proof that this repository currently has such infrastructure.
- Do not treat a current finalized account snapshot, an RPC context slot greater than the transaction slot, a token-balance row, or a caller-supplied boolean as historical account-state proof. No such verifier is implemented in this step; the new blocker explicitly names the missing historical transaction-slot evidence.
- Regression coverage asserts that the historical-state blocker remains present and the provider remains observation-only. No semantic verification, principal evidence, or all-in cost completion is enabled.

### Historical token-account evidence contract — 2026-12-01

- Added `historical-token-account-state-evidence.mjs` with a strict, observation-only validator for a Geyser-derived evidence envelope. It binds the target transaction signature, slot, transaction index and blockhash; requires capture coverage/root fields and an empty declared gap list; validates unique token-account pubkeys and token-program account owners; checks SHA-256 digests of raw account data; and requires target-transaction writes to be strictly increasing by `write_version`.
- For each account, the envelope supplies a pre-transaction account state, all writes attributed to the exact target transaction, and a post-transaction state that must equal the final ordered write (or the unchanged pre-state when no target-transaction write is supplied). This is a structural consistency contract, not proof that the capture service actually observed every event.
- The validator always returns `verified: false`, including on structurally valid evidence. Capture coverage flags, provider identity, rooted-slot lineage, transaction-index correlation, and write-version provenance are caller-supplied and unauthenticated in this implementation. It is not wired into `verifyFinalizedJupiterSettlement`, the native-cost reconciler, principal evidence, or any live-trading path.
- Regression tests cover a structurally valid envelope, exact target transaction binding, capture gaps, incomplete startup snapshot, foreign-transaction writes, out-of-order writes, data digest tampering, duplicate accounts, post-state mismatch, and invalid token-program ownership. The fixture uses distinct canonical 32-byte account keys and separate transaction/root blockhash values. These tests are added but have not been executed locally or by exact-head CI.
- The next required component is a separately trusted capture-manifest authentication and completeness verifier, backed by a pinned operator identity and independently auditable rooted-slot/stream continuity. Until that exists, the evidence cannot clear `historical-token-account-state-at-transaction-slot-not-verified`.


### Historical evidence validator exception boundary — 2026-12-01

- Wrapped the structural historical-token-account evidence validator so exceptions raised by hostile Proxy traps or descriptor inspection are converted into a frozen rejection with reason `evidence-inspection-failed`, rather than escaping as an unhandled exception.
- Added regressions for throwing `getPrototypeOf` and `ownKeys` traps across the evidence and expected-transaction inputs.
- This is defensive error containment only. Proxy traps may still execute during JavaScript reflection; the wrapper does not authenticate capture manifests, prove Geyser stream completeness, establish rooted-slot lineage, or make the evidence trusted. `verified` remains false and the historical-state blocker remains active.
- Tests are added but are not claimed to have executed. Exact-head CI must validate the resulting commit.
- PR #109 remains Open and Draft. No merge, deployment, signing, submission, Mainnet activation, Cloudflare resource mutation, or live-state mutation.


### Explicit holder-census snapshot blocker output — 2026-12-02

- The trusted risk evidence now returns `holderCensusSnapshotStatus` and `holderCensusSnapshotBlocker` alongside the existing `holderCensusSnapshotVerified: false` flag.
- The status states that provider pagination has no shared finalized context slot; the blocker identifies that Alchemy `getTokenAccounts` pages do not share one finalized context slot.
- Regression assertions cover both the high-concentration and low-concentration fixtures. A low calculated concentration still cannot pass `holderConcentrationSafe` while the census lacks a coherent, independently verifiable snapshot.
- This is diagnostic transparency only. `holderCensusSnapshotVerified` remains false, holder concentration remains unsafe, and no risk/live-trading gate is relaxed. A future provider must supply verifiable per-page context/slot evidence or an equivalent reproducible census pinned to the same slot as token supply.
- The new assertions require exact-head CI; no runtime pass is claimed until those workflows complete.


### Route-plan graph connectivity hardening — 2026-12-03

- The build-envelope validator now checks directed mint-graph reachability in
  addition to per-mint amount conservation and per-input-mint allocation totals.
  Every reported swap leg must be reachable from the quoted input mint and its
  output must be able to reach the quoted output mint.
- This rejects balanced but disconnected swap cycles that could otherwise pass
  aggregate conservation while not contributing to the quoted route.
- A regression test adds a disconnected two-mint cycle beside a valid quoted
  route and requires rejection. This remains provider-envelope consistency
  only; it does not approve AMM identities, decode CPI semantics, or authorize
  signing/submission.


### Nested Jupiter CPI descendant inventory — 2026-12-03

- The finalized CPI trace now inventories every invoked program in the Jupiter
  route's inner-instruction group, not only programs called directly by Jupiter.
  This keeps nested DEX candidates visible when an aggregator/shared-account
  program sits between Jupiter and the swap program.
- The unclassified-descendant blocker is raised for any unclassified program
  anywhere in that route group. The direct-child list remains available as a
  narrower diagnostic subset.
- Regression coverage includes an unclassified nested descendant under a
  recognized direct child. Program identity remains unverified; no registry
  candidate is implicitly approved and signing/submission remains disabled.


### Finalized BPF observation input hardening — 2026-12-03

- The standalone finalized Program/ProgramData binary observer now snapshots
  program IDs only from a plain, dense array of 1–16 own data properties.
  Sparse arrays, accessors, custom array properties/prototypes, duplicate IDs,
  and hostile reflection failures reject before any RPC request.
- This prevents skipped array holes or caller-controlled iteration/getters from
  changing which program IDs are actually queried.
- Regression coverage asserts all malformed input forms fail before RPC.
  The resulting binary digest remains an observation only: binary identity,
  DEX identity, CPI verification, and semantic verification remain false.

### CPI descendant inventory regression follow-up — 2026-12-03

- The finalized CPI trace inventories every invocation in the Jupiter route group, including nested descendants; direct-child diagnostics remain a narrower subset.
- Regression fixtures now use distinct token-account endpoints for separate TransferCheckedWithFee invocations, so a transaction-wide pre/post delta is not incorrectly asserted as attributable when the same endpoint is reused.
- The nested-descendant fixture now asserts the actual transaction account-key entry selected by its program index. The resulting unknown program remains an unclassified observation, not a DEX identity or approval.
- These corrections do not populate the CPI registry, authenticate executable hashes, or enable semantic/CPI verification. `dexProgramIdentityVerified`, `cpiVerification`, and `semanticInstructionVerification` remain false; `sellRouteAvailable` remains false.
- No signing, submission, Mainnet activation, deployment, or live-state mutation is introduced.

### Token-2022 balance-flow fixture correction — 2026-12-03

- Exact-head CI showed the standalone `TransferCheckedWithFee` observation fixture still lacked fields required by the comparator: explicit decoded mint, source/destination token-account pubkeys, and their account indexes. The result was unavailable (689/690 Node tests passed).
- Updated the fixture to bind all four values to the canonical instruction account layout. The separate CPI invocation retains distinct endpoints so transaction-wide deltas are not attributed across shared accounts.
- This is test-fixture alignment only. Balance-flow evidence remains observation-only (`verified: false`); token-account roles, authority, actual fee charging, withheld-fee credit/clearance, and semantic CPI remain unverified.
- The follow-up exact-head CI must complete before any pass is claimed. The preceding Devnet read-only job failed because the same Node test suite contained this fixture failure; funded Devnet lifecycle was skipped.

## Raydium Token-2022 mint-address input hardening — 2026-12-03

- The Raydium CP-Swap Token-2022 mint-policy classifier previously checked only the supplied mint address string length. It now requires canonical Base58 decoding to exactly 32 bytes and rejects the all-zero default key.
- Added negative regressions for malformed Base58, a zero public key, and an overlong Base58 value.
- This is input-shape hardening for an unverified policy classifier. It does not authenticate mint state, prove Token-2022 extension semantics, approve a mint/pool, populate the CPI registry, or enable a sell route.
- Exact-head CI must pass for the resulting commit before this change is considered validated.
- PR remains Open and Draft. No merge, deployment, signing, submission, Mainnet activation, Cloudflare resource mutation, or live-state change.
