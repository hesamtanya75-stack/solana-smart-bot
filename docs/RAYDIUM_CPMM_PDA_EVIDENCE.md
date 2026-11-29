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


## Pool + vault snapshot consistency gate

`raydium-cpmm-pool-vault-snapshot.mjs` composes the reviewed
PoolState decoder, PDA derivation helper, RPC envelope normalizers, and SPL
Token vault base-layout decoder. It requires caller-supplied PoolState,
token-0 vault, and token-1 vault responses; validates the explicit cluster and
caller-declared finalized commitment; checks each account owner against the
program ID in PoolState; requires all three RPC context slots to match; derives
the mandatory vault PDAs and authority; and checks each vault's mint,
authority, initialized state, and atomic amount.

This remains a **read-only consistency check**, not a trust or approval gate:
- No RPC requests are performed by this module.
- Same context slot does not prove the request commitment or provider identity.
- Token-2022 extension framing may be recognized by the base decoder, but
  extension semantics such as transfer fees/hooks are not approved here.
- Mint account data, LP mint account data, observation account data, and the
  signer transaction for a non-deterministic pool address are not yet verified.
- All approval, CPI, and semantic-instruction flags remain false.

The test suite rejects mismatched context slots, wrong vault token-program
owners, incomplete inputs, and non-finalized request declarations. A full
positive fixture still requires independently sourced account bytes and PDA
vectors for a real pool; fabricated fixtures must not be used as live evidence.


A positive synthetic consistency fixture now derives all required PDAs using
the same pinned Raydium seed recipe and verifies both classic SPL Token and
Token-2022 vault base layouts, mint/authority matching, and atomic balances.
It deliberately asserts that provider authentication, independently verified
finalized commitment, Token-2022 extension semantics, and approval remain
false. This fixture validates internal composition and is not evidence about
any real on-chain pool.


## SPL Mint and Raydium LP mint checks

`spl-token-mint-layout.mjs` decodes the common 82-byte SPL Mint base layout: optional mint/freeze authorities, supply, decimals, and initialized state. For Token-2022, it validates the Mint account-type marker and TLV framing but does not interpret extension semantics.

The composed Pool/Vault/Mint snapshot now also requires caller-declared token and LP mint addresses to match the keys stored in PoolState, checks each mint-account owner against its expected token program, compares token decimals with PoolState, and compares LP decimals with the PoolState LP decimal field. The pinned Raydium initialize account constraints create the LP mint under the classic SPL Token program with 9 decimals and the derived pool authority as mint authority; the verifier checks those constraints and requires no freeze authority. It deliberately does not equate LP mint total supply with `PoolState.lp_supply`, which the upstream layout describes as circulating supply excluding burns and locked tokens.

Account addresses and finalized commitment remain caller-declared claims: `getAccountInfo` does not echo the requested account address or commitment. The module makes no RPC request and cannot prove that a supplied response belongs to the caller-declared address or that its provider is authenticated. Mint extensions, transfer-fee behavior, transfer hooks, metadata extensions, and all approval/CPI flags remain unverified.


## Raydium CPMM ObservationState checks

`raydium-cpmm-observation-state.mjs` decodes the Raydium CP-Swap observation account's 8-byte Anchor discriminator, initialized flag, circular-buffer index, linked pool ID, 100 observations, a u64 last-update timestamp, and three-u64 padding region. Each observation contains a u64 block timestamp and two u128 cumulative Q32.32 price values. The decoder returns the selected current index entry as raw integer strings; it does not convert these values into a display price or claim freshness.

The composed snapshot now requires the caller-declared observation address to match PoolState, checks the observation account owner against the explicit cluster's Raydium CPMM program, requires its RPC context slot to match the other supplied accounts, and verifies the embedded pool ID equals the supplied PoolState address. This is structural linkage only: no price freshness, manipulation resistance, market quality, or trading suitability is inferred.
