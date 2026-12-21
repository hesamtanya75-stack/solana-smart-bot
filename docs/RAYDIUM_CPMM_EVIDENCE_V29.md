# V29 — Raydium CPMM Evidence Collection

## Status

**Source/schema evidence collected; CPMM pool identity remains BLOCKED.** This record is evidence collection only. It does not add a CPMM runtime adapter, does not claim deployed-binary/source equivalence, and does not authorize any execution path.

Reviewed project branch: `v29-completion-isolated`  
Project commit inspected: `29ab643f30dcbe4229024e5b714ea7094b532e97`  
Pinned upstream source repository: `raydium-io/raydium-cp-swap`  
Pinned upstream source commit: `b3187ae53a1b95a201f855a59024a12ca8f5b51a`

## 1. Canonical CPMM program identity

The pinned upstream `programs/cp-swap/src/lib.rs` declares the mainnet program ID as:

`CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C`

The official Raydium program-address documentation and Raydium's official CPI example independently list the same mainnet CPMM program ID. The devnet ID is different and must not be accepted as mainnet identity.

Sources:
- https://github.com/raydium-io/raydium-cp-swap/blob/b3187ae53a1b95a201f855a59024a12ca8f5b51a/programs/cp-swap/src/lib.rs
- https://github.com/raydium-io/raydium-docs-v1/blob/main/reference/program-addresses.mdx
- https://github.com/raydium-io/raydium-cpi-example/blob/master/README.md

## 2. Pinned account schema and seed rules

The following rules are source-derived from the pinned commit. They are schema/derivation evidence, not evidence that a particular live pool exists or was used in a transaction.

### PoolState

Source: `programs/cp-swap/src/states/pool.rs`

- Anchor zero-copy account, packed C layout.
- `PoolState::LEN = 637` bytes, including the 8-byte Anchor account discriminator.
- Ten 32-byte public keys are stored: AmmConfig, pool creator, token-0 vault, token-1 vault, LP mint, token-0 mint, token-1 mint, token-0 token program, token-1 token program, and observation account.
- Additional state includes authority bump, status, decimals, LP supply, fee counters, open time, epoch, creator-fee settings, and reserved padding.
- The state itself records both token programs. Token-2022 must therefore be handled according to the exact supported extension policy; unknown or unsupported extensions remain fail-closed.

### Standard pool PDA versus custom pool address

The standard pool PDA seed tuple is:

`["pool", amm_config, token_0_mint, token_1_mint]`

The source requires token-0 mint to sort before token-1 mint. However, the initialization source explicitly allows a random non-PDA pool-state account when the CLI signs for it. Therefore **do not assume every valid CPMM pool address is the standard PDA**. For a candidate pool, first prove the exact pool address from the relevant transaction/CPI account role, then determine whether it is the standard PDA or the custom signer path.

### AmmConfig

Sources: `programs/cp-swap/src/states/config.rs` and `programs/cp-swap/src/instructions/admin/create_config.rs`

- `AmmConfig::LEN = 236` bytes, including the Anchor discriminator.
- PDA seeds: `["amm_config", index.to_be_bytes()]` — the index is a 2-byte big-endian integer.
- The account stores `bump` and `index`; both must be checked against the independently derived PDA.
- The commonly published mainnet index-0 config is `D4FPEruKEHrG5TenZ2mpDGEfu1iUvTiqBxvpU8HLBvC2`. This is a known config example, not proof that an unknown candidate pool uses index 0.

### Authority and related PDAs

Sources: `programs/cp-swap/src/lib.rs`, `programs/cp-swap/src/instructions/initialize.rs`, and `programs/cp-swap/src/states/oracle.rs`

- Pool vault / LP mint authority: `["vault_and_lp_mint_auth_seed"]` under the CPMM program.
- Token-0 vault: `["pool_vault", pool_state, token_0_mint]`.
- Token-1 vault: `["pool_vault", pool_state, token_1_mint]`.
- LP mint: `["pool_lp_mint", pool_state]`.
- Observation state: `["observation", pool_state]`.
- PoolState stores `auth_bump`; the derived authority must be compared to the expected authority and all vault/LP-mint token authorities. Caller-provided authority values are never proof.

## 3. Project-branch gap confirmed

At inspected branch head `29ab643f30dcbe4229024e5b714ea7094b532e97`:

- No CPMM-specific evidence module or CPMM-specific regression test file exists.
- `program-manifest.js` contains Raydium CLMM and Meteora entries, but no CPMM program entry.
- Existing CLMM fixtures and CLMM source-equivalence evidence cannot be reused as CPMM proof.
- The project's reported CPMM ProgramData address, upgrade authority, and last deployed slot (`463522946`) are carried forward as reported observations only; this document does not independently re-query or validate them.
- The deployed CPMM executable has **not** been shown equivalent to the pinned source commit above. A source commit pin is not a binary equivalence result.

## 4. Required candidate evidence — still missing

No candidate pool address, token-mint pair, or transaction signature was present in the inspected branch or the retrieved prior project context. Without one of those exact anchors, a real pool cannot be selected or its on-chain accounts fetched without guessing.

The following remain BLOCKED:

1. Exact CPMM pool address proven from a relevant Jupiter inner-instruction/CPI invocation or a supplied transaction signature.
2. Pool account owner equals the canonical CPMM program ID; exact discriminator, 637-byte layout, and supported state decode.
3. Decoded AmmConfig, mint pair, vault pair, LP mint, token-program IDs, observation account, and authority bump reconciled against fetched accounts.
4. AmmConfig owner, 236-byte layout, discriminator, stored index/bump, and PDA derivation.
5. Mint and vault token-account owner/program, mint, authority, initialized/frozen state, and extension policy.
6. Explicit transaction signature/slot and snapshot provenance. A later confirmed RPC account read is current-state evidence, not proof of historical transaction-time bytes.
7. Independent deployed-program provenance/source-equivalence review for the exact deployed binary.

No candidate values, fixtures, pool identities, or proof flags may be synthesized to make these gates pass.

## 5. Safety invariants

- Fail-Closed remains ON.
- Mainnet Trading / Signing / Submission remain OFF.
- Execution Approval remains BLOCKED.
- No PR merge, production deploy, signing, or transaction submission.
- Do not modify `worker.js`, `live-trading.mjs`, Secrets, Cloudflare KV, Namespace, Durable Objects, or Live State.
- Work only on `v29-completion-isolated`; no new stage is introduced.

**Result: CPMM source/schema groundwork recorded; actual CPMM Pool Identity, AmmConfig PDA verification, and transaction-time state remain BLOCKED.**
