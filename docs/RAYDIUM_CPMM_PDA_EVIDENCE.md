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


## Read-only PDA derivation implementation

`raydium-cpmm-pda.mjs` now implements the Solana program-address hash
recipe using WebCrypto SHA-256 and Ed25519 compressed-point validation from the
directly pinned `@noble/curves@1.9.7` dependency. The Raydium wrapper
derives the authority, deterministic pool candidate, both vaults, LP mint, and
observation addresses from the seed recipes above, then compares the derived
addresses with caller-supplied decoded PoolState fields.

The low-level address primitive is tested against two golden vectors in the
Solana web3.js `test/publickey.test.ts` suite:
- Seeds `Talking` and `Squirrels` with the BPF Loader program ID
  produce `HwRVBufQ4haG5XSgpspwKtNd3PC9GM9m1196uJW36vds`.
- The Solana issue #11950 seed/program vector produces
  `12rqwuEgBYiGhBrDJStCiqEtzQpTTiZbh7teNVLuYcFA`.

This is still **address derivation evidence only**. A matching derived address
does not prove that an account exists at the requested commitment, that its
owner or bytes are correct, or that the RPC response is authentic. The helper
therefore leaves account existence, finalized RPC provenance, account owners,
account contents, and approval explicitly false. `authBumpMatchesDerivedAuthority`
only compares the stored bump with the independently derived bump; it does not
by itself verify an on-chain authority account.

The deterministic pool address is returned as a candidate only. A mismatch is
not automatically a failure because the pinned Raydium initialize path permits
a signer-created pool-state account; that exception requires transaction
signer evidence, which this helper does not fetch or verify.


## Finalized RPC account-envelope boundary

`raydium-cpmm-rpc-snapshot.mjs` validates the structure of a
caller-supplied `getAccountInfo` JSON-RPC response: explicit cluster,
caller-declared `finalized` commitment, positive context slot,
non-null account value, expected Raydium program owner, non-executable account,
lamports/rent-epoch types, and the base64 data tuple.

This module performs **no network request**. A JSON-RPC response does not echo
the requested commitment, so the commitment is recorded only as a caller claim.
The result deliberately keeps `finalizedCommitmentIndependentlyVerified`,
`rpcProviderAuthenticated`, and `responseIntegrityVerified` false.
It must not be treated as authenticated finalized state. The normalized
`dataBase64` must still pass the PoolState decoder, and the account
must still be cross-checked against independently derived PDAs and associated
vault/mint snapshots.

Tests cover missing accounts, wrong owner/cluster, invalid slots, executable
accounts, malformed base64 tuple, unsafe balances, unknown fields, and
accessors without invoking getters.
