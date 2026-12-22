# Raydium CPMM instruction-to-handler coverage — V29

Date: 2026-12-22

## Scope and source pin

This note compares the supplied `cpmm-instruction-handlers.md` mapping with the V29 isolated branch implementation.

- Upstream repository: `raydium-io/raydium-cp-swap`
- Pinned upstream commit: `3d69122790e97cd6aff24e8ba95940793773f58c`
- V29 branch: `v29-completion-isolated`
- V29 branch HEAD before this documentation note: `ab1a784927230a5c6990b2933d05dc0e992ccd79`

The upstream recursive Git tree at the pinned commit contains all 21 handler source paths listed in the supplied mapping. This confirms path existence at that commit; it does not independently validate audit scope, handler behavior, deployed bytecode, or the supplied line offsets.

## Instruction coverage matrix

| # | CPMM instruction | Pinned upstream handler path | V29 status |
|---:|---|---|---|
| 1 | `create_amm_config` | `programs/cp-swap/src/instructions/admin/create_config.rs` | Not decoded / not handler-bound |
| 2 | `update_amm_config` | `programs/cp-swap/src/instructions/admin/update_config.rs` | Not decoded / not handler-bound |
| 3 | `update_pool_status` | `programs/cp-swap/src/instructions/admin/update_pool_status.rs` | Not decoded / not handler-bound |
| 4 | `collect_protocol_fee` | `programs/cp-swap/src/instructions/admin/collect_protocol_fee.rs` | Not decoded / not handler-bound |
| 5 | `collect_fund_fee` | `programs/cp-swap/src/instructions/admin/collect_fund_fee.rs` | Not decoded / not handler-bound |
| 6 | `collect_creator_fee` | `programs/cp-swap/src/instructions/collect_creator_fee.rs` | Not decoded / not handler-bound |
| 7 | `collect_creator_fee_permissionless` | `programs/cp-swap/src/instructions/collect_creator_fee_permissionless.rs` | Not decoded / not handler-bound |
| 8 | `create_permission_pda` | `programs/cp-swap/src/instructions/admin/create_permission_pda.rs` | Not decoded / not handler-bound |
| 9 | `close_permission_pda` | `programs/cp-swap/src/instructions/admin/close_permission_pda.rs` | Not decoded / not handler-bound |
| 10 | `create_creator_fee_share` | `programs/cp-swap/src/instructions/admin/create_creator_fee_share.rs` | Not decoded / not handler-bound |
| 11 | `close_creator_fee_share` | `programs/cp-swap/src/instructions/admin/close_creator_fee_share.rs` | Not decoded / not handler-bound |
| 12 | `initialize` | `programs/cp-swap/src/instructions/initialize.rs` | Not decoded / not handler-bound |
| 13 | `initialize_v2` | `programs/cp-swap/src/instructions/initialize_v2.rs` | Not decoded / not handler-bound |
| 14 | `initialize_with_permission` | `programs/cp-swap/src/instructions/initialize_with_permission.rs` | Not decoded / not handler-bound |
| 15 | `deposit` | `programs/cp-swap/src/instructions/deposit.rs` | Not decoded / not handler-bound |
| 16 | `withdraw` | `programs/cp-swap/src/instructions/withdraw.rs` | Not decoded / not handler-bound |
| 17 | `swap_base_input` | `programs/cp-swap/src/instructions/swap_base_input.rs` | Not decoded / not handler-bound |
| 18 | `swap_base_output` | `programs/cp-swap/src/instructions/swap_base_output.rs` | **Narrow direct-transaction evidence only** |
| 19 | `create_support_mint_associated` | `programs/cp-swap/src/instructions/admin/create_support_mint_associated.rs` | Not decoded / not handler-bound |
| 20 | `close_support_mint_associated` | `programs/cp-swap/src/instructions/admin/close_support_mint_associated.rs` | Not decoded / not handler-bound |
| 21 | `collect_excess_lamports` | `programs/cp-swap/src/instructions/admin/collect_excess_lamports.rs` | Not decoded / not handler-bound |

## What V29 actually verifies

The current V29 function `evaluateRaydiumCpmmTransactionIdentityBinding`:

1. Requires opaque verified Stage 11 transaction evidence and opaque CPMM PDA/vault evidence.
2. Requires exactly one top-level instruction for the pinned CPMM program.
3. Requires exactly 13 account indexes and validates the expected payer, authority, config, pool, user token accounts, vaults, token programs, mint pair, and observation account roles.
4. Accepts only the Anchor discriminator for `swap_base_output`, with exactly 24 instruction-data bytes (8-byte discriminator plus two u64 values).
5. Binds matching input and output `transferChecked` CPI evidence to the same top-level instruction group and checks amount/decimal bounds.
6. Requires the confirmed account snapshot slot not to precede the transaction slot.

Consequently, the V29 direct CPMM transaction evidence path is **not** a general decoder for the 21 CPMM instructions. It only supports the specific `swap_base_output` direct transaction evidence shape. `swap_base_input` and the other 19 instructions are rejected by this narrow evidence evaluator; no general instruction allowlist or per-handler semantic validation is claimed.

The implementation also does not convert this direct CPMM evidence into Jupiter V6 signing-guard authorization. The recorded direct transaction is explicitly not a Jupiter V6 route. Execution approval remains BLOCKED.

## Audit interpretation

The 21-row source mapping is useful source navigation evidence. It does not resolve Proof of Audits' 0/14 audit-to-live traceability result because it does not provide:

- the exact reviewed commit for each audit item;
- evidence that the audit firm reviewed each listed handler at that commit;
- the audit scope and exclusions;
- a verified relationship between each reviewed commit and the POA-rebuilt live-source commit.

Do not relabel the 21 source paths as 21 audited handlers or as 14/14 audit matches. The external 0/14 traceability gate remains BLOCKED pending evidence from the audit firm/protocol.

## Safety and change boundary

This is a documentation-only coverage record. No runtime decoder, account policy, signer boundary, worker, Cloudflare resource, secret, namespace, Durable Object, or live state is changed.

Fail-Closed remains ON. Mainnet trading/signing/submission remain OFF. Execution Approval remains BLOCKED. No PR merge or production deployment is authorized.
