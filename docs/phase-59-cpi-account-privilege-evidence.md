# Phase 59 — CPI Account Privilege Evidence

## A — Audit

The finalized `getTransaction` provider-parsed inner-instruction representation used by the Jupiter CPI inspector supplies instruction program IDs, account public keys, instruction data, and optional stack-height metadata. It does not supply authenticated per-invocation CPI `isSigner` / `isWritable` flags.

The pinned AMM layout verifier compares caller-supplied role and privilege fields with an offline manifest. A passing result is therefore a caller-supplied cross-check, not transaction-derived CPI privilege evidence. Stack height describes nesting only. Outer transaction message privileges are not equivalent to the privileges forwarded to an individual CPI.

## B — Build

The Jupiter inner-instruction inspector now emits an explicit `accountPrivilegeEvidence` record for every observed CPI:
- status: `unavailable-from-provider-parsed-inner-instruction`
- source: `provider-parsed-getTransaction-inner-instruction`
- `accountPrivileges: null`
- `signerPrivilegesVerified: false`
- `writablePrivilegesVerified: false`

Provider extension fields such as `isSigner`, `isWritable`, or `accountPrivileges` are deliberately ignored. The output does not infer CPI privileges from stack height, account position, the pinned IDL, or outer-message privileges.

Regression coverage asserts the explicit unavailable state and proves that forged privilege-like fields cannot be promoted into evidence. Existing route-CPI and execution gates remain unchanged: `routeCpiVerified: false`, `hopAccountMapping: not-performed`, and `execution: not-authorized`.

## C — Confirm

Validation must be run against the final PR head SHA. The execution simulation, reconciliation, policy, and worker-state workflows must pass on that exact SHA. In the manual Devnet workflow, `funded-devnet-lifecycle` and `require-explicit-confirmation` must remain skipped.

## Disposition

This phase documents an evidence limitation and makes it machine-readable; it does not claim that CPI privileges have been verified. Do not enable signing, transaction submission, Mainnet trading, or execution. Keep PR #133 Open/Draft and unmerged. Do not deploy or mutate Cloudflare, KV, Durable Objects, Secrets, or live state. Preserve Paper Trading and Dashboard.
