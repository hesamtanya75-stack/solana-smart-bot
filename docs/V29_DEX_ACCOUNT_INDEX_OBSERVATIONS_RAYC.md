# V29 DEX Transaction Observations — RAYC

## Scope

Read-only observations from Solscan for mint `3Vg9auz3GbPoXSdUsW4eSnYEHT9MvWgUZ6j5Mxx1pump` (RAYC). These observations identify account order shown in individual instruction views. They are not raw JSON-RPC transaction proofs, do not establish account privilege reconstruction, and do not establish historical pool state. Explorer account numbering is one-based; compiled-message indexes are zero-based and must be reconstructed independently before code uses them.

## Observed transaction A — Pump.fun Bonding Curve

- Signature: `62kqNBVyt2j6EyvuWsyxsWKBy5E5xUjKUNstV2krMNGKF1zMbdbP7M27hoDbXZNHW6m4LXePe2GpchTarP1nhgoE`
- Slot: `484450040`
- Instruction: Pump.fun Buy
- Bonding Curve: account `#4`, `8bxg5PqL56cyBvxQeo9WMEuQokyNXG8yEbw3sUUbMfK1`
- Associated Bonding Curve: account `#5`, `6gRCxFxp9qf8apxDDtUT1pHCEAXYDSfadV7wcR41FC2M`
- Source: [Solscan transaction](https://solscan.io/tx/62kqNBVyt2j6EyvuWsyxsWKBy5E5xUjKUNstV2krMNGKF1zMbdbP7M27hoDbXZNHW6m4LXePe2GpchTarP1nhgoE)

## Observed transaction B — composite route containing Raydium CLMM, Meteora DLMM Pro, and PumpSwap

- Signature: `5rWFmjQJ9FGH1fLnsP7iVANuKcuCCHkhxq5qh3rUB2exU6gXnYAXDMasoNNxDMCS4nNSzBXiGVBEg1dTgSZAVkUu`
- Slot: `484474451`
- Status: Success / Finalized
- Top-level instruction: Pump App, instruction `#3`; inner CPI route includes Jupiter V6 and DEX legs.
- Source: [Solscan transaction](https://solscan.io/tx/5rWFmjQJ9FGH1fLnsP7iVANuKcuCCHkhxq5qh3rUB2exU6gXnYAXDMasoNNxDMCS4nNSzBXiGVBEg1dTgSZAVkUu)

### Raydium CLMM

- Program: `CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK`
- Instruction path: `#3.2`; instruction: `Swap`
- Event pool: `CYbD9RaToYMtWKA7QZyoLahnHdWq553Vm62Lh6qWtuxq`
- Displayed instruction account `#3`: `CYbD9RaToYMtWKA7QZyoLahnHdWq553Vm62Lh6qWtuxq` (Solscan labels it Raydium WSOL-USDC Market; writable).
- **Important:** this is a WSOL-USDC leg in the route, not the RAYC/WSOL PumpSwap pool. It confirms a Raydium CLMM account at #3 for this CLMM instruction, but does not establish a RAYC-specific CLMM pool.

### Meteora DLMM Pro (not canonical Meteora DLMM)

- Program: `dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n`
- Instruction path: `#3.8`; instruction: `Swap`
- Event pool: `FWzg1EHRPniBpHsNvWdZuatCUkEr5ErwHovdMni4qMaS`
- Displayed instruction account `#1`: `FWzg1EHRPniBpHsNvWdZuatCUkEr5ErwHovdMni4qMaS` (Pool, writable).
- This is the **DLMM Pro** program, not the canonical Meteora DLMM program `LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo). Do not use this observation as proof of the canonical DLMM account #1 requirement.

### PumpSwap

- Program: `pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA`
- Instruction path: `#3.13`; instruction: `Buy_exact_quote_in_v2`
- Event pool: `4VDz6wr3xeCpdARgbXSxY9G2fYfByzCZodYDYSBvfTCz`
- Base mint: RAYC `3Vg9auz3GbPoXSdUsW4eSnYEHT9MvWgUZ6j5Mxx1pump`
- Quote mint: WSOL `So11111111111111111111111111111111111111112`
- Displayed instruction account `#1`: Pool `4VDz6wr3xeCpdARgbXSxY9G2fYfByzCZodYDYSBvfTCz` (writable).
- This is the observed RAYC/WSOL PumpSwap pool and matches the requested PumpSwap Pool #1.

## Recent-list coverage limits

On the inspected recent transaction-list page, no transaction for these canonical program IDs was observed:
- Raydium AMM v4: `675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8`
- Raydium CPMM: `CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C`
- Orca Whirlpool (swap / swapV2): `whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`
- Canonical Meteora DLMM: `LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`

Absence from this one recent-list page is not proof that those programs never interacted with the mint. A separate matching transaction is required to validate each requested account index.

## V29 implementation boundary

All observations above are explorer-only. Before use by Transaction Guard, each needs raw `getTransaction` reconstruction, instruction schema/discriminator validation, ordered account-index reconstruction against static and ALT-loaded keys, signer/writable privilege derivation, account owner/layout/PDA validation, and authenticated Stage 11/Stage 16 evidence binding. Historical pool state at the transaction slot remains unproven. Fail-Closed stays mandatory and execution approval remains `BLOCKED`.
