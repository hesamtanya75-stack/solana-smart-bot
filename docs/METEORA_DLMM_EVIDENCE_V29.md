# V29 — Meteora DLMM Evidence Record

## Status

**IDENTITY REFERENCE PINNED — POOL IDENTITY AND EXECUTION APPROVAL BLOCKED.**

This record pins public Meteora DLMM schema/documentation inputs only. It does not claim that the deployed Mainnet program has been independently authenticated, that any pool has been decoded from live account data, or that the program is safe to execute.

## Canonical program identity (official documentation)

- Product/program: Meteora DLMM / `lb_clmm`
- Mainnet Beta program ID: `LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`
- Official developer guide: https://docs.meteora.ag/developer-guides/dlmm
- Official program account guide: https://github.com/MeteoraAg/docs/blob/main/developer-guides/dlmm/program/accounts.mdx
- Official SDK repository: https://github.com/MeteoraAg/dlmm-sdk
- IDL path: `idls/dlmm.json`
- Immutable SDK repository commit: `d495a3238c740ad40cee668d126efde19a769b8c`
- IDL metadata at that commit: `lb_clmm` version `0.13.1`, Anchor spec `0.1.0`
- IDL shape at that commit: 75 instructions, 12 account definitions, 88 type definitions
- `LbPair` account discriminator: `[33, 11, 49, 98, 181, 101, 177, 13]` (hex `210b3162b565b10d`)

The official guide explicitly states that the `lb_clmm` on-chain program source is not open sourced. Therefore a Raydium-style source rebuild / ELF source-equivalence claim cannot be made from the public DLMM source. Do not invent a source commit or mark source equivalence PASS.

## Account and PDA facts from official docs

The official account guide identifies `LbPair` as the root pool account and documents:
- Pool identity fields: `token_x_mint`, `token_y_mint`, `reserve_x`, `reserve_y`, `active_id`, `bin_step`, and stored PDA seed fields.
- Reserve vault derivation helper: `deriveReserve`; documented seeds are `lb_pair`, mint.
- `BinArray` PDA: `["bin_array", lb_pair, index.to_le_bytes()]`.
- `BinArrayBitmapExtension` PDA: `["bitmap", lb_pair]`.
- `Oracle` PDA: `["oracle", lb_pair]`.
- Pool derivation variants: permissionless v1, permissionless v2, preset-parameter, customizable permissionless, and permission pools; mint keys are sorted for the documented pool/reserve PDA families.
- Token program flags can select classic SPL Token or Token-2022. Token-2022 extensions may require remaining accounts (including transfer-hook and transfer-fee related accounts).

These are schema/design references, not yet independently verified decoder offsets, byte lengths, exact seed byte encodings, or deployed-account facts. Do not implement one generic pool-PDA formula across the different pool creation variants.

## Pinned `LbPair` decoder evidence

A strict read-only decoder is implemented in `meteora-dlmm-evidence.js`. It accepts only the pinned 904-byte V1 account layout, checks the Meteora program owner, executable/lamports metadata, Anchor discriminator `210b3162b565b10d`, pair type, status, bin step, mint/reserve keys, token-program flags, and layout version. Unknown layouts and malformed input are rejected; the decoder never grants pool identity or execution approval.

The field offsets below are absolute byte offsets in the complete account data, including the 8-byte discriminator. They are pinned to the IDL's `bytemuck` / `repr(C)` LbPair definition and cross-checked against the official SDK fixture:

| Field | Offset | Size |
|---|---:|---:|
| pair_type | 75 | 1 |
| active_id | 76 | 4 |
| bin_step | 80 | 2 |
| status | 82 | 1 |
| require_base_factor_seed | 83 | 1 |
| base_factor_seed | 84 | 2 |
| activation_type | 86 | 1 |
| token_x_mint | 88 | 32 |
| token_y_mint | 120 | 32 |
| reserve_x | 152 | 32 |
| reserve_y | 184 | 32 |
| protocol_fee | 216 | 16 |
| reward_infos | 264 | 288 |
| oracle | 552 | 32 |
| bin_array_bitmap | 584 | 128 |
| last_updated_at | 712 | 8 |
| pre_activation_swap_address | 752 | 32 |
| base_key | 784 | 32 |
| activation_point | 816 | 8 |
| pre_activation_duration | 824 | 8 |
| creator | 848 | 32 |
| token_mint_x_program_flag | 880 | 1 |
| token_mint_y_program_flag | 881 | 1 |
| version | 882 | 1 |

Upstream binary fixture:
- Path: `commons/tests/fixtures/9t3EyC9FweyL7PBWvKz3mrXg8B9fwFc9SK3QxM4ENqhd/lb_pair.bin`
- Upstream blob SHA: `8ae447b59144f8f5357185642e13fa7d6fb69689`
- Local pinned fixture: `tests/fixtures/meteora-lb-pair-sdk-fixture.b64`
- Fixture account: `9t3EyC9FweyL7PBWvKz3mrXg8B9fwFc9SK3QxM4ENqhd`
- Fixture length: 904 bytes (8-byte discriminator + 896-byte account body)
- Decoder regression tests: `tests/meteora-dlmm-evidence.test.mjs`

Decoder status: `poolStateDecoded=true`; `poolPdaVerified=false`; `reservePdasVerified=true` for the fixture-based PDA derivation path only; live reserve account ownership/authority remains unverified; `mintAccountsVerified=false`; `reserveAccountsVerified=false`; `poolIdentityVerified=false`; `executionApproval=BLOCKED`.

## Required evidence before promoting the adapter

1. Pin and hash the official IDL and the exact SDK source files used for account decoding and PDA derivation.
2. Verify the executable Mainnet program account and its owner/loader/deployment metadata from independent RPC evidence.
3. Implement a bounded `LbPair` decoder from the pinned IDL/SDK layout, including discriminator, exact supported size/version, and strict rejection of unknown layouts.
4. Independently derive every supported pool variant and reserve PDA from exact SDK seed byte encodings; add known-answer test vectors from independently sourced valid accounts.
5. Fetch the pool, both mint accounts, both reserve vaults, and any required token-extension accounts in one coherent RPC snapshot; verify owner, mint, authority, token program, state, and balances.
6. Bind the verified pool and reserve identities to the exact Jupiter CPI hop and transaction snapshot; do not accept quote labels or caller-supplied authority values as proof.
7. Keep historical transaction-time state and deployed program source provenance explicitly separate from current account snapshot evidence.

## Fail-closed decision

- `poolIdentityVerified: false`
- `deployedProgramSourceEquivalenceVerified: false`
- `transactionTimeStateVerified: false`
- `executionApproved: false`
- Unknown pool variants, unknown account layouts, missing Token-2022 extension accounts, ambiguous CPI association, or unavailable provenance must reject.

No worker, KV, Secrets, Namespace, Durable Object, live-state, signing, trading, or submission changes are part of this evidence record.
