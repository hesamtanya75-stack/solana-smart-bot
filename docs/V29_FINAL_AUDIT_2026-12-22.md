# Solana Smart Bot V29 — Final Audit Status
Date: 2026-12-22
Repository: hesamtanya75-stack/solana-smart-bot
Audited branch: v29-completion-isolated
Audited HEAD: d920699b6ada38da7d6b00424824b8160edad91a

## Decision

**V29 remains BLOCKED — NOT APPROVED FOR LIVE EXECUTION.**

This is an evidence-based review of the isolated V29 branch. It does not authorize signing, submission, trading, deployment, PR merge, or execution approval.

## Branch and commit verification

- The Token-2022 clarification code commit is `d920699b6ada38da7d6b00424824b8160edad91a` (parent `fabc52128beda53d43156018415800c92a4b9236`).
- Documentation-only follow-up commits on this isolated branch are `c562428425a30b3a4a91c7ccf8a0ba9206783b12` and `5e6344ebac43135a19b086470a9605c6733ef0fa`.
- The documentation snapshot at `5e6344ebac43135a19b086470a9605c6733ef0fa` was validated by the CI runs listed below. The branch remains separate from `main`; no main-branch update was made.

## CI evidence for the audited HEAD

- Node tests workflow run `51041222577` on documentation snapshot commit `5e6344ebac43135a19b086470a9605c6733ef0fa`: SUCCESS; **275/275 PASS, 0 FAIL**. Snapshot ZIP and SHA-256 artifact upload also completed.
- Isolated V29 Transaction Guard workflow run `51041222573` on the same commit: SUCCESS; **227/227 PASS, 0 FAIL**.
- Both workflow runs are GitHub Actions test/evidence jobs, not deployment checks. The Node artifact SHA-256 is `ecf2b5f1faccdafb1119a22ec9fe21a10ef062c72eb91d783178ffe7d5d1eff6`.
- The earlier Deno deployment status was reported as failed because the organization was suspended for billing. No deployment was performed by this review.

## Token-2022 fee-aware net output — updated evidence

- The Token-2022 output evidence binder requires an inspected Jupiter `route_v2`, verified base account roles, canonical Token-2022 destination program, opaque confirmed ATA/mint evidence, wallet/mint/ATA identity match, TransferFeeConfig, destination TransferFeeAmount, and confirmed epoch provenance.
- The Transaction Guard now calls the fee-aware net-output calculation using the conservative slippage-adjusted gross-output candidate and checks the resulting net amount against caller-supplied `minNetOutAmount`.
- The new regression test verifies gross minus fee equals net, a threshold equal to net passes, a threshold one unit higher fails, missing threshold fails, and gross amount cannot be substituted as the minimum net amount.
- This is **inspection-only**. The caller-supplied threshold is not independently authenticated to the deployed Jupiter route_v2 processor; the route_v2 minimum-output formula and deployed Token-2022 fee semantics remain unverified. `minimumOutputVerified=false`, `token2022FeeSemanticsVerified=false`, and signing/submission remain blocked.
- The read-only TLV parser recognizes `MetadataPointer` plus `TokenMetadata` only when both are present and both metadata addresses bind back to the same mint. A missing, external, or mismatched pair remains unsupported/fail-closed. The parser also recognizes only an empty `ImmutableOwner`; unknown and unimplemented extensions remain unsupported. This is narrow parsing/evidence support, not full Token-2022 instruction/CPI or execution support.

## CPMM identity derivation evidence received

- The CPMM evidence record documents independently recomputed PDA matches for AmmConfig index 11 (bump 254), PoolState (254), vault authority (253), ZOGE token0 vault (255), ZEC token1 vault (253), LP mint (253), and observation account (255), including seed rules and matching decoded current account fields.
- The isolated direct-transaction evidence workflow also validates the confirmed `swap_base_output` instruction, its 13-account role layout, and same-instruction token CPI transfers against a separately verified current PoolState/AmmConfig/vault snapshot. This establishes direct transaction identity evidence for that CPMM swap, not a Jupiter V6 route or transaction-time raw PoolState/AmmConfig bytes.
- Historical transaction-time account bytes/state and audit-to-live 0/14 reconciliation remain unproven.

## Remaining V29 blockers

1. **Historical CPMM account bytes:** the transaction's explorer-rendered token-balance metadata now supplies per-transaction pre/post balances for both vaults at slot `484262363` (ZEC vault 40.81418739 → 40.81423776; ZOGE vault 35,755,894.237794 → 35,755,850.652714). This is partial transaction-level vault-balance evidence only. Raw transaction-time PoolState (637 bytes), AmmConfig (236 bytes), vault account bytes/TLV, and full historical reserves/fee counters remain unproven. The current-state snapshot cannot substitute for those bytes.
2. **Audit-to-live traceability:** Proof of Audits currently reports 0/14 matched and 14 changed. Its own proof-chain counters show 14/14 decoded and 14/14 live-code rebuild, but 0/14 have a report-named handler file, 0/14 print the reviewed commit, and 0/14 establish that reviewed code is the live code. Therefore 0/14 is an unresolved audit-to-live traceability/version-linkage result, not a finding of 14 vulnerabilities. GitHub source comparisons show the reviewed commits are not identical to the POA live-source commit; see the detailed interpretation below. This remains BLOCKED and must not be represented as a pass.
3. **Jupiter route completeness:** `remainingAccountsBound=false`; nested AMM/RFQ remaining-account semantics and other route variants are not generally verified. Unsupported exact-out/shared-account variants must continue to be rejected.
4. **CPMM identity / vault authority derivation:** the supplied independent derivation report records MATCH for AmmConfig (index 11, bump 254), PoolState (bump 254), Vault authority (bump 253), ZOGE token0 vault (bump 255), ZEC token1 vault (bump 253), and LP mint (bump 253), for CPMM program `CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C`. Record this as **reported PDA-derivation PASS** for the identified CPMM pool. The abbreviated addresses and derivation inputs/seeds are not included in the supplied note, so this report does not independently recompute the PDAs. This does not prove transaction-time account bytes/balances, historical pool state, or all other AMM route identities.
5. **Program provenance and approval:** deployed binary/upgrade-authority provenance and independent execution review are incomplete. Every program manifest entry remains `executionApproved=false`.

## Audit-to-live 0/14 — interpretation and source comparison (2026-12-22)

The current Proof of Audits program page reports:
- Instruction decoded: **14/14**.
- Live code rebuilt by POA: **14/14**.
- Audit report names the handler file: **0/14**.
- Reviewed commit printed: **0/14**.
- Reviewed code is the live code: **0/14**.
- Verdict: **0 MATCHED, 14 CHANGED**.

POA separately reports that it rebuilt upstream commit `3d69122790e97cd6aff24e8ba95940793773f58c` and that the resulting executable hash matches the Mainnet executable hash. That supports source-to-binary equivalence for this commit as reported by POA; it does not prove that the audit reports reviewed this exact commit or these exact handlers.

Read-only GitHub compare results against POA's live-source commit `3d69122790e97cd6aff24e8ba95940793773f58c`:
- Mad Shield checked version `8f10f25`: 39 commits behind the live-source commit; all 14 listed instruction handler files differ in the compare result.
- Sec3 checked version `f361e34`: compare status diverged (9 commits ahead and 1 behind); among the 14 listed instruction handler files, 10 differ and 4 are unchanged.
- These are source-file diff statistics, not a semantic audit, vulnerability count, or proof that any particular unchanged handler was actually in the report's review scope.

Required closure evidence: the audit firm/protocol must identify each report's exact reviewed commit, map each instruction to the reviewed handler file(s), state scope/exclusions, and demonstrate whether that reviewed source corresponds to the POA-rebuilt live-source commit. Until that provenance mapping is independently verified, retain the 0/14 gate as BLOCKED.

Sources:
- https://proofofaudits.com/explorer/solana/programs/CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C
- https://github.com/raydium-io/raydium-cp-swap/compare/8f10f25...3d69122790e97cd6aff24e8ba95940793773f58c
- https://github.com/raydium-io/raydium-cp-swap/compare/f361e34...3d69122790e97cd6aff24e8ba95940793773f58c

## Safety gates

- Fail-Closed: **ON**.
- Mainnet trading: **OFF**.
- Signing: **OFF**.
- Submission: **OFF**.
- Execution Approval: **BLOCKED**.
- PR merge: **NOT PERFORMED**.
- Production deploy: **NOT PERFORMED**.
- `worker.js`, Cloudflare KV, Secrets, Namespace, Durable Objects, and Live State: **NOT TOUCHED**.

## Evidence required before reconsidering approval

1. Trusted historical PoolState/AmmConfig/mint/vault state at the transaction slot, or reproducible ledger replay.
2. Raw Token-2022 mint and destination-vault TLV evidence, including supported fee and metadata extension semantics.
3. Pinned deployed Jupiter route_v2 processor semantics and independently authenticated gross/minimum-net-output relationship.
4. Complete account/remaining-account binding for each explicitly supported route variant; otherwise retain rejection.
5. Defensible deployed audit-to-live reconciliation resolving the 0/14 mismatch.
6. Independent review and fresh negative-test matrix after any subsequent code changes.

No new V29 stage is introduced. V29 remains closed to execution.
