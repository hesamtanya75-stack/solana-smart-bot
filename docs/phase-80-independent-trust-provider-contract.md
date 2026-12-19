# Phase 80 — independent trust-provider policy snapshot contract

Status: **partial implementation only; Phase 80 is NOT complete.** The repository has a strict immutable structural validator and a bounded canonical UTF-8 JSON byte parser for a proposed provider policy snapshot. Neither component authenticates a provider, establishes trusted time, proves durable anti-rollback state, or provisions an independent service.

## A — Analyze

The Phase 69/70 audits established that the existing registry verifier receives its root key, time, and minimum registry version from caller-controlled input. A repository constant, Worker binding, CI variable, local mock, or green test cannot establish independent trust-provider identity or governance.

The provider must be administered outside the application and artifact-submitter trust boundary. The application must not accept a provider identity, root, clock, environment, quorum decision, or rollback floor chosen by the caller.

## B — Build — bounded parser and structural contract only

Added:

- `solana-independent-trust-provider-contract.js`
- `tests/solana-independent-trust-provider-contract.test.mjs`

The structural validator checks a strict versioned snapshot envelope containing provider and provider-key identifiers/fingerprints, policy version, root-key identifier/fingerprint and signing purpose, registry floor, monotonic sequence, activation/expiry, revocation and emergency-deny state, environment/cluster scope, quorum-policy version, approval record identifiers, and a canonical response digest.

The exported `parseTrustProviderPolicySnapshotBytes` boundary accepts only non-empty `Uint8Array` input up to 64 KiB, decodes UTF-8 in fatal mode, parses a JSON object, and requires byte text to match the canonical JSON representation. This rejects malformed UTF-8/JSON, oversized input, non-object JSON, non-canonical encodings, and duplicate-key ambiguity before the structural validator receives a fresh JSON-parsed plain object. It is deliberately a byte parser, not an HTTP client or authenticated transport.

The returned snapshot is a frozen copy. Unknown fields, accessors, throwing Proxy reflection traps, duplicate approvals, malformed fingerprints, digest mutation, wrong scope, expired policy, revocation, emergency deny, and lower policy/registry/sequence floors fail closed. Ordinary property getters are not invoked because values are copied from own data descriptors. JavaScript cannot reliably identify every benign Proxy: reflection operations such as `getPrototypeOf`, `ownKeys`, and `getOwnPropertyDescriptor` can execute Proxy traps. The exported boundary catches thrown traps, but it is not a sandbox for arbitrary caller-created objects.

Regression coverage comprises 10 structural-contract tests plus 5 byte-parser tests for bounded input, malformed UTF-8/JSON, non-canonical/duplicate-key JSON, and non-object JSON.

**Critical limitation:** a SHA-256 digest is integrity framing, not provider authentication. All expected bindings and the comparison time are still caller inputs. The parser does not authenticate TLS/provider identity, a response signature, root custody, trusted time, external monotonic state, quorum approvals, or revocation. The contract deliberately reports:

- `providerIdentityAuthenticated: false`
- `policyAuthenticityVerified: false`
- `trustedTimeVerified: false`
- `antiRollbackStateVerified: false`
- `producerAuthenticityVerified: false`
- `historicalReplayVerified: false`
- `execution: not-authorized`

No network adapter, provider credential, root key, secret, external registry, trusted clock, or persistent state was created. The validator must not be called with arbitrary objects originating directly from untrusted application callers.

## Provider authentication design gate

The companion protocol specification is `docs/phase-80-authenticated-provider-envelope-design.md`. It defines the required detached signed envelope, domain-separated canonical signature payload, independently authenticated transport identity, verifier-owned nonce/audience, trusted-time checks, external atomic monotonic floor, revocation handling, verification order, and public test-vector requirements. It is a design contract only: no provider adapter or trust bootstrap is implemented, and no trust dimension is promoted by this document.

## C — Confirm

On exact PR head `d2d0ad0250ae0370dc2da9f952c52d42405c27bb`:

- Agave Historical Replay Evidence Tests: **success, 152 passed, 0 failed**. All 10 structural-contract tests and all 5 byte-parser tests passed.
- Live Order Execution Simulation Tests: **success**. The pinned Agave runtime trace patch applied and compiled; unsigned simulation, opt-in trace capture, bounded Runtime Sink, Scheduler completion sink, and Local Ledger replay capture checks passed.
- Live Order Reconciliation Tests: **success**.
- Live Order Policy Tests: **success**.
- Worker state initialization tests: **success**.
- Manual funded Devnet lifecycle workflow: **success**, but explicit confirmation and funded-lifecycle jobs were both **skipped**; no funded Devnet lifecycle ran.
- Cloudflare Worker Preview: **skipped** by the safety guard.
- The combined commit status still reports the external Deno Deploy context as **failure**. It is separate from GitHub Actions; no deployment was attempted.

Phase 80 remains partial and blocked until an independently operated provider identity and authenticated transport/provenance are supplied and reviewed, with a real immutable policy snapshot and externally governed rollback/time evidence. Phase 81 must not be treated as implemented until this dependency is satisfied. Passing structural/parser tests cannot satisfy that external trust dependency.

## Safety

PR #133 remains Open/Draft/unmerged. No merge, deployment, Mainnet activation, signing, transaction submission, funded Devnet lifecycle, Cloudflare/KV/Durable Object/secret mutation, or live-state migration is part of this work. Paper Trading and Dashboard are untouched.


## Latest exact-head reconfirmation — 2026-12-06

PR #133 head: `ef79e715d5f9a3b68ad90e841152fc1f995c7e71`.

GitHub Actions runs on this exact head:

- Agave Historical Replay Evidence Tests — run `47655212088`: **success**, 152 passed, 0 failed.
- Live Order Policy Tests — run `47655212061`: **success**.
- Live Order Reconciliation Tests — run `47655212148`: **success**.
- Worker state initialization tests — run `47655212045`: **success**.
- Live Order Execution Simulation Tests — run `47655212032`: **success**. Pinned Agave patch validation and compilation, explicit trace capture, bounded Runtime Sink, Scheduler completion sink, Local Ledger replay capture, and unsigned transaction simulation all passed.
- Manual funded Devnet lifecycle — run `47655212101`: workflow **success**; the `funded-devnet-lifecycle` and `require-explicit-confirmation` jobs were **skipped**. No funded lifecycle ran.
- Cloudflare Worker Preview — run `47655212022`: **skipped** by the safety guard.
- Combined commit status separately reports the external Deno Deploy context as **failure**; it is not a GitHub Actions test failure and no deployment was attempted.

This exact-head CI reconfirms repository-local parser and regression behavior only. It does not supply an independently administered provider, authenticated transport, governed root-key bootstrap, trusted time, or external durable anti-rollback state. Phase 80 remains partial; Phase 81 remains blocked; `execution: not-authorized`.
