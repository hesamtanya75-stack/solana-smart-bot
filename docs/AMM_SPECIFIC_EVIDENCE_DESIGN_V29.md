# V29 Stage 16.6 — AMM-Specific Evidence Design

## Status

**Raydium CLMM source-equivalence evidence PASS; aggregate pool identity and execution approval remain BLOCKED. Meteora DLMM has pinned official IDL evidence only and remains unsupported.**

This document records the evidence contract and the limited Raydium CLMM implementation. The Raydium adapter pins source commit `6d7a0f82d2f293c553c69aaf943377367c6c4cc6`. An isolated reproducible build at commit `74491ae6ddf5053970feab8b57711cdf0816dccc` matched the recorded Mainnet executable hash using `solana-verify get-executable-hash`; this is source-equivalence evidence only and does not prove historical transaction-time pool state or grant execution approval.

A quote `ammKey` appearing in one Jupiter CPI invocation proves only CPI association. The new Raydium verifier adds account-owner, PoolState layout/discriminator, pool PDA, config owner/layout, mint pair/decimals, vault PDA, and classic SPL vault mint/authority checks. Keep aggregate `poolIdentityVerified: false`, transaction-time state proof false, destination-vault route binding blocked, and `executionApproval: "BLOCKED"` until deployed-program provenance and historical-state proof are independently established.

## Implemented Raydium CLMM evidence (limited)

- Module: `raydium-clmm-evidence.js`; regression tests: `tests/raydium-clmm-evidence.test.mjs`.
- Pinned source: `raydium-io/raydium-clmm`, commit `6d7a0f82d2f293c553c69aaf943377367c6c4cc6`; PoolState and AmmConfig layouts/discriminators are pinned to that source.
- Verifies the exact Raydium CLMM program owner, PoolState length/discriminator, mint ordering, pool PDA (including optional nonzero seed index), AmmConfig owner/layout, both mint accounts/decimals, both vault PDAs, and classic SPL vault mint/authority/state. **Gap found during source review:** the pinned source derives AmmConfig from `[amm_config, index.to_be_bytes()]` and stores its bump/index, but the current verifier does not re-derive that config PDA or validate those fields. The result now reports `configPdaVerified:false`; this must remain a blocker.
- The route binder now retains opaque verified route-binding identity and the pool address per hop. `verifyRaydiumClmmRouteHopEvidence` accepts only a genuine Stage 16 route binding whose hop is uniquely associated with the Raydium CLMM program.
- Classic SPL Token only: Token-2022 is rejected. This is intentional fail-closed behavior.
- The verifier re-reads the pool together with config, mints, and both vaults in one `getMultipleAccounts` response, rejects a pool-byte change between reads, and checks the RPC context against `minContextSlot` for a route hop. This establishes a coherent current account snapshot, not the historical bytes used during the transaction.
- The isolated source-equivalence workflow run `50757285880` reports PASS for pinned source commit `6d7a0f82d2f293c553c69aaf943377367c6c4cc6` against recorded Mainnet executable hash `4b96e92b8705b24efe621d75ba4aebb208d708e91ab2aaa66e21d3d7965cb16b`. This verifies source equivalence for the pinned build artifact only. Complete ProgramData/upgrade-authority provenance and historical transaction-time pool state remain unverified. Therefore `transactionTimeStateVerified=false`, aggregate `poolIdentityVerified=false`, and the module never grants execution approval.

## Meteora DLMM evidence (identity/schema only)

- Program ID pinned from official Meteora documentation: `LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`.
- Official SDK IDL pinned at `MeteoraAg/dlmm-sdk`, commit `d495a3238c740ad40cee668d126efde19a769b8c`, path `idls/dlmm.json`, version `0.13.1` (75 instructions, 12 account definitions, 88 type definitions).
- Official Meteora documentation states that the `lb_clmm` on-chain program source is not open sourced. Therefore a source rebuild/ELF equivalence claim is unavailable from public source and must not be fabricated.
- `LbPair` discriminator and official account/PDA descriptions are recorded in `docs/METEORA_DLMM_EVIDENCE_V29.md`.
- No live `LbPair` decoder, pool-variant PDA verifier, mint/reserve validation, or Jupiter hop binding is implemented. Meteora remains unsupported and fail-closed; aggregate pool identity and execution approval remain BLOCKED.

## 1. Evidence boundaries

Evidence must be separated into independently verifiable claims. No claim may be inferred from a Jupiter label, quote metadata, caller-supplied allowlist, caller-supplied expected authority, account address shape, or CPI account occurrence alone.

| Claim | Required evidence | Must not be treated as proof |
|---|---|---|
| AMM program identity | Exact program ID, executable account, account owner, deployment/source provenance, pinned reviewed schema and version | Router label or caller allowlist |
| Pool identity | RPC account at the exact pool address; account owner equals the pinned AMM program; supported state decoder accepts the exact layout/version | Pool address present in CPI |
| Mint pair | Decoded pool state identifies both mints; both mint accounts are independently fetched and validated; direction is reconciled with the decoded hop | Quote inputMint/outputMint |
| Vault relationship | Decoded pool state identifies both vault addresses; fetched vault token accounts have the expected mint and independently derived pool authority | A token account with a matching mint |
| Pool authority | Protocol-specific PDA/authority derivation from reviewed seeds/program ID, with independently tested derivation vectors | Caller-provided authority or authority copied from account data |
| CPI association | Verified Stage 11 transaction and exact Jupiter inner-instruction group; target pool and expected AMM program appear in the same relevant invocation | A pool address appearing anywhere in the transaction |
| Snapshot provenance | Transaction signature/slot plus account provenance with explicit temporal semantics and provider/source metadata | Merely requiring account RPC context slot >= transaction slot |
| Route binding | Opaque evidence objects joined to the same route hop, transaction signature, program ID, pool address, mint pair, vault pair, and snapshot provenance | Mutable caller-built object graph |

## 2. Protocol adapter contract

A future implementation may support a protocol only through a reviewed adapter registry keyed by the exact AMM program ID. The registry must not be keyed by a normalized display label.

Each adapter must pin, at minimum:

- Canonical program ID and independently verified deployment identity.
- Source repository, immutable source commit, schema/IDL path, schema digest, and review record.
- Supported pool account discriminators, exact byte lengths or versioned layout rules, and decoder version.
- Exact account-role mapping for pool state, mints, vaults, and authority-related accounts.
- Authority derivation algorithm, seed encoding, program ID, bump rules, and independent known-answer test vectors.
- Supported token program(s), including an explicit decision to reject unsupported Token-2022 extensions or layouts.
- Supported pool versions and migration behavior. Unknown versions must reject.
- A narrow instruction/CPI profile describing which invocation and account roles are expected for the decoded Jupiter hop.

No default adapter, wildcard program, label fallback, or "best effort" decoder is permitted. If an adapter is absent, ambiguous, stale, or inconsistent, reject the hop.

## 3. Required verification sequence

1. Start from genuine opaque Stage 11 evidence. Reuse its immutable transaction snapshot, signature, slot, resolved static/ALT keys, and CPI trace. Reject cloned or caller-forged evidence.
2. Bind the Jupiter decoded hop to the quote only as a consistency check. Treat quote fields and labels as untrusted metadata.
3. Resolve the hop's exact AMM program and pool account from the relevant CPI invocation. Require exactly one unambiguous invocation satisfying the adapter's reviewed account-role profile.
4. Fetch the pool account and require its RPC owner to equal the exact pinned AMM program ID. Require a non-executable account, valid data encoding, supported size/version/discriminator, and bounded parser reads.
5. Decode the pool state using only the selected adapter. Reject trailing/unknown layouts unless the adapter explicitly specifies them.
6. Derive the pool authority independently from the reviewed protocol rules. Compare the derived address with the authority represented by the decoded state or required account role, as specified by the adapter.
7. Fetch both mint accounts and both vault accounts. Verify account owners/token programs, mint initialization and supported extensions, vault mint, vault token authority, state/frozen status, and any protocol-specific constraints.
8. Reconcile decoded pool mint/vault ordering with the hop's input/output direction. Do not assume quote direction is pool storage order.
9. Bind all evidence to the same pool address, AMM program, hop index, transaction signature, and an explicit account-snapshot provenance record. Reject duplicate or conflicting evidence.
10. Return an immutable opaque evidence object created by the module itself. Every boolean proof flag must be derived internally, never copied from caller input.

## 4. Temporal provenance limitation

A normal confirmed `getAccountInfo` / `getMultipleAccounts` response at a context slot greater than or equal to the transaction slot does **not** prove that the returned account bytes were the bytes used during that transaction. The pool or vault may have changed after execution.

Therefore:
- `minContextSlot` or a later context slot is a freshness constraint, not historical-state proof.
- A post-transaction account read may support current account identity checks, but must not be labelled as the exact transaction-time pool state.
- Any claim that pool state or vault balances matched the transaction execution slot requires a separately reviewed historical-state source or cryptographic/ledger proof with explicit slot semantics.
- If that source is unavailable, report the temporal claim as unproven and keep route-level pool/vault proof blocked. Do not downgrade this limitation to a warning.

## 5. Opaque evidence and route join

The eventual adapter verifier should expose a narrow API that accepts genuine Stage 11 evidence and internally fetched/verified RPC account evidence. Successful output should be module-branded (for example, tracked in a private WeakSet), deeply immutable, and unusable after cloning.

The final per-hop join must include:
- transaction signature and slot;
- Jupiter top-level instruction index and decoded hop index;
- exact AMM program ID and pool address;
- pool layout/version and schema digest;
- decoded input/output mint pair;
- both vault addresses and independently derived authority;
- token program and account-owner checks;
- RPC provider/source, commitment, context slot, and temporal-proof classification.

A result may separately report `programIdentityVerified`, `poolStateDecoded`, `mintPairVerified`, `vaultRelationshipVerified`, `authorityDerived`, `cpiAssociationVerified`, and `transactionTimeStateVerified`. The aggregate `poolIdentityVerified` may become true only when every adapter-required identity component is true. The aggregate route/vault proof must remain false when transaction-time state provenance is required but unavailable.

## 6. Required regression matrix

For each future adapter, tests must include positive fixtures sourced from reviewed protocol layouts and negative cases for:

- wrong program ID, wrong account owner, executable pool account, malformed base58 keys, missing account, and RPC errors;
- unknown discriminator, unsupported version, truncated data, oversized data, invalid offsets, and trailing bytes;
- wrong mint pair, swapped mint order, mismatched vault address, wrong vault mint, wrong token program, frozen/invalid token account, and unsupported token extensions;
- wrong authority, wrong seed order, wrong bump, wrong derivation program, invalid derivation vector, and caller-supplied authority substitution;
- pool address in unrelated CPI, multiple matching invocations, wrong stack/instruction association, missing ALT resolution, and wrong hop index;
- mismatched signature, transaction slot, account context provenance, provider, or temporal classification;
- cloned/forged evidence, mutation attempts, duplicate evidence, and mixed evidence from separate transactions;
- unsupported protocol label paired with a known program ID, and a known label paired with an unknown program ID.

Tests must assert that every failure returns a blocked result and never throws across the public evidence API. Tests must also assert that no adapter path changes signing, submission, Worker behavior, Cloudflare configuration, or live state.

## 7. Promotion gates

A protocol remains unsupported until all of the following are independently reviewed and recorded:

1. Deployment/program identity and source provenance.
2. Exact pool state schema and decoder test vectors.
3. Authority derivation rules and independent known-answer vectors.
4. Mint/vault relationship semantics and token-program support.
5. CPI account-role mapping for the exact Jupiter instruction/router profile.
6. Snapshot provenance semantics, including whether historical transaction-time state is actually proven.
7. Positive and adversarial regression tests on the exact candidate commit SHA.
8. Independent security review explicitly authorizing only the evidence scope implemented.

No test count, CI success, quote label, or program allowlist alone can satisfy these gates.

## 8. Explicit non-goals and safety invariants

- No AMM protocol is marked supported or approved by this design.
- No pool identity or vault authority is promoted to PASS.
- No change to `worker.js`, `live-trading.mjs`, Cloudflare KV, Secrets, Namespace, Durable Objects, or Live State.
- No signing, transaction submission, deployment, PR merge, or mainnet execution.
- Fail-Closed remains mandatory. Mainnet Trading / Signing / Submission remain OFF. Execution Approval remains BLOCKED.

Stage 16.6 is complete only as an evidence-design specification; implementation and independent proof remain separate blocked stages.


### Raydium source cross-check — pinned commit `6d7a0f82d2f293c553c69aaf943377367c6c4cc6`

The exact upstream `programs/amm/src/states/pool.rs` confirms the packed `PoolState` field order used by the decoder: `amm_config`, sorted `token_mint_0/1`, `token_vault_0/1`, decimals, and `seed_index`. The source's `PoolState::seeds()` includes `seed_index` only when nonzero, followed by the stored bump. The client derives vaults with `[pool_vault, pool_address, mint]`, matching the verifier's vault PDA derivation. The exact upstream `programs/amm/src/instructions/admin/create_amm_config.rs` independently specifies the config PDA seeds as `[AMM_CONFIG_SEED, index.to_be_bytes()]` and writes `bump` and `index` into the account. The current V29 verifier checks the config account owner, length, and discriminator but not this PDA/bump/index relationship. This is an identified code gap, not a passed check.

