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
