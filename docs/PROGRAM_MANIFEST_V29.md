# V29 Program Manifest and Approval Gate

## Current status

**BLOCKED — independent execution approval has not been granted. Raydium source-equivalence evidence is PASS; Meteora is pinned as IDL/schema-only and remains unsupported.**

`program-manifest.js` is the machine-readable inventory for the isolated V29 review. It pins the exact program IDs and records the implemented evidence scope. It is deliberately not an execution allowlist: every entry has `executionApproved: false`.

The manifest must not be treated as proof that an instruction is safe merely because its program ID is known.

## Inventory

| Program | Pinned identity | Implemented evidence | Execution approval |
|---|---|---|---|
| Solana System Program | Canonical System Program ID | Partial transfer instruction decoder | Not approved |
| Jupiter Aggregator V6 | Pinned V6 program ID | Five instruction-data layouts; exact-key and signer binding for legacy `route`, plus message-header/ALT privilege derivation and exact legacy-route signer/writable-role reconciliation | Not approved |
| Classic SPL Token Program | Canonical classic Token Program ID | Classic token/mint account layout validation | Not approved |
| Token-2022 Program | Canonical Token-2022 Program ID | Read-only raw RPC ATA/mint evidence; TransferFeeConfig/TransferFeeAmount TLV; opaque source balance evidence bound to the pre-sign guard | Not approved |
| Associated Token Account Program | Canonical ATA Program ID | ATA derivation only | Not approved |
| Address Lookup Table Program | Canonical ALT Program ID | On-chain ALT account evidence only | Not approved |
| Raydium CLMM | `CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK` | Pinned PoolState/PDA, mint pair, vault PDA and classic SPL vault evidence; executable-hash source equivalence PASS; AmmConfig PDA check and historical state proof still absent | Not approved |
| Raydium CPMM | `CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C` | Reproducible source hash PASS; current raw PoolState/AmmConfig and PDA/vault/TLV validation; direct confirmed swap instruction and same-instruction token CPI evidence PASS; Helius historical-account adapter implemented but live historical response not verified; Jupiter signing-guard binding remains blocked | Not approved |
| Meteora DLMM | `LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo` | Official IDL/SDK schema pinned; source not open-sourced; no pool decoder/PDA/vault/route proof | Not approved |


## Token-2022 evidence scope

The isolated V29 branch validates read-only Token-2022 ATA and mint snapshots from confirmed `getMultipleAccounts` RPC responses, including canonical Token-2022 program ownership, wallet/mint identity, token balance, account state, and supported `TransferFeeConfig` / `TransferFeeAmount` TLV layouts. The TLV parser also recognizes an empty `ImmutableOwner`, and recognizes `MetadataPointer` plus `TokenMetadata` only when both extensions are present and both addresses bind back to the same mint. Missing, external, or mismatched metadata pairs and unknown/unimplemented extensions remain unsupported and fail-closed. Opaque source evidence is bound to the pre-sign balance check. For Jupiter `route_v2`, opaque Token-2022 output ATA/mint/epoch evidence is bound by Transaction Guard to a conservative slippage-adjusted gross-output candidate; the epoch-selected transfer fee is calculated and the resulting net amount is checked against caller-supplied `minNetOutAmount`. This is inspection-only, not an authenticated Jupiter minimum-output proof: the route_v2 minimum-output formula and deployed processor fee semantics remain unverified, so `minimumOutputVerified=false`, `token2022FeeSemanticsVerified=false`, and execution approval remains blocked. Full Token-2022 instruction/CPI decoding and execution approval remain unsupported and fail-closed. The Raydium CLMM adapter's separate Token-2022 extension support remains disabled.

## Jupiter schema provenance

- Repository: `jup-ag/jupiter-cpi`
- File: `idl.json`
- Pinned commit: `12bc5f67b94a2c3edc74d6e721a19442124a0bad`
- Program ID: `JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4`

This is a pinned historical V6 schema snapshot, not a guarantee of compatibility with every Jupiter Swap V2 router or future deployment.

### Account-binding evidence added in the isolated branch

The decoder now has a separate, fail-closed account-binding validator for the legacy `route` instruction only. It checks the event-authority position against the pinned PDA `D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf`, derived from the pinned Jupiter program ID and the `__event_authority` seed in the pinned Jupiter CPI source. It checks the other account positions against explicitly supplied expected keys:

1. Classic SPL Token Program
2. User transfer authority (must equal the expected wallet and be the sole signer among the instruction accounts)
3. User source token account
4. User destination token account
5. Destination token account
6. Destination mint
7. Platform fee account
8. Event authority
9. Jupiter V6 program

The binding validator rejects missing expected keys, positional mismatches, unexpected signer privileges, and nonzero platform fees. It does not claim that the expected account values are independently trusted merely because they were supplied by a caller. Message privilege flags are derived from parsed header counts and v0 loaded-address ordering, but role-specific writable requirements are checked against the pinned legacy `route` IDL profile: only the optional platform fee account is writable, while the user transfer authority is a readonly signer and the remaining route roles are readonly. Because compiled-message privileges are transaction-wide, the validator rejects any writable escalation on those readonly roles.

Compiled-message signer/writable flags are now derived from the message header counts and Solana v0 address-table ordering (static keys, loaded writable addresses, then loaded readonly addresses), rather than accepting a caller-supplied privilege array. Malformed header counts and duplicate account keys fail closed. This establishes the source of the privilege flags and enforces the pinned legacy `route` role profile. It does **not** establish that this legacy route schema is applicable to all routers or that the entire transaction is safe for execution.

A separate wallet-token evidence binder now joins the legacy route's user wallet, source ATA, user destination ATA, input/output mint expectations, decoded input amount, and confirmed RPC context slot. It requires source balance to cover the decoded input amount and requires source/destination ATA evidence to share one context slot. This is deliberately limited to the legacy route profile and does not independently authenticate the quote/expected mint intent.

### Stage 16.5 — AMM pool identity evidence

**PARTIALLY IMPLEMENTED — Raydium CLMM evidence is available, but aggregate pool identity remains BLOCKED.** The route binder now retains an opaque verified route result and the quoted pool address for each hop. `raydium-clmm-evidence.js` accepts only that genuine route binding for a Raydium CLMM hop uniquely associated with the pinned Raydium program. It validates the pinned PoolState length/discriminator, program account owner, pool PDA (including the optional seed index), AmmConfig owner/layout, mint ordering/decimals, both vault PDAs, and classic SPL vault mint/authority/state. It does not yet derive the AmmConfig PDA from `[amm_config, index.to_be_bytes()]` or validate the stored bump/index; `configPdaVerificationImplemented` remains false. Token-2022 is rejected. The adapter pins source commit `6d7a0f82d2f293c553c69aaf943377367c6c4cc6`.

The adapter re-reads the pool, config, mints, and vaults in one `getMultipleAccounts` response and rejects a changed pool state between reads; `minContextSlot` is only a freshness floor. The isolated reproducible-build workflow at run `50757285880` rebuilt the exact pinned source commit `6d7a0f82d2f293c553c69aaf943377367c6c4cc6` and matched the independently recorded Mainnet executable hash `4b96e92b8705b24efe621d75ba4aebb208d708e91ab2aaa66e21d3d7965cb16b` (`SOURCE_EQUIVALENCE=PASS`). This supports `deployedProgramSourceEquivalenceVerified=true` for the pinned source artifact only. It does not prove historical transaction-time pool/vault state, nor does the repository workflow independently re-fetch the ProgramData account or establish complete upgrade-authority provenance. Therefore `transactionTimeStateVerified=false`, aggregate `poolIdentityVerified=false`, and execution approval remain blocked. Other AMMs remain unsupported; do not infer support from Jupiter labels.

A destination-vault account parser validates classic SPL Token account layout, output mint, supplied authority bytes, token state, and balance. RPC-produced ATA and destination-vault evidence objects are tracked by module-private identity sets and frozen before being returned. However, the expected vault authority is still caller-supplied and no independent AMM pool-state/PDA provenance verifier exists. Therefore the route-level destination-vault binder now fails closed unconditionally with an explicit missing-independent-authority-provenance reason; even a matching caller-supplied authority and genuine RPC account snapshot cannot be promoted to route-bound vault proof. The parser's account-layout result is not pool identity evidence, and it does not prove that the destination vault is the correct pool vault for a particular route hop.




**Important remaining limitations:** role-specific writable privileges are checked only for the pinned legacy `route` profile; other Jupiter variants and router families remain unsupported. The message header and loaded-address arrays are still supplied as parsed evidence; this helper does not parse raw serialized transaction bytes or independently verify signatures. Independent provenance for the expected vault authority is not implemented; the route-level vault binder now explicitly rejects all vault binding attempts until such provenance exists. Proof that the destination vault is the correct pool vault and complete route-hop mint/amount evidence are also not joined to the compiled instruction in one immutable proof. The event-authority PDA is pinned for the legacy `route` layout but is not dynamically derived inside this helper. Jupiter's December 2026 developer announcement says the shared-accounts route event authority is being replaced by the program authority; that newer shared-account layout is not approved here. Optional-account semantics and the four other route layouts have no account-binding approval. This helper is evidence-only and never authorizes execution.


## Raydium CPMM historical account adapter

The historical evidence adapter now uses Helius `getTransactionsForAddress` to resolve the target transaction's zero-based `transactionIndex`, then requests PoolState and AmmConfig from `getHistoricalAccountInfo` at `{ slot, transactionIndex }` with base64 encoding. It validates the returned historical account owners/layouts, the 637-byte PoolState and 236-byte AmmConfig lengths, raw-byte SHA-256 hashes, and each account's `lastUpdatedAt` cursor against the target transaction position.

This corrects the earlier invalid use of standard `getAccountInfo` with a nonstandard `slot` config field. Helius documents that `getHistoricalAccountInfo` returns the account immediately after the selected transaction and that `result.context.slot` is the latest indexed slot, which may be newer than the requested historical slot. The adapter therefore does not require context.slot to equal the historical slot.

**Evidence boundary:** the new adapter has unit-test coverage, but no live historical response has been obtained. Helius documents Historical Accounts as requiring a Business plan or higher. Accordingly, `historicalRawAccountEvidenceLiveResponseVerified=false`, `transactionTimeStateVerified=false`, and the CPMM entry remains unapproved and fail-closed. The successful `getTransactionsForAddress` method can supply the transaction index, but it does not itself provide historical account bytes.

## Required gates before any entry can be approved

1. Independently verify the deployed program identity and pinned source/schema provenance.
2. Decode the full compiled instruction and exact account metas. Complete writable privilege policy and derive/verify optional account and event-authority semantics; the current route helper checks keys and signer roles only.
3. Bind the router metadata to the actual program ID and decoded instruction; metadata alone is not trusted proof.
4. Validate source/destination token accounts, mint, owner, amount, token program, ATA derivation, and relevant token extensions.
5. Bind ALT and CPI evidence to the same transaction message and exact account/program set.
6. Add positive and negative regression tests for every approved instruction variant.
7. Obtain explicit independent review before changing any `executionApproved` value.

## Fail-closed behavior

Unknown programs, unknown instruction discriminators, unsupported router families, missing evidence, mismatched account bindings, and incomplete provenance remain rejected. The transaction guard must continue to reject Jupiter swaps until the complete approval gates above are implemented and tested.

No Worker, KV, Secret, Namespace, Durable Object, or Live State changes are permitted by this review. No signing, submission, deployment, or PR merge is authorized.


## Latest isolated verification

- Node tests: **275 PASS / 0 FAIL** (run `51040802744`, exact HEAD `d920699b6ada38da7d6b00424824b8160edad91a`).
- Transaction Guard tests: **227 PASS / 0 FAIL** (run `51040802728`, exact HEAD `d920699b6ada38da7d6b00424824b8160edad91a`).
- Isolated snapshot artifact was uploaded successfully; ZIP SHA-256: `b9a4f6ff07d6185f19dd3a5775bdd4f6ad0e81f04026b5ab727d597ad9766196`.
- Both workflows ran on `v29-completion-isolated`; no execution approval was granted.


## Raydium CPMM direct evidence update — 2026-12-22

The isolated branch now has a separate read-only direct-CPMM evidence path. It validates the confirmed transaction's top-level `swap_base_output` instruction, exact 13-account role layout, writable fee-payer signer, and same-instruction classic SPL Token / Token-2022 `transferChecked` CPI transfers against a separately verified current PoolState/AmmConfig/vault snapshot.

- Evidence workflow: `50988316140`; artifact: `17517775689`.
- Transaction slot: `484262363`; current account snapshot slot: `484496324`.
- Pool: `uQSejNKHSTUSxKz3a33G9ZT5F3YFN4HaUG1aYZMkFye`.
- The transaction has no ALT references and is a direct Raydium CPMM instruction, not a Jupiter V6 route.
- Stage 11 now verifies an empty ALT lookup set when no tables are present, while still requiring a confirmed CPI trace.
- The current snapshot verifies the PoolState AmmConfig key against the independently derived AmmConfig PDA and verifies the CPMM authority, vault/LP/observation PDAs, vault mint/authority state, and only the explicitly supported Token-2022 vault extension.

This does **not** prove historical transaction-time pool bytes. The Token-2022 TLV parser recognizes only a self-referential MetadataPointer+TokenMetadata pair; this is narrow parser support, not complete metadata semantics. Fee-aware net-output calculation remains inspection-only and is not authenticated to Jupiter route_v2 minimum-output semantics; gross output transfer and instruction minimum output are not treated as equivalent. The direct transaction proof is not a Jupiter V6 signing-boundary proof. The manifest remains `BLOCKED_REVIEW_REQUIRED`, all program entries remain `executionApproved=false`, and no signing, submission, deploy, or merge is authorized.

Latest code-line checks: Node tests **267/267 PASS** and isolated Transaction Guard tests **201/201 PASS**. Direct CPMM transaction evidence workflow **PASS**. The separate Deno deployment status remains failed because the organization is suspended for billing; no deployment was attempted.
