# Semantic decoder completion-gate audit

Status: **blocking defect confirmed; no semantic-verification promotion or execution authorization is introduced.**

Audited PR #133 branch `security/settlement-proof-ledger-enforcement` at exact head:

`e94116b795aee68e037f7c4b0929f367f9c9662a`

## A — Analyze

### 1. The completion state is unreachable

In `solana-sdk-transaction-inspector.js`, `inspectSolanaTransaction` derives `unsupportedInstructions` from every normalized instruction with a non-empty `unsupportedReason`. Its return currently assigns:

- `partial` when the unsupported list is empty.
- `incomplete` when the unsupported list is non-empty.

There is no branch that returns `complete`.

In `solana-execution-simulator.js`, `simulateUnsignedSwap` requires the inspector result to equal exactly `semanticVerification: "complete"` before it invokes the simulation RPC adapter. Therefore the production default inspector can never satisfy the simulator's semantic gate, even when its recognized-instruction subset has no remaining unsupported reason.

### 2. The current Jupiter route decoder is intentionally partial

The pinned Jupiter v6 decoder maps the route discriminator, route-plan fields, fixed account prefix, and some candidate AMM program IDs. It explicitly leaves DEX remaining-account groups unassigned until a pinned per-AMM account layout is available.

The account-group result states:
- `fixed-prefix-roles-mapped-amm-account-groups-unassigned`
- `routeCpiVerified: false`
- `signerPrivilegesVerified: false`
- `writablePrivilegesVerified: false`

The runtime CPI trace observations are diagnostic and do not substitute for a reviewed per-AMM instruction/account decoder or authenticated provider completeness.

### 3. Recognized token instructions are not yet promoted

The SPL Token / Token-2022 transfer-checked path decodes the transfer fields and can resolve token-account and mint state at a common finalized slot. However, the normalized instruction retains a non-empty `unsupportedReason`; the returned token-account evidence is not converted into a complete semantic proof. Unchecked transfers and unsupported token variants remain deliberately unverified.

### 4. The builder does not establish instruction semantics

`buildUnsignedSwapTransaction` checks immutable order fields, an explicit program allowlist, signer shape, lookup-table consistency, and packet bounds. It returns `semanticVerification: "not-performed"` and `execution: "not-authorized"`. This is correct: building a structurally bounded unsigned transaction is not semantic verification.

## B — Build disposition

No code was changed to force `complete`, weaken the simulator gate, or treat an allowlisted program ID as proof of instruction meaning.

A safe implementation needs:
1. A closed, version-pinned decoder registry for every accepted outer instruction, including compute-budget, associated-token-account, SPL Token / Token-2022, and each accepted swap program.
2. Exact instruction discriminator/data validation and exact account-role/order validation for each supported version.
3. Finalized, slot-consistent token-account/mint state checks with explicit ownership and authority constraints.
4. Per-AMM CPI account layouts and route-hop-to-CPI binding; unsupported or ambiguous hops must fail closed.
5. A proof/result model that records which checks actually passed, and emits `complete` only when every instruction and all required order bindings are covered.
6. Negative tests for unknown discriminators, extra/missing/reordered accounts, unsupported token variants, unassigned remaining accounts, mismatched route hops, stale/mixed slots, and caller-forged evidence.

Until those requirements are implemented and tested, the correct outcome remains `partial` or `incomplete`, with zero simulation RPC calls for semantically incomplete transactions.

## C — Confirm

The audit itself must be validated on its resulting exact commit SHA. No predecessor CI result is reused.

## Safety

PR #133 remains Open/Draft/unmerged. Keep `execution: not-authorized`. No signing, transaction submission, Mainnet activation, merge, Production/Preview deployment, funded Devnet lifecycle, Cloudflare resource/secret/state mutation, or live-state migration. Preserve Paper Trading and Dashboard.
