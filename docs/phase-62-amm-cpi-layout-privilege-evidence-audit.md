# Phase 62 — AMM CPI Layout and Privilege Evidence Audit

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133
- Branch: `security/settlement-proof-ledger-enforcement`
- Audit baseline: `050af401c2d8acfbb144ac1d31f3db39e7fc9c9b`
- Scope: read-only audit of AMM CPI account-layout, privilege, and pinned-IDL evidence boundaries
- Phase status: A — Audit complete; B — Build not started; C — Confirm not started

## Executive finding

The current implementation correctly refuses to promote provider-parsed inner-instruction metadata or caller-supplied account maps into verified CPI privileges or executable evidence. The remaining blocker is not a missing boolean check: the available evidence sources do not authenticate per-CPI signer/writable privileges, provider completeness, or the deployed AMM program version against the pinned IDL snapshots.

No implementation change is authorized by this audit. Preserve all fail-closed states.

## A — Audit findings

### 1. Provider-parsed inner instructions do not establish per-CPI signer/writable privileges

`inspectJupiterInnerInstructionPrograms` records program ID, stack height, account public keys, and decoded instruction data when available. Its `accountPrivilegeEvidence` explicitly remains unavailable and sets both `signerPrivilegesVerified` and `writablePrivilegesVerified` to false.

The inspector deliberately ignores provider-supplied fields that resemble privilege evidence. Regression coverage in `tests/solana-jupiter-inner-instruction-evidence.test.mjs` verifies that forged provider privilege fields are not promoted into CPI account evidence.

**Finding:** account keys and transaction-level privileges cannot be relabeled as the exact AccountMeta privileges used by an individual CPI invocation.

### 2. Automatic AMM layout inspection is diagnostic, not a verified account map

`inspectPinnedAmmInstructionLayout` recognizes a pinned AMM program ID and instruction discriminator, then checks the observed account count against the manifest. Its successful status is `pinned-layout-positional-match-unreconciled`; privilege verification is explicitly unavailable, and the returned account roles are positional labels only.

It does not prove the deployed program uses that exact layout, derive PDAs, verify account ownership/data, or prove that provider metadata is complete.

### 3. The standalone layout verifier validates caller-supplied claims

`verifyAmmCpiAccountLayout` checks a supplied role-to-account array, including caller-supplied `isSigner` and `isWritable` booleans. A successful result is labeled `caller-supplied-account-role-map` and remains `execution: not-authorized`.

The verifier is useful as an offline consistency check only when its inputs have already been independently established. It is not a source of privilege evidence and cannot authenticate the caller's map.

### 4. The semantic verifier also depends on independent caller context

`verifyAmmCpiAccountSemantics` compares supplied instruction bytes to a pinned discriminator, validates the supplied account layout, and compares account public keys against a caller-supplied `expectedAccounts` map. Its evidence class remains `caller-supplied-instruction-and-role-map`.

It does not discover CPI boundaries, authenticate RPC metadata, derive or verify account ownership, or establish the provenance of `expectedAccounts`.

### 5. Pinned IDL snapshots are not reconciled with deployed program data

`amm-idl-layouts.json` records upstream repositories, commits, artifact/blob identifiers, and protocol-specific notes. For Raydium CLMM, Meteora DLMM, and Orca Whirlpool, the manifest explicitly records that deployed program data has not been queried/reconciled.

**Finding:** an upstream pinned IDL or generated SDK snapshot is not proof that the program deployed at the transaction's execution slot had the same code or account layout. Program upgrade/version provenance remains unresolved.

### 6. Route-plan binding from Phase 61 does not close these CPI evidence gaps

Phase 61 binds the SDK-decoded serialized Jupiter outer instruction to provider-parsed transaction metadata through a matching first transaction signature and outer instruction index. This is a correlation guard only. It does not authenticate provider response completeness, per-CPI privileges, CPI account semantics, or the deployed AMM program version.

## Required safety invariants

Until an independently trustworthy evidence source is established:

- `accountPrivilegeEvidence.status` remains `unavailable-from-provider-parsed-inner-instruction`.
- `signerPrivilegesVerified` remains `false`.
- `writablePrivilegesVerified` remains `false`.
- `routeCpiVerified` remains `false`.
- `providerCompletenessVerified` remains `false`.
- `execution` remains `not-authorized`.
- Caller-supplied layout or semantic verifier success must never be treated as transaction-derived privilege proof.
- No Mainnet signing, transaction submission, or trading activation is permitted.

## Required Build criteria before any future verification claim

1. Identify a documented, independently trustworthy source for exact per-CPI account privileges. If no such source is available, preserve the explicit unavailable state rather than infer privileges.
2. Define provenance requirements for every CPI observation: transaction signature, finalized slot, outer instruction index, CPI order/stack ancestry, exact program ID, instruction bytes, and account-index mapping. Keep provider completeness as a separate unresolved property.
3. Reconcile each pinned AMM layout against authoritative deployed program data or an independently verified program-version artifact applicable to the execution slot. Record the exact source, hash, and reconciliation method; do not infer this from a repository commit alone.
4. Ensure any future adapter consumes evidence produced by a trusted decoder boundary, not arbitrary caller-supplied role maps or privilege booleans.
5. Add negative tests for stale or unreconciled layouts, forged privilege fields, altered CPI account order, mismatched program versions, detached CPI metadata, and incomplete provider observations.
6. Keep all successful offline layout/semantic checks explicitly diagnostic and non-authorizing until the above provenance requirements are met.

## Safety and release constraints

Do not merge PR #133. Do not production-deploy. Do not enable Mainnet trading, signing, or submission. Do not modify Cloudflare, KV, Durable Objects, secrets, or live state. Keep `funded-devnet-lifecycle` and `require-explicit-confirmation` skipped. Preserve Paper Trading and Dashboard.

Phase 62 A is an audit-only record. No code behavior, deployment configuration, secret, state, or execution policy was changed by this audit.
