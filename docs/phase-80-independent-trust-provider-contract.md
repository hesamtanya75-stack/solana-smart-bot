# Phase 80 — independent trust-provider policy snapshot contract

Status: **partial implementation only; Phase 80 is NOT complete.** The repository now has a strict, immutable structural contract validator for a proposed provider policy snapshot. It does not authenticate a provider, establish trusted time, prove durable anti-rollback state, or provision an independent service.

## A — Analyze

The Phase 69/70 audits established that the existing registry verifier receives its root key, time, and minimum registry version from caller-controlled input. A repository constant, Worker binding, CI variable, local mock, or green test cannot establish independent trust-provider identity or governance.

The provider must be administered outside the application and artifact-submitter trust boundary. The application must not accept a provider identity, root, clock, environment, quorum decision, or rollback floor chosen by the caller.

## B — Build — bounded contract only

Added:

- `solana-independent-trust-provider-contract.js`
- `tests/solana-independent-trust-provider-contract.test.mjs`

The validator checks a strict versioned snapshot envelope containing provider and provider-key identifiers/fingerprints, policy version, root-key identifier/fingerprint and signing purpose, registry floor, monotonic sequence, activation/expiry, revocation and emergency-deny state, environment/cluster scope, quorum-policy version, approval record identifiers, and a canonical response digest.

The returned snapshot is a frozen copy. Unknown fields, accessors, throwing Proxy reflection traps, duplicate approvals, malformed fingerprints, digest mutation, wrong scope, expired policy, revocation, emergency deny, and lower policy/registry/sequence floors fail closed. Ordinary property getters are not invoked because values are copied from own data descriptors. JavaScript cannot reliably identify every benign Proxy: reflection operations such as `getPrototypeOf`, `ownKeys`, and `getOwnPropertyDescriptor` can execute Proxy traps. The exported boundary catches thrown traps, but it is not a sandbox for arbitrary caller-created objects. The future authenticated provider adapter must parse bounded JSON bytes into fresh plain data and pass only those parsed records to this validator.

**Critical limitation:** a SHA-256 digest is integrity framing, not provider authentication. All expected bindings and the comparison time are still caller inputs. The validator deliberately reports:

- `providerIdentityAuthenticated: false`
- `policyAuthenticityVerified: false`
- `trustedTimeVerified: false`
- `antiRollbackStateVerified: false`
- `producerAuthenticityVerified: false`
- `historicalReplayVerified: false`
- `execution: not-authorized`

No network adapter, provider credential, root key, secret, external registry, trusted clock, or persistent state was created. The validator must not be called with arbitrary objects originating directly from untrusted application callers.

## C — Confirm

On exact PR head `126b60ed73b34fd85795a224b97196fce6d309f8`, the Agave Historical Replay Evidence workflow completed successfully with **144 tests passed, 0 failed**, including the 10 Phase 80 structural-contract tests. This validates the structural contract only. The same exact-head workflow's pinned Agave runtime trace patch applied and compiled successfully, with the opt-in trace capture, Runtime Sink, Scheduler completion sink, and Local Ledger replay capture regressions passing.

The phase remains partial and blocked until an independently operated provider identity and authenticated transport/provenance are supplied and reviewed, with a real immutable policy snapshot and externally governed rollback/time evidence. Phase 81 must not be treated as implemented until this dependency is satisfied. Unit tests of this structural contract cannot satisfy that dependency.

## Safety

PR #133 remains Open/Draft/unmerged. No merge, deployment, Mainnet activation, signing, transaction submission, funded Devnet lifecycle, Cloudflare/KV/Durable Object/secret mutation, or live-state migration is part of this work. The funded Devnet confirmation and lifecycle jobs were skipped; Cloudflare Preview was skipped. The external Deno Deploy status remains failed and separate from GitHub Actions. Paper Trading and Dashboard are untouched.
