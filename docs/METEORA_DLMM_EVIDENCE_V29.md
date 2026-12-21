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
