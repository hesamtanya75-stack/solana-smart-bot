# Solana Smart Bot V29 — Final Audit Status
Date: 2026-12-22
Repository: hesamtanya75-stack/solana-smart-bot
Audited branch: v29-completion-isolated
Audited code and manifest snapshot: b1a40dfc7a1eb17cd5d41c45013a8ccaa6590475

## Decision

**V29 remains BLOCKED — NOT APPROVED FOR LIVE EXECUTION.**

This is an evidence-based review of the isolated V29 branch. It does not authorize signing, submission, trading, deployment, PR merge, or execution approval.

## Branch and commit verification

- The Token-2022 clarification code commit is `d920699b6ada38da7d6b00424824b8160edad91a` (parent `fabc52128beda53d43156018415800c92a4b9236`).
- Documentation-only follow-up commits include `c562428425a30b3a4a91c7ccf8a0ba9206783b12`, `5e6344ebac43135a19b086470a9605c6733ef0fa`, and `72b4db759c9a89cecde8b0d1b521ac19472d776f`.
- Historical RPC adapter correction: `20b1c492dc21b4652751bcfcf8d17bd001c7a7a1`.
- Program manifest and manifest-test update: `a7a6b202ccd23a59262496844a44d884492f9382`.
- This audit records the code/manifest snapshot at `a7a6b202ccd23a59262496844a44d884492f9382`. Any subsequent audit-document-only commit does not change the audited code or manifest. The branch remains separate from `main`; no main-branch update was made.

## CI evidence for the audited HEAD

- Node tests workflow run `51061292070` on audited code/manifest commit `b1a40dfc7a1eb17cd5d41c45013a8ccaa6590475`: SUCCESS; **281/281 PASS, 0 FAIL**.
- Isolated V29 Transaction Guard workflow run `51061292049` on the same commit: SUCCESS; **230/230 PASS, 0 FAIL**.
- CPMM transaction evidence workflow run `51061023115` on code commit `dbd37d9824bf60a0231573a48a6f9bbe13f16a74`: SUCCESS; source files/tests are unchanged by the subsequent manifest-only commit `b1a40df`.
- CPMM source-equivalence workflow run `51061023226` on `dbd37d9`: PENDING; no new source-equivalence PASS is claimed.
- These are GitHub Actions test/evidence jobs, not deployment or signing checks.
- The earlier Deno deployment status was reported as failed because the organization was suspended for billing. No deployment was performed by this review.

## Historical RPC adapter correction — evidence boundary

The previous adapter incorrectly called standard `getAccountInfo` with a `slot` field in its config and required `result.context.slot === requestedSlot`. Standard Solana `getAccountInfo` does not expose historical slot selection. Helius provides a separate `getHistoricalAccountInfo` method; its `result.context.slot` is the latest indexed slot and may be newer than the requested historical slot.

The corrected implementation first resolves the target transaction's zero-based index with `getTransactionsForAddress`, then requests both accounts at `{ slot: 484262363, transactionIndex }` through `getHistoricalAccountInfo`. The method returns state immediately after that transaction. Unit tests cover the request schema, transaction-index binding, newer provider context slots, `lastUpdatedAt` ordering, missing/error responses, account owners, discriminators, identity, lengths, and hashes.

This is a **code and mocked-test correction**, not a live historical-data PASS. Helius documents Historical Accounts as available on Business plans and above. The live historical response, raw historical PoolState/AmmConfig bytes, and historical vault/TLV state remain BLOCKED until provider data is actually retrieved and independently checked.

## Jupiter route_v2 remaining-account hardening — code commit 2a1b3b2

The route_v2 base-account validator now distinguishes the empty-remaining-account case from routes carrying additional accounts. It sets `remainingAccountsBound=true` only when the compiled instruction has exactly the 10 pinned base account roles; if any additional account is present, it reports `false` and a status of `unbound-remaining-accounts-present`.

The Token-2022 output-evidence binder now requires this condition. It rejects route_v2 instructions carrying unbound remaining accounts before calculating the slippage-adjusted gross candidate or fee-adjusted net output. This is fail-closed hardening, not general remaining-account binding. It does not establish the semantics of any nested AMM/RFQ account slice or deployed Jupiter processor.

Regression coverage includes the no-remaining-account case, the extra-account rejection, and the existing Token-2022 fee/minimum-net-output checks. The new code commit passed the isolated Guard and full Node CI workflows listed above.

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

1. **Historical CPMM account bytes:** the transaction's explorer-rendered token-balance metadata supplies per-transaction pre/post balances for both vaults at slot `484262363` (ZEC vault 40.81418739 → 40.81423776; ZOGE vault 35,755,894.237794 → 35,755,850.652714). This is partial transaction-level vault-balance evidence only. The historical adapter has been corrected to resolve the exact `transactionIndex` using Helius `getTransactionsForAddress`, then request PoolState (637 bytes) and AmmConfig (236 bytes) through `getHistoricalAccountInfo` immediately after the target transaction. It validates `lastUpdatedAt`, owner/layout, byte lengths, and SHA-256. However, no live historical response has been obtained: Helius Historical Accounts requires a Business plan or higher, and the available account bytes at the current snapshot slot cannot substitute for transaction-time state. Historical vault account bytes/TLV and full historical reserves/fee counters also remain unproven.
2. **Audit-to-live traceability:** Proof of Audits currently reports 0/14 matched and 14 changed. Its own proof-chain counters show 14/14 decoded and 14/14 live-code rebuild, but 0/14 have a report-named handler file, 0/14 print the reviewed commit, and 0/14 establish that reviewed code is the live code. Therefore 0/14 is an unresolved audit-to-live traceability/version-linkage result, not a finding of 14 vulnerabilities. GitHub source comparisons show the reviewed commits are not identical to the POA live-source commit; see the detailed interpretation below. This remains BLOCKED and must not be represented as a pass.
3. **Jupiter route completeness:** the route_v2 decoder now reports `remainingAccountsBound=true` only when the instruction has exactly the 10 pinned base accounts and no remaining accounts. Any present remaining account remains unbound (`false`), and the Token-2022 net-output evidence binder rejects that route rather than calculating output from incomplete account evidence. This does not bind nested AMM/RFQ remaining-account semantics or other route variants; unsupported exact-out/shared-account variants must continue to be rejected.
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

Latest public POA program page read during this review:
- Mad Shield checked version `8f10f25`: POA reports **41 files changed** since review.
- Sec3 checked version `f361e34`: POA labels this **Other commit, no recorded diff**; it does not establish byte/source identity with the running commit.
- Both reports show no handler scope paths; the page therefore records 0/14 report-named handlers and 0/14 instruction-level review-scope links. The page separately reports 0/14 reviewed-commit-to-handler links and 0/14 reviewed-code-is-live links.
- Do not infer Sec3 coverage or equivalence from the fact that its report reviewed a PR/commit. The published POA page currently does not provide a report-path mapping for these 14 instructions.
- These are provenance/coverage facts, not a semantic audit, vulnerability count, or proof that any particular handler is safe.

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


## CPMM account and Token-2022 TransferHook boundary — current V29 implementation

The pinned CPMM source commit `3d69122790e97cd6aff24e8ba95940793773f58c` defines the swap context with 13 fixed accounts; its Token-2022 `transfer_checked` CPI helpers do not forward dynamic remaining accounts. The source mint-extension allowlist excludes TransferHook. V29 therefore rejects any additional top-level CPMM swap account and rejects Token-2022 mint extension type 14 in its raw CPMM mint evidence parser. This is a verified fail-closed boundary, not TransferHook support. Negative tests cover both rejection cases. See Section 14 of `docs/RAYDIUM_CPMM_EVIDENCE_V29.md`.

The current implementation does not alter the existing blockers: historical PoolState/AmmConfig raw bytes remain unavailable, Audit-to-Live remains 0/14, Jupiter minimum-output/Token-2022 fee semantics remain unverified, and execution approval remains BLOCKED.


## Re-audit of current branch HEAD — 2026-12-22

This addendum supersedes the earlier snapshot reference for the current branch HEAD only. It does not authorize execution.

- Code HEAD reviewed: `1c6ffe94fec9a2e0713a9039624656016d232c49`; the subsequent branch HEAD `92d3eb6b63ee084d7acb7a1e6d6b20e31e4b82e9` changes only this audit document.
- The previous audit snapshot `b1a40dfc7a1eb17cd5d41c45013a8ccaa6590475` is 21 commits behind this HEAD.
- The GitHub compare lists eight changed paths since that snapshot: the CPMM capture workflow/script/request and capture evidence note; this audit note; the Jupiter route_v2 evidence-boundary note; the historical CPMM verifier; and its tests.
- Node CI run `51093158002`, job `157768224875`, on documentation-only branch HEAD `92d3eb6b63ee084d7acb7a1e6d6b20e31e4b82e9` completed successfully. The raw job log reports **288 tests, 288 pass, 0 fail**. This is unit/isolated test evidence only.
- The same job packaged the isolated V29 snapshot and SHA-256 and uploaded artifact `solana-smart-bot-v29-stage16-route-cpi-guard-isolated`. It is not a production artifact or authorization to deploy.
- The current `main` ref observed during this review was `0688bc01a0d2b2de20d321c4324e75e7e5759e89`. No write was made to `main`.

### CPMM evidence update

The new read-only forward capture documents transaction `3GHTEVD1pMePA6NocZVanJkixFLqyF2AW3Eg7A6hvZzyYUFkJE3joPr6RzeoFCBFSHDpyiSvdKKLTDDWqm7osGGV` at slot `484609318`. It records before/after raw snapshots for PoolState, AmmConfig, and both vaults; SHA-256 values; canonical owners and byte lengths; and vault raw token amounts that match the transaction's pre/post token-balance metadata. This is forward capture evidence only and is not a substitute for the requested historical state at slot `484262363`.

The historical verifier and artifact builder now cover all four accounts (PoolState 637 bytes, AmmConfig 236 bytes, Token-2022 Vault0 178 bytes, SPL Token Vault1 165 bytes). The artifact builder independently validates each Base64 payload, pinned length, SHA-256, all four historical verification flags, and each last-write cursor, then emits all four raw accounts and decoded fields. The earlier claim that the verifier script/artifact omitted Vault0 and Vault1 is incorrect; the current source does include both vaults. No live Helius historical response has been captured, so this remains **BLOCKED**.

### Reconfirmed blockers at current HEAD

1. **Jupiter V6 route_v2 minimum output:** the decoder exposes `quoted_out_amount` and `slippage_bps`; the helper computes an inspection candidate using ceiling division. Public schema/client documentation and the older audit for legacy `route` variants do not prove the exact deployed `route_v2` processor arithmetic or comparison operand. `minimumOutputVerified=false`.
2. **Token-2022 fee semantics:** the helper computes fee-aware net output from TransferFeeConfig, TransferFeeAmount and epoch evidence, but no exact deployed Jupiter processor evidence proves whether route_v2's on-chain slippage comparison is gross or net of Token-2022 transfer fees across the supported route/CPI path. `token2022FeeSemanticsVerified=false`.
3. **CPMM historical raw account evidence:** the live forward capture is at slot `484609318`; required transaction-time historical state is slot `484262363`. Helius historical RPC response for the exact transaction position remains unavailable in the reviewed evidence. Current/latest snapshots are not acceptable substitutes.
4. **Audit-to-live traceability:** the Proof of Audits result remains 0/14 matched and 14/14 changed. Without audit-firm/protocol-supplied exact reviewed commits, instruction-to-handler scope paths, and a defensible mapping to the POA-rebuilt live source, this cannot be resolved by local repository edits or guessed mappings. Keep BLOCKED; 0/14 is a traceability result, not a count of vulnerabilities.
5. **Program provenance/approval:** deployed binary and upgrade-authority provenance plus independent execution review remain incomplete. Manifest approval remains false/BLOCKED.

### Current safety gate

Fail-Closed **ON**; Mainnet trading **OFF**; signing **OFF**; submission **OFF**; Execution Approval **BLOCKED**. No PR merge or production deploy. No changes to `worker.js`, Cloudflare KV, Secrets, Namespace, Durable Objects, or Live State. Deno was not run or changed. No V29 stage was added.


### CI and deployment-status clarification

The latest Node CI check for branch HEAD `92d3eb6b63ee084d7acb7a1e6d6b20e31e4b82e9` is **SUCCESS** (288/288). A separate pre-existing Deno Deploy commit status reports `Organization suspended - resolve billing to deploy`. No Deno command, Deno workflow, deployment, or Deno configuration was run or changed as part of this V29 review; no deployment occurred. This status is recorded for transparency and is not treated as a V29 code-test result.


## Latest branch-head verification — 2026-12-22

This checkpoint supersedes the earlier CI/branch-head timestamps above. It is documentation-only and does not change the audited runtime code.

- Isolated branch HEAD: `6c79a56c0826a74bcd80b1f9dba846c8dfedd71a`.
- Its parent is `92d3eb6b63ee084d7acb7a1e6d6b20e31e4b82e9`; the latest commit changes only `docs/V29_FINAL_AUDIT_2026-12-22.md`. The previously reviewed code HEAD remains `1c6ffe94fec9a2e0713a9039624656016d232c49`.
- Latest Node CI run `51093311431`, job `157768765910`, on branch HEAD `6c79a56`: **SUCCESS; 288 tests, 288 pass, 0 fail**. The raw log confirms the test totals and successful isolated-artifact packaging/upload.
- CI artifact: `solana-smart-bot-v29-stage16-route-cpi-guard-isolated.zip`; artifact ID `17561941259`; uploaded ZIP SHA-256 `bb69cc6b2aa9aca896babb38ecfcd504e43dbffac2fefee993da2f2d4deb81d6`. This is a test snapshot, not a deployment or execution approval.
- Current `main` remains `0688bc01a0d2b2de20d321c4324e75e7e5759e89`; no write was made to `main`. The branch comparison is divergent (600 commits ahead, 11 behind); do not merge or rebase as part of this V29 isolated audit.
- Review of current source reconfirms that Jupiter `route_v2` inspection is diagnostic-only, `minimumOutputVerified=false`, `token2022FeeSemanticsVerified=false`, and routes with unbound remaining accounts are rejected. The 288 passing tests do not change those evidence flags.
- Historical CPMM adapter and artifact builder include PoolState, AmmConfig, Vault0, and Vault1. No live Helius historical response for exact slot `484262363` and transaction index has been obtained; this remains BLOCKED.
- Audit-to-Live remains 0/14 MATCH. No local mapping was fabricated; external reviewed-commit and handler-scope evidence is still required.

Safety gates remain unchanged: Fail-Closed ON; Mainnet trading/signing/submission OFF; Execution Approval BLOCKED; no PR merge or production deploy. `worker.js`, Cloudflare KV, Secrets, Namespace, Durable Objects, and Live State were not touched. Deno was not run or changed. No new V29 stage was added.


## Token-2022 fee reference vectors — 2026-12-22

A new isolated test file, `tests/token-2022-sdk-reference-vectors.test.mjs`, adds deterministic reference vectors for SPL Token-2022 transfer-fee arithmetic:
- ceiling rounding for fractional fees;
- older/newer fee schedule selection at the epoch boundary;
- maximum-fee capping;
- u64 overflow rejection;
- net-output threshold comparison after fee deduction.

These tests exercise the repository's verified TLV decoder and fee policy. They are arithmetic reference vectors; they do **not** import or execute `@solana/spl-token`, do not fetch live mint/epoch data, and do not prove Jupiter's deployed `route_v2` processor semantics. The user-provided SDK snippet is therefore treated as an independent comparison model, not as a new runtime dependency or an approval signal.

No runtime code, signing boundary, transaction submission path, Worker, secrets, KV, or live state was changed. The V29 evidence flags remain `minimumOutputVerified=false` and `token2022FeeSemanticsVerified=false` pending deployed processor evidence. Fail-Closed remains ON; Mainnet trading/signing/submission remain OFF; Execution Approval remains BLOCKED.


- Follow-up: the reference-vector test title was clarified in commit `077b9f57228c5c7881442b0a2a3f901023c26436`; this changed only the test description, not assertions or runtime code. The immediately preceding Node CI run `51097665420` on parent `6b6930012accdd1d5244a86e0a2a29eeccc5d8bf` completed SUCCESS, including the added reference-vector tests. A fresh CI run on the final documentation checkpoint is still required before reporting final-head test status.


## Final continuation checkpoint — 2026-12-22 (WSOL read-only inspection)

This documentation-only checkpoint records the current isolated branch state after the WSOL ATA inspection changes. It does not alter runtime code or relax any V29 gate.

- Branch code HEAD before this note: `fd43d17902b855d2986a8b8d0c8bf9f6ff78c949`.
- Node full suite run `51111801585`: **350/350 PASS, 0 FAIL**.
- Isolated Transaction Guard run `51111801554`: **279/279 PASS, 0 FAIL**.
- WSOL ATA read-only workflow run `51111610333`: **5/5 PASS, 0 FAIL**. The live confirmed RPC inspection returned **ABSENT** at slot `484668654`; the ATA was not present. This is a successful read-only inspection, not proof of an existing or verified WSOL ATA.
- The Node workflow packaged an isolated test artifact (artifact ID `17567294687`, SHA-256 `e682651adcb8c1d627ce0dbdbd60503f7995155d77f856ae794463b592acb304`). It is not a production artifact or execution authorization.

### Remaining external evidence — no local code change can manufacture it

1. **Historical CPMM account state at slot `484262363`, immediately after transaction `4y9wM2cukoYRJnoS3vNNai9CJmrcdXWjaQNMuRx8rKrDyizFvWPmyBJtGSE8RWyMTgaZkrVD8EejaJwfPwjtFMEg`:** the existing verifier is ready for Helius `getHistoricalAccountInfo`, but no live historical response is available. Alchemy documents historical `getAccountInfo` parameters as paid-plan-only; its free tier does not support them. Corvus Labs documents historical `getAccountInfo({slot})` through genesis, but returns state at the **end of the slot**, not a transaction-index position; its published Starter plan is $160/month. A Corvus slot-end response must not be substituted for the requested immediately-after-transaction state unless the block is independently checked and no later transaction can write any of the four target accounts. No provider endpoint, credential, or live response was supplied in this checkpoint. References: https://www.alchemy.com/docs/solana/account-archive ; https://docs.corvus-labs.io/solana-rpc/historical-accounts ; https://docs.corvus-labs.io/platform/pricing
2. **Audit-to-Live 0/14:** the public Proof of Audits Raydium CPMM page still records 0/14 report-named handler files, 0/14 reviewed commits tied to the running code, and 14 known differences. The page lists Mad Shield's reviewed commit `8f10f25` and Sec3's `f361e34`, but no instruction-to-handler scope paths. Resolving this requires the audit firms/protocol to provide exact reviewed source commits, instruction-to-handler paths, scope and exclusions, and a defensible mapping to the POA-rebuilt deployed source. This cannot be truthfully fixed by guessing paths or editing local documentation. Reference: https://proofofaudits.com/explorer/solana/protocols/raydium-cpmm
3. **Jupiter route_v2 minimum output and Token-2022 fee semantics:** quote/API fields and historical V1 audit material do not prove the deployed route_v2 processor's exact minimum-output comparison and fee ordering. The current evidence flags remain `minimumOutputVerified=false` and `token2022FeeSemanticsVerified=false`. A first-party deployed-processor specification or independently reproducible transaction/source evidence is still required.
4. **Program provenance and independent approval:** upgrade-authority/deployed-binary provenance and independent review remain incomplete. All manifest entries remain `executionApproved=false`.

### Current decision and safety gates

**V29 remains BLOCKED — NOT APPROVED FOR LIVE EXECUTION.** Passing CI validates the code/tests only; it does not close the external evidence gates.

- Fail-Closed: **ON**.
- Mainnet trading, signing, submission: **OFF**.
- Execution Approval: **BLOCKED**.
- PR merge and production deploy: **NOT PERFORMED**.
- `worker.js`, Cloudflare KV, Secrets, Namespace, Durable Objects, and Live State: **NOT TOUCHED**.
- No Deno changes or deployment; no new V29 stage.

## Historical CPMM cursor regression expansion — 2026-12-22

- Test-only commit: `e6c410d0d5d2d38b1ccd4c277a2497b786a509ff`.
- Added an explicit regression test that independently injects a `lastUpdatedAt` cursor after the target transaction for each of PoolState, AmmConfig, Token-2022 Vault0, and SPL Token Vault1. Each case must reject the historical evidence and preserve Execution Approval BLOCKED, signing OFF, and submission OFF.
- Node CI run `51114326945` on the test commit: **SUCCESS; 351 tests, 351 pass, 0 fail**.
- Isolated test artifact ID: `17569379061`; ZIP SHA-256: `ce610e5367bfa57f5064ad79ef17e86dcd014bdb03cab3be6be06ce95149a78e`. The artifact is a test snapshot, not a production artifact or execution authorization.
- This commit changes only `tests/raydium-cpmm-historical-account-evidence.test.mjs`; this audit addendum is documentation-only. No runtime behavior, provider access, secrets, worker, Cloudflare resources, Deno, or live state changed.
- The test expansion does not create a live Helius historical response. Historical CPMM evidence remains BLOCKED; Audit-to-Live remains 0/14; Jupiter route_v2 minimum-output and Token-2022 fee semantics remain unverified. All execution safety gates remain unchanged.

## Jupiter V6 route_v2 account-binder regression coverage — 2026-12-22

- The existing route_v2 decoder-to-Transaction-Guard integration was inspected. `tx-guard.js` calls the pinned route_v2 decoder on the compiled unsigned instruction, then validates the ten pinned base account roles against resolved message keys and privileges. Successful inspection still returns execution approval BLOCKED; signing and submission remain false.
- Test-only commit: `02e15eeff5a0cdcdf0d63aae15f115c3b12ea449`.
- Added direct binder regression coverage for the exact ten-role layout, the no-remaining-account case, and rejection of fee-payer mismatch, source/destination mint aliasing, readonly-role writable escalation, and signer privilege on a remaining account.
- CI on that exact commit:
  - Node tests run `51115155770`: **353 passed, 0 failed**.
  - Isolated V29 Transaction Guard run `51115155782`: **281 passed, 0 failed**.
- This closes additional local decoder/binder regression coverage only. It does not bind arbitrary AMM/RFQ remaining-account identities, nor verify deployed Jupiter route_v2 minimum-output rounding or gross/net Token-2022 transfer-fee semantics. `minimumOutputVerified=false` and `token2022FeeSemanticsVerified=false` remain mandatory.
- No runtime code was changed in this work item. No provider credentials, RPC archive, mainnet, signing, submission, worker, Cloudflare, secrets, or live state were accessed or modified. Fail-Closed remains ON and Execution Approval remains BLOCKED.


## Program manifest reconciliation and route_v2 binder audit — 2026-12-22

- Reconciled `docs/PROGRAM_MANIFEST_V29.md` against `program-manifest.js`: the machine-readable manifest has 12 unique program entries, and every entry remains `executionApproved=false`. Manifest status remains `BLOCKED_REVIEW_REQUIRED`; `executionApprovalGranted=false`.
- Recorded the separate Jupiter V6 `route_v2` account binder without broadening the legacy `route` binding claim. It checks the ten pinned base account roles and compiled-message privileges. `remainingAccountsBound` is true only for the exact ten-account case; additional accounts are explicitly unbound, and the Token-2022 output-evidence binder rejects those unbound routes.
- The binder is inspection-only. It does not bind nested AMM/RFQ account slices, establish pool/vault identity, authenticate the deployed `route_v2` minimum-output arithmetic, or prove Token-2022 fee ordering. `minimumOutputVerified=false` and `token2022FeeSemanticsVerified=false` remain mandatory.
- Evidence before this update: Node CI run `51115400097` on exact HEAD `080231c267994d00346d17ba6d5842187656a30c` completed SUCCESS (**353/353 PASS, 0 FAIL**). Isolated Transaction Guard run `51115155782` on binder test commit `02e15eeff5a0cdcdf0d63aae15f115c3b12ea449` completed SUCCESS (**281/281 PASS, 0 FAIL**). Fresh CI on the resulting manifest/audit commit is required before claiming current-HEAD PASS.
- This update changes only `program-manifest.js`, `tests/program-manifest.test.mjs`, `docs/PROGRAM_MANIFEST_V29.md`, and this audit document. It does not change runtime transaction execution behavior, signing/submission, provider access, Deno, `worker.js`, Cloudflare resources, Secrets, Namespace, Durable Objects, or Live State.

### Safety gate after reconciliation

Fail-Closed **ON**; Mainnet trading/signing/submission **OFF**; Execution Approval **BLOCKED**; all 12 manifest entries **unapproved**. No PR merge, production deploy, or new V29 stage.


## Current isolated branch verification — 2026-12-22 (HEAD 889eb954)

- Verified branch: `v29-completion-isolated`.
- Exact HEAD: `889eb9540bf31757ae7a1e1bc27d8da31efa452c`.
- Parent: `080231c267994d00346d17ba6d5842187656a30c`.
- Commit message: `audit(v29): reconcile program manifest and route v2 binder scope`.
- Node CI run `51116189627`, job `157849326193`, checked out this exact HEAD and completed **SUCCESS**. The raw Node test output was inspected separately: **353 tests, 353 pass, 0 fail**.
- Isolated Transaction Guard run `51116189199`, job `157849324048`, checked out this exact HEAD and completed **SUCCESS**. The job status is verified; a fresh raw test-count extraction was not available in this review, so no new numerical count is asserted here. The preceding verified Guard baseline remains 281/281 on commit `02e15eeff5a0cdcdf0d63aae15f115c3b12ea449`.
- Node workflow uploaded isolated snapshot artifact `17572436367`, ZIP SHA-256 `fe2139c4d4af3ee8f0d4784610d3e18b34be53c9eb74a96abe88ce32d2612d75`. This is a CI evidence artifact, not a production build or deployment authorization.
- The latest commit updates only the program manifest, its tests, and V29 manifest/audit documentation. No runtime transaction execution path, worker, Cloudflare resources, Secrets, Namespace, Durable Objects, Live State, or Deno configuration was changed in this verification.
- The CI results establish regression-test success only. They do not resolve live historical CPMM account bytes at slot `484262363`, Audit-to-Live `0/14`, Jupiter route_v2 deployed minimum-output arithmetic, Token-2022 fee ordering, or deployed program/upgrade-authority provenance.

### Reconfirmed safety gate

Fail-Closed **ON**; Mainnet trading **OFF**; signing **OFF**; submission **OFF**; Execution Approval **BLOCKED**. No PR merge, production deploy, or new V29 stage. All manifest entries remain `executionApproved=false`.

## Documentation-only HEAD verification — 2026-12-22

- Current isolated branch HEAD: `8cfa69d684a6f6722aeabf7a55f65c3174bd33b9`.
- This HEAD is a documentation-only child of code/manifest audit HEAD `889eb9540bf31757ae7a1e1bc27d8da31efa452c`; it does not change runtime code.
- Node tests workflow run `51116964142` on exact HEAD `8cfa69d684a6f6722aeabf7a55f65c3174bd33b9`: completed SUCCESS. The job's test step and isolated snapshot packaging/upload steps all completed successfully. No new numeric test count is asserted here because the raw test output was not extracted in this check.
- Transaction Guard workflow run `51116189199` on parent code HEAD `889eb9540bf31757ae7a1e1bc27d8da31efa452c`: completed SUCCESS. Because current HEAD changes documentation only, this validates the unchanged code snapshot; no new raw count is asserted.
- Read-only ATA workflow run `51111610333` completed SUCCESS on earlier commit `d2a1921d95ddcb17a22e95cfd68faaa4947b9c3e`. It is historical supporting evidence, not a run on current HEAD.
- CPMM source-equivalence workflow run `51109951484` completed SUCCESS on earlier commit `653b209a3cabc3aeb7c8b533751eba9b32ea2de4`; direct transaction evidence workflow run `51108449452` completed SUCCESS on earlier commit `77abae69ed494599ed4c6715f2e80c1fe5f653cb`. These are supporting historical workflow results and are not represented as exact-current-HEAD runs.
- These CI results do not resolve historical account bytes at slot `484262363`, Audit-to-Live `0/14`, deployed Jupiter route_v2 minimum-output semantics, Token-2022 deployed fee ordering, or complete program provenance.
- Safety gates remain unchanged: Fail-Closed **ON**; Mainnet trading/signing/submission **OFF**; Execution Approval **BLOCKED**; no PR merge or production deploy. No `worker.js`, Cloudflare KV, Secrets, Namespace, Durable Objects, or Live State changes. No new V29 stage.

## CPMM deployed-program provenance checkpoint — 2026-12-22

A read-only GitHub Actions source-equivalence job was inspected at the raw job-log level:

- Workflow run: `51109951484`; job: `157830559287`; checked-out isolated branch commit: `653b209a3cabc3aeb7c8b533751eba9b32ea2de4`.
- Pinned Raydium CPMM source commit: `3d69122790e97cd6aff24e8ba95940793773f58c`.
- Mainnet CPMM ProgramData account: `DMawCQzbgNTmbzaESc7o6pvL1KAeetY8zA7jNpzntHhU`.
- Recorded deployment slot: `463522946`.
- Recorded upgrade authority: `FytDrVzDybM1TwFQPGb8qaxZR7dBCzNeqT3vtQsceZQK`.
- The job's raw RPC ProgramData metadata validation completed with `RAW_RPC_PROGRAMDATA_METADATA=PASS`; raw PoolState/AmmConfig and PDA/vault validation steps also completed with PASS.
- Rebuilt executable hash: `7e691824f591590ed44f5716ffc5e1040914e3aaa9ee4effdc47f50951a4f83e`.
- Independently recorded Mainnet executable hash: `7e691824f591590ed44f5716ffc5e1040914e3aaa9ee4effdc47f50951a4f83e`.
- The job log explicitly records `SOURCE_EQUIVALENCE=PASS`. Rebuilt raw ELF SHA-256: `2d9e1c76fd3f760542b19067f3eafaef5febb66bcbfe86bb09f5c7c7b16591de`.

**Scope limitation:** this closes the deployed-source/ProgramData provenance check for the pinned Raydium CPMM deployment represented by that workflow evidence only. It does not close provenance for the other manifest programs, and it does not resolve the separate historical account-state requirement at slot `484262363`. The overall multi-program provenance gate therefore remains partially blocked, not globally PASS.

No runtime code, live state, signing, submission, or deployment was changed by this evidence review. Fail-Closed remains ON; Mainnet trading/signing/submission remain OFF; Execution Approval remains BLOCKED.


## Historical account provider availability cross-check — 2026-12-22

A second first-party provider check was performed for the exact historical account-state requirement at slot `484262363`:

- Alchemy's Solana Account Archive extends `getAccountInfo` with a historical `slot` parameter and update cursors. Its current documentation explicitly states that these historical parameters are available on pay-as-you-go and enterprise plans only; Free-tier accounts cannot use them.
- The user's previously stated Alchemy plan is Free. Therefore this API is not an available no-cost path under the known plan.
- Helius Historical Accounts remains a separate historical-state API and was previously identified as Business-plan-and-above. Standard Solana `getAccountInfo` on either provider returns current state and cannot be treated as transaction-time account bytes.
- No free provider path has yet been established that can return authentic raw PoolState, AmmConfig, and both vault account bytes at the requested historical transaction position. Do not substitute current snapshots, explorer-rendered token balances, or mocked fixtures for those bytes.

References:
- https://www.alchemy.com/docs/solana/account-archive
- https://www.alchemy.com/docs/chains/solana/solana-api-endpoints/get-account-info

**Disposition:** Historical CPMM account evidence remains BLOCKED. No provider plan was changed, no paid service was activated, and no API key or secret was requested or modified. The existing read-only historical adapter and mocked tests remain code-level preparation only, not a live historical-data PASS.

## Historical CPMM artifact provenance hardening — 2026-12-22

- The historical artifact builder now requires the opaque provenance check isVerifiedHistoricalRaydiumCpmmRawAccountEvidence(evidence) before it can serialize a PASS artifact. A hand-built evidence object, a shallow copy, or a partially flagged object cannot satisfy this check.
- The historical account evidence integration test now builds an artifact only from the verifier-returned opaque evidence object and checks that execution approval remains BLOCKED and signing/submission remain false.
- Negative artifact tests cover fully populated forged evidence, shallow copies, partial verification flags, and missing raw-account fields without genuine verifier provenance.
- Commits: d69b0da51fde79f13ac34710b5ad04b0cf6299ef (builder provenance gate and initial integration/negative test changes); ec89e17ab42eebc61ab08baf4ba9de625889d43b (additional partial-flag and missing-account negative cases).
- An intermediate CI run exposed four legacy artifact tests that constructed synthetic objects and expected field-level validation errors. Those tests were correctly rejected by the new provenance gate; the test file was then rewritten so the cases explicitly assert rejection of unverified objects rather than treating synthetic fixtures as trusted evidence.
- Final Node CI run 51128732352 on exact isolated HEAD ec89e17ab42eebc61ab08baf4ba9de625889d43b: 361 tests, 361 pass, 0 fail. The job also completed isolated ZIP packaging and artifact upload successfully; artifact ID 17577391794.
- This hardening establishes artifact provenance enforcement in code and mocked tests only. It does not retrieve live Historical RPC bytes at slot 484262363; that gate remains BLOCKED.

Safety gates remain unchanged: Fail-Closed ON; Mainnet trading/signing/submission OFF; Execution Approval BLOCKED. No main-branch change, PR merge, production deployment, worker/Cloudflare/Secrets/Namespace/Durable Object/Live State modification, or new V29 stage.

## CPMM reproducible-build verification refresh — 2026-12-22

- Read-only workflow run `51129247005` completed SUCCESS for the pinned Raydium CPMM source commit `3d69122790e97cd6aff24e8ba95940793773f58c`.
- The workflow's raw Mainnet RPC checks completed: Program/ProgramData metadata validation, raw PoolState/AmmConfig validation, and PDA/vault validation all reported PASS.
- The `solana-verify 0.5.2` reproducible build completed. Rebuilt executable hash and the recorded Mainnet executable hash both equal `7e691824f591590ed44f5716ffc5e1040914e3aaa9ee4effdc47f50951a4f83e`; the workflow log explicitly records `SOURCE_EQUIVALENCE=PASS`.
- Rebuilt ELF SHA-256: `2d9e1c76fd3f760542b19067f3eafaef5febb66bcbfe86bb09f5c7c7b16591de`.
- Evidence artifact: [raydium-cpmm-source-equivalence.zip](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/51129247005/artifacts/17577402266), artifact SHA-256 `df36bbbaf54ff5c1a8bcfc8b989595aa06951f343c4c8c6de7b2bed625ab7cab`.
- A separate source-equivalence run `51129367373` associated with code commit `8e8ee18dd5165c9f9b32720849b487976a8cdc9a` remained in progress at this checkpoint; no result is inferred for that run.
- Scope: this PASS applies only to the pinned Raydium CPMM deployment and the evidence captured by this workflow. The RPC account snapshot is current confirmed state, not transaction-time historical state at slot `484262363`. Historical CPMM account evidence, Audit-to-Live 0/14, Jupiter route_v2 minimum-output semantics, Token-2022 deployed fee semantics, and approval for all other programs remain BLOCKED.

Safety gates remain unchanged: Fail-Closed ON; Mainnet trading/signing/submission OFF; Execution Approval BLOCKED. No PR merge, production deployment, main-branch write, or live-state modification.

## Historical Account API compatibility check — 2026-12-22

The current Helius primary documentation was checked against the adapter request/response contract:

- `getTransactionsForAddress` returns the zero-based `transactionIndex` within the block and supports slot/signature/status filters. The adapter resolves the exact successful transaction before requesting account state.
- `getHistoricalAccountInfo(address, { slot, transactionIndex }, { encoding: "base64", commitment: "finalized" })` is the documented request shape. Helius explicitly defines the unchanged transaction index as the state immediately after that transaction; index minus one is the state immediately before it.
- `lastUpdatedAt` identifies the last write at or before the requested position. The adapter's same-slot index comparison and its handling of a newer `context.slot` follow the documented semantics; `context.slot` is the latest indexed slot, not the requested historical slot.
- Helius documents Mainnet Historical Account API availability on **Business plan or higher**, with historical coverage beginning at slot `444959999`. The target slot `484262363` is within that documented coverage range, but the account must still be queried live.
- The user-reported available Helius tier is Free; therefore the required Business-only Historical Account API is not available through that account. No request result, raw historical bytes, or historical PASS is claimed. Current-state RPC snapshots and explorer token-balance deltas are not substitutes for transaction-position PoolState/AmmConfig/Vault bytes.

Primary provider references:
- https://www.helius.dev/docs/rpc/historical-accounts
- https://www.helius.dev/docs/rpc/gettransactionsforaddress

The existing mocked tests validate the adapter's request shape, transaction index, before/after ordering, provider context semantics, raw layouts, owner/identity checks, TLV, hashes, and fail-closed artifact provenance. They do not grant access to the paid provider endpoint or prove live historical data.

Safety gates remain unchanged: Fail-Closed ON; Mainnet trading/signing/submission OFF; Execution Approval BLOCKED. No PR merge, production deployment, main-branch write, or live-state modification.

## CI after Historical Account API documentation refresh

- Documentation commit: `b9c5ec25bf58ed103d6831d17130081efba25b50`.
- Node tests workflow run `51131133839`: SUCCESS; **361 PASS / 0 FAIL**. Safety tests and isolated V29 ZIP/SHA-256 packaging/upload steps also completed successfully.
- This commit changes the audit document only; it does not change executable code, transaction guards, signing boundaries, or live configuration.
- CPMM Source Equivalence run `51129367373` remains separately in progress at the pinned Raydium CPMM binary rebuild step; its final rebuilt-hash comparison has not yet completed.

## Isolated V29 continuation verification — 2026-12-23

Verified branch: `v29-completion-isolated`
Verified HEAD: `4ddf38c891f89a856bb6b17a1bf5037a0bd7ed83`

### CI results at this HEAD

- Node tests workflow run [51244737289](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/51244737289): SUCCESS; **361/361 PASS, 0 FAIL**.
- The Node workflow also packaged and uploaded the isolated branch snapshot and checksum successfully.
- CPMM source-equivalence workflow run [51244737410](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/51244737410): SUCCESS.
- CPMM workflow checked out the exact isolated event commit, completed read-only account decoding and PDA/vault validation, rebuilt the pinned candidate source, and reported:
  - Mainnet-observed executable hash: `7e691824f591590ed44f5716ffc5e1040914e3aaa9ee4effdc47f50951a4f83e`
  - Rebuilt executable hash: `7e691824f591590ed44f5716ffc5e1040914e3aaa9ee4effdc47f50951a4f83e`
  - Raw rebuilt ELF SHA-256: `2d9e1c76fd3f760542b19067f3eafaef5febb66bcbfe86bb09f5c7c7b16591de`
  - Workflow's Mainnet observation slot: `472718301`
  - Result: `SOURCE_EQUIVALENCE=PASS`

### Evidence boundary and unresolved blockers

This source-equivalence result is tied to the workflow's recorded Mainnet observation at slot `472718301`. It is **not** historical PoolState/AmmConfig evidence for transaction slot `484262363`, and it must not be used as a substitute for that requested historical snapshot.

The latest CI pass does not resolve:
- Historical PoolState/AmmConfig and vault account bytes at slot `484262363`.
- Proof-of-Audits audit-to-live traceability (reported 0/14 matched).
- Deployed Jupiter `route_v2` minimum-output processor semantics or Token-2022 gross/net fee semantics.

The code and workflow inspection found no justified runtime-code change to make in this continuation. No runtime files were changed by this audit update. Fail-Closed remains ON; execution approval remains BLOCKED; mainnet trading/signing/submission remain OFF. No PR merge or production deployment is authorized.



## Exact isolated documentation HEAD CI follow-up — 2026-12-23

- Documentation commit under test: `654d3bd7cd883989b4d7d7869b6dde869e75055b`.
- Node workflow run [51259391859](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/51259391859) checked out this exact commit on `v29-completion-isolated` and completed SUCCESS.
- Raw job log confirms **361 tests, 361 pass, 0 fail, 0 skipped**. Safety tests completed successfully.
- The workflow packaged the isolated snapshot and checksum and uploaded artifact ID `17632091908`. ZIP SHA-256: `736e37a01511ad58434d645bb3d1a75d55f9605970e2592cb931335950a0c56b`.
- This is an exact-HEAD Node test and packaging PASS. It is not a fresh Transaction Guard workflow run or a new CPMM source-equivalence run on this documentation-only commit. The previously recorded Transaction Guard and CPMM source-equivalence results remain tied to their stated code commits.
- The combined commit status also reports the separate Deno Deploy status check as FAILURE. This is not a Node test failure and no deployment was attempted. The earlier audit records the Deno organization billing-suspension message; this check does not independently establish a changed billing state.
- Only this audit document changed in commit `654d3bd`; no runtime files, workflow definitions, worker, Cloudflare resources, secrets, namespace, Durable Objects, or live state were modified.

### Remaining external evidence requests — closure criteria

1. **Historical CPMM transaction-position state:** obtain provider-authenticated Base64 account responses for PoolState, AmmConfig, Token-2022 Vault0, and SPL Vault1 at slot `484262363` and the exact target transaction index, including owner, executable flag, context/lastUpdatedAt cursor, byte length, and SHA-256. Validate all four against the pinned layouts and PDA/mint/vault identities. Do not substitute current snapshots or token-balance metadata.
2. **Audit-to-live 14/14 mapping:** obtain from each audit provider the exact reviewed commit, report identifier, instruction name, handler source path(s), review scope and exclusions, and an independently checkable mapping from that reviewed source to the POA-rebuilt live-source commit. Require one row per instruction; do not infer mappings from program-level reports.
3. **Jupiter V6 route_v2 semantics:** obtain the exact deployed processor/source revision and authoritative evidence for the minimum-output arithmetic, rounding, comparison operand, Token-2022 fee calculation/order, and gross-versus-net behavior. Correlate with confirmed transactions and raw mint/destination-account fee-extension state at the relevant epoch. Until independently verified, retain both verification flags as false.

These are external evidence dependencies, not code tasks that can be truthfully closed by adding local fixtures or changing approval flags. V29 remains **BLOCKED — NOT APPROVED FOR LIVE EXECUTION**.
