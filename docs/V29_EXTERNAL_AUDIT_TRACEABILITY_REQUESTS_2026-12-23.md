# V29 External Audit Traceability Requests

Date: 2026-12-23
Repository: hesamtanya75-stack/solana-smart-bot
Target branch: v29-completion-isolated
Purpose: obtain authoritative audit-scope and source-provenance evidence for the Raydium CPMM 14-instruction Proof-of-Audits traceability gate.

## Status and handling

- This document is a request draft only. It has not been sent.
- It is not a vulnerability disclosure, does not claim a vulnerability, and does not request exploit details.
- Do not treat a source-path match, report title, PR review, or program-level audit as instruction-level audit coverage.
- Keep the V29 0/14 MATCH gate BLOCKED until the requested evidence is received and independently checked.
- No runtime authorization is implied.

## Known source references

- Raydium CPMM source repository: https://github.com/raydium-io/raydium-cp-swap
- Pinned rebuilt-live source commit recorded by the V29 evidence review: `3d69122790e97cd6aff24e8ba95940793773f58c`
- MadShield / OShield CPMM audit: Q1 2024; review range recorded by Raydium's audit index as `0d56d2c` to `8f10f25`.
- Sec3 CPMM update review: Q3 2025; associated with PR55 / creator-fee update. The V29 evidence record identifies `f361e34` as the Sec3 fix-review commit.
- Raydium audit index: https://docs.raydium.io/security/audits
- Proof of Audits CPMM program record: https://proofofaudits.com/explorer/solana/programs/CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C
- Proof of Audits Raydium CPMM protocol record: https://proofofaudits.com/explorer/solana/protocols/raydium-cpmm
- Pinned source commit: https://github.com/raydium-io/raydium-cp-swap/tree/3d69122790e97cd6aff24e8ba95940793773f58c

## Fourteen-instruction source navigation matrix

The following paths are source-navigation candidates from the pinned upstream commit. Their presence does not establish that an auditor reviewed them. Auditor confirmation is requested for every row.

| # | Instruction | Handler path at pinned source |
|---:|---|---|
| 1 | `create_amm_config` | `programs/cp-swap/src/instructions/admin/create_config.rs` |
| 2 | `update_amm_config` | `programs/cp-swap/src/instructions/admin/update_config.rs` |
| 3 | `update_pool_status` | `programs/cp-swap/src/instructions/admin/update_pool_status.rs` |
| 4 | `collect_protocol_fee` | `programs/cp-swap/src/instructions/admin/collect_protocol_fee.rs` |
| 5 | `collect_fund_fee` | `programs/cp-swap/src/instructions/admin/collect_fund_fee.rs` |
| 6 | `collect_creator_fee` | `programs/cp-swap/src/instructions/collect_creator_fee.rs` |
| 7 | `create_permission_pda` | `programs/cp-swap/src/instructions/admin/create_permission_pda.rs` |
| 8 | `close_permission_pda` | `programs/cp-swap/src/instructions/admin/close_permission_pda.rs` |
| 9 | `initialize` | `programs/cp-swap/src/instructions/initialize.rs` |
| 10 | `initialize_with_permission` | `programs/cp-swap/src/instructions/initialize_with_permission.rs` |
| 11 | `deposit` | `programs/cp-swap/src/instructions/deposit.rs` |
| 12 | `withdraw` | `programs/cp-swap/src/instructions/withdraw.rs` |
| 13 | `swap_base_input` | `programs/cp-swap/src/instructions/swap_base_input.rs` |
| 14 | `swap_base_output` | `programs/cp-swap/src/instructions/swap_base_output.rs` |

The seven additional handlers observed in the deployed source but outside the pinned 14-instruction IDL proof-chain count are not included in this 14-row matrix. They must not be silently folded into the 14 rows or represented as audited by either report.

## Required response schema — one row per instruction

Please return a signed or otherwise attributable table with these fields:

1. Instruction name.
2. Exact handler source path(s) reviewed.
3. Exact reviewed Git commit SHA (full 40-character SHA; not only a short SHA).
4. Audit report identifier, section/page, and finding references if any.
5. Review disposition: fully reviewed / partially reviewed / excluded / not reviewed.
6. Scope limitations and exclusions, including shared helpers, CPI callees, token-program behavior, and account constraints where applicable.
7. Whether the handler path and relevant helper code existed at the stated reviewed commit.
8. If the reviewed commit differs from the POA-rebuilt live-source commit `3d69122790e97cd6aff24e8ba95940793773f58c`, provide the exact commit range and a reproducible source diff or other verifiable equivalence evidence.
9. Explicit statement whether the report supports instruction-level coverage of this handler. A PR-level fix review must be identified as PR/diff-scoped, not generalized to unrelated instructions.

If a row was not in scope, please state “NOT REVIEWED” rather than infer coverage from the overall program audit.

---

## Draft A — Raydium protocol team

**Suggested recipient:** Raydium's official security contact channel, or the team contact responsible for the published audit records. The repository's security page lists `security@reactorlabs.io` for security-report intake; please confirm whether that is the correct route for this non-vulnerability audit-provenance request before sending.

**Subject:** Request for instruction-level audit scope and source provenance — Raydium CPMM (V29 traceability)

Hello Raydium Security / Engineering Team,

I am conducting a defensive, read-only source and audit-provenance review of the Raydium CPMM program. This is not a vulnerability disclosure and does not allege a vulnerability.

Raydium's audit index lists the Q1 2024 MadShield CPMM audit and the Q3 2025 Sec3 CPMM update. The Proof of Audits CPMM record currently exposes a 14-instruction traceability set, but the available public evidence does not provide a report-to-handler path mapping or a complete reviewed-commit-to-rebuilt-live-source mapping for those instructions.

For each of the 14 instructions in the attached matrix, could you please provide or confirm:

- the exact audit report(s) applicable to that instruction;
- the exact full reviewed commit SHA and source path(s);
- whether the instruction and its shared helpers were in scope, partially in scope, or excluded;
- the exact scope of the Sec3 Q3 2025 PR55 re-audit, including whether it was limited to the creator-fee change;
- the exact source commit used for the POA live-source rebuild and a reproducible mapping from each reviewed commit to that source;
- any official addendum, scope appendix, or auditor-approved coverage matrix that can be cited.

Please distinguish clearly between the full Q1 2024 CPMM review and the narrower Q3 2025 update review. We will not infer that a PR-scoped re-audit covers unrelated handlers.

The requested information will be used only to reconcile public audit provenance. Until the mapping is independently verified, our review will continue to mark audit-to-live traceability as BLOCKED; no execution or deployment approval is being requested.

If this is not the correct contact channel, please direct this request to the appropriate audit-program owner.

Thank you.

Regards,
V29 Security Review

---

## Draft B — Sec3

**Recipient:** contact@sec3.dev
**Official contact page:** https://sec3.dev/contact

**Subject:** Request for exact CPMM PR55 audit scope and instruction-to-handler mapping

Hello Sec3 Team,

I am performing a defensive, read-only audit-provenance review of Raydium's CPMM program. Raydium's public audit index identifies a Sec3 CPMM update review in Q3 2025, associated in the available project evidence with the PR55 creator-fee change.

Could you please confirm the exact scope of your engagement and provide an attributable instruction-level mapping for any of the 14 CPMM IDL instructions covered by your review?

For each applicable instruction, please provide:

- instruction name and exact handler source path(s);
- full 40-character reviewed commit SHA;
- report identifier and page/section reference;
- review disposition (fully reviewed, partially reviewed, excluded, or not reviewed);
- scope boundaries, including whether review was limited to PR55's diff and directly affected helpers;
- the exact base/head commit range and a reproducible diff for the reviewed change;
- whether any statement in the report is intended to attest to the deployed source commit `3d69122790e97cd6aff24e8ba95940793773f58c`, or only to the PR55 change.

If the engagement was PR/diff-scoped, please explicitly identify the affected handler(s) and confirm that unrelated CPMM instructions were outside scope. We will not interpret a PR-level fix review as blanket coverage of the program.

This request is solely for provenance and scope clarification; it is not a vulnerability report and does not request confidential findings. If a public addendum or approved coverage statement is available, a link is sufficient.

Thank you for your help.

Regards,
V29 Security Review

---

## Draft C — OShield (formerly MadShield)

**Recipient:** audit@oshield.io
**Official website:** https://www.oshield.io/

**Subject:** Request for Q1 2024 Raydium CPMM audit scope and reviewed-commit handler map

Hello OShield Team,

I am following up on the Q1 2024 MadShield security audit of Raydium's Constant Product AMM (CPMM), now listed by Raydium under the MadShield name and your current OShield identity.

For audit-provenance reconciliation, could you please confirm the exact reviewed commit range (public records indicate `0d56d2c` to `8f10f25`) and provide an instruction-to-handler coverage matrix for the 14 CPMM IDL instructions listed in the attached request?

For each instruction, please identify:

- whether it was reviewed, partially reviewed, or excluded;
- exact handler file path(s) and relevant shared helpers reviewed;
- full reviewed commit SHA and report page/section reference;
- any scope exclusions or limitations;
- whether the report's conclusions apply to the rebuilt-live source commit `3d69122790e97cd6aff24e8ba95940793773f58c`, or only to the audited commit/range;
- a reproducible diff or other verifiable source mapping for changes between the audited source and rebuilt-live source.

If the audit was not intended to cover a particular instruction, please mark it “NOT REVIEWED.” We do not want to infer instruction-level coverage from the program-level report.

This is a non-sensitive request for scope and source provenance only, not a vulnerability disclosure. A short written confirmation or auditor-approved appendix would be sufficient.

Thank you.

Regards,
V29 Security Review

---

## Evidence acceptance rules

A response is acceptable for traceability only when it is attributable to the auditor or Raydium's authorized audit owner and identifies exact full commits and handler paths. A short commit label, PR number, generic “CPMM audited” statement, or public report link without per-instruction scope is insufficient.

The 14 rows must be evaluated independently. A row can be marked MATCH only after the reviewed handler and its relevant source context are shown to correspond to the POA-rebuilt live source. A partial or excluded row remains unmatched.

No changes to runtime code, CI workflows, signer boundaries, worker.js, Cloudflare KV, Secrets, Namespace, Durable Objects, or Live State are part of this request.
