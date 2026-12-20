# V29 Live Execution Preparation — Safety Gate

## Status

Planning and interface preparation only. This document does not implement or authorize live execution.

- V28 base: `a8f4a03419df6a49ed8e03773262248975d8bf2e`
- Live signing: not implemented.
- Transaction submission: not implemented.
- Mainnet trading: disabled and not authorized.
- Production deployment: prohibited for this work.
- PR must remain Draft and unmerged.

## Verified V28 foundation

V28 provides an isolated Cloudflare-compatible runtime test path, persistent SQLite-backed state, atomic/idempotent order-ledger operations, read-only finalized signature reconciliation, and finalized SPL-token settlement verification. The evidence preparation service explicitly returns `execution: "not-authorized"`.

The current trusted-time module verifies nonce-bound Ed25519 attestations, but an independently operated gateway and pinned production public key are not provisioned. An in-process test gateway is not a production trust source.

## V29 work sequence

### Gate 1 — External trusted-time provider (non-production)

- Specify and deploy an independently operated HTTPS gateway in an isolated test environment.
- Keep its Ed25519 private key outside the Worker and repository.
- Pin only the corresponding public key in test configuration.
- Verify nonce freshness, replay rejection, timestamp bounds, key rotation, timeout, malformed response, and provider outage behavior.
- Do not proceed if the provider is controlled by the same trust boundary as the Worker or if any failure can fail open.

### Gate 2 — Transaction construction and simulation (offline/test only)

- Define a typed transaction-intent schema derived from immutable order evidence.
- Revalidate mint, owner, amount, decimals, slippage limit, quote age, token extensions, and risk policy at the execution boundary.
- Use the read-only `simulateTransaction` adapter on the exact serialized unsigned transaction; require an explicitly injected HTTPS RPC transport and bounded response parsing.
- Simulation must set `sigVerify: false`, must never sign or submit, and any RPC/program error must fail closed.
- Reject unexpected programs, accounts, instructions, fee/rent changes, address lookup tables, or simulation errors.
- Bind the simulation result to the immutable order/evidence digest so it cannot be reused for changed inputs.

### Gate 3 — Isolated signer contract (mock only)

- Define a signer interface that accepts only a validated transaction digest and a short-lived, single-use authorization.
- Keep private keys out of Worker code, environment variables, logs, browser code, and repository files.
- First implementation must be a deterministic mock signer used only by tests.
- The V29 simulation adapter is not an execution adapter: it has no default network client and no signing or submission method.
- Require explicit policy approval, MFA freshness, trusted-time proof, idempotency, and independent transaction-policy validation.
- No real key, wallet connection, HSM/KMS production credential, or Mainnet signature in V29 preparation.

### Gate 4 — Submission adapter (mock transport only)

- Define a bounded RPC submission adapter with explicit timeout and response parsing.
- Model ambiguous network outcomes as `reconciliation_required`; never blindly resend.
- Reconcile signature status and finalized transaction metadata through independent RPC providers.
- Require finalized wallet token settlement proof before marking an order confirmed.
- Tests must cover timeout-after-acceptance, duplicate submit, provider disagreement, blockhash expiry, malformed RPC responses, and crash/restart recovery.

### Gate 5 — Release review

- All tests and CI must pass on the exact final commit SHA.
- Complete threat model and independent security review.
- Verify kill switch, spending limits, token/program allowlists, rate limits, audit trail, and emergency pause behavior.
- A separate explicit approval is required for any later testnet signing/submission.
- Mainnet authorization is out of scope and requires a separate review and explicit user approval.

## Non-negotiable safety rules

- Never merge this PR.
- Never deploy to Production.
- Never enable Mainnet trading, signing, or transaction submission.
- Never change Cloudflare namespaces, KV namespaces, Durable Object bindings, secrets, or live state.
- Never migrate or inspect live trading state.
- Never place private keys or signing credentials in source control or Worker plaintext configuration.

## Immediate next task

Implement Gate 1's provider contract tests and a local mock gateway only. Do not provision an external production provider or signing key. Keep all work isolated to this branch and verify CI against its exact head SHA.


## V29 Program Allowlist Audit — 2026-12-19

### Finding: caller-controlled allowlist is not an authorization boundary

The unsigned swap builder validates that `expected.allowedProgramIds` is present, bounded, contains valid unique public keys, and that each returned instruction program appears in that supplied set. It rejects instructions outside the supplied set.

However, the set itself is supplied by the caller. A caller can therefore add an otherwise unknown program to the set. This is input validation, not an independently governed program allowlist, and it must not be treated as sufficient authorization for a future signer.

### Required fail-closed disposition

- Keep the builder unsigned-only and non-authorizing.
- Treat the current allowlist as untrusted caller input; do not use it to authorize signing or submission.
- Before any future signer contract can consume a transaction, define a separately governed immutable program policy with exact approved program IDs and documented owners/purpose.
- Validate instruction semantics and account roles for every approved program; a program-ID match alone does not prove a transfer is safe.
- Reject unknown programs, unsupported instruction variants, unexpected CPI behavior, and any policy/configuration ambiguity.
- Add tests proving empty, missing, malformed, duplicate, and over-limit allowlists fail closed, and that an instruction outside the supplied set is rejected.
- Keep Mainnet signing/submission disabled until independent security review explicitly approves the complete program and instruction policy.

This audit does not approve any program ID for live execution. The allowlist remains a release blocker, not a completed authorization gate.


## V29 Mock Signer Contract — test-only boundary

A test-only mock signer contract has been added. It captures a separate bounded program-policy set at factory construction and rejects instruction program IDs outside that captured set. Its positive result means only that the mock request envelope is structurally acceptable.

- It does not produce a cryptographic signature or signature bytes.
- It does not set authorization to true.
- It does not submit transactions or contact RPC.
- It requires the unsigned builder result to remain `execution: "not-authorized"`, `authorization: false`, `signed: false`, and `submitted: false`.
- The approved program IDs used in tests are fixtures only and are not approved production Solana programs.
- The program policy is not yet a production trust root: no canonical reviewed production program set has been selected or approved.
- A future real signer must independently parse the serialized transaction, derive instruction program IDs from the message itself, validate instruction semantics/accounts/CPI policy, and bind approval to immutable order evidence. It must not trust caller-supplied `instructionProgramIds`.

This mock contract is a test interface only and must never be wired to a wallet, key, HSM/KMS credential, or live transaction path.


### Mock signer serialized-message verification hardening

The test-only mock contract now deserializes the unsigned VersionedTransaction and derives each compiled instruction's program ID from the message's static account keys. It compares the derived ordered list against the caller's list only as a consistency assertion, then evaluates the derived IDs against a copied, frozen-at-construction test policy. It rejects non-canonical base64, undecodable messages, non-zero signatures, unexpected signer sets, unresolved program indexes, unknown programs, caller-list mismatch, and malformed order digests.

This remains a mock contract, not a production authorization boundary. The policy values are test fixtures; no production program IDs have been approved. The mock must not be connected to a wallet or signing/submission path. A production verifier must also account for address lookup tables and independently validate instruction semantics, account roles, CPI behavior, and immutable order evidence before any signer can be considered.


## V29 RPC provider-independence audit — 2026-12-19

The read-only signature reconciler requires two HTTPS URLs with different hostnames and compares finalized status, slot, and canonical transaction metadata. This is a useful fail-closed consistency check, but hostname difference alone does **not** prove independent provider ownership or infrastructure: two hostnames may be aliases, resellers, or routes to the same upstream.

Before any future production terminal reconciliation, provider independence must be established through an explicit reviewed provider-identity and operational trust configuration (including ownership/upstream independence), not inferred from URL hostnames. Until then, the two-host check is test-level corroboration only and is not a production trust guarantee. Keep terminal reconciliation and live execution disabled.


## V29 server-owned order idempotency fingerprint

The internal Durable Object `/create-order` boundary no longer accepts a caller-provided request hash. It validates a `created` order record, canonicalizes its JSON keys, computes SHA-256 inside the server boundary, and passes that fingerprint to the ledger's atomic create operation. Reuse of the same order ID with a changed immutable record therefore conflicts even if a caller attempts to choose a matching hash.

The lower-level `LiveOrderLedger.create(record, requestHash)` remains an internal storage adapter contract; callers must not expose it directly to untrusted clients. This hardening does not authorize execution, signing, or submission. CI must validate canonicalization and duplicate/conflict behavior on the exact PR head SHA.


### Mock signer immutable order-binding hardening — 2026-12-19

The test-only mock signer contract now captures the expected SHA-256 order digest when the contract is constructed. A request cannot choose or replace that digest at validation time. After canonical base64 decoding, the contract also computes a SHA-256 digest of the exact serialized unsigned transaction and returns it alongside the captured order digest.

New fail-closed tests cover missing/malformed captured digests, request-time digest substitution, and the returned serialized-transaction digest. This improves evidence binding for the mock contract only; it does not validate swap instruction semantics, approve any production program, authorize signing, or permit submission.

The remaining semantic-validation gate is explicit: each future supported program needs a reviewed instruction schema, discriminator/variant allowlist, account-role and signer/writable constraints, amount/mint/owner binding to immutable order evidence, and a fail-closed policy for unsupported instructions and CPI. No production program policy is approved by these test fixtures.


### Mock signer exact-transaction binding audit — 2026-12-19

A further evidence-binding gap was found: capturing the immutable order digest alone still allowed a different unsigned transaction to be presented with that same order digest. The test-only mock contract now also requires an independently captured SHA-256 digest of the exact serialized transaction bytes and rejects any byte-level transaction substitution. Both expected digests are validated at contract construction; the returned transaction digest is the captured value after exact-byte comparison.

This closes only the mock envelope's transaction-substitution gap. It does not provide semantic safety, quote authenticity, program authorization, signing, or submission. A future trusted caller must compute and approve the expected transaction digest only after independent transaction-policy validation. The mock remains non-authorizing and must not be connected to a real signer.


## V29 Instruction semantic validation audit — 2026-12-19

The unsigned builder currently validates the transaction envelope, bounded canonical instruction data, account-meta shape, signer set, and membership in a caller-supplied program-ID set. It does not decode program-specific instruction discriminators or variants, prove account-role semantics, inspect CPI effects, or validate token-program transfer semantics.

A regression test now makes this boundary explicit: arbitrary instruction bytes can pass construction for offline inspection, but the result must continue to report `semanticVerification: "not-performed"`, `authorization: false`, `execution: "not-authorized"`, `signed: false`, and `submitted: false`.

### Required release-blocking inputs

- A separately reviewed immutable program manifest, with exact program IDs, deployment/upgrade authority assumptions, and supported program versions.
- Versioned instruction ABI schemas and discriminator/variant decoders for each approved program.
- Per-variant account-role, signer, writable, mint, owner, amount, and token-program constraints.
- An explicit policy for address lookup tables and CPI/inner-instruction effects; unsupported or unobservable behavior must fail closed.
- Adversarial fixtures from reviewed real instruction encodings, plus negative tests for unknown discriminators, reordered/aliased accounts, writable escalation, unexpected signers, token-account substitution, and unexpected CPI.

No production program IDs or instruction variants are approved by this audit. Do not infer an ABI from arbitrary test fixtures or Jupiter response shape. Until the inputs above are reviewed and tests cover the supported variants, semantic verification remains unperformed and no signing/submission path may consume builder output.


## V29 RPC provider-independence audit — hostname check is not provider proof

The reconciler currently requires two HTTPS URLs with different normalized hostnames and requires their finalized signature status, slot, and transaction metadata to agree. This is useful endpoint-level corroboration, but it does **not** establish independent provider ownership or independent upstream infrastructure. Two hostnames may be aliases, resellers, reverse proxies, or endpoints backed by the same upstream.

The current result fields `rpcEndpointsCorroborated: 2` and `corroboratingEndpointMatched: true` must therefore not be interpreted as proof of independent provider ownership. The code only establishes two distinct configured hostnames and matching responses.

### Release-blocking requirements

- Obtain provider identity and ownership evidence for each endpoint from independently verifiable sources.
- Establish that the providers do not share the same upstream RPC infrastructure or a common proxy/operator trust boundary.
- Bind the reviewed provider identities to configuration controlled outside the request/caller input.
- Test aliasing, shared-upstream, provider outage, disagreement, stale responses, and fail-closed behavior.
- Until this is independently established, reconciliation evidence is hostname-corroborated only and must not be described as provider-independent verification.

No provider ownership or upstream-independence claim is made by this audit. No endpoint credentials, secrets, or live RPC configuration were changed.


## V29 Atomic Buy/Sell lifecycle and crash-recovery audit — 2026-12-19

### Verified in the current implementation

- Order creation is transactionally idempotent against a server-computed SHA-256 request fingerprint; reusing the key with changed request/evidence conflicts.
- State changes use an expected-version check inside storage transactions, so stale concurrent transitions cannot both commit.
- The lifecycle is constrained to `created -> validated -> submitted -> reconciliation_required -> confirmed|failed` (with rejection from pre-submission states).
- Caller-supplied terminal outcomes are rejected. Terminal reconciliation is server-side and bound to the signature already stored on the order.
- A submitted/uncertain order is not eligible for `mayResubmit`; recovery must reconcile the recorded signature rather than blindly resend.
- A confirmed order additionally requires finalized wallet token-balance settlement evidence meeting the stored owner/mint/amount expectations.
- Reconciliation performs external RPC reads before the final storage transaction, then rechecks the expected version and stored signature before committing. If the order changed during the RPC work, the write conflicts rather than overwriting newer state.

### Remaining proof gaps — release blockers

- Existing concurrency/transaction tests use serialized in-memory storage mocks. They do not prove Cloudflare Durable Object transaction semantics under real isolate termination, restart, eviction, or platform-level storage failure.
- There is no end-to-end test proving crash recovery at every boundary around a real transaction submission, because no production signer/submission path is enabled in this branch. Do not infer submission safety from lifecycle-only tests.
- Provider corroboration currently checks distinct HTTPS hostnames and response agreement, not independently verified provider ownership/upstream infrastructure.
- Token settlement proof covers the supported SPL Token/Token-2022 balance-delta model; unsupported/native-SOL or complex settlement paths must remain fail-closed until separately specified and tested.

### Safety conclusion

The ledger state machine and unit tests provide useful fail-closed lifecycle protections, but atomic buy/sell execution and production crash recovery are **not certified**. Keep signing, submission, and Mainnet disabled until real Durable Object fault-injection tests, independently verified RPC providers, and a reviewed execution/settlement specification exist. No live order state or infrastructure was changed by this audit.


## V29 Trusted Time V2 authority endpoint — three-source contract, non-production groundwork

The V2 signed contract now requires exactly three distinct, sorted source-operator IDs and binds all three into the canonical Ed25519 payload. The local mock gateway and Durable Object verifier use the same three-source contract. This is contract/test coverage only: mock roots are generated test keys, not real provider roots, and no Roughtime packet or delegation parser is implemented.

The available evidence identifies Cloudflare, roughtime.se, and int08h as candidates, but does not prove all three are independently operated or live. Cloudflare is beta, roughtime.se is supported by operator-linked mailing-list evidence, and the int08h key is community-sourced. Do not provision any as production trust roots until current authoritative keys, protocol compatibility, live responses, and operator independence are independently reviewed.

## V29 Trusted Time V2 authority endpoint — non-production groundwork

The Paper State Coordinator now exposes an isolated internal `POST /trusted-time/v2/advance` authority endpoint. It accepts only the exact V2 proof fields, verifies the Ed25519 signature against `TRUSTED_TIME_V2_PUBLIC_KEY`, requires `keyId` to equal `TRUSTED_TIME_V2_KEY_ID`, and stores a separate uncertainty-interval watermark. Each accepted interval must advance both its lower and upper bounds; replay or rollback is rejected. The endpoint is covered by coordinator tests.

**Runtime integration status:** the Worker `checkTrustedTime` path uses the V2 gateway client only, requires deployment-configured `TRUSTED_TIME_V2_KEY_ID` and `TRUSTED_TIME_V2_PUBLIC_KEY`, and advances the coordinator's V2 interval watermark. It fails closed unless the coordinator explicitly confirms persistence; there is no V1 downgrade. Paper quote-response retrieval freshness is now bounded using the full start/commit uncertainty intervals and monotonic elapsed time, including the preceding trusted-time gateway round trip, rather than the host wall clock. This proves only when the Worker retrieved the provider response, not when Jupiter generated or last refreshed any cached quote data; the provider response remains `provider-response-unverified`. No production V2 key is provisioned and no external gateway exists. The V2 client verifies only the gateway's nonce-bound Ed25519 assertion; it does not verify upstream Roughtime packets, operator roots, or delegation chains. The coordinator enforces monotonic uncertainty-interval bounds but does not independently establish upstream wall-clock authenticity. This is code-level groundwork, not a production trusted-time guarantee.

This change does not authorize Paper Buy, live execution, signing, submission, or Mainnet. Keep the existing fail-closed behavior until the external gateway, pinned key configuration, upstream cryptographic verification, freshness/replay policy, and independent review are complete.


## RFC 10049 V1 TCP transport — implementation boundary

A bounded one-request-per-connection TCP transport adapter now exists in
`roughtime-rfc10049-tcp-transport.js`. It accepts an injected runtime socket
connector (so the gateway runtime supplies its own approved TCP API), validates
the configured host/port shape, writes the complete RFC 10049 request frame,
reads the 12-byte packet header and exact bounded body across arbitrary stream
chunk boundaries, rejects malformed magic/length, early EOF, oversized
responses, and trailing buffered bytes, and closes the socket on success or
failure. The query helper creates a fresh CSPRNG nonce and passes the returned
packet directly to the RFC 10049 V1 cryptographic verifier against the supplied
pinned root key.

The transport deliberately does not select providers, discover DNS endpoints,
establish operator independence, provision root keys, or make a time sample
authoritative. The connector and endpoint/root mapping must be supplied by a
separately governed gateway configuration. TCP exchange tests use in-memory
stream doubles and are synthetic contract tests, not live Roughtime server
tests. No live provider was contacted and no gateway was deployed. The `collectAndVerifyRoughtimeV1TcpTwoRoundSequence` helper now performs
six sequential TCP exchanges in the RFC 10049 three-operator/two-round order,
chains each fresh nonce from the preceding complete response, and submits all
six packets to the existing cryptographic sequence verifier. It rejects
duplicate operator IDs or duplicate pinned root keys before opening a socket.
This proves only that the configured endpoints were queried and their packets
passed the local verifier; it does not prove that the configured operators are
independent in ownership or upstream infrastructure.

The Worker does not import this gateway-side TCP adapter. No Cloudflare
bindings, namespaces, KV, Durable Objects, secrets, live state, signing, or
submission settings were changed by this implementation.


### RFC 10049 TCP retry/backoff policy

The TCP adapter now exposes `exchangeRoughtimeV1TcpWithRetry`, used by both
single-operator verification and the six-sample/two-round sequence. It makes
at most three connection attempts, opens a fresh socket per attempt, and uses
RFC 10049 minimum exponential intervals (default 1 second initial interval,
base 1.5, 24-hour ceiling) with positive-only jitter so the delay never falls
below the RFC minimum.
Only classified transient transport failures are retried (timeouts, connection
refused/reset/closed, network/socket failures, and early stream EOF). Invalid
configuration, malformed framing, oversized/trailing data, and verifier
failures are not retried. The nonce-bound request packet remains unchanged
across transport-only retries. In the six-sample flow, each response is
cryptographically verified before it is used to derive the next nonce or reset
the retry interval. Tests inject the delay and jitter
sources and use in-memory streams; these remain synthetic tests, not live
provider measurements. No live endpoint was contacted.


### Retry configuration hardening

Retry tuning is now allowlisted to `maxAttempts`, `baseDelayMs`,
`maxDelayMs`, `sleep`, and `random`. Retry options cannot override the
reviewed endpoint, port, request packet, connector, timeout, or response-size
bound. A regression test attempts to inject alternate endpoint and connector
values through retry configuration and confirms that the pinned endpoint is
retained. This is a local contract test only.


### RFC 10049 retry interval and sample gating correction

The retry schedule was tightened to the RFC 10049 Section 5 requirement:
initial minimum interval 1 second, exponential base 1.5, and a 24-hour ceiling.
Jitter is positive-only and therefore cannot shorten the RFC minimum interval.
The six-sample collector now verifies each response signature, delegation,
nonce, and Merkle proof immediately before using that response to derive the
next nonce. Invalid responses stop the sequence and cannot reset its retry
interval or influence later probes. This behavior is covered by local
contract-level tests; no live Roughtime endpoint was contacted.


### Signed TCP-to-verifier integration fixtures

The TCP transport test suite now composes six synthetic but cryptographically
valid RFC 10049 v1 response fixtures using ephemeral Ed25519 root and online
keys, serves them through in-memory TCP stream doubles, and runs the complete
three-operator/two-round collector. It asserts endpoint order, exact request
bytes, six successful signature/delegation/Merkle verifications, and chained
nonce continuity. A negative fixture corrupts the first response and confirms
the collector stops after one connection without issuing later probes. These
tests validate integration wiring only; they are not live provider tests and
do not qualify operator independence.


## Current trusted-time qualification snapshot — 2026-12-19

This section supersedes any earlier blanket statement in this document that no live Roughtime endpoint has ever been contacted. The older implementation notes below are historical descriptions of the state when those changes were written; they remain accurate descriptions of their synthetic test fixtures and implementation boundaries.

- The V29 CI workflow `Trusted Time Candidate Live UDP and TCP Verification` performed a fresh-nonce live probe of the GNPK candidate at `roughtime.gnpk.zip` on ports 5319 and 2002 over both UDP and TCP. The four tested endpoint/transport combinations passed the workflow's cryptographic verification, with the reported uncertainty of 3000 ms.
- The workflow's own trust disposition is **CANDIDATE ONLY — NOT APPROVED FOR QUORUM OR PRODUCTION**.
- This live probe establishes successful exchanges and verification for the tested endpoint/key/configuration at probe time. It does not establish operator key custody, an operator-authored root/delegation chain, upstream clock provenance, Roughtime-specific hosting, or independence from other quorum operators.
- The Worker runtime still uses only the V2 gateway assertion client. It does not fetch and verify upstream RFC 10049 Roughtime packets or root/delegation chains. No external trusted-time gateway or production V2 key is provisioned.
- The quorum policy helper is not a cryptographic verifier. Its `verified: true` input is a trust boundary: callers must only supply samples already authenticated by a separately reviewed verifier and pinned operator roots. The helper's distinct `operatorId` check alone cannot prove real-world operator or infrastructure independence.
- Therefore trusted-time quorum remains **BLOCKED / FAIL-CLOSED**. GNPK receives no quorum credit. Do not populate production root pins, gateway keys, Program Manifest, or Instruction Allowlist from the CI candidate probe.

The above is a status clarification based on the recorded CI result and documentary review. It does not represent a new probe in this documentation commit. No production deployment, Cloudflare resource/binding/secret change, live-state access or migration, signing, submission, Mainnet action, or PR merge was performed.


## Gateway service trust-boundary audit — 2026-12-19

A source review of `trusted-time-gateway-v2-service.js`, `roughtime-rfc10049-tcp-transport.js`, `roughtime-rfc10049-v1.js`, and their focused tests confirms the following code boundaries:

### Verified in source and test fixtures

- The RFC 10049 v1 verifier checks request/response nonce binding, request binding to the pinned root-key hint, root-signed online-key delegation, delegated-key validity interval, online response signature, response version/type, bounded uncertainty, and the request Merkle inclusion proof.
- The six-exchange collector verifies each response before using it to derive the next chained nonce. It rejects duplicate operator IDs and duplicate pinned root keys.
- The gateway service snapshots endpoint, root-key bytes, and independence metadata at construction. It requires three distinct operator IDs, endpoints, root keys, legal-entity IDs, operational-control IDs, hosting-control IDs, and non-overlapping upstream-source identifiers.
- The service requires two verified-round intervals per configured operator, intersects the two rounds per operator, then applies the three-source interval quorum before signing a nonce-bound V2 assertion.
- The V2 client verifies the gateway Ed25519 assertion against its configured key and checks nonce freshness/binding. It does not itself authenticate upstream Roughtime packets.

### Important trust-boundary limitation — collector injection

`createTrustedTimeV2GatewayService` exposes `collectSequence` as an injectable dependency, defaulting to the real TCP collector. This is useful for deterministic unit tests, but it is a security-sensitive dependency-injection seam: a caller that supplies an alternate collector can return fabricated `ok: true` samples, because the service treats the collector's output as already cryptographically verified. The current service tests intentionally use this seam with synthetic intervals and test keys.

**Production requirement:** the deployment composition must bind the default reviewed `collectAndVerifyRoughtimeV1TcpTwoRoundSequence` implementation directly. Do not expose `collectSequence` as an HTTP/request/configuration option, do not accept collector modules from untrusted callers, and do not treat service unit tests with injected collectors as proof of end-to-end Roughtime verification. A future hardening change should separate the test factory from the production factory or otherwise make the production entry point impossible to configure with an alternate collector.

### Independence metadata limitation

The service validates that operator independence identifiers are distinct, but those identifiers are assertions in a reviewed provisioning record. Distinct strings do not prove distinct legal ownership, infrastructure, upstream clocks, or administrative control. GNPK currently lacks enough operator-authored evidence for such a provisioning record and must not be inserted into an approved three-operator configuration.

### Current gate

The source-level verifier and orchestration tests are implementation evidence, not an approved deployment. No production gateway is deployed, no production root keys or V2 gateway key are provisioned, and no live quorum is approved. Trusted Time remains **BLOCKED / FAIL-CLOSED** pending production-composition hardening, independently evidenced operator provisioning, and external review.


## Production collector injection hardening — 2026-12-19

The V2 gateway collector seam has been separated into two entry points:

- `trusted-time-gateway-v2-service.js` is now the production entry point. It binds `collectAndVerifyRoughtimeV1TcpTwoRoundSequence` directly and does not accept a caller-supplied `collectSequence` option.
- `trusted-time-gateway-v2-service-core.js` contains the orchestration core with an injectable collector seam for deterministic unit tests only. Production composition must import the production entry point, never the core module.
- `tests/trusted-time-gateway-v2-service.test.mjs` exercises the test core and adds a regression test proving a caller-supplied fake `collectSequence` is ignored by the production entry point; with the synthetic transport unavailable, issuance fails closed.
- The Worker state test workflow path filters now include the production entry point, test core, and gateway service test for pull requests and pushes, so these changes trigger the relevant test suite on the exact commit.

This removes the prior accidental configuration seam from the production factory. It does not establish operator independence or provision a gateway, keys, roots, or deployment. The core module remains an internal test seam and must not be used by production hosting code.

**Gate remains BLOCKED / FAIL-CLOSED** until the new exact-SHA CI run passes, production composition is independently reviewed, and operator/root provenance evidence is accepted. No live probe, production deploy, Cloudflare mutation, live-state migration, signing, submission, Mainnet enablement, or PR merge was performed for this change.

## Exact-head verification checkpoint — 2026-12-19

Verified against PR #139 head `2465e62f24c65a83b42e54ca09883a7ba918c4b7` on the current branch `v29-live-execution-preparation`:

- PR metadata: Open / Draft / Unmerged.
- Worker State exact-branch push run `50511116387`: success. The full Node test suite reported 432 tests, 432 passed, 0 failed; the Worker/DO validation build completed with Wrangler `--dry-run` and exited without publishing.
- Live Order Policy exact-branch push run `50511116395`: success; Wrangler validation was dry-run only.
- PR-associated runs for this same head: Live Order Reconciliation `50511120175`, Trusted Time Candidate Live UDP/TCP `50511120139`, Unsigned Transaction Construction `50511120260`, Worker State `50511120150`, and Live Order Policy `50511120216`: all completed successfully.
- Worker State PR run completed its runtime regression tests, browser dependency setup, migration-helper syntax check, and Worker/DO build validation successfully.
- Trusted Time candidate probe reported 4/4 GNPK endpoint/transport combinations passing fresh-nonce RFC 10049 v1 cryptographic verification, with 3,000 ms uncertainty. This is one candidate root/operator only; it does not establish key custody, clock provenance, or independent quorum membership.
- Combined commit status still reports the external Deno Deploy context as failed. No Deno deployment or billing/resource action was attempted.

### Remaining release blockers — unchanged

1. **Trusted Time:** only GNPK has a recorded live candidate probe in this branch. Three independently governed operators, authenticated root/key custody, upstream clock provenance, and a provisioned external gateway with independently reviewed key custody are not established. Keep the three-source quorum blocked.
2. **Program/semantic policy:** the immutable program manifest remains intentionally empty. No reviewed deployed program identity, instruction ABI/account-role schema, ALT policy, or CPI policy authorizes transactions.
3. **Execution path:** signing and submission are not implemented or authorized. The mock signer is test-only; transaction construction/simulation is unsigned; reconciliation is read-only.
4. **Operational evidence:** green CI and dry-run builds do not establish production runtime behavior, provider independence, or Mainnet readiness.

No production trust roots, secrets, Cloudflare resources/bindings/namespaces/KV/Durable Objects, live state, deployment settings, or Mainnet settings were changed. No merge, deployment, signing, or transaction submission occurred. Keep PR #139 Open / Draft / Unmerged and retain all fail-closed gates.

## V29 RPC provider-pair fail-closed implementation — 2026-12-19

The Live Order Ledger Durable Object now requires an explicit RPC provider-pair policy before it installs the terminal signature-reconciliation callback. The production constructor default denies every pair. Two different HTTPS hostnames, even when their responses agree, are not treated as evidence of independent ownership, upstream infrastructure, or operational control.

The policy callback is an internal constructor dependency, not a request field or Worker environment override. The Worker runtime does not inject an approval callback. Tests inject an explicit test-only approval to exercise reconciliation mechanics; a separate regression test constructs the Durable Object with two configured RPC endpoints and no approval policy, then verifies that terminal reconciliation returns the fail-closed response.

Latest exact-head CI evidence for commit `ce8332b873dd31286aa4a1a0e5108650f84827af`:
- Live Order Policy Tests: 255 passed, 0 failed, including the distinct-hostname/no-approved-policy regression.
- Worker State initialization/runtime tests: 433 passed, 0 failed.
- Unsigned transaction construction: 13 passed, 0 failed.
- Signature reconciliation: 13 passed, 0 failed.
- GNPK live UDP/TCP probes: 4 cryptographic probes passed, but the workflow explicitly labels GNPK **CANDIDATE ONLY — NOT APPROVED FOR QUORUM OR PRODUCTION**.
- The separate Deno Deploy commit status remains failed. This is an external deployment status, not a test-suite pass or failure; no deployment or billing/resource change was attempted.

This code gate is an additional fail-closed control, not provider-independence proof. A future approval policy must be backed by reviewed provider identity, ownership, upstream, hosting, and operational-control evidence. No production pair is approved by this change.

No signing, transaction submission, Mainnet action, production deployment, Cloudflare resource/binding/secret modification, live-state access/migration, or PR merge was performed. PR #139 remains Open and Draft.


## Bounded CPI trace capture in unsigned simulation — 2026-12-19

The read-only unsigned transaction simulator now requests `innerInstructions: true` from `simulateTransaction`. When the RPC returns an array, the simulator retains a bounded immutable copy of each top-level instruction index and its inner instruction records (program/account indexes, base58 data, and optional stack height). It enforces bounds on group count, total inner instruction count, account-index count, data length, index ranges, ordering, and stack height. A missing `innerInstructions` field or malformed/oversized trace fails closed. A `null` trace is reported distinctly as unavailable.

This is **untrusted simulation evidence only**. The simulator does not resolve `programIdIndex` or account indexes to authenticated message keys, decode CPI instruction semantics, establish deployed program identity, verify token/account state, or authorize a transaction. `cpiSemanticVerification` remains false; `execution` remains `not-authorized`; no signing or submission path is added. RPC simulation uses `sigVerify: false` and remains read-only.

Focused tests cover request configuration, valid trace capture, immutable output, missing traces, malformed indexes/data/stack heights, duplicate or unordered groups, and oversized inner instruction lists. Exact-head CI must pass before treating this implementation change as validated. This does not satisfy the independent CPI/program-manifest release blocker.


## Compiled CPI account-index resolution — 2026-12-19

Added `solana-cpi-trace-resolver.js` as a separate read-only validation utility. Given the exact unsigned v0 transaction bytes, RPC `innerInstructions`, and the AddressLookupTableAccount objects corresponding to every lookup referenced by the compiled message, it resolves each CPI `programIdIndex` and account index through the compiled message account-key list. That list includes static keys and the loaded writable/readonly address segments in Solana message order. It also binds each CPI group to an existing top-level compiled instruction index.

The resolver rejects legacy messages, nonzero signatures, malformed or out-of-range top-level/CPI indexes, duplicate or unordered CPI groups, missing/extra/mismatched lookup-table accounts, and unsupported bounds. The tests exercise both static account keys and an account key loaded through a v0 address lookup table.

This is **account-index-to-public-key resolution only**. It does not prove the supplied lookup-table account data is fresh, canonical, or active at the simulation slot; it does not verify program deployment identity or upgrade authority; it does not decode arbitrary CPI instruction semantics or prove the invoked program's behavior; and it does not authorize execution. All result paths retain `semanticVerification: false`, `authorization: false`, `execution: "not-authorized"`, `signed: false`, and `submitted: false`. Exact-head CI is required before considering this utility validated.
