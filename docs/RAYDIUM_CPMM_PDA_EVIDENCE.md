# Raydium CPMM PDA evidence

## Reviewed upstream source

The seed and account constraints below were reviewed against the pinned upstream
Raydium CP-Swap source revision:

- `raydium-io/raydium-cp-swap@3d69122790e97cd6aff24e8ba95940793773f58c`
- `programs/cp-swap/src/lib.rs`
- `programs/cp-swap/src/states/pool.rs`
- `programs/cp-swap/src/states/oracle.rs`
- `programs/cp-swap/src/instructions/initialize.rs`
- `tests/utils/pda.ts`

The source declares these program IDs:
- Mainnet-beta: `CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C`
- Devnet: `DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb`

The cluster must be selected explicitly. Never infer the cluster from a pool
account, RPC endpoint label, or token metadata.

## PDA seed recipes

All seeds are UTF-8 bytes unless identified as a public-key byte array.

| Account | Seeds, in order | Source constant |
|---|---|---|
| Pool authority | `vault_and_lp_mint_auth_seed` | `AUTH_SEED` |
| Pool state (deterministic path) | `pool`, AMM config pubkey, token-0 mint pubkey, token-1 mint pubkey | `POOL_SEED` |
| Token-0 vault | `pool_vault`, pool-state pubkey, token-0 mint pubkey | `POOL_VAULT_SEED` |
| Token-1 vault | `pool_vault`, pool-state pubkey, token-1 mint pubkey | `POOL_VAULT_SEED` |
| LP mint | `pool_lp_mint`, pool-state pubkey | `POOL_LP_MINT_SEED` |
| Observation state | `observation`, pool-state pubkey | `OBSERVATION_SEED` |

## Important pool-address exception

The upstream `initialize.rs` account documentation and `create_pool`
implementation permit two pool-state creation paths:

1. The deterministic PDA derived from `pool`, AMM config, token-0 mint, and
   token-1 mint; or
2. A random pool-state account, provided it is a signer.

Therefore a verifier must **not** reject every pool whose address differs from
the deterministic pool PDA. For a non-PDA pool, independent signer/transaction
evidence is required to establish the permitted creation path. The current
read-only decoder does not receive transaction signer evidence and must leave
`poolPdaVerified=false`.

By contrast, the authority, both vaults, LP mint, and observation account are
constrained by PDA seeds in the reviewed initialize account constraints. Their
addresses must be independently derived and compared before those accounts
can be treated as verified.

## Current implementation boundary

`raydium-cpmm-pool-state.mjs` only decodes the 637-byte PoolState account
layout and returns the addresses stored in that state. It does **not** perform
cryptographic PDA derivation, validate the account owner/data for the vaults,
or authenticate RPC provenance.

The following flags deliberately remain false:
- `poolPdaVerified`
- `authorityPdaVerified`
- `vaultPdasVerified`
- `lpMintPdaVerified`
- `observationPdaVerified`
- `vaultContentsVerified`
- `authenticatedRpcProvenance`
- `approved`
- `cpiVerification`
- `semanticInstructionVerification`

Do not connect this decoder to swap construction, signing, transaction
submission, or a live-trading approval gate until independent derivation,
finalized account snapshots, token-account/mint validation, and CPI semantics
have all been implemented and reviewed.

## Source links

- [Pinned Raydium CP-Swap source](https://github.com/raydium-io/raydium-cp-swap/tree/3d69122790e97cd6aff24e8ba95940793773f58c)
- [PoolState layout](https://github.com/raydium-io/raydium-cp-swap/blob/3d69122790e97cd6aff24e8ba95940793773f58c/programs/cp-swap/src/states/pool.rs)
- [Initialize account constraints](https://github.com/raydium-io/raydium-cp-swap/blob/3d69122790e97cd6aff24e8ba95940793773f58c/programs/cp-swap/src/instructions/initialize.rs)
- [Official PDA seed helpers](https://github.com/raydium-io/raydium-cp-swap/blob/3d69122790e97cd6aff24e8ba95940793773f58c/tests/utils/pda.ts)
