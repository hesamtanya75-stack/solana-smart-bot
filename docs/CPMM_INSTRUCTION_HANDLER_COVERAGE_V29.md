# Raydium CPMM instruction-to-handler coverage — V29

Date: 2026-12-22

## Scope and source pin

This note compares the supplied `cpmm-instruction-handlers.md` mapping with the V29 isolated branch implementation.

- Upstream repository: `raydium-io/raydium-cp-swap`
- Pinned upstream commit: `3d69122790e97cd6aff24e8ba95940793773f58c`
- V29 branch: `v29-completion-isolated`
- V29 branch HEAD before this documentation note: `ab1a784927230a5c6990b2933d05dc0e992ccd79`

The upstream recursive Git tree at the pinned commit contains all 21 handler source paths listed in the supplied mapping. This confirms path existence at that commit; it does not independently validate audit scope, handler behavior, deployed bytecode, or the supplied line offsets.

## Instruction coverage matrix

| # | CPMM instruction | Pinned upstream handler path | V29 status |
|---:|---|---|---|
| 1 | `create_amm_config` | `programs/cp-swap/src/instructions/admin/create_config.rs` | Not decoded / not handler-bound |
| 2 | `update_amm_config` | `programs/cp-swap/src/instructions/admin/update_config.rs` | Not decoded / not handler-bound |
| 3 | `update_pool_status` | `programs/cp-swap/src/instructions/admin/update_pool_status.rs` | Not decoded / not handler-bound |
| 4 | `collect_protocol_fee` | `programs/cp-swap/src/instructions/admin/collect_protocol_fee.rs` | Not decoded / not handler-bound |
| 5 | `collect_fund_fee` | `programs/cp-swap/src/instructions/admin/collect_fund_fee.rs` | Not decoded / not handler-bound |
| 6 | `collect_creator_fee` | `programs/cp-swap/src/instructions/collect_creator_fee.rs` | Not decoded / not handler-bound |
| 7 | `collect_creator_fee_permissionless` | `programs/cp-swap/src/instructions/collect_creator_fee_permissionless.rs` | Not decoded / not handler-bound |
| 8 | `create_permission_pda` | `programs/cp-swap/src/instructions/admin/create_permission_pda.rs` | Not decoded / not handler-bound |
| 9 | `close_permission_pda` | `programs/cp-swap/src/instructions/admin/close_permission_pda.rs` | Not decoded / not handler-bound |
| 10 | `create_creator_fee_share` | `programs/cp-swap/src/instructions/admin/create_creator_fee_share.rs` | Not decoded / not handler-bound |
| 11 | `close_creator_fee_share` | `programs/cp-swap/src/instructions/admin/close_creator_fee_share.rs` | Not decoded / not handler-bound |
| 12 | `initialize` | `programs/cp-swap/src/instructions/initialize.rs` | Not decoded / not handler-bound |
| 13 | `initialize_v2` | `programs/cp-swap/src/instructions/initialize_v2.rs` | Not decoded / not handler-bound |
| 14 | `initialize_with_permission` | `programs/cp-swap/src/instructions/initialize_with_permission.rs` | Not decoded / not handler-bound |
| 15 | `deposit` | `programs/cp-swap/src/instructions/deposit.rs` | Not decoded / not handler-bound |
| 16 | `withdraw` | `programs/cp-swap/src/instructions/withdraw.rs` | Not decoded / not handler-bound |
| 17 | `swap_base_input` | `programs/cp-swap/src/instructions/swap_base_input.rs` | Not decoded / not handler-bound |
| 18 | `swap_base_output` | `programs/cp-swap/src/instructions/swap_base_output.rs` | **Narrow direct-transaction evidence only** |
| 19 | `create_support_mint_associated` | `programs/cp-swap/src/instructions/admin/create_support_mint_associated.rs` | Not decoded / not handler-bound |
| 20 | `close_support_mint_associated` | `programs/cp-swap/src/instructions/admin/close_support_mint_associated.rs` | Not decoded / not handler-bound |
| 21 | `collect_excess_lamports` | `programs/cp-swap/src/instructions/admin/collect_excess_lamports.rs` | Not decoded / not handler-bound |

## What V29 actually verifies

The current V29 function `evaluateRaydiumCpmmTransactionIdentityBinding`:

1. Requires opaque verified Stage 11 transaction evidence and opaque CPMM PDA/vault evidence.
2. Requires exactly one top-level instruction for the pinned CPMM program.
3. Requires exactly 13 account indexes and validates the expected payer, authority, config, pool, user token accounts, vaults, token programs, mint pair, and observation account roles.
4. Accepts only the Anchor discriminator for `swap_base_output`, with exactly 24 instruction-data bytes (8-byte discriminator plus two u64 values).
5. Binds matching input and output `transferChecked` CPI evidence to the same top-level instruction group and checks amount/decimal bounds.
6. Requires the confirmed account snapshot slot not to precede the transaction slot.

Consequently, the V29 direct CPMM transaction evidence path is **not** a general decoder for the 21 CPMM instructions. It only supports the specific `swap_base_output` direct transaction evidence shape. `swap_base_input` and the other 19 instructions are rejected by this narrow evidence evaluator; no general instruction allowlist or per-handler semantic validation is claimed.

The implementation also does not convert this direct CPMM evidence into Jupiter V6 signing-guard authorization. The recorded direct transaction is explicitly not a Jupiter V6 route. Execution approval remains BLOCKED.

## Audit interpretation

The 21-row source mapping is useful source navigation evidence. It does not resolve Proof of Audits' 0/14 audit-to-live traceability result because it does not provide:

- the exact reviewed commit for each audit item;
- evidence that the audit firm reviewed each listed handler at that commit;
- the audit scope and exclusions;
- a verified relationship between each reviewed commit and the POA-rebuilt live-source commit.

Do not relabel the 21 source paths as 21 audited handlers or as 14/14 audit matches. The external 0/14 traceability gate remains BLOCKED pending evidence from the audit firm/protocol.

## Safety and change boundary

This is a documentation-only coverage record. No runtime decoder, account policy, signer boundary, worker, Cloudflare resource, secret, namespace, Durable Object, or live state is changed.

Fail-Closed remains ON. Mainnet trading/signing/submission remain OFF. Execution Approval remains BLOCKED. No PR merge or production deployment is authorized.

## External Proof-of-Audits cross-check — 2026-12-22

The current public Raydium CPMM evidence page was rechecked on 2026-12-22. Its recorded snapshot is observed at slot `472718301` and reports 15 open questions.

- The pinned Raydium IDL exposes 14 instructions, while POA's deployed-source review reports 21 instructions in the deployed source; the seven newer source handlers are not decoded by POA:
  - `collect_creator_fee_permissionless`
  - `create_creator_fee_share`
  - `close_creator_fee_share`
  - `initialize_v2`
  - `create_support_mint_associated`
  - `close_support_mint_associated`
  - `collect_excess_lamports`
- POA's proof chain for the 14 IDL instructions reports: 14/14 decoded; 14/14 live code rebuilt; 0/14 with a report-named handler file; 0/14 with a reviewed commit tied to the handler; 0/14 where reviewed code is shown to be the live code.
- POA lists Mad Shield's final reviewed commit as `8f10f25` and Sec3's fix-review commit as `f361e34`. Neither report names source file paths. POA records 41 files changed under `programs/cp-swap` between `8f10f25` and the rebuilt-live source commit `3d69122` (+3,263 / -590 lines). Sec3 is recorded as another commit with no recorded diff.
- POA says the deployed source has 21 instructions, but its proof chain counts 14 pinned-IDL instructions. The seven newer handlers therefore remain outside that 14-instruction traceability count and must not be counted as audited or matched.
- POA independently reports that its rebuild of `3d69122` reproduces the on-chain executable hash. This is consistent with the isolated V29 CPMM source-equivalence workflow result, but it does not establish that either audit reviewed the deployed source, nor does it verify POA's provider inputs.

**V29 consequence:** the local 21-row mapping in this document proves source-path navigation only. It does not prove auditor review, scope, or deployed-code equivalence. The CPMM Audit-to-Live traceability gate remains BLOCKED; do not change the 0/14 result or infer coverage for the seven newer instructions. The narrow direct `swap_base_output` evidence remains the only CPMM transaction shape bound by the current V29 evaluator.

Source: https://proofofaudits.com/explorer/solana/protocols/raydium-cpmm (accessed 2026-12-22).

No runtime code, tests, execution path, signing, submission, worker, Cloudflare resource, secret, namespace, Durable Object, or live state was changed by this cross-check. Fail-Closed remains ON; Mainnet trading/signing/submission remain OFF; Execution Approval remains BLOCKED.


## Read-only source review of the seven newer handlers — 2026-12-22

Reviewed directly at upstream commit `3d69122790e97cd6aff24e8ba95940793773f58c`, including the Anchor program entrypoints in `programs/cp-swap/src/lib.rs` and the exact handler files below. This is source-level navigation/semantics evidence only; it is not an audit attestation, historical account proof, runtime test, or V29 authorization.

| Instruction | Source-level behavior and critical constraints observed | V29 disposition |
|---|---|---|
| `collect_creator_fee_permissionless` | Anyone may pay to trigger collection; creator is constrained to `pool_state.pool_creator`. Vaults must match PoolState; mint accounts must match vault mints; creator ATAs are init-if-needed under the corresponding token programs; AmmConfig must match PoolState; creator-fee-share PDA is derived from creator + config. Settles the configured/custom share, updates epoch, then transfers both fee amounts from vaults using authority PDA signer seeds. | Unsupported by the V29 evaluator; no account-role/CPI/fee-share decoder binding. Reject. |
| `create_creator_fee_share` | Signer must be program admin or the separately pinned creator-fee-share owner. Creates PDA from `CREATOR_FEE_SHARE_SEED + creator + amm_config`; `share_rate` must not exceed `FEE_RATE_DENOMINATOR_VALUE`; writes bump, creator, config, and share rate. | Admin/config mutation path; no V29 semantic decoder or policy. Reject. |
| `close_creator_fee_share` | Same two-authority signer gate; derives the same creator/config PDA and closes it to owner, causing future fee collection to fall back to AmmConfig share rate. | Admin/config mutation path; no V29 semantic decoder or policy. Reject. |
| `initialize_v2` | Permissionless pool creation. Reuses the shared pool initialization flow; accepts optional `CreatorFeeOn`, setting enable flag and fee side. Account constraints include ordered mints, token-program ownership, LP mint PDA, creator token accounts, creator LP ATA, both pool vault PDAs, fixed create-pool fee receiver, observation PDA, and token/system/associated-token programs. Unlike legacy initialize, no rent sysvar account is present. | Not equivalent to the narrow swap evidence path; no V29 initializer decoder or pool-creation authorization. Reject. |
| `create_support_mint_associated` | Signer must be admin or the separate support-mint-associated owner. Mint must be owned by Token-2022. Creates PDA from `SUPPORT_MINT_SEED + token_mint`, storing bump and mint. | Token-2022 policy/config mutation path; no V29 extension semantics or admin decoder. Reject. |
| `close_support_mint_associated` | Same authority and Token-2022 mint-owner constraints; closes the mint-specific support PDA to owner. | Token-2022 policy/config mutation path; no V29 decoder. Reject. |
| `collect_excess_lamports` | Signer must be the configured collect-lamports wallet or program admin. Authority PDA is checked. Iterates caller-supplied remaining accounts: Token and Token-2022-owned accounts are processed through token-program CPIs; program-owned PDA accounts have lamports above rent-exempt minimum transferred directly. Unknown owners are skipped. | High-impact administrative sweep with dynamic remaining accounts; no V29 source-owner/recipient/account-set policy. Reject. |

### Source-review conclusion

- The seven entrypoints and handler paths are confirmed at the pinned upstream commit, and the behavior above is grounded in their account constraints and handler bodies.
- These handlers are materially different classes of operation: fee settlement, admin-controlled fee-share state, pool initialization, Token-2022 support-mint state, and an administrative excess-lamports sweep.
- The review does not establish that these handlers were included in either auditor's scope or that the source was independently reviewed by an auditor. The external Audit-to-Live gate remains **BLOCKED**.
- No V29 code path, decoder, allowlist, account policy, or signer authorization was added. All seven remain **UNSUPPORTED / FAIL-CLOSED**.
- Existing direct `swap_base_output` evidence remains narrow and unchanged. This source review does not authorize `initialize_v2`, fee collection, admin operations, Token-2022 support-mint changes, or lamports collection.

No runtime code, tests, worker, Cloudflare resource, secret, namespace, Durable Object, live state, signing, or submission was changed. Fail-Closed remains ON; Mainnet trading/signing/submission remain OFF; Execution Approval remains BLOCKED.

## Independent audit-scope cross-check — 2026-12-22

The Raydium official audit index independently describes the Q3 2025 Sec3 CPMM assessment as a re-audit of the PR55 creator-fee change, with re-audits scoped to the relevant diff rather than a blanket re-review of every program handler. The index lists the primary CPMM MadShield audit in Q1 2024 and the Sec3 CPMM update in Q3 2025.

The current Proof of Audits program record identifies:
- Mad Shield reviewed commit `8f10f25`, with no handler file paths named in the report and 41 changed files between that reviewed version and the rebuilt live source `3d69122`.
- Sec3 fix-review commit `f361e34`, associated with the PR55 creator-fee change; its report does not establish source-path coverage for all CPMM handlers.
- The rebuilt live source hash matches the recorded on-chain executable hash, but this is source/deployment equivalence evidence, not proof that the auditors reviewed that deployed source.

Accordingly, the audit-to-live status remains **0/14 matched**. In particular, the Sec3 PR55 assessment must not be generalized into coverage for unrelated CPMM instructions or the seven handlers outside the pinned 14-instruction IDL. No audit coverage, instruction allowlist, or execution authorization is inferred from this cross-check.

References:
- Raydium official audit index: https://docs.raydium.io/security/audits
- Proof of Audits Raydium CPMM program record: https://proofofaudits.com/explorer/solana/programs/CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C
- Proof of Audits Raydium CPMM protocol record: https://proofofaudits.com/explorer/solana/protocols/raydium-cpmm

This is a documentation-only clarification. No runtime code, tests, worker, Cloudflare resource, secret, namespace, Durable Object, live state, signing, or submission was changed. Fail-Closed remains ON; Mainnet trading/signing/submission remain OFF; Execution Approval remains BLOCKED.

## Isolated CPMM source-equivalence workflow result — 2026-12-22

GitHub Actions workflow run `51126453299` completed successfully on workflow checkout commit `176b4b754817019a4fdca100cad46ac5e00ed461`.

- Pinned upstream source commit: `3d69122790e97cd6aff24e8ba95940793773f58c`.
- `solana-verify 0.5.2` reproducible build completed.
- Expected Mainnet executable hash: `7e691824f591590ed44f5716ffc5e1040914e3aaa9ee4effdc47f50951a4f83e`.
- Rebuilt executable hash: `7e691824f591590ed44f5716ffc5e1040914e3aaa9ee4effdc47f50951a4f83e`.
- Result: **SOURCE_EQUIVALENCE=PASS**.
- Rebuilt raw ELF SHA-256: `2d9e1c76fd3f760542b19067f3eafaef5febb66bcbfe86bb09f5c7c7b16591de`.
- Read-only current Mainnet RPC snapshot context slot: `484686987`; raw PoolState/AmmConfig validation and CPMM PDA/vault validation both reported PASS.
- Evidence artifact: `raydium-cpmm-source-equivalence`, artifact ID `17577225163`.

This establishes that the pinned source rebuild reproduces the recorded executable hash and that the workflow's current confirmed account snapshot passed its included validators. The RPC snapshot is explicitly **not** historical transaction-time state. It does not satisfy the separate requested historical account proof at slot `484262363`, does not establish auditor scope, and does not authorize any instruction or execution.

Workflow: https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/51126453299
Artifact: https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/51126453299/artifacts/17577225163

No runtime authorization was added. Fail-Closed remains ON; Mainnet trading/signing/submission remain OFF; Execution Approval remains BLOCKED.

## Fail-closed authorization regression — 2026-12-22

- The isolated CPMM unsupported-instruction test now checks each instruction in the unsupported matrix retains `executionApproval === BLOCKED` and that neither `signingAllowed` nor `submissionAllowed` can ever be `true`.
- The assertions deliberately use `notEqual(value, true)` rather than requiring a serialized `false`: the evaluator's contract omits signing/submission authorization fields for unsupported evidence. An absent authorization field is not permission; only explicit `true` would be a violation.
- Test change commit: `8e8ee18dd5165c9f9b32720849b487976a8cdc9a`.
- Verified workflows on that exact commit: Node tests run `51129367194` SUCCESS; isolated Transaction Guard run `51129367216` SUCCESS; CPMM transaction evidence run `51129368079` SUCCESS.
- CPMM source-equivalence run `51129367373` is queued behind earlier run `51129247005`, which remains in progress at the pinned-source build-tool installation step. No new source-equivalence result is claimed by this note.
- This regression only verifies rejection/authorization boundaries. It does not implement the unsupported CPMM instruction handlers or grant execution approval.

Safety gates remain unchanged: Fail-Closed ON; Mainnet trading/signing/submission OFF; Execution Approval BLOCKED. No merge, deployment, main-branch change, or modification to worker.js, Cloudflare KV, Secrets, Namespace, Durable Objects, or Live State.