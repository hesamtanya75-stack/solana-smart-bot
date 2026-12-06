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

The exported `parseTrustProviderPolicySnapshotBytes` boundary now accepts only non-empty `Uint8Array` input up to 64 KiB, decodes UTF-8 in fatal mode, parses a JSON object, and requires byte text to match the canonical JSON representation. This rejects malformed UTF-8/JSON, oversized input, non-object JSON, non-canonical encodings, and duplicate-key ambiguity before the structural validator receives a fresh JSON-parsed plain object. It is deliberately a byte parser, not an HTTP client or authenticated transport.

The returned snapshot is a frozen copy. Unknown fields, accessors, throwing Proxy reflection traps, duplicate approvals, malformed fingerprints, digest mutation, wrong scope, expired policy, revocation, emergency deny, and lower policy/registry/sequence floors fail closed. Ordinary property getters are not invoked because values are copied from own data descriptors. JavaScript cannot reliably identify every benign Proxy: reflection operations such as `getPrototypeOf`, `ownKeys`, and `getOwnPropertyDescriptor` can execute Proxy traps. The exported boundary catches thrown traps, but it is not a sandbox for arbitrary caller-created objects.

Regression coverage now comprises the 10 structural-contract tests plus 5 byte-parser tests for bounded input, malformed UTF-8/JSON, non-canonical/duplicate-key JSON, and non-object JSON. The new exact-head CI result must be checked before claiming these additional tests pass.

**Critical limitation:** a SHA-256 digest is integrity framing, not provider authentication. All expected bindings and the comparison time are still caller inputs. The parser does not authenticate TLS/provider identity, a response signature, root custody, trusted time, external monotonic state, quorum approvals, or revocation. The contract deliberately reports:

- `providerIdentityAuthenticated: false`
- `policyAuthenticityVerified: false`
- `trustedTimeVerified: false`
- `antiRollbackStateVerified: false`
- `producerAuthenticityVerified: false`
- `historicalReplayVerified: false`
- `execution: not-authorized`

No network adapter, provider credential, root key, secret, external registry, trusted clock, or persistent state was created. The validator must not be called with arbitrary objects originating directly from untrusted application callers.

## C — Confirm

On prior exact PR head `126b60ed73b34fd85795a224b97196fce6d309f8`, the Agave Historical Replay Evidence workflow completed successfully with **144 tests passed, 0 failed**, including the original 10 Phase 80 structural-contract tests. That result predates the bounded byte parser and is not validation of the new parser tests.

The parser and its 5 focused regressions were added in the current PR work. Exact-head GitHub Actions must complete on the resulting commit before these new tests can be counted as passing. The external Deno Deploy status remains a separate failure and is not a unit-test result.

Phase 80 remains partial and blocked until an independently operated provider identity and authenticated transport/provenance are supplied and reviewed, with a real immutable policy snapshot and externally governed rollback/time evidence. Phase 81 must not be treated as implemented until this dependency is satisfied. Unit tests of this structural and parsing contract cannot satisfy that dependency.

## Safety

PR #133 remains Open/Draft/unmerged. No merge, deployment, Mainnet activation, signing, transaction submission, funded Devnet lifecycle, Cloudflare/KV/Durable Object/secret mutation, or live-state migration is part of this work. The funded Devnet confirmation and lifecycle jobs were skipped; Cloudflare Preview was skipped. The external Deno Deploy status remains failed and separate from GitHub Actions. Paper Trading and Dashboard are untouched.
