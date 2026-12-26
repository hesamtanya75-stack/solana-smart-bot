# V29 — Jupiter route_v2 / Token-2022 evidence boundary

Status: inspection-only. This note records what the current V29 evidence supports and what remains blocked. It does not authorize signing, submission, execution, mainnet access, or deployment.

## Verified instruction schema

The generated Rust instruction client for `jupiter-solana-client 1.0.2` exposes the `route_v2` discriminator, the ten base account roles, and the Borsh argument order:
`in_amount:u64`, `quoted_out_amount:u64`, `slippage_bps:u16`, `platform_fee_bps:u16`, `positive_slippage_bps:u16`, and `route_plan`.

Source: https://docs.rs/jupiter-solana-client/1.0.2/src/jupiter_solana_client/generated/instructions/route_v2.rs.html

This is generated client/IDL material. It verifies serialization and account-role schema; it is not the deployed Jupiter program's processor source and does not prove the runtime slippage check.

## Minimum-output formula boundary

V29 computes a candidate:
`ceil(quoted_out_amount * (10000 - slippage_bps) / 10000)`.

The ceiling-division formula appears in the April 2024 Offside Labs Jupiter Aggregator audit for the legacy `route` / `shared_accounts_route` path:
https://station.jup.ag/assets/files/Jupiter-Aggregator-Apr-2024-0c8eea115e78830ed70ce748b47debfa.pdf

Jupiter's current Metis documentation describes `otherAmountThreshold` as the quoted output after applying `slippageBps`, but this API-level description is not proof that the deployed `route_v2` processor uses precisely the same arithmetic and field semantics:
https://developers.jup.ag/docs/guides/how-to-build-a-custom-swap-with-metis

Therefore the code exposes the value only as `minimumOutputCandidate`. `minimumOutputVerified` remains false until the exact deployed route_v2 processor implementation or equivalent first-party normative specification is pinned and reviewed.

## Token-2022 transfer-fee arithmetic

The current fee helper uses the active epoch schedule, ceiling division, and the configured maximum fee. The SPL Token-2022 interface source documents the same calculation:
https://docs.rs/spl-token-2022-interface/latest/src/spl_token_2022_interface/extension/transfer_fee/mod.rs.html

The epoch selection uses the newer schedule when the current epoch is at or beyond its configured start epoch. The output account's `TransferFeeAmount` is tracked separately from its spendable base token amount; the evidence binder therefore requires both the mint `TransferFeeConfig` and destination-account `TransferFeeAmount` extension.

This proves the fee arithmetic helper's semantics, not that Jupiter route_v2's on-chain slippage check is expressed in gross or net Token-2022 units. `token2022FeeSemanticsVerified` remains false.

## Explicit remaining blockers

- Pin and inspect the exact deployed Jupiter V6 program processor for `route_v2`, including the `quoted_out_amount` / slippage comparison and Token-2022 transfer path.
- Bind all remaining AMM accounts to source-verified pool identity and CPI evidence; the current route_v2 account binder reports `remainingAccountsBound: true` only when the compiled instruction has exactly the 10 pinned base accounts and no remaining accounts at all. If any remaining account is present, it reports `false`; the Token-2022 net-output evidence binder rejects the inspection rather than calculating a candidate against an incompletely bound route. This is a narrow empty-remaining-accounts condition, not general nested AMM/RFQ account binding.
- Complete the V29 Deno and Roughtime checks and the final audit.

## Safety invariant

Fail-Closed stays active. Execution approval is BLOCKED. Signing and submission remain false. No mainnet trading, PR merge, or production deployment is authorized by this evidence.


## V29 continuation checkpoint — 2026-12-22

The current isolated branch continues to treat this decoder and output binder as inspection-only. The legacy Jupiter V6 instruction decoder is pinned to the stated upstream IDL commit and validates the supported legacy instruction layouts, compiled account indexes, and message privileges. This is not evidence that Jupiter Swap V2 routes are all Jupiter V6 routes; router identity must be established independently and unsupported router families remain rejected.

The current Node CI checkpoint on branch `v29-completion-isolated` passed **282/282 tests, 0 failures** (workflow run [51066336175](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/51066336175), commit `eb0cc98b345de1a355fadc69de172cfa48e3bd57`). A subsequent documentation-only commit records the four-account historical CPMM verifier status; its own CI is checked separately. The passing tests are not a live Jupiter processor verification and do not change either flag below.

Still explicitly unverified:

- Exact deployed `route_v2` processor slippage/minimum-output arithmetic and whether the comparison uses gross or net Token-2022 units.
- Deployed Token-2022 transfer-fee behavior along every supported Jupiter route and nested CPI path.
- General nested AMM/RFQ remaining-account identity binding. The current empty-remaining-account rule is intentionally restrictive, not a general solution.

Accordingly, `minimumOutputVerified=false`, `token2022FeeSemanticsVerified=false`, and execution approval remains BLOCKED. Do not infer a PASS from the legacy V6 decoder tests or from the current 282-test CI run.

No new V29 stage is introduced. Fail-Closed remains ON; mainnet trading/signing/submission remain OFF; no PR merge or production deploy is authorized.

## Route V2 account-role cross-check — 2026-12-22

The generated jupiter-solana-client 1.0.2 RouteV2Builder account list independently matches the ten base roles pinned by the V29 inspection binder:

0. user_transfer_authority — signer
1. user_source_token_account — writable
2. user_destination_token_account — writable
3. source_mint — read-only
4. destination_mint — read-only
5. source_token_program — read-only
6. destination_token_program — read-only
7. destination_token_account — optional, writable when present
8. event_authority — optional/defaulted event authority
9. program — read-only program account

Reference: https://docs.rs/jupiter-solana-client/1.0.2/jupiter_solana_client/instructions/struct.RouteV2Builder.html

The transaction-level privilege checks must account for Solana message privilege union: the configured fee payer is writable at message level even though the generated instruction role describes the transfer authority as a signer. The current V29 path is deliberately narrower: the configured wallet must be the fee-payer/user-transfer-authority signer, and exactly one top-level Jupiter instruction is accepted. The optional destination account uses the program-ID sentinel when omitted.

This cross-check verifies the generated client account-role schema only. It does not verify the deployed processor's slippage comparison, Token-2022 gross/net behavior, or any nested AMM/RFQ remaining-account identities. minimumOutputVerified=false, token2022FeeSemanticsVerified=false, and execution approval remains BLOCKED.

## Upstream API terminology and minimum-output evidence — 2026-12-22

The current Jupiter documentation distinguishes two API surfaces that must not be conflated with the on-chain instruction name:

- Current Swap API V2 is served at api.jup.ag/swap/v2. Its /order response includes otherAmountThreshold, documented as the minimum output after slippage. The /order API also describes router competition across Metis, JupiterZ, Dflow, and OKX.
- The Metis custom-build guide documents the legacy Swap API V1 endpoints (/quote, /swap, /swap-instructions). It says instructionVersion=V2 enables newer instruction features including Token-2022 fee support, and describes otherAmountThreshold as outAmount after applying slippageBps.
- Jupiter's developer notification identifies route_v2 as one of the newer Jupiter V6 on-chain instruction variants. This instruction identifier is not interchangeable with the REST product label Swap API V2.

Primary references:
- https://developers.jup.ag/docs/api-reference/swap/order
- https://developers.jup.ag/docs/guides/how-to-build-a-custom-swap-with-metis
- https://t.me/s/jup_dev/146

V29's decoder parses quoted_out_amount and slippage_bps from the route_v2 instruction, and the current candidate calculation is ceil(quoted_out_amount * (10000 - slippage_bps) / 10000). The API documentation confirms the broad concept of a slippage-adjusted minimum, but does not normatively specify the deployed route_v2 processor's integer rounding, comparison operand, or whether Token-2022 transfer fees are accounted before or after the processor's slippage check. API response semantics cannot substitute for deployed processor semantics. Therefore minimumOutputVerified remains false and token2022FeeSemanticsVerified remains false. No arithmetic or approval flag was changed by this documentation update.



## SPL Token-2022 fee arithmetic source cross-check — 2026-12-22

The local `token-2022-extension-policy.js` fee calculation was compared with the published SPL interface implementation, `spl-token-2022-interface 3.0.0`:

- `TransferFee::calculate_fee` returns zero for zero amount or zero basis points; otherwise it computes ceiling division of `pre_fee_amount * basis_points / 10,000`, then applies the configured maximum fee cap.
- `TransferFeeConfig::get_epoch_fee` selects the newer schedule when `current_epoch >= newer_transfer_fee.epoch`, otherwise the older schedule.
- `calculate_post_fee_amount` subtracts the calculated fee from the pre-fee amount.
- The account-side `TransferFeeAmount` extension stores withheld fees separately.

Primary source: https://docs.rs/spl-token-2022-interface/3.0.0/src/spl_token_2022_interface/extension/transfer_fee/mod.rs.html (especially source lines 127–158, 233–250, and 256–275).

The V29 helper's ceiling division, epoch selection, and maximum-fee cap match those SPL interface semantics. This closes the **fee arithmetic implementation cross-check only**; it does not prove Jupiter's deployed `route_v2` processor's transfer ordering or whether its slippage comparison is gross- or net-denominated. Therefore `token2022FeeSemanticsVerified=false` remains required for the Jupiter route path, and `minimumOutputVerified=false` remains unchanged.

The generated `jupiter-solana-client` `route_v2` file confirms the instruction argument schema and the ten base account roles, but is generated client code, not the deployed processor: https://docs.rs/jupiter-solana-client/latest/src/jupiter_solana_client/generated/instructions/route_v2.rs.html. The Jupiter V6 program is listed as unverified by the independent ProgramWatch catalog; this is a secondary status source, not a first-party declaration: https://programwatch.dev/protocols/jupiter.

Latest isolated-branch CI checkpoint before this note: Node tests **317/317 PASS, 0 FAIL**, workflow run https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/51100139709, commit `deadb9075941ce79cfc6764536ea3c8381318b0c`. This test result does not upgrade any on-chain evidence status.

Fail-Closed remains ON. Execution Approval remains BLOCKED. Signing and submission remain OFF. No mainnet activity, merge, or production deployment is authorized.


## Public source repository inspection — 2026-12-22

A repository-level inspection was performed against Jupiter's public repository `jup-ag/jupiter-amm-implementation-deprecated` (the repository is explicitly archived/deprecated). Its tree contains `jupiter-aggregator-v6/src/lib.rs`, `jupiter/src/lib.rs`, and the `jupiter-aggregator-v6` crate. The former uses Anchor `declare_program!` to expose the generated `jupiter_aggregator_v6` client/types; the latter defines serialized instruction structs such as legacy `Route`, `ExactOutRoute`, `RouteWithTokenLedger`, and shared-account variants. The V6 crate's source is CPI/client support and enum conversion, not the deployed program's instruction processor. The repository tree does not expose a `route_v2` processor implementation or a `get_minimum_out_amount` handler.

Repository inspected: https://github.com/jup-ag/jupiter-amm-implementation-deprecated (archived).
Relevant files:
- https://github.com/jup-ag/jupiter-amm-implementation-deprecated/blob/main/jupiter-aggregator-v6/src/lib.rs
- https://github.com/jup-ag/jupiter-amm-implementation-deprecated/blob/main/jupiter/src/lib.rs

This is a negative source-discovery result, not proof that no private or separately distributed implementation exists. The archived repository's generated interfaces and legacy instruction structs cannot be used to infer route_v2 runtime behavior. Consequently no change is made to the candidate formula, no route_v2 execution behavior is claimed, and both verification flags remain false. The route_v2 decoder remains fail-closed.

The V29 branch CI for this documentation checkpoint's parent commit `46e6ca2c414aa0b1f694c5261a127be0c4e2859e` completed successfully: 317/317 tests passed, 0 failed (workflow run https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/51101067538). This note is documentation-only and does not modify runtime code.


## Official documentation cross-check — 2026-12-22

The current official Jupiter developer documentation was checked against the unresolved processor question:

- Jupiter's Metis guide is explicitly marked deprecated and directs integrators to Swap API V2. It describes `otherAmountThreshold` as the minimum acceptable output after applying `slippageBps`, and notes V2 support for Token-2022-related fee functionality. This is an API/quote contract description, not source code for the deployed on-chain `route_v2` processor.
- Jupiter's current slippage guide describes slippage as estimated at order/build time and embedded in the transaction. It does not specify the on-chain `route_v2` integer rounding implementation or whether the final comparison for Token-2022 output is made against gross or net units.
- A search of the pinned public Jupiter RFQ V2 SDK material confirms the `route_v2` serialization schema and discriminator context, but did not locate the deployed aggregator processor implementation or a first-party normative specification for its minimum-output arithmetic.

References:
- https://developers.jup.ag/docs/guides/how-to-build-a-custom-swap-with-metis
- https://github.com/jup-ag/docs/blob/main/swap/advanced/slippage.mdx
- https://github.com/jup-ag/rfq-v2-sdk/tree/f3f30ff2af48f63c11f326a486b8b0eb9611714f

**Disposition unchanged:** the API documentation does not close the deployed-processor evidence gap. Keep `minimumOutputVerified=false` and `token2022FeeSemanticsVerified=false`; no signing or submission authorization follows from these docs.
