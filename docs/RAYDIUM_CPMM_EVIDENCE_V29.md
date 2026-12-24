# V29 — Raydium CPMM Evidence Collection

## Status

**V29 project-side reproducible build verified:** workflow run `50852790538` rebuilt source commit `3d69122790e97cd6aff24e8ba95940793773f58c` and matched the recorded Mainnet executable hash. Audit-to-live matching, raw RPC account/TLV validation, transaction-time state, and execution authorization remain BLOCKED. This record is evidence collection only and does not authorize any execution path.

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
- `program-manifest.js` now records the canonical Raydium CPMM program identity as an explicitly BLOCKED inventory entry; no CPMM runtime adapter is registered.
- Existing CLMM fixtures and CLMM source-equivalence evidence cannot be reused as CPMM proof.
- The project's reported CPMM ProgramData address, upgrade authority, and last deployed slot (`463522946`) are carried forward as reported observations only; this document does not independently re-query or validate them.
- The deployed CPMM executable has **not** been shown equivalent to the pinned source commit above. A source commit pin is not a binary equivalence result.

## 4. Supplied transaction evidence — read-only inspection

Transaction signature:
`4y9wM2cukoYRJnoS3vNNai9CJmrcdXWjaQNMuRx8rKrDyizFvWPmyBJtGSE8RWyMTgaZkrVD8EejaJwfPwjtFMEg`

Solscan transaction details and expanded Raydium CPMM instruction #3 (`swap_base_output`) were inspected read-only.

- Result: SUCCESS; block `484262363`; timestamp `2026-12-21 16:10:25 UTC`.
- Program: `CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C`.
- Instruction account #4, Pool State: `uQSejNKHSTUSxKz3a33G9ZT5F3YFN4HaUG1aYZMkFye`.
- Swap event `poolId` independently reports the same address. **Transaction-level pool identity is therefore established for this swap.**
- Instruction account #3, Amm Config: `CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ`.
- Input mint (ZEC): `A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS`.
- Output mint (ZOGE): `61ZExsqwkQdbSBDjkPYya4UFHGvCtDCTAzz34iYuf4A4`.
- Input vault: `7QJKkmssbZDMN9kyTiNyhSzoNTkD1YeAbfWk9zjzkoCZ`.
- Output vault: `26QLF4guM2yBdTPrMwhgWQJwo39epbWC9BwSmGC19UP1`.
- Observation state: `6PZzXCQX33vAM8zD5ZdLapVTZyMMVHpiNDptpsTPSvAd`.
- Vault authority shown: `GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL`.
- Swap event reports input amount `5037`, output amount `43585080`, input transfer fee `0`, output transfer fee `1307553`, trade fee `13`, creator fee `50`, and `creatorFeeOnInput=true`.
- Instruction data decodes as `max_amount_in=5792`, `amount_out=42277527`. These are instruction parameters; they are not interchangeable with event transfer amounts.
- The input token program is SPL Token; the output token program is Token-2022.

### Direct account-page observations (Solscan, current account views)

Read-only account pages were opened for the pool, AmmConfig, and both vaults:

- Pool State `uQSejNKHSTUSxKz3a33G9ZT5F3YFN4HaUG1aYZMkFye`: owner displayed as canonical Raydium CPMM program ID; allocated data size `637 bytes`.
- AmmConfig `CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ`: owner displayed as canonical Raydium CPMM program ID; allocated data size `236 bytes`.
- ZEC vault `7QJKkmssbZDMN9kyTiNyhSzoNTkD1YeAbfWk9zjzkoCZ`: token mint matches ZEC mint `A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS`; owner/authority displayed as `GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL`; state initialized; allocated size 165 bytes.
- ZOGE vault `26QLF4guM2yBdTPrMwhgWQJwo39epbWC9BwSmGC19UP1`: token mint matches ZOGE mint `61ZExsqwkQdbSBDjkPYya4UFHGvCtDCTAzz34iYuf4A4`; owner/authority displayed as `GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL`; state initialized; allocated size 178 bytes; withheld Token-2022 amount shown as 47.71.

These account-page observations are current-state explorer data. The pool and AmmConfig owner/size observations match the pinned source's expected owner and account lengths, but do not substitute for raw discriminator/field decoding or historical transaction-time account bytes.

Evidence boundary: Solscan's transaction account roles and swap event establish which pool/config/vault addresses this transaction referenced. They do **not** by themselves prove the current fetched account owner, discriminator, exact account layout, stored config index/bump, PDA derivations, or historical transaction-time account bytes.

### Solscan Data-tab decoding and independent PDA derivations

The public Solscan Data tab was inspected read-only for the identified PoolState and AmmConfig. Solscan exposes JSON/Table decoded fields plus Hex/Base64 raw-data views.

**PoolState JSON decode (637 bytes; owner is the canonical CPMM program):**
- `amm_config`: `CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ`
- `pool_creator`: `5CEbueQnq1Ym2uSSx2xXds3jQAqT1BDnkA59RZobSPAG`
- `token_0_vault`: `26QLF4guM2yBdTPrMwhgWQJwo39epbWC9BwSmGC19UP1` (ZOGE)
- `token_1_vault`: `7QJKkmssbZDMN9kyTiNyhSzoNTkD1YeAbfWk9zjzkoCZ` (ZEC)
- `lp_mint`: `2HP36ZxoXu2WysGmYJUVo7P9ZDNNoJgovxbcwVNmUf6h`
- `token_0_mint`: `61ZExsqwkQdbSBDjkPYya4UFHGvCtDCTAzz34iYuf4A4` (ZOGE)
- `token_1_mint`: `A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS` (ZEC)
- `token_0_program`: Token-2022 `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`
- `token_1_program`: SPL Token `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`
- `observation_key`: `6PZzXCQX33vAM8zD5ZdLapVTZyMMVHpiNDptpsTPSvAd`
- `auth_bump`: 253; `status`: 0; `lp_mint_decimals`: 9; `mint_0_decimals`: 6; `mint_1_decimals`: 8
- `lp_supply`: 367629749270; `protocol_fees_token_0`: 1278897243; `protocol_fees_token_1`: 504447; `fund_fees_token_0`: 1367372294; `fund_fees_token_1`: 145020
- `open_time`: 1796682663; `recent_epoch`: 1120; `creator_fee_on`: 2; `enable_creator_fee`: true; `creator_fees_token_0`: 0; `creator_fees_token_1`: 322818. Padding arrays were collapsed by the explorer.

**AmmConfig JSON/Hex decode (236 bytes; owner is the canonical CPMM program):**
- Discriminator prefix: `da f4 21 68 cb cb 2b 6f` (`daf42168cbcb2b6f`)
- `bump`: 254; `disable_create_pool`: false; `index`: 11 (u16 little-endian in account data)
- `trade_fee_rate`: 2500; `protocol_fee_rate`: 120000; `fund_fee_rate`: 40000; `create_pool_fee`: 150000000
- `protocol_owner`: `ProCXqRcXJjoUd1RNoo28bSizAA6EEqt9wURZYPDc5u`
- `fund_owner`: `FUNDduJTA7XcckKHKfAoEnnhuSud2JUCUZv6opWEjrBU`
- `creator_fee_rate`: 10000; `creator_fee_share_rate`: 50000; padding is 14 zero items.

**Independent PDA recomputation** used Solana's PDA construction (SHA-256 over concatenated seeds, program ID, and `ProgramDerivedAddress`, with the Ed25519 off-curve test and descending bump search). Every derived address below matches the account address/decoded state observed above:
- AmmConfig: seeds `["amm_config", u16_be(11)]` → `CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ`, bump 254.
- PoolState: seeds `["pool", AmmConfig, token_0_mint, token_1_mint]`, where token-0 mint bytes sort before token-1 mint bytes → `uQSejNKHSTUSxKz3a33G9ZT5F3YFN4HaUG1aYZMkFye`, PDA bump 254.
- Vault authority: `["vault_and_lp_mint_auth_seed"]` → `GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL`, bump 253; matches PoolState `auth_bump` 253 and vault account owner display.
- Token-0 (ZOGE) vault: `["pool_vault", PoolState, token_0_mint]` → `26QLF4guM2yBdTPrMwhgWQJwo39epbWC9BwSmGC19UP1`, bump 255.
- Token-1 (ZEC) vault: `["pool_vault", PoolState, token_1_mint]` → `7QJKkmssbZDMN9kyTiNyhSzoNTkD1YeAbfWk9zjzkoCZ`, bump 253.
- LP mint: `["pool_lp_mint", PoolState]` → `2HP36ZxoXu2WysGmYJUVo7P9ZDNNoJgovxbcwVNmUf6h`, bump 253.
- Observation: `["observation", PoolState]` → `6PZzXCQX33vAM8zD5ZdLapVTZyMMVHpiNDptpsTPSvAd`, bump 255.

The explorer's PoolState JSON decode and the independently recomputed PDAs agree on the PoolState, AmmConfig, mint ordering, both vaults, LP mint, observation account, and authority bump. This is strong current-account identity/layout evidence. The PoolState raw Hex view was subsequently captured at offset 00000000: `f7 ed e3 f5 d7 c3 de 46` (`f7ede3f5d7c3de46`). It matches the Anchor discriminator computed as the first 8 bytes of SHA-256(`account:PoolState`). The AmmConfig discriminator `daf42168cbcb2b6f` likewise matches the first 8 bytes of SHA-256(`account:AmmConfig`).



### Transaction-time vault token balances — Solscan transaction metadata view (slot 484262363)

A read-only fetch of the Solscan transaction page for `4y9wM2cukoYRJnoS3vNNai9CJmrcdXWjaQNMuRx8rKrDyizFvWPmyBJtGSE8RWyMTgaZkrVD8EejaJwfPwjtFMEg` exposed its Token Balance Change table. The table reports the following per-transaction pre/post token balances for the two pool vaults:

| Vault | Mint | Pre-transaction | Post-transaction | Delta |
|---|---|---:|---:|---:|
| ZEC input vault `7QJKkmssbZDMN9kyTiNyhSzoNTkD1YeAbfWk9zjzkoCZ` | `A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS` | 40.81418739 ZEC | 40.81423776 ZEC | +0.00005037 ZEC (+5,037 raw units) |
| ZOGE output vault `26QLF4guM2yBdTPrMwhgWQJwo39epbWC9BwSmGC19UP1` | `61ZExsqwkQdbSBDjkPYya4UFHGvCtDCTAzz34iYuf4A4` | 35,755,894.237794 ZOGE | 35,755,850.652714 ZOGE | -43.585080 ZOGE (-43,585,080 raw units) |

Evidence classification: **explorer-rendered transaction balance metadata**, tied to the confirmed transaction and its slot. It supports the vault token-balance transition across this transaction, consistent with the already recorded input/output transfer amounts. It is not a raw historical `getAccountInfo` response and does not expose the vault account's full bytes, Token-2022 TLV state, or the PoolState/AmmConfig bytes. It also does not establish the state after every other transaction in the same slot. Preserve the raw historical account-state gate as BLOCKED.

Source: https://solscan.io/tx/4y9wM2cukoYRJnoS3vNNai9CJmrcdXWjaQNMuRx8rKrDyizFvWPmyBJtGSE8RWyMTgaZkrVD8EejaJwfPwjtFMEg

### Token-2022 ZOGE vault public account-page inspection

Read-only inspection of the Solscan public account page for ZOGE vault `26QLF4guM2yBdTPrMwhgWQJwo39epbWC9BwSmGC19UP1` found:

- Account label: Raydium (ZOGE-ZEC) Pool 1.
- Mint: `61ZExsqwkQdbSBDjkPYya4UFHGvCtDCTAzz34iYuf4A4` (ZOGE).
- Vault authority: `GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL`, shown as an off-curve PDA.
- State: initialized.
- Withheld transfer-fee amount: 0.
- Allocated data size: 178 bytes (base token account length is 165 bytes).
- The public account page has no Data tab and does not expose raw Hex/Base64 bytes or itemized Token-2022 TLV extensions. Consequently, the 13-byte extension area is not decoded here and no extension-policy PASS is claimed. A 178-byte allocation alone is insufficient to identify or approve the extension set.

### ZOGE Token-2022 mint extension inspection (Solscan public token page)

Mint `61ZExsqwkQdbSBDjkPYya4UFHGvCtDCTAzz34iYuf4A4` (ZOGE) is owned by Token-2022 program `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`; decimals 6. Solscan's public "View token extensions" section reports:

- `MetadataPointer`: authority NULL; metadata address points to the mint itself.
- `TransferFeeConfig`: config authority and withdraw-withheld authority are both `5KXDF6QnqhBj72hDtJNkkpFaQVUfbFXNybMsp3DiK6tD`; older and newer schedules both report epoch 1108, maximum fee 1,000,000,000,000,000 raw units, and 300 basis points (3.00%); mint withheld amount is 32,289,022,515 raw units.
- `TokenMetadata`: name/symbol ZOGE; URI `https://gateway.irys.xyz/ANNE8T1gdLayVKBKxwsQmQnf7oheJCosSZK6zt1NnuSf`; update authority `WLHv2UAZm6z4KyaaELi5pjdbJh6RESMva1Rnn8pJVVh`; no additional metadata entries.
- Solscan reports `TransferHook`, `PermanentDelegate`, and `DefaultAccountState` not present.
- Mint authority and freeze authority are both `WLHv2UAZm6z4KyaaELi5pjdbJh6RESMva1Rnn8pJVVh`.

Evidence boundary: this is Solscan's decoded public token-extension view, not a raw mint-account byte capture or independent RPC decode. Mint allocated data size was not displayed. Treat the listed extension set as observed explorer evidence; do not mark raw Token-2022 TLV validation PASS. The pool's Token-2022 output path has a 3% transfer fee; preserve fee-aware amount accounting and fail closed for unsupported extensions/semantics. Do not infer the vault's full TLV extension list from its 178-byte allocation.

### V29 Token-2022 implementation boundary (branch code audit)

Current branch audit was performed at V29 HEAD `eb85e2f09ef0da7d04f344a2479fd6a8d7ecd2ce` on `v29-completion-isolated`.

- `solana-account-evidence.js` now supports read-only raw RPC evidence for both classic SPL and canonical Token-2022 ATA/mint accounts. The Token-2022 path derives the ATA with the Token-2022 program ID, checks both account owners, wallet/mint/address/amount/state, parses supported TLV data, and returns identity-tracked evidence from confirmed `getMultipleAccounts` context.
- The optional output-fee path also fetches `getEpochInfo` at confirmed commitment and rejects account snapshots that cannot be placed inside the fetched epoch without crossing an epoch boundary. The exact returned evidence object is identity-tracked; a copied or caller-forged object is not accepted.
- `token-2022-extension-policy.js` currently supports only mint `TransferFeeConfig` and account `TransferFeeAmount`. `MetadataPointer`, `TokenMetadata`, and unknown extensions remain unsupported and fail-closed.
- `swap-amount-policy.js` now contains `validateToken2022NetOutputFromEvidence`, which calculates the epoch-selected transfer fee from the exact opaque output ATA/mint evidence and checks net output against a separately supplied `minOutAmount`. Unit tests cover confirmed epoch evidence, cloned evidence rejection, fee shortfall, and epoch-boundary rejection.
- This output-fee helper is **not yet bound into the actual Jupiter Transaction Guard**. Stage 16 currently matches the route quote's single `outAmount` to the decoder's single `quotedOutAmount`, and the opaque route evidence carries only that one aggregate output scalar. It does not independently carry a gross output amount and a distinct minimum net-output threshold. The same scalar must not be reused as both values. Until the quote/instruction semantics and both amounts are independently authenticated and bound, the fee-aware output check remains BLOCKED at the guard boundary.
- The supplied ZOGE mint's explorer-reported `MetadataPointer` and `TokenMetadata` extensions are outside the current supported extension set. The explorer-reported 3% `TransferFeeConfig` is not a substitute for raw TLV RPC verification. Therefore this specific ZOGE output route remains unsupported and fail-closed under the current policy.
- The RPC tests use controlled RPC-shaped fixtures. No live account fetch for this historical CPMM swap has been performed in this audit, and a current confirmed snapshot would not prove the account bytes at the historical transaction slot.
- Latest Node CI and isolated Transaction Guard CI for the audited HEAD both completed successfully (workflow runs `50851195737` and `50851195562`). These results validate the test suite, not a live CPMM account fetch or CPMM execution.
- No CPMM runtime adapter has been added. `program-manifest.js` records the canonical CPMM program identity as BLOCKED only; this inventory entry does not approve execution. The existing Raydium CLMM source-equivalence result does not establish CPMM deployed-binary equivalence and must not be reused as CPMM proof.

### External deployed-binary rebuild evidence (independent observation)

A current public Proof of Audits record was inspected for the canonical CPMM program:

- ProgramData: `DMawCQzbgNTmbzaESc7o6pvL1KAeetY8zA7jNpzntHhU`.
- Upgrade authority: `FytDrVzDybM1TwFQPGb8qaxZR7dBCzNeqT3vtQsceZQK`.
- Deployment slot: `463522946`.
- Finalized observation slot: `472718301` (2026-11-22 23:04 UTC).
- Two RPC endpoints reportedly returned identical ProgramData account bytes.
- Executable-region hash (solana-verify rule): `7e691824f591590ed44f5716ffc5e1040914e3aaa9ee4effdc47f50951a4f83e`.
- Proof of Audits reports that it independently rebuilt commit `3d69122790e97cd6aff24e8ba95940793773f58c` using Solana 3.1.10 / `solana-verify` 0.5.2; the rebuilt executable hash matched the observed Mainnet executable hash. Its build-log SHA-256 is `34cc3f7f57b69ae409c71990c59c46510da3df578ea473ab761330a9055f0a66`.
- GitHub marks commit `3d69122790e97cd6aff24e8ba95940793773f58c` as signature-verified. The commit adds `initialize_v2` and other source changes compared with the older schema pin `b3187ae53a1b95a201f855a59024a12ca8f5b51a`.

A source-file comparison at both commits found `programs/cp-swap/src/states/pool.rs`, `states/config.rs`, `states/oracle.rs`, `instructions/swap_base_input.rs`, and `instructions/swap_base_output.rs` byte-for-byte identical; `instructions/initialize.rs` and `lib.rs` differ. This includes the exact `swap_base_output` handler used by the supplied transaction. Thus the PoolState/AmmConfig/oracle schema and both swap handlers used by the inspected transaction are unchanged across those two commits, but the complete program source is not identical.

**Evidence boundary:** this is an external independent rebuild/hash-match report, not a build performed by this repository's CI. The same Proof of Audits page reports 14 published instructions, 0 matched, and 14 changed against the audit/review versions it tracks; it explicitly says it cannot tie the audited version to the running code. The build/hash match therefore supports source-to-binary equivalence for commit `3d691227...` as externally reported, but does not establish that the live binary is audit-reviewed, that the older pinned commit `b3187ae...` is the deployed source, or that CPMM is safe to execute. The V29 isolated GitHub Actions workflow reproduced the build for commit `3d691227...` and matched the recorded Mainnet executable hash in run `50852790538` (branch checkout commit `0ea34eea9a4b45e1107ea7b18b0bae3d4e4ee76d`). The artifact is `raydium-cpmm-source-equivalence` (ID `17460057622`; ZIP SHA-256 `fa2f956775c208158d06c490cc14a81a113805140b6cedcfb79c545349209cac`). Project-side reproduction is PASS; independent audit-to-live code review remains BLOCKED. Independent audit-to-live code review remains BLOCKED.

Sources:
- https://proofofaudits.com/explorer/solana/programs/CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C
- https://github.com/raydium-io/raydium-cp-swap/commit/3d69122790e97cd6aff24e8ba95940793773f58c

## 5. Remaining validation gates

1. **Pool identity from this transaction: PASS (transaction-role/event evidence only).** Pool State is `uQSejNKHSTUSxKz3a33G9ZT5F3YFN4HaUG1aYZMkFye`.
2. Pool account owner, allocated size, and decoded field reconciliation: PASS at Solscan decoded-account evidence level (canonical CPMM owner, 637 bytes, decoded state fields reconcile to the identified config/mints/vaults/LP mint/token programs/observation/authority bump). PoolState discriminator: PASS (`f7ede3f5d7c3de46`, raw Hex view and Anchor discriminator recomputation match).
3. AmmConfig owner, allocated size, discriminator, decoded index/bump and PDA derivation: PASS (canonical owner, 236 bytes, discriminator `daf42168cbcb2b6f`, index 11, bump 254; independently derived PDA matches).
4. PoolState, AmmConfig, vault, LP mint, observation and authority PDA derivations: PASS for the exact observed seeds and addresses. Token-account raw extension-policy validation remains BLOCKED.
5. Vault mint and displayed authority/state: PASS at explorer account-page level for both vaults. Full token-account owner/program, authority, extension-policy and withheld-fee reconciliation from raw account data — BLOCKED.
6. Historical transaction-time account bytes/snapshot provenance — BLOCKED. A later confirmed RPC account read is current-state evidence, not proof of historical transaction-time bytes.
7. External deployed-binary rebuild/hash-match report: PASS as third-party evidence for commit 3d691227 and hash 7e691824...f83e. Project-side reproducible-build rerun is PASS (workflow run `50852790538`); audit-to-live code matching remains BLOCKED (the external review reports 0/14 instructions matched).

No candidate values, fixtures, pool identities, or proof flags may be synthesized to make these gates pass.

## 5. Safety invariants

- Fail-Closed remains ON.
- Mainnet Trading / Signing / Submission remain OFF.
- Execution Approval remains BLOCKED.
- No PR merge, production deploy, signing, or transaction submission.
- Do not modify `worker.js`, `live-trading.mjs`, Secrets, Cloudflare KV, Namespace, Durable Objects, or Live State.
- Work only on `v29-completion-isolated`; no new stage is introduced.

**Result: CPMM Pool Identity is PASS at transaction-role/event level for the supplied swap. PoolState/AmmConfig decoded fields, discriminators, owners/sizes, and listed PDA derivations are PASS at the stated explorer/source-derived evidence level. Token-2022 raw account evidence is implemented only for the supported extension subset; this ZOGE mint's MetadataPointer/TokenMetadata remain unsupported. Historical transaction-time raw account capture, distinct gross/minimum output amount binding into the Jupiter Transaction Guard, CPMM deployed-binary equivalence, and execution approval remain BLOCKED.**


## 6. Project-side raw CPMM RPC decode — workflow run 50860864983

Artifact: `raydium-cpmm-source-equivalence` (ID `17463128297`; workflow commit `8d9828c68de272bd8dc3b8ebe015dd7af792a6cd`). The artifact's raw account response and ProgramData response were downloaded and decoded read-only.

- RPC commitment: `confirmed`; account and ProgramData context slot: `484288032`.
- Raw account response SHA-256: `b8bd054d10e9ff0d268309935f684e18ff43a5136d6127342450f06b3917878c`.
- ProgramData response SHA-256: `ceac02932efa7c6b534d08ad42db20f85a916349ab37d7cc184b0aaedff632a7`.
- All nine requested accounts were present. CPMM program account owner/executable, Program-to-ProgramData pointer, ProgramData owner/header variant, deployment slot `463522946`, and upgrade authority matched the pinned observations.
- The same run rebuilt upstream commit `3d69122790e97cd6aff24e8ba95940793773f58c`; `solana-verify` executable hash matched `7e691824f591590ed44f5716ffc5e1040914e3aaa9ee4effdc47f50951a4f83e`. `SOURCE_EQUIVALENCE=PASS`.

### Raw PoolState / AmmConfig / ObservationState

- PoolState: owner is the canonical CPMM program, length 637; raw discriminator `f7ede3f5d7c3de46` matches SHA-256(`account:PoolState`). All ten stored public keys decode to the expected config, creator, vaults, LP mint, mints, token programs, and observation address. `auth_bump=253`, `status=0`, LP decimals 9, token decimals 6/8, creator-fee mode 2, creator fee enabled.
- AmmConfig: owner is the canonical CPMM program, length 236; raw discriminator `daf42168cbcb2b6f` matches SHA-256(`account:AmmConfig`). `index=11`, `bump=254`; stored fee fields and protocol/fund owners decode within the pinned source layout.
- ObservationState: owner is the canonical CPMM program, length 4075; raw discriminator `7aaec5358109a584` matches SHA-256(`account:ObservationState`). Initialized flag is true, pool id equals the identified PoolState, observation index is 5.
- Both vaults are initialized and store the corresponding PoolState mint and authority. The ZOGE Token-2022 vault has a 178-byte account layout with AccountType=Token and TransferFeeAmount TLV (type 2, length 8); its withheld amount in this snapshot is zero. The ZEC SPL Token vault is 165 bytes.
- ZOGE mint owner is the canonical Token-2022 program; mint length 507, decimals 6, initialized, with no mint or freeze authority. ZEC mint and LP mint are canonical SPL Token accounts; decimals are 8 and 9 respectively.

### ZOGE Token-2022 TLV decode

The raw ZOGE mint TLV has exactly three entries, with bounded lengths and no trailing malformed bytes:

- Type 18, length 64: MetadataPointer. Authority option is None; metadata address equals the ZOGE mint.
- Type 1, length 108: TransferFeeConfig. Older and newer schedules both select epoch 1108, 300 basis points, maximum fee 1,000,000,000,000,000; mint-level withheld amount is 46,052,351,537 base units. Config and withdraw authorities decode to the same public key.
- Type 19, length 157: TokenMetadata. Embedded mint equals ZOGE mint; name and symbol are `ZOGE`; URI is `https://gateway.irys.xyz/ANNE8T1gdLayVKBKxwsQmQnf7oheJCosSZK6zt1NnuSf`; additional metadata vector is empty.

The current `token-2022-extension-policy.js` recognizes TransferFeeConfig (type 1) but does not approve MetadataPointer (18) or TokenMetadata (19). Its correct result for this mint remains unsupported / fail-closed. This evidence does not authorize adding either extension to the supported set or binding this mint to a swap guard.

### LP supply reconciliation — source-explained 100-unit reserve

The raw PoolState `lp_supply` is `367629749270`; the LP mint base `supply` is `367629749170`. PoolState is exactly 100 base units higher in the same `getMultipleAccounts` response/context slot. This is explained by the pinned source's `initialize_pool` logic in `programs/cp-swap/src/instructions/initialize.rs`: it sets `lock_lp_amount = 100`, mints `liquidity - lock_lp_amount` to the payer, but initializes `PoolState::lp_supply` with the full `liquidity`. The observed delta is exactly the source-defined 100-unit reserve, not an unexplained mismatch. At 9 LP decimals, this is 0.0000001 LP. The source-level reconciliation is PASS; historical initialization transaction bytes were not re-fetched in this snapshot and remain outside this current-state evidence.

**Evidence boundary:** this is a current confirmed snapshot at slot `484288032`, not historical transaction-time state for the supplied swap. It establishes raw account layouts and decoded values at that slot only. The follow-up workflow run for commit `e4d7340a736f64a5d005533db484703b0f6060a2` has now completed successfully as run `50860924747`: build, executable-hash comparison, and artifact upload all PASS. Its artifact is ID `17464104303` (ZIP SHA-256 `2d224f84c619c2d52b9018d27ca1453fa633b7304b6e12af74ae8256c2a94410`). Its second confirmed RPC snapshot is slot `484289355`; raw account response SHA-256 `dad7358a5ed115587a846370025081de5d970ce5198d7b1a651fed1ad7d804c7`, ProgramData response SHA-256 `ab45e451e4bc33c03a44182a831f2d213fdd7c141c6b6f6436e83eee7fbdfd0c`. PoolState, AmmConfig, ZOGE mint, both vaults, LP mint, and ObservationState retained the same lengths/owners and the same three ZOGE TLV entries; the 100-unit LP reserve remains exactly source-explained.


## 7. Token-2022 metadata evidence decoder — read-only, still unsupported

The V29 evidence module now structurally decodes the two ZOGE metadata extensions without authorizing them:

- Type 18 `MetadataPointer`: requires exactly 64 bytes and exposes optional authority plus metadata address as raw hex.
- Type 19 `TokenMetadata`: parses update authority, embedded mint, UTF-8 name/symbol/URI and bounded additional-metadata entries; rejects malformed lengths, invalid UTF-8, excessive entry counts, truncation, and trailing bytes.
- Both types are deliberately still listed in `unsupportedExtensionTypes`; therefore `supported=false` for the observed ZOGE mint. No metadata extension was added to the allowlist.
- New tests cover valid structural decoding, exact identity/string extraction, malformed pointer length, and malformed metadata length. This is evidence parsing only; it does not bind the mint to Jupiter, Transaction Guard, signing, or submission.

The change is isolated to `token-2022-extension-policy.js`, its focused test file, and this V29 evidence document. Existing Fail-Closed behavior remains mandatory.


## 8. Jupiter fee-parameter inspection boundary

The Transaction Guard inspection result now preserves the decoded Jupiter V6 `slippageBps` and `platformFeeBps` fields alongside `quotedOutAmount`. This is observability/evidence plumbing only; it does not compute or assert a minimum net output and does not authorize execution.

The existing Token-2022 amount policy has a separate evidence-gated net-output calculation: it requires an opaque verified Token-2022 output ATA/mint snapshot plus confirmed epoch provenance, selects the active TransferFeeConfig schedule, and checks the calculated net amount against a supplied minimum. The policy is not yet bound to the compiled Jupiter instruction in Transaction Guard.

**Still blocked:** the compiled-instruction-to-net-minimum binding must be proven against the pinned Jupiter V6 instruction/program semantics before the guard can safely derive the applicable minimum from the decoded instruction. A caller-supplied minimum is not accepted as proof. Until this is independently established and tested, Token-2022 output fee handling remains inspection-only and execution remains blocked.


## 9. Jupiter Token-2022 route-version boundary — source review

A follow-up source review confirms that the current V29 decoder profile must not be treated as proof of Jupiter's current Token-2022 fee path:

- The decoder is pinned to the archived `jup-ag/jupiter-cpi` snapshot `12bc5f67b94a2c3edc74d6e721a19442124a0bad`. That repository describes itself as an Anchor-IDL-generated CPI helper; it is not the current Swap API V2 implementation.
- The V29 account-binding profile for legacy `route` requires the classic SPL Token Program. The current pinned decoder does not decode or bind the complete Swap API V2 instruction profile.
- Jupiter's current developer guide marks Metis Swap V1 deprecated and directs integrators to Swap API V2. It explicitly says `instructionVersion=V2` enables Token-2022 fees and describes `otherAmountThreshold` as the quote's minimum acceptable output after applying slippage. Reference: https://developers.jup.ag/docs/guides/how-to-build-a-custom-swap-with-metis (reviewed 2026-12-21).
- The current Jupiter instruction-parser IDL snapshot at `jup-ag/instruction-parser` commit `e6f77951377847c579112e6a16d8c17c5c092485` contains shared-account route account layouts with optional `token2022Program` and explicit source/destination mint accounts. This is not the same account profile as the V29 legacy `route` binding. Reference: https://github.com/jup-ag/instruction-parser/blob/e6f77951377847c579112e6a16d8c17c5c092485/src/idl/jupiter.ts.
- The April 2024 Offside Labs audit for the older Jupiter Aggregator program records a historical `get_minimum_out_amount` calculation using ceiling division of `amount * (10,000 - slippageBps) / 10,000`, and describes the slippage check on the final output token. Its audited program commit is `7c3a9ae6cbe9034f6108cf2bb260ac578667940c`; this is useful historical V6 evidence, not proof of the current Swap API V2 Token-2022 fee semantics. Reference: https://station.jup.ag/assets/files/Jupiter-Aggregator-Apr-2024-0c8eea115e78830ed70ce748b47debfa.pdf.

**Still BLOCKED:** do not derive a Token-2022 net minimum from the legacy V6 `quotedOutAmount` and `slippageBps` fields, and do not accept quote/API `otherAmountThreshold` as a substitute for verifying the compiled on-chain instruction. The next required evidence is a pinned Swap API V2 instruction/IDL and authoritative on-chain semantics for the gross-to-net output and fee ordering, followed by a separate decoder/account-binding test profile. Until then the existing V29 V6 path remains inspection-only for this purpose; Token-2022 fee binding, signing, submission, and execution approval remain BLOCKED.

The Guard now also exposes `slippageBps` and `platformFeeBps` in its main Jupiter-decoded rejection result, with dedicated assertions. This is observability only and does not change the Fail-Closed decision.


## 10. Jupiter API-version vs on-chain instruction-version clarification — 2026-12-22

The current official Jupiter documentation distinguishes several different version labels. They must not be conflated in the V29 decoder:

- **Swap API V2** is the current HTTP API, including `GET https://api.jup.ag/swap/v2/build`. The official migration page maps the deprecated Metis `/swap/v1/quote` + `/swap/v1/swap-instructions` flow to the new `/swap/v2/build` endpoint and says the response uses the V2 instruction format. It also says Swap V2 defaults to `instructionVersion=V2` / V2 routing instructions in the Jupiter Aggregator Program. Reference: https://developers.jup.ag/docs/swap/migration/metis-to-build (reviewed 2026-12-22).
- **`instructionVersion=V2` on the deprecated Swap V1 `/quote` endpoint** is a distinct on-chain instruction-format selector. The deprecated Metis guide says this option enables Token-2022 fee support, but the same page explicitly labels the Metis Swap V1 API deprecated and directs integrators to Swap API V2. Reference: https://developers.jup.ag/docs/guides/how-to-build-a-custom-swap-with-metis.
- **Solana transaction `transactionVersion=0|1`** is another independent setting. The current `/swap/v2/build` docs use it for legacy/v0 versus Solana v1 transaction packaging; it is not the Jupiter instruction version. Reference: https://developers.jup.ag/docs/swap/build.

The pinned `jup-ag/instruction-parser` IDL snapshot at commit `e6f77951377847c579112e6a16d8c17c5c092485` was fetched directly. It defines legacy `route`, `routeWithTokenLedger`, `sharedAccountsRoute`, `sharedAccountsRouteWithTokenLedger`, `exactOutRoute`, and `sharedAccountsExactOutRoute` instruction entries. The shared-account layouts include explicit source/destination mint accounts and optional `token2022Program`. However, this pinned IDL snapshot does not by itself establish the exact instruction bytes emitted by the current `/swap/v2/build` endpoint or the full on-chain V2 fee/slippage semantics. Reference: https://github.com/jup-ag/instruction-parser/blob/e6f77951377847c579112e6a16d8c17c5c092485/src/idl/jupiter.ts.

The current official Build documentation confirms that `/swap/v2/build` returns a `swapInstruction` (program ID, account metas, base64 data), along with quote fields including `outAmount`, `otherAmountThreshold`, and `slippageBps`. It documents how to assemble, simulate, and send the transaction, but the reviewed API guide does not specify the exact compiled-instruction calculation/order for Token-2022 transfer fees versus Jupiter's slippage minimum. Reference: https://developers.jup.ag/docs/swap/build.

**Conclusion / guard boundary:** this review corrects the version terminology but does not close the proof gap. The current V29 Jupiter V6 decoder and account-binding profile are not verified for the exact `/swap/v2/build` emitted instruction layout and Token-2022 gross-to-net minimum semantics. Do not infer the compiled instruction from the HTTP API version label, and do not infer the on-chain minimum from `otherAmountThreshold` alone. A pinned emitted-instruction fixture (or equivalent authoritative exact instruction schema), plus authoritative program semantics for transfer-fee ordering and the enforced minimum, is still required before adding a V2-specific decoder/account-binding profile. Until then, V2 Token-2022 remains unsupported and Fail-Closed; no code execution path, signing, or submission is enabled.


## 11. First-party Jupiter Aggregator route_v2 IDL and explicit V29 rejection test — 2026-12-22

A first-party Jupiter repository now provides a newer, directly inspectable instruction schema for the V2 instruction family: `jup-ag/rfq-v2-sdk`, pinned commit `f3f30ff2af48f63c11f326a486b8b0eb9611714f`, file `fill-decoder/idls/aggregator.json`. The file was fetched and parsed read-only. Its four V2 instructions are:

| Instruction | Discriminator (decimal bytes) | Account count from IDL |
|---|---|---:|
| `route_v2` | `[187,100,250,204,49,196,175,20]` | 10 |
| `exact_out_route_v2` | `[157,138,184,82,21,244,243,36]` | 10 |
| `shared_accounts_route_v2` | `[209,152,83,147,124,254,216,233]` | 12 |
| `shared_accounts_exact_out_route_v2` | `[53,96,229,202,216,187,250,24]` | 12 |

The direct `route_v2` account profile explicitly separates `source_mint`, `destination_mint`, `source_token_program`, and `destination_token_program`; it also has an optional writable `destination_token_account`, the transfer-authority signer, event authority, and program account. The shared-account profile includes program authority, user transfer authority, source/program-source/program-destination/destination token accounts, both mints, both token programs, event authority, and program. This confirms that the classic single-token-program legacy route binding is not an adequate V2 account-binding profile.

The V2 argument schema also differs: exact-in `route_v2` includes `in_amount`, `quoted_out_amount`, `slippage_bps`, `platform_fee_bps`, `positive_slippage_bps`, and `route_plan`; exact-out has `out_amount`, `quoted_in_amount`, and the same fee/slippage fields. The IDL describes a return value of `u64`. This is sufficient to pin the structural decode inputs, but it is not by itself proof of how the deployed program applies Token-2022 transfer fees relative to its output minimum or what the returned value represents in every route case.

A focused negative test was added to `tests/tx-guard.test.mjs`: all four first-party V2 discriminators are passed to the current V29 V6 decoder and must return `ok=false` with the unsupported-discriminator rejection. This makes the existing fail-closed boundary executable and regression-tested; it does **not** add V2 support.

**Still BLOCKED:** the four `route_v2` variants need a separate V2 decoder and complete account/privilege binding profile, plus authoritative deployed-program semantics or audited fixtures proving Token-2022 transfer-fee ordering and the enforced minimum output. The first-party IDL supplies the instruction structure, not that economic/security proof. Do not map the old V6 decoder's fields onto the V2 schema or enable Token-2022 execution based on this IDL alone.

Reference: https://github.com/jup-ag/rfq-v2-sdk/blob/f3f30ff2af48f63c11f326a486b8b0eb9611714f/fill-decoder/idls/aggregator.json.


## 12. Verification record for route_v2 fail-closed regression — 2026-12-22

Code/test commit: `29d8fce8372b7f743a0eb0f48e2c62b7d72a07b5` (`test(v29): assert Jupiter route v2 remains fail-closed`).

- Isolated V29 Transaction Guard workflow run `50963925571`: **181/181 PASS, 0 FAIL**. The added route_v2 negative test is test 181 and passed.
- Node tests workflow run `50963925712`: **207/207 PASS, 0 FAIL**.
- V29 snapshot artifact ID `17507264194`; ZIP SHA-256: `44999ff5b0ae641434365133b7b56e1dc90386d7e20467428188236a53fcbae2`.
- Both workflows completed successfully for the code/test commit. The following documentation-only commit does not change the tested code.

These results verify the explicit rejection boundary only. They do not indicate V2 decoding support or execution readiness.


## 13. RoutePlanStepV2 nested schema and account-role review — 2026-12-22

The same pinned first-party IDL from section 11 was parsed again, this time including the nested route-plan types and the exact account-meta flags. This is a schema review only; no runtime decoder or account-binding behavior was changed.

### Nested route-plan structure

The four V2 instructions reference `RoutePlanStepV2`, not the legacy `RoutePlanStep`. The pinned IDL defines each step as:

- `swap`: a tagged `Swap` enum value, with optional variant-specific fields;
- `bps`: `u16`;
- `input_index`: `u8`;
- `output_index`: `u8`.

The `Swap` enum contains protocol-specific variants including `Raydium`, `RaydiumClmm`, `RaydiumCP`, `WhirlpoolSwapV2`, `MeteoraDlmmSwapV2`, and `MeteoraDammV2`, among many others. Some variants carry additional fields. For example, `WhirlpoolSwapV2` has `a_to_b` and optional `remaining_accounts_info`; `MeteoraDlmmSwapV2` has `remaining_accounts_info`. That nested type is a vector of slices, each with `accounts_type: u8` and `length: u8`.

**Decoder implication:** a V2 decoder must parse the V2 enum variant and its variant-specific payloads, plus the V2 step indices and optional remaining-account metadata. Reusing the legacy `RoutePlanStep` parser or treating the route plan as a flat list of AMM labels is not schema-equivalent. This IDL structure alone does not prove the runtime CPI account interpretation for every enum variant.

### Exact top-level account roles and privileges

For both direct V2 variants, the IDL declares these positions:

| Index | Role | Required privilege |
|---:|---|---|
| 0 | user transfer authority | signer, readonly |
| 1 | user source token account | writable |
| 2 | user destination token account | writable |
| 3 | source mint | readonly |
| 4 | destination mint | readonly |
| 5 | source token program | readonly |
| 6 | destination token program | readonly |
| 7 | destination token account | optional, writable when present |
| 8 | event authority | readonly; pinned address in IDL |
| 9 | program | readonly |

For both shared-account V2 variants, the IDL declares:

| Index | Role | Required privilege |
|---:|---|---|
| 0 | program authority | readonly |
| 1 | user transfer authority | signer, readonly |
| 2 | source token account | writable |
| 3 | program source token account | writable |
| 4 | program destination token account | writable |
| 5 | destination token account | writable |
| 6 | source mint | readonly |
| 7 | destination mint | readonly |
| 8 | source token program | readonly |
| 9 | destination token program | readonly |
| 10 | event authority | readonly; pinned address in IDL |
| 11 | program | readonly |

These are IDL-declared metas, not proof that transaction-wide compiled privileges have no escalation. Any future binder must reconcile the declared roles against the compiled message, ALT-resolved key order, and the actual optional-account encoding rules. The shared-account and direct-account layouts are distinct and must not share one positional validator.

### V2 argument-width differences

The pinned IDL confirms the following argument order:

- `route_v2`: `in_amount: u64`, `quoted_out_amount: u64`, `slippage_bps: u16`, `platform_fee_bps: u16`, `positive_slippage_bps: u16`, `route_plan: Vec<RoutePlanStepV2>`.
- `exact_out_route_v2`: `out_amount: u64`, `quoted_in_amount: u64`, then the same three `u16` basis-point fields, then `route_plan`.
- `shared_accounts_route_v2`: leading `id: u8`, then the exact-in fields and V2 route plan.
- `shared_accounts_exact_out_route_v2`: leading `id: u8`, then the exact-out fields and V2 route plan.

In particular, V2 `platform_fee_bps` is `u16` in this IDL, unlike the legacy V6 route layouts that use `u8`. A decoder must preserve the declared widths and order; it must not reuse legacy field offsets.

### Decision

The first-party IDL now provides enough structural detail to design a separate V2 parser and per-variant account-role validators, but it does not establish deployed-program behavior for Token-2022 transfer-fee ordering, the precise minimum-output enforcement point, or the semantics of every nested swap variant. No V2 implementation is promoted by this review. All four variants remain rejected by the current decoder and execution remains BLOCKED.

Source: https://github.com/jup-ag/rfq-v2-sdk/blob/f3f30ff2af48f63c11f326a486b8b0eb9611714f/fill-decoder/idls/aggregator.json


## 14. First-party RFQ V2 fixture: nested route payload and remaining accounts — 2026-12-22

The pinned `jup-ag/rfq-v2-sdk` commit also contains a Rust `maker_safety.rs` example and the matching `rfq_v2.json` IDL. These were inspected read-only to determine how one concrete V2 route-plan variant is serialized. This evidence is specific to the `JupiterRfqV2` route-plan variant; it is not a universal account layout for all AMM variants.

### Concrete `JupiterRfqV2` route-plan encoding

The first-party example encodes a `route_v2` step as:

- `route_v2` discriminator (8 bytes);
- `in_amount: u64`;
- `quoted_out_amount: u64`;
- `slippage_bps: u16`;
- `platform_fee_bps: u16`;
- `positive_slippage_bps: u16`;
- Borsh vector length for `route_plan`;
- `Swap::JupiterRfqV2` enum tag 120;
- the RFQ `Side` enum value;
- length-prefixed `fill_data` bytes;
- `bps: u16`, `input_index: u8`, and `output_index: u8`.

The embedded `fill_exact_in` payload has its own discriminator and data layout. Its 11 IDL accounts are: user signer; fill-authority signer; user base and quote token accounts; maker base and quote token accounts; base and quote mints; base and quote token programs; instructions sysvar.

### Remaining-account and optional-account observation

The first-party example places the fixed `route_v2` accounts first, then appends the RFQ program ID followed by the 11 `fill_exact_in` accounts as remaining accounts for the CPI step. In that concrete example, the optional `destination_token_account` is omitted; consequently the event-authority and program entries appear immediately after the two token-program entries in the actual account-meta vector.

This is a concrete warning for the direct V2 binder: the IDL's optional destination account cannot be treated as an always-present positional slot. The binder must implement the exact optional-account encoding/omission rule and then validate the event-authority and program positions. The nested CPI remaining-account block must be parsed separately from the fixed top-level accounts. The RFQ example does not establish how remaining accounts are partitioned for every other `Swap` enum variant.

### RFQ signer and exclusivity evidence

The matching pinned `rfq_v2.json` declares both `user` and `fill_authority` as signers for `fill_exact_in`. It also declares error 6005, `MakerAppearsInOtherInstruction`, with the message that the maker authority appears in other instructions. The first-party example describes this as an on-chain guard against using maker authority/accounts in an unrelated transaction instruction; the SDK's off-chain validation helper mirrors the exclusivity check.

This is protocol-specific RFQ protection, not proof of the Jupiter Aggregator's Token-2022 output-fee ordering or minimum-output calculation. The example itself is a constructed decode/safety fixture and does not demonstrate successful on-chain execution or establish a generic AMM V2 invariant.

### Decision

The V2 structural review now has a first-party concrete serialization example for one nested RFQ route step, including a real optional-account omission case and remaining-account composition. This narrows the parser design requirements but does not close the deployed-program economic-semantics gap. No decoder or binder was enabled; the four V2 instructions remain rejected by the current V29 decoder.

Pinned sources:
- https://github.com/jup-ag/rfq-v2-sdk/blob/f3f30ff2af48f63c11f326a486b8b0eb9611714f/rust-sdk/examples/maker_safety.rs
- https://github.com/jup-ag/rfq-v2-sdk/blob/f3f30ff2af48f63c11f326a486b8b0eb9611714f/fill-decoder/idls/rfq_v2.json
- https://github.com/jup-ag/rfq-v2-sdk/blob/f3f30ff2af48f63c11f326a486b8b0eb9611714f/fill-decoder/src/validation.rs


## 15. First-party SDK route_v2 parser boundary — 2026-12-22

The pinned SDK's `fill-decoder/src/aggregator.rs` was inspected to distinguish its RFQ extraction helper from a complete transaction-security decoder.

Confirmed from the pinned source:

- It recognizes all four V2 route discriminators and distinguishes direct/shared and exact-in/exact-out layouts.
- It parses V2 route arguments using a V2-specific Borsh structure; `platform_fee_bps` is read as `u16`.
- It reads `RoutePlanStepV2` and extracts `JupiterRfqV2` steps using `bps`, `input_index`, and `output_index`.
- For a first-leg RFQ step (`input_index == 0`), its analysis helper estimates that leg's input as route input multiplied by step basis points and divided by 10,000. For other input indexes it does not claim a statically known leg input.
- The helper intentionally uses lenient Borsh deserialization because the route data may have trailing `RemainingAccountsInfo`; the SDK's RFQ extraction path does not constitute strict validation of the complete trailing payload or every AMM variant.

The same source includes a byte-scan fallback for locating the `JupiterRfqV2` enum tag when normal route-plan decoding does not return a fill. That is useful for an RFQ inspection utility, but it is not an acceptable substitute for a strict, bounded, discriminator-led parser at the V29 Transaction Guard boundary: scanning arbitrary bytes for a one-byte enum tag can produce ambiguous candidates and does not validate the full instruction structure.

The inspected RFQ decoder code does not provide a Token-2022 transfer-fee calculation or establish the Aggregator program's final net-output minimum enforcement. Its documented scope is decoding and analysis of embedded RFQ `fill_exact_in` instructions.

**V29 decision:** use the pinned SDK only as corroborating evidence for V2 RFQ serialization and test-fixture design. Do not import its lenient deserializer or byte-scan fallback as a security validator. The current V29 decoder remains unchanged and continues to reject all four V2 variants.

Source: https://github.com/jup-ag/rfq-v2-sdk/blob/f3f30ff2af48f63c11f326a486b8b0eb9611714f/fill-decoder/src/aggregator.rs


## 16. Quote threshold is not transaction-bound evidence — 2026-12-22

A further first-party API contract review was performed against the official `jup-ag/jupiter-quote-api-node` repository, `swagger.yaml`, current `main` snapshot (blob SHA `80c7c58c183057cd7c2b66be6d7444bceb5dba4e`), and the official Jupiter custom-swap guide.

### Exact API contract finding

The official QuoteResponse schema describes:

- `outAmount` as the routing engine's calculated output, including platform and DEX fees but excluding slippage.
- `otherAmountThreshold` as the calculated minimum output after applying `slippageBps` to `outAmount`.
- Explicitly: `otherAmountThreshold` is **not used by the `/swap` endpoint to build the transaction**.
- `instructionVersion` is a QuoteResponse field whose values are `V1` and `V2`; it identifies the swap-program instruction version selected by that API path.

The official custom-swap guide separately documents the legacy Swap V1 quote flow with `instructionVersion=V2` for native SOL output, Token-2022 fees, and future features. This API parameter is not the same concept as Solana transaction serialization version, nor should it be conflated with the four on-chain Aggregator V6 `route_v2` instruction discriminators documented in section 11.

### V29 security consequence

The API's `otherAmountThreshold` is quote metadata. It is not an authenticated field inside the compiled transaction merely because it appears in the API response. A transaction guard must decode and validate the actual compiled instruction data and account/message context. It must not substitute the quote response's `otherAmountThreshold` for an on-chain enforced minimum-output value.

For the on-chain V6 `route_v2` family, the pinned IDL exposes `quoted_out_amount` and `slippage_bps`, but the inspected first-party IDL and RFQ SDK do not establish the deployed program's precise V2 calculation order when Token-2022 transfer fees and platform/positive-slippage fees interact. The 2024 audit describes historical V1 behavior only and is not proof for the newer V2 instructions.

**Decision:** this closes one ambiguity in the evidence model, not the implementation blocker. Do not bind `otherAmountThreshold` as if it were compiled instruction evidence. Keep the four V2 variants rejected until the deployed V2 enforcement semantics and the exact net-output boundary are independently proven. No code, tests, execution paths, or runtime settings were changed by this documentation update.

Pinned/source references:
- Official API schema: https://github.com/jup-ag/jupiter-quote-api-node/blob/main/swagger.yaml (blob SHA `80c7c58c183057cd7c2b66be6d7444bceb5dba4e` at inspection).
- Official custom-swap guide: https://developers.jup.ag/docs/guides/how-to-build-a-custom-swap-with-metis
- Official V2 Aggregator IDL pinned snapshot: https://github.com/jup-ag/rfq-v2-sdk/blob/f3f30ff2af48f63c11f326a486b8b0eb9611714f/fill-decoder/idls/aggregator.json


### V29 raw PoolState and AmmConfig RPC decoder (2026-12-22)

- Added `raydium-cpmm-account-evidence.js`, pinned to the CPMM source layout at `raydium-io/raydium-cp-swap@3d69122790e97cd6aff24e8ba95940793773f58c`.
- The decoder validates canonical CPMM ownership, non-executable account status, canonical base64, exact PoolState length (637), exact AmmConfig length (236), Anchor discriminators, packed PoolState byte offsets, AmmConfig fields, and equality of all ten stored PoolState public keys with independently recorded expected addresses.
- The isolated workflow now performs a read-only Mainnet `getMultipleAccounts` snapshot and runs this decoder against the exact observed PoolState `uQSejNKHSTUSxKz3a33G9ZT5F3YFN4HaUG1aYZMkFye` and AmmConfig `CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ`.
- Workflow run: `50981203527`; workflow commit: `9d7fcecac41f34d15a59e1e6e944b55789deac29`. The raw RPC snapshot and decoder step completed successfully. This verifies **current confirmed account bytes only**; it is not a historical transaction-time snapshot.
- Unit tests: 3 CPMM decoder tests added. Node workflow run `50981203495`: **258/258 PASS**, 0 failures.
- Remaining blockers: no runtime PDA derivation/verification for CPMM pool/config/vault/LP/oracle identities; no raw token-account TLV, mint, vault authority and fee-state validation; no historical transaction-time account proof; no Jupiter Transaction Guard binding; deployed audit-to-live source review still reports 0/14 instructions matched.
- Execution approval remains **BLOCKED**. Mainnet signing, submission, and trading remain OFF. The new decoder is read-only and cannot approve execution.


## 5. Direct CPMM transaction evidence — verified 2026-12-22

The isolated V29 workflow `50988001976` fetched the confirmed transaction and current CPMM account snapshot directly from Solana JSON-RPC, then composed Stage 11 CPI evidence with the Stage 16 direct-CPMM transaction identity verifier.

- Transaction signature: `4y9wM2cukoYRJnoS3vNNai9CJmrcdXWjaQNMuRx8rKrDyizFvWPmyBJtGSE8RWyMTgaZkrVD8EejaJwfPwjtFMEg`
- Transaction status: confirmed successful; slot `484262363`.
- Top-level instruction index: `2`; instruction discriminator/layout: `swap_base_output`.
- Pool: `uQSejNKHSTUSxKz3a33G9ZT5F3YFN4HaUG1aYZMkFye`.
- AmmConfig: `CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ`.
- Input mint/vault: ZEC `A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS` / `7QJKkmssbZDMN9kyTiNyhSzoNTkD1YeAbfWk9zjzkoCZ`.
- Output mint/vault: ZOGE `61ZExsqwkQdbSBDjkPYya4UFHGvCtDCTAzz34iYuf4A4` / `26QLF4guM2yBdTPrMwhgWQJwo39epbWC9BwSmGC19UP1`.
- Input transferChecked: `5037` base units; instruction max input: `5792`.
- Output transferChecked from CPMM vault: gross `43585080` base units; instruction amountOut: `42277527` base units. This verifier does not independently calculate the Token-2022 transfer fee or prove the historical mint extension configuration.
- Inner CPI programs observed: classic SPL Token, Token-2022, and System Program.
- The transaction has no address lookup table references; Stage 11 now explicitly verifies the empty lookup set instead of treating a valid no-ALT transaction as missing ALT evidence.
- Current account snapshot slot: `484495794`, later than the transaction slot. It verifies current PoolState/AmmConfig/vault identity, not historical transaction-time pool bytes.

Latest workflow result: `RAYDIUM_CPMM_TRANSACTION_EVIDENCE=PASS` in run `50988316140`. Latest artifact ID: `17517775689`; summary SHA-256: `8971e77736091394a8aad434d330731b54414c08295eb36fbb8073af225ad9b7`. Latest confirmed account snapshot slot: `484496324`. Node tests: `267/267 PASS`; isolated Transaction Guard tests: `201/201 PASS` on the latest code line.

The direct CPMM evidence is deliberately separate from Jupiter V6 route binding: this transaction is a top-level Raydium CPMM swap, not a Jupiter route. It is audit evidence only; it does not bind a candidate unsigned transaction to the signing boundary and does not authorize execution. `historicalPoolStateVerified=false` and `executionApproval=BLOCKED` remain mandatory.


## 6. Historical transaction-event reconciliation — partial, no paid archive dependency

This section records the strongest historical evidence available from the already captured confirmed transaction. It does not claim a historical PoolState account snapshot.

Target transaction: `4y9wM2cukoYRJnoS3vNNai9CJmrcdXWjaQNMuRx8rKrDyizFvWPmyBJtGSE8RWyMTgaZkrVD8EejaJwfPwjtFMEg`, slot `484262363`.

The transaction's Raydium CPMM swap event reports:
- input amount: `5037` base units;
- gross output amount: `43585080` base units;
- output Token-2022 transfer fee: `1307553` base units;
- instruction `amount_out`: `42277527` base units.

Arithmetic cross-check:
`43585080 - 1307553 = 42277527`.

Therefore the event-reported gross output less the event-reported Token-2022 transfer fee equals the instruction's `amount_out`. This is a useful transaction-time output reconciliation for this specific swap. It is **not** an independent recomputation of the fee from historical raw mint TLV bytes, and it does not establish the full pre/post PoolState, reserves, fee counters, or every account byte at slot `484262363`.

The already recorded current PoolState/vault snapshot is later than the swap slot and must not be substituted for historical state. Standard Solana RPC transaction metadata can establish transaction status, slot, logs, and pre/post balance deltas, but does not return arbitrary historical account data bytes. Exact historical PoolState bytes still require a historical account archive, a previously recorded account-update stream, or deterministic ledger replay from a trusted prior state. See the Solana historical-state distinction in the official RPC model and archive-provider documentation.

Status:
- `historicalTransactionIdentityVerified=true` — transaction/pool identity evidence remains PASS.
- `historicalOutputEventReconciliation=PARTIAL` — arithmetic agrees for the event-reported gross output, fee, and instruction amount.
- `historicalPoolStateVerified=false` — full historical PoolState bytes and state fields remain BLOCKED.
- `executionApproval=BLOCKED`; mainnet signing, submission, and trading remain OFF.

No paid Helius, Alchemy, or other archive subscription is assumed by this partial evidence. Do not promote this result to a full Historical Pool State PASS.

## 10. Finalized block transaction index and transaction-local vault deltas — workflow run 50995167012

The isolated V29 workflow now retrieves the finalized block for the verified transaction slot using getBlock, scans the full transaction list, and requires exactly one first-signature match. The transaction index is the zero-based position in the RPC block's ordered transactions array.

- Transaction signature: 4y9wM2cukoYRJnoS3vNNai9CJmrcdXWjaQNMuRx8rKrDyizFvWPmyBJtGSE8RWyMTgaZkrVD8EejaJwfPwjtFMEg.
- Slot: 484262363.
- **Transaction index: 136 (zero-based).**
- Finalized block transaction count returned by RPC: 630.
- Target instruction index: 2 (zero-based), swap_base_output.
- The finalized block scan found exactly one matching transaction signature.
- The transaction's PoolState, AmmConfig, input vault, and output vault addresses were all present in the resolved account-key list. The scan of all 630 transactions found no other transaction in this block referencing any of those four addresses; each account's only same-block touch was transaction index 136.

### Transaction-local pre/post token balances from finalized block metadata

The getBlock transaction metadata contains pre/post token balances indexed against the transaction's resolved account keys. The workflow matched the vault addresses to those indices and required both pre and post records with the same mint.

| Account | Mint | Pre amount (raw) | Post amount (raw) | Delta (raw) |
|---|---|---:|---:|---:|
| Input vault (ZEC) | A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS | 4,081,418,739 | 4,081,423,776 | +5,037 |
| Output vault (ZOGE) | 61ZExsqwkQdbSBDjkPYya4UFHGvCtDCTAzz34iYuf4A4 | 35,755,894,237,794 | 35,755,850,652,714 | -43,585,080 |

- Input vault decimals: 8; its increase of 5,037 raw units matches the transaction's actual ZEC input transfer amount.
- Output vault decimals: 6; its decrease of 43,585,080 raw units matches the gross ZOGE output transfer amount.
- Both vault entries report vault authority GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL.
- The gross output transfer amount of 43,585,080 and the separate instruction amount_out of 42,277,527 remain distinct. The latter matches the user's net receipt after the reported Token-2022 transfer fee; do not conflate these values.

### Evidence boundary

This establishes transaction ordering and transaction-local pre/post token balances for both vaults from the finalized block's transaction metadata. It is stronger than a later current-account read for the vault balance deltas, but it is not a historical raw-account snapshot:

- Solana getBlock transaction metadata does not provide arbitrary pre/post account data bytes for PoolState or AmmConfig.
- The same-block scan establishes that no other transaction in this block referenced those four accounts; it does not reconstruct their state from earlier slots.
- PoolState and AmmConfig historical bytes, including fee counters and config fields immediately before/after transaction index 136, remain **BLOCKED**.
- The latest separate current-state getMultipleAccounts evidence was observed at context slot 484508108, later than transaction slot 484262363; it must not be represented as historical transaction-time state.

Workflow run 50995167012 completed successfully on isolated branch commit 2775262c37d22c3c4bfa576f24069fad2d051309; artifact raydium-cpmm-transaction-evidence ID 17520805535 contains the machine-readable result. Node CI run 50995166630 also completed successfully with 268/268 tests passing and 0 failures.

**Result update:** transactionIndex is now established as 136 (zero-based); transaction-local pre/post balances for both vaults are established from finalized block metadata; no same-block competing account touches were found. Historical PoolState/AmmConfig raw state remains BLOCKED. Fail-Closed and all execution restrictions remain unchanged.

## 9. Historical PoolState / AmmConfig raw-byte verifier — V29 follow-up

A read-only historical archive verifier is now present on `v29-completion-isolated`:

- `raydium-cpmm-historical-account-evidence.js` requests PoolState and AmmConfig independently through `getAccountInfo` with `encoding=base64`, `commitment=finalized`, and `slot=484262363`.
- It rejects missing accounts, RPC errors, context-slot mismatches, non-canonical raw base64, incorrect owners, account-length/discriminator mismatches, and PoolState identity fields that do not match the pinned pool/config/vault/mint/program/observation identities.
- It emits the raw base64 bytes, byte lengths, SHA-256 digests, decoded fields, and explicit `executionApproval=BLOCKED` state.
- `scripts/verify-raydium-cpmm-historical-raw-account-evidence.mjs` runs the verifier using `SOLANA_ARCHIVE_RPC_URL`; no endpoint or API credential is stored in the repository.
- Four focused mocked-RPC tests cover success, exact-slot rejection, missing/archive-error responses, and owner/discriminator/identity failures.

**CI:** Node workflow run `51013231855` on commit `664faf8e8a6d502eeb90c092c46246b86c85fe5d`: 272 tests passed, 0 failed. This verifies the verifier logic against controlled fixtures; it is not a live historical archive response.

**External evidence still required:** Alchemy documents historical `getAccountInfo({slot})` as an Account Archive feature on paid plans; the free tier does not support the historical slot parameter. Until a compatible archive endpoint is configured and the script returns the actual raw bytes for slot `484262363`, historical PoolState/AmmConfig evidence remains **BLOCKED**, not PASS.

The existing `solana-transaction-time-evidence.js` remains a Solana `getTransaction.blockTime` / `getBlockTime` consistency check only. It does not implement Roughtime certificate delegation, Ed25519 signature verification, nonce inclusion in the Merkle tree, or trusted-time binding to Transaction Guard. Roughtime remains **BLOCKED**. Token-2022 minimum-net-output binding and Audit-to-Live `0/14` also remain **BLOCKED**.

## 11. Raw finalized transaction JSON artifact — workflow run 51026436801

The isolated V29 transaction workflow now preserves the complete JSON-RPC `getTransaction` response as `tx.json`, rather than retaining only the decoded evidence summary.

- Branch commit used by the workflow: `d877ce656371694abe54bb2015062f4e944ad0f4`.
- Request: `getTransaction(signature, { commitment: "finalized", encoding: "json", maxSupportedTransactionVersion: 1 })` against the public Solana Mainnet RPC.
- The returned signature and slot were required to equal the pinned target signature and slot `484262363`; transaction error status had to be null.
- The complete `transaction` payload was required to match the same transaction returned by finalized `getBlock` before the raw response was saved.
- Raw response file: `tx.json`; SHA-256 of the saved JSON file: recorded in `raydium-cpmm-transaction-evidence.json` inside the same artifact.
- Workflow result: `RAYDIUM_CPMM_TRANSACTION_EVIDENCE=PASS`; `EXECUTION_APPROVAL=BLOCKED`.
- Artifact: `raydium-cpmm-transaction-evidence`, ID `17532797478`, workflow run `51026436801`; artifact ZIP SHA-256 `3a8adfa52d0cd4431e6dc371326686a9eb6a47902f3a290136641fc92c23d5cb`.
- Node CI run `51026436854` on the same commit: **272/272 PASS**, 0 failures.

This closes the raw transaction JSON collection item. It does **not** close the historical PoolState/AmmConfig item. The historical verifier remains read-only and requires an archive endpoint that actually supports the historical `slot` parameter and returns context slot `484262363`. No paid archive plan was used or enabled for this run. Until the exact historical raw account bytes are returned and decoded, `historicalPoolStateVerified=false`, `historicalAmmConfigVerified=false`, and execution approval remains **BLOCKED**.


## 12. Supplied Solscan screenshot reconciliation — 2026-12-22

This section records the transaction-flow amounts supplied by the user from Solscan screenshots. It is a transaction-level observation record; it does not upgrade historical PoolState/AmmConfig account bytes or review any additional program.

- Transaction: `4y9wM2cukoYRJnoS3vNNai9CJmrcdXWjaQNMuRx8rKrDyizFvWPmyBJtGSE8RWyMTgaZkrVD8EejaJwfPwjtFMEg`
- Slot: `484262363`; result reported as SUCCESS.
- Venue/instruction: Raydium CPMM.
- Input: `0.00005037 ZEC`.
- Output mint: ZOGE, `61ZExsqwkQdbSBDjkPYya4UFHGvCtDCTAzz34iYuf4A4`.
- Reported transfer path:
  - Vault → `3Vdbsh...`: `43.585080 ZOGE`.
  - `3Vdbsh...` → `9LWBep...`: `42.277527 ZOGE`.
  - Final received: `41.009201 ZOGE`.
- Reported Token-2022 transfer fee: `300 bps` (3%) applied twice.

Arithmetic consistency check at the displayed six-decimal precision:
- `43.585080 × 0.97 = 42.2775276`, which rounds to `42.277528` at six decimals; the screenshot-reported `42.277527` is retained verbatim and must not be silently changed.
- `42.277527 × 0.97 = 41.00920119`, which rounds to the reported final `41.009201`.

The displayed transitions are consistent with a 3% transfer fee rounded up to the next whole raw token unit: the first fee is 1.307553 ZOGE, leaving 42.277527 ZOGE; the second fee is 1.268326 ZOGE, leaving 41.009201 ZOGE. This arithmetic is a cross-check of the displayed amounts, not an independent decode of historical Token-2022 mint TLV bytes. The prior finalized transaction event evidence separately records gross output `43,585,080` raw units and event-reported output fee `1,307,553` raw units; those event values remain transaction metadata, not a substitute for historical mint TLV bytes.

### Explicit unresolved evidence

- Historical PoolState raw bytes/decoded state at slot `484262363`: **UNVERIFIED / BLOCKED**.
- Historical AmmConfig raw bytes/decoded state at slot `484262363`: **UNVERIFIED / BLOCKED**.
- Program `EmTX93...zE4oEU`: **NOT REVIEWED**. Its full address and program identity must not be inferred from the abbreviated label.
- Solscan screenshots support the transaction-level observations above only; they do not prove transaction-time PoolState/AmmConfig raw account contents.

### Safety state

**CLOSED.** Fail-Closed remains active. Execution approval remains **BLOCKED**. Mainnet signing, submission, and trading remain **OFF**. No runtime, worker, secrets, Cloudflare state, or execution path was changed.


## 13. User-supplied EmTX93 program review — 2026-12-22

The following details were supplied by the user as the result of a Solscan program-page review. They are recorded as reported observations; this repository update does not independently verify the program page, deployment metadata, or upgrade authority.

- Full program address: `EmTX93xYtDE3h7G5EF2m9VRPE1UT1XBoohpVmEzE4oEU`.
- Upgradeable: **YES** (as reported).
- Upgrade authority: `DEVVVu...yFFkKn` (abbreviated by the supplied report; full authority address not recorded).
- `security.txt`: **FALSE** (as reported).
- Verified: **FALSE** (as reported).
- Last deployed slot: `382302298` (as reported).
- Review decision: **NOT APPROVED**.

### Outstanding V29 evidence

- Historical PoolState at slot `484262363`: **UNVERIFIED / BLOCKED**.
- Historical AmmConfig at slot `484262363`: **UNVERIFIED / BLOCKED**.
- Program Manifest: open; not re-checked in this report.
- AMM Pool / Vault Authority: open; not re-checked in this report.
- Token-2022 extension support: open; not re-checked in this report.
- Signing Boundary: open; not re-checked in this report.

### Current safety decision

**V29: NOT CLOSED.** Fail-Closed remains active. Live trading remains **DISABLED**. Execution approval remains **BLOCKED**. Mainnet signing and submission remain **OFF**. The EmTX93 program review decision is **NOT APPROVED**.

This section supersedes the earlier Section 12 closure wording for the overall V29 status. It does not change or promote any historical PoolState/AmmConfig result, and it does not authorize execution. No code, runtime, worker, Cloudflare state, secrets, or production configuration was changed.


## 14. CPMM swap account contract and Token-2022 TransferHook boundary — 2026-12-22

The pinned Raydium CPMM source candidate used by the source-equivalence workflow is commit `3d69122790e97cd6aff24e8ba95940793773f58c`.

Source inspection of that exact revision establishes:

- `programs/cp-swap/src/instructions/swap_base_input.rs` defines the shared `Swap` account context with exactly 13 named accounts. `swap_base_output.rs` reuses that same context.
- `programs/cp-swap/src/utils/token.rs` invokes Token-2022 `transfer_checked` through CPI contexts containing only the four standard transfer accounts. These CPMM swap transfer helpers do not forward a dynamic `remaining_accounts` slice.
- The source's `is_supported_mint` allowlist permits only `TransferFeeConfig`, `MetadataPointer`, `TokenMetadata`, `InterestBearingConfig`, and `ScaledUiAmount` extensions (unless a separate initialized support-mint association applies). TransferHook is not in that allowlist.
- SPL TransferHook documentation defines a per-mint `ExtraAccountMetaList` PDA and requires extra accounts for the hook CPI. That mechanism does not create a supported dynamic-account interface in this pinned CPMM swap context.

V29 implementation decision:

- The Stage 16 direct CPMM binder accepts exactly the 13 source-defined top-level accounts. Any additional account is rejected; it is not treated as an inferred hook account.
- The CPMM raw mint evidence parser now applies the pinned source extension allowlist to Token-2022 mints. Unknown extension types, including TransferHook type 14, fail closed.
- Negative coverage explicitly verifies that an added top-level account and a Token-2022 TransferHook mint are rejected.
- This is a fail-closed compatibility boundary, not support for TransferHook swaps. A future source version that adds a verified remaining-account CPI interface would require new source evidence and tests within the existing V29 scope; none is inferred here.

Validation on branch `v29-completion-isolated`, commit `dbd37d9824bf60a0231573a48a6f9bbe13f16a74`:
- Node tests: PASS.
- Isolated transaction guard tests: PASS.
- CPMM transaction evidence workflow: PASS.
- CPMM source-equivalence workflow: pending at the time of this record; no source-equivalence PASS is claimed.
- Execution approval remains BLOCKED. Mainnet trading, signing, and submission remain OFF.
