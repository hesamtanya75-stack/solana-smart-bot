# Solana Smart Bot — Remaining Completion Roadmap

## Purpose and counting rule

This roadmap decomposes the remaining work visible in PR #133 into **20 estimated completion phases (80–99)**.

This is a planning estimate, not a promise that exactly 20 code changes will suffice. A phase is complete only when its implementation/design deliverable, regression evidence, and exact-head validation are present. External governance, provider, RPC, or security-review dependencies may add work.

The existing readiness record documents Phase 79. Phase 70 is a separate trust-anchor audit record; it does not mean the project is only at Phase 70 or that all work through Phase 79 is complete.

## Verified baseline

- PR #133 is Open and Draft, unmerged.
- Current branch: `security/settlement-proof-ledger-enforcement`.
- Baseline recorded immediately before this roadmap refresh: `274e30207f935414e530af900a48fc61096c484a`. Use the latest PR head and its own Actions runs for current validation; do not treat a previous SHA as current.
- On this exact head, Agave Historical Replay Evidence Tests, Live Order Reconciliation Tests, Live Order Policy Tests, Worker state initialization tests, and Live Order Execution Simulation Tests completed successfully. The Agave runtime patch applied and compiled; opt-in trace capture, bounded Runtime Sink, Scheduler completion sink, Local Ledger replay capture, and unsigned transaction simulation all passed.
- On exact head `274e30207f935414e530af900a48fc61096c484a`, the Agave evidence job reported 152 tests passed and 0 failed, including all 10 structural-contract and 5 bounded-byte-parser Phase 80 tests.
- On exact head `dc69328d083b930debcaf11d919906ca594359e0`, the Live Order Execution Simulation workflow completed successfully: pinned Agave patch application, compile, runtime trace capture, bounded Runtime Sink, Scheduler completion sink, and Local Ledger replay capture all passed; unsigned simulation passed.
- The pinned Agave runtime trace patch applied and compiled successfully; opt-in trace capture, bounded Runtime Sink, Scheduler completion sink, and Local Ledger replay capture regressions all passed.
- The unsigned transaction simulation job passed.
- The Manual funded Devnet lifecycle workflow's validation/test jobs passed, but its explicit-confirmation and funded-lifecycle jobs were skipped. This is not a funded Devnet execution.
- Cloudflare Worker Preview was skipped by the safety guard.
- The external Deno Deploy combined status is failed; it is separate from GitHub Actions test results and no deployment is claimed.
- The independent trust provider, trusted time, durable anti-rollback governance, authenticated producer/builder provenance, and independent reproducible builds are not established.
- On exact head `391f1afe7a7cd2f1abba5e9affb74a267c24d42d`, Agave Historical Replay, Live Order Reconciliation, Live Order Policy, Worker state initialization, and Live Order Execution Simulation workflows completed successfully. The Agave job applied and compiled the pinned SVM/Bank trace patch and passed opt-in capture, bounded Runtime Sink, Scheduler completion sink, and Local Ledger replay capture regressions. Unsigned transaction simulation also passed.
- The exact-head Manual funded Devnet workflow completed its test/build/workflow-validation jobs; explicit confirmation and funded lifecycle jobs were skipped, so no funded Devnet lifecycle ran. Cloudflare Worker Preview was skipped. The external Deno Deploy combined status remains failed and separate from GitHub Actions; no deployment was attempted.
- Jupiter quote provenance remains `provider-response-unverified`.
- CPI privilege, route-hop attribution, producer authenticity, and historical replay authenticity remain unverified where the evidence sources are incomplete.
- Live sell specification/lifecycle work is isolated and mock-only; it is not wired to Worker routes, the Durable Object ledger, Dashboard, or scheduler.
- Execution remains `not-authorized`.

## Estimated remaining phases

| Phase | Work package | Completion evidence required |
|---|---|---|
| 80 | Independent trust-provider contract | Independently authenticated provider identity and immutable policy-snapshot contract; caller cannot choose root, clock, policy, or environment. |
| 81 | Durable anti-rollback registry | External monotonic registry floor, atomic advancement, replay protection, revocation state, and fail-closed outage tests. |
| 82 | Trusted time and root-key governance | Independently trusted time, non-exportable root custody, quorum approvals, rotation/recovery/revocation, and external audit evidence. |
| 83 | Authenticated producer and builder provenance | Independently authenticated producer/builder identities and signed provenance bound to exact source, workflow, artifact, and binary digests. |
| 84 | Independent reproducible builds | Two independently operated builds, authenticated provenance, pinned materials/toolchains, and exact binary reproducibility evidence. |
| 85 | Historical replay producer integration | Complete the pinned Agave scheduler completion/capture integration and deterministic offline Local Ledger replay capture; external ledger provenance and producer authenticity remain separate gaps. |
| 86 | Runtime CPI privilege evidence | Bind runtime-captured per-invocation signer/writable privileges to the exact transaction, instruction, account indexes, and trusted replay producer. |
| 87 | Jupiter route-plan binding | Decode and bind the exact Jupiter outer instruction route plan to observed CPI invocation ancestry; reject ambiguous or repeated-hop cases. |
| 88 | AMM account-group and deployed-program verification | Complete pinned AMM layouts, deployed program identity checks, account-group attribution, and semantic CPI verification for supported routes. |
| 89 | Jupiter quote provenance | Establish a documented provider signature or independently operated capture witness; bind exact request/response bytes, route, amounts, time, and transaction correlation. |
| 90 | Atomic units and wallet/token identity integration | Wire exact decimal-string/atomic-unit handling and trusted mint, token-program, owner, and account-existence checks through the full order pipeline. |
| 91 | Authenticated read-only Preview integration | Run isolated Preview runtime checks against configured RPC/provider behavior, including holder enumeration, wallet snapshots, evidence reservation, and reconciliation; no Production deployment. |
| 92 | Live Buy transaction construction | Build an unsigned candidate from authenticated quote/risk evidence and verify mints, amount, recipient, minimum output, account metas, and fee bounds. |
| 93 | Signing and authorization boundary | Complete independent security design for operator approval, signer isolation, policy enforcement, key custody, revocation, and audit. No signing activation without separate explicit authorization. |
| 94 | Durable submission and retry/idempotency | Only after authorization design: atomic submission intent, signature persistence, uncertain-outcome handling, no blind resubmission, and failure/replay tests. |
| 95 | Live Sell transaction construction and wiring | Turn the mock-only sell specification/lifecycle into a separately reviewed unsigned transaction path, then wire only after the same authorization gates are met. |
| 96 | Wallet, position, fee, and settlement reconciliation | Reconcile finalized balances, token positions, actual fees, partial fills, timeouts, and ledger state using trusted evidence; preserve fail-closed behavior. |
| 97 | Risk limits and emergency controls | Enforce per-order/daily spend, open-position caps, slippage, fee ceiling, token-risk freshness, circuit breaker, pause/resume authorization, and atomic enforcement. |
| 98 | Dashboard and Paper/Live separation | Surface read-only wallet/order status and operator controls without mixing paper balances/positions with live ledger state; test authorization and UI isolation. |
| 99 | Integrated security and readiness gate | Full cross-component regression, independent review, threat-model closure, exact-head CI, isolated runtime evidence, rollback/recovery drills, and a signed readiness decision. |

## Phase completion policy

- Do not mark a phase complete based only on documentation, a mock, a green CI run, or a previous commit's result.
- Recheck the PR head SHA and all relevant GitHub Actions on that exact SHA after every code change.
- Report skipped jobs separately; a skipped funded Devnet job is not a funded lifecycle test.
- Treat the external Deno Deploy failure separately from GitHub Actions test results.
- Keep PR #133 Open/Draft and unmerged.
- Do not Production-deploy, activate Mainnet, sign or submit transactions, run funded Devnet, change Cloudflare namespaces/KV/Durable Objects/secrets, or migrate live state.
- Keep `execution: not-authorized` until all prerequisites are independently evidenced and a separate explicit authorization is given.

## Current position

**Phase 80 — Independent trust-provider contract remains partial.** A companion protocol design, `docs/phase-80-authenticated-provider-envelope-design.md`, now specifies the signed response envelope, independent transport/provider identity, verifier-owned anti-replay nonce and audience, trusted-time requirements, external atomic anti-rollback floor, verification order, failure matrix, and required public test vectors. This is a design gate, not an authenticated provider implementation. The structural snapshot validator and its focused regression suite are committed. The bounded parser accepts only non-empty UTF-8 byte arrays up to 64 KiB, rejects malformed UTF-8/JSON, non-canonical JSON and duplicate-key ambiguity, and returns an explicitly untrusted frozen structural snapshot. On exact head `ef79e715d5f9a3b68ad90e841152fc1f995c7e71`, all 152 Agave evidence tests passed, including 10 structural-contract tests and 5 byte-parser tests. The same exact head also passed Policy, Reconciliation, Worker State, and the complete unsigned Execution Simulation workflow, including pinned Agave patch compile, Runtime Sink, Scheduler completion sink, and Local Ledger replay capture. Manual Devnet workflow completed with both funded lifecycle and explicit confirmation jobs skipped; Cloudflare Preview was skipped. The external Deno Deploy context remains a separate combined-status failure. The validator copies snapshot and expected-policy data through own data descriptors, avoids invoking ordinary getters, and contains throwing Proxy reflection traps; it does not sandbox arbitrary Proxies. A digest is not provider authentication. No independently authenticated provider identity/transport, trusted clock, quorum provenance, or external policy source has been supplied. Phase 81 — Durable anti-rollback registry remains blocked until an independently administered provider and external durable monotonic-state service are supplied and reviewed. Do not substitute Worker KV, Durable Objects, repository constants, CI variables, or mock storage as the trust authority.

**Phase 85 — Pinned Agave offline replay integration is complete at the code-and-regression level; it was reconfirmed on exact head `ef79e715d5f9a3b68ad90e841152fc1f995c7e71`.** The pinned runtime trace patch applied and compiled; opt-in capture, bounded Runtime Sink, Scheduler completion sink, and the deterministic Local Ledger replay capture regression all passed. The local integration test replays a temporary ledger twice and compares the ordered trace frames. This closes the repository-local replay integration deliverable. It does **not** authenticate externally sourced historical ledgers, snapshot provenance, producer identity, trusted time, or independent build provenance; those remain explicit gaps in Phases 80–84 and 99. Execution remains `not-authorized`.


## Latest PR-head validation checkpoint — 2026-12-06

**Exact PR #133 head:** `5407c9d5c1bf8ab322fc7fe1972519015ebda4e3` on `security/settlement-proof-ledger-enforcement`.

- Live Order Reconciliation Tests — success.
- Live Order Policy Tests — success.
- Worker state initialization tests — success.
- Agave Historical Replay Evidence Tests — success.
- Live Order Execution Simulation Tests — success, including pinned Agave patch validation/compilation, opt-in runtime trace capture, Runtime Sink, Scheduler completion sink, and Local Ledger replay capture regressions.
- Manual funded Devnet lifecycle workflow — workflow success; explicit-confirmation and funded-lifecycle jobs were skipped. No funded Devnet lifecycle ran.
- Cloudflare Worker Preview — skipped by the safety guard; no Preview was published.
- The external Deno Deploy context remains a separate failure associated with the suspended organization billing state; it is not a GitHub Actions test failure and no deployment was attempted.

The same head includes the Dashboard markup regression that rejects inline event-handler attributes and `javascript:` URL attributes under the nonce-based script CSP. This is a static markup regression, not a browser-based Preview CSP verification.

PR #133 remains Open/Draft/unmerged. No merge, Production deployment, Mainnet activation, signing, transaction submission, funded Devnet lifecycle, Cloudflare resource/secret/state mutation, or live-state migration was performed. Paper Trading and Dashboard remain preserved; `execution: not-authorized`.


The 20-phase count is an estimate based on the repository's current documented gaps; it must be revised if implementation or independent review discovers additional requirements.
