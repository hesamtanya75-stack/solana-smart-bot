# Helius LaserStream read-only adapter plan

**Status:** provider selected for the next implementation phase; no endpoint has been authenticated, no API key has been provisioned, and no provider stream has been opened. This document is a design gate, not provider evidence.

## Decision

Use **Helius LaserStream** as the first candidate provider for a read-only Solana Geyser/Yellowstone collector. Keep a second provider (Triton or another independently reviewed Yellowstone source) as a future corroboration option, not an automatic failover trust root.

The adapter must run in a dedicated Node.js process/service. Do not import a native gRPC/N-API client into the Cloudflare Worker runtime. The current repository targets Node.js >=20 for its test/runtime scripts; any future stream process must be isolated from Worker request handling and trading execution.

## What this phase does and does not do

This phase prepares a deterministic, testable provider boundary. It does not:
- authenticate a Helius account, endpoint, validator build, plugin build, protobuf revision, or cluster;
- install or start a network stream;
- add an API key, secret, Worker binding, Durable Object, KV namespace, or Cloudflare resource;
- persist live provider events or advance historical capture cursors;
- enable settlement, signing, transaction submission, Mainnet, or live trading.

A Helius API key and an endpoint selected from the Helius dashboard will be required before a real Devnet connection test. Credentials must be injected at runtime from a secret manager/environment, never committed, logged, or placed in test fixtures.

## SDK and protocol investigation

The Helius JavaScript SDK is published as `helius-laserstream`. The upstream JavaScript README documents:
- `subscribe(config, request, onData, onError)`;
- simultaneous account, transaction, and slot subscriptions in one request;
- `stream.cancel()` for cancellation;
- replay enabled by default, with a configuration switch that must remain enabled;
- a Node.js runtime and API key requirement.

The exact SDK version, package integrity, exported types, transitive native dependencies, and lockfile must be pinned and reviewed before adding it to `package.json`. Do not assume the provider's hosted validator/plugin build or protobuf revision matches the public SDK source.

### Replay is not a completeness guarantee

The public SDK documentation describes automatic slot tracking and replay, but the SDK repository also documents a finite replay window (currently described as up to 3,000 slots in its README). A separate Helius integration guide describes a different replay horizon. Therefore:
- query the endpoint's replay information before requesting a historical `fromSlot`;
- treat a requested slot older than the endpoint's advertised lower bound as an unrecoverable gap;
- persist a separately verified durable checkpoint before any future resume;
- expect replay duplicates and make ingestion idempotent;
- detect stalled streams with an independent slot-progress watchdog;
- never mark provider delivery complete merely because the SDK reconnected or replayed.

The replay window is a service/plan capability that must be measured and recorded for the actual endpoint at connection time. It must not be hard-coded as a universal 24-hour guarantee.

## Required first Devnet subscription

The initial real-provider test, after credentials are separately configured, must use a Devnet endpoint and request all of:
1. account notifications;
2. transaction notifications;
3. slot notifications needed to observe stream progress/replay.

The request must use an explicitly selected commitment level. Capture the exact subscription request, endpoint hostname, SDK package/version, connection time, endpoint replay lower bound, reported cluster identity, and raw notification shapes in a redacted test report. Never record the API key.

The collector must reject startup if any required subscription cannot be established. An account-only stream is insufficient for the existing transaction-boundary correlation contract. Do not silently downgrade to account-only, transaction-only, or another provider.

## Trust and normalization boundary

Initially preserve raw SDK notifications as untrusted observations. Do not flatten account and transaction oneofs into a synthetic event. Before normalization, pin and review:
- the actual Helius endpoint identity and Devnet genesis hash;
- the hosted validator and Geyser plugin build identifiers, where exposed;
- the exact Yellowstone protobuf/schema revision and SDK mapping;
- account callback transaction reference/signature behavior;
- transaction notification signature, slot, and source block index;
- account write-version and startup/snapshot semantics;
- subscription negotiation and filter semantics.

The existing `geyser-v3-exact-signature-correlation.mjs` helper is fixture-only. A future V3 adapter may join an account update to exactly one transaction notification by exact signature and slot and take the transaction index only from the transaction notification. A future V4 path must independently verify the account-side transaction index against the transaction notification. Neither path may infer an index from callback order, local sequence, timestamps, or signature-list position.

Unknown schema variants, absent fields, ambiguous joins, bank/slot conflicts, reconnect gaps, buffer overflow, stalled slot progress, and retention gaps must keep the affected range unusable. Keep all provider-completeness, historical-state, and trading trust flags false.

## Implementation milestones

1. **Protocol pin and mock boundary:** pin SDK version and schema; add a pure adapter boundary with fake transport tests. No network or credentials in CI.
2. **Read-only Devnet smoke test:** manually run with a user-provisioned Helius key and dashboard-selected Devnet endpoint; record only redacted metadata and raw-shape fingerprints.
3. **Continuity and replay tests:** force disconnect/restart, verify replay lower bound, duplicate delivery handling, slot-progress watchdog, truncation and gap quarantine.
4. **Independent corroboration:** compare retained observations against an independently trusted finalized/archive source before any historical state can be marked trusted.
5. **Separate review:** only after all prior gates pass, propose integration with historical evidence consumers. This does not authorize trading, signing, submission, deployment, or Mainnet.

## Official references reviewed

- Helius LaserStream SDK JavaScript README: https://github.com/helius-tech-labs/laserstream-sdk/blob/main/javascript/README.md
- Helius LaserStream SDK repository and replay notes: https://github.com/helius-labs/laserstream-sdk
- Helius LaserStream introduction and Yellowstone compatibility: https://www.helius.dev/blog/introducing-laserstream
- Existing repository contract: `docs/GEYSER_EVENT_LOG_ADAPTER_CONTRACT.md`
- Existing repository source compatibility audit: `docs/GEYSER_V4_PROVIDER_COMPATIBILITY.md`

These public references are discovery material, not proof of the exact hosted provider deployment. Any future adapter must pin immutable source revisions and independently observe the actual endpoint behavior.

## Safety boundary

Documentation-only. No SDK dependency, provider connection, API key, endpoint secret, Worker route, event store, Cloudflare resource, Durable Object, KV, deployment, transaction composition, signing, submission, or live-state mutation is included. Keep this PR Open and Draft; do not merge or deploy.


## Mock adapter boundary implemented — 2026-12-03

The branch now contains `helius-laserstream-readonly-adapter.mjs` and a dedicated Node test file. The adapter is dependency-injected: it does not import the SDK, read process environment, connect on module import, persist events, or write to a Worker. A caller must explicitly supply the SDK `subscribe` function, HTTPS LaserStream endpoint, API key, subscription request, and event consumer.

The boundary currently:
- accepts only HTTPS hostnames under `*.helius-rpc.com` beginning with `laserstream-`, with no embedded credentials or query string;
- requires non-empty account, transaction, and slot subscription filters and the SDK's numeric `FINALIZED` commitment value (`2`);
- accepts only one supported notification variant per update (`account`, `transaction`, or `slot`); known but unrequested variants and unknown envelope fields are rejected;
- serializes callback delivery in arrival order and caps pending deliveries;
- latches stream, malformed-update, consumer, and backpressure faults; it will not resume delivery after a fault;
- cancels the stream on stop and drains events already accepted before stop;
- exposes no API key or raw transport error in status/fault metadata.

This is a mockable transport boundary, not a complete provider adapter. It does not authenticate an endpoint, inspect negotiated protobuf versions, call `subscribeReplayInfo`, verify replay lower bounds, prove slot continuity, detect provider-side dropped notifications, persist durable checkpoints, or corroborate events against an archive. The SDK's public material describes replay windows differently across its repository documentation and related integration guides; do not encode a fixed replay horizon. A future endpoint-specific smoke test must call the replay-info RPC, record the actual lower bound, and quarantine any requested range outside it.

The test suite is deterministic and uses only an injected fake `subscribe` function. No provider credentials, SDK dependency, network call, or CI secret is required. Passing these tests proves only the local boundary behavior; all provider completeness, historical state, and trading trust flags remain false.


## Critical source-delivery setting: intra-slot updates

The JavaScript SDK release notes state that intra-slot updates are **off by default** and must be explicitly enabled with `intraSlotUpdates: true`. When enabled at confirmed/finalized commitment, the stream can deliver every account write in a bank rather than only the final write for that account. The same release notes warn that retention for intra-slot updates is limited and an old `fromSlot` can fail with `OUT_OF_RANGE`.

Accordingly, the mock adapter now requires both `replay: true` and `intraSlotUpdates: true` in its injected SDK config and passes both settings through. This is mandatory for the intended transaction-boundary history use case; a stream that silently uses the default last-write-only behavior is not acceptable. It still does not prove complete delivery: the real provider adapter must query `subscribeReplayInfo`, record the actual replay lower bound, handle `OUT_OF_RANGE` as an unrecoverable range gap, and independently corroborate the captured write set.

The SDK v2.0.0 release is the current published npm version at this review. Its release notes say the JavaScript runtime API is unchanged while the native addon moves to laserstream-core 14.0.0 / Agave 4.4 and TypeScript declarations become stricter. This is evidence for a candidate pin only; the package has not yet been added to this repository or installed in CI. Review its package integrity, native binary matrix, transitive dependencies, and install scripts before adding it.


## Devnet-only endpoint guard

The mock adapter now rejects all non-Devnet LaserStream hostnames. Its endpoint allowlist requires a valid non-empty Devnet endpoint label beneath `.helius-rpc.com`, HTTPS on the default port, and an origin-only URL (no path beyond `/`, credentials, query, or fragment). Mainnet endpoints, alternate ports, custom paths, and empty endpoint labels are rejected by unit test. This is an additional guard for the current phase; it does not activate a provider connection or authorize Mainnet access.


## SDK v2.0.0 JavaScript wrapper compatibility review

The pinned v2.0.0 source was inspected at its immutable release tag:
- `javascript/client.d.ts` confirms `LaserstreamConfig.replay`, `intraSlotUpdates`, `subscribeReplayInfo()`, and the `subscribe` callback contract.
- `javascript/client.js` confirms that the public `subscribe` wrapper decodes each notification and calls `onData(decodedUpdate)` without awaiting its returned promise. It also calls `onError(error)` without awaiting it.
- `javascript/proto-decoder.js` constructs a plain object containing the full known notification-field set; inactive oneof properties are explicitly set to `undefined`, while `filters` and `createdAt` are metadata. It also includes `blockFooter` and `entryUpdateParent` fields.
- `javascript/index.js` loads a platform-specific native N-API binary, so importing the SDK has platform/native-loading implications and must stay isolated from Cloudflare Worker code.

The adapter classifier was corrected to identify the single non-null/non-undefined active oneof, tolerate the SDK's inactive undefined fields and known metadata, and reject unknown or multiple active variants. Its SDK-facing callback now returns synchronously and never leaks a rejected promise, because the SDK wrapper does not await the callback. Event-consumer work is serialized internally; failures latch the adapter into an untrusted state.

This source review found why a generic “one own property” classifier was incorrect for the real SDK object shape. A dedicated regression test now uses the exact decoded envelope pattern. This is source-level compatibility review only; the native package has not been installed or loaded in this repository.


## SDK v2.0.0 supply-chain review — 2026-12-03

The immutable upstream tag was resolved and its commit metadata inspected:
- Tag `v2.0.0` resolves to commit `379a6ba6faeb6dfcf5252a74fbeaf66e7d9cb84a`.
- GitHub reports the commit signature as verified (`reason: valid`).
- The commit updates the Rust core/client to laserstream-core 14.0.0 and includes a lockfile change that floors the Rust `h2` dependency at `>=0.4.19,<0.5`. This is above the RustSec advisory's patched version 0.4.16 for RUSTSEC-2026-0258; the advisory concerns unbounded empty HTTP/2 DATA frames and denial of service.

The source `javascript/package.json` at that tag has several supply-chain details that remain unresolved:
- **Resolved by upstream release-script inspection:** the checked-in `0.0.0` main-package and optional-dependency values are intentional templates. `scripts/release.py render` substitutes the canonical release version before packaging; this is not evidence of a published version mismatch.
- Runtime dependencies use semver ranges (`laserstream-core-proto-js ^9.0.2`, `long ^5.3.2`, `lz4js ^0.2.0`, `protobufjs ^7.5.3`); the exact npm-published tarball manifest and resolved transitive graph have not yet been independently matched to the source tag.
- The package loads a platform-specific N-API binary and declares six optional platform packages for macOS/Linux x64/arm64, GNU/musl. The binary packages must be audited independently; source review of the JS wrapper is not a review of the native binary.
- The package manifest has no consumer `install` or `postinstall` script (the listed `prepublishOnly` is a publishing script), but this does not establish the lifecycle behavior of every resolved transitive package.
- The npm package page identifies the upstream repository as `helius-labs/laserstream`; however, the exact npm publisher identity and cryptographic provenance attestation for each v2.0.0 tarball still require direct registry verification.
- npm provenance/signature attestations, tarball integrity values, native binary checksums, and exact resolved dependency versions have not been verified.

**Decision: do not add or install the SDK yet.** Before any dependency change, verify the npm v2.0.0 tarball's integrity and provenance, reconcile its packed manifest with the signed source tag, verify the publisher identity and all platform binary packages, inspect the complete resolved dependency graph and lifecycle scripts, and run the registry signature audit in an isolated environment. Keep the SDK outside Cloudflare Worker bundles. Until those checks pass, retain the injected mock adapter only; no credentials, network subscription, or native module load is authorized.


## Correction after inspecting the upstream release pipeline — 2026-12-03

The earlier concern that the source manifest's `0.0.0` version and platform optional-dependency versions were a published-version mismatch is **not supported**. The `0.0.0` values are intentional release templates:
- `scripts/release.py render` replaces the JavaScript package version and all six optional native-package versions with the canonical release version before packaging.
- `prepare_release` constructs six platform packages from the corresponding CI build artifacts, writes the canonical version and `gitHead` into each platform package, and writes the same `gitHead` into the main JS package.
- The v2.0.0 release commit's GitHub Actions checks show successful JS tests, release policy/version checks, all six platform build jobs, and the `Publish all SDKs` job. The release tag resolves to the same commit `379a6ba6faeb6dfcf5252a74fbeaf66e7d9cb84a`.

This materially reduces the source/version mismatch concern. However, the exact scope of the upstream release verification must be stated precisely:
- The workflow's `verify-release` implementation checks that every npm package's registry metadata `gitHead` equals the release commit, and verifies the Rust crate and Go module release references.
- The workflow calls `npm publish` with `NODE_AUTH_TOKEN` and does not pass `--provenance`. The workflow has `id-token: write`, but this alone does not prove that npm trusted publishing or a Sigstore provenance attestation was used.
- The verification script's message says "with provenance", but its npm predicate checks registry `gitHead`, not the presence or cryptographic validity of an npm provenance attestation or npm registry signature.

**Updated assessment:** upstream source commit, release policy, version rendering, six platform build jobs, and publication-to-`gitHead` linkage are supported by the inspected release pipeline. Cryptographic npm provenance/signature verification and per-tarball SRI/native-binary hash comparison remain outstanding. Before adding the SDK, independently retrieve the exact v2.0.0 metadata for the main package and all six platform packages, verify registry signatures/attestations with `npm audit signatures` (or the equivalent supported verifier), compare each published `gitHead` to the release commit, and verify the tarball integrity fields. Do not infer provenance merely from the successful upstream publish job.


## npm registry signature and provenance verification — 2026-12-03

Fetched the exact v2.0.0 metadata for the main package and all six platform packages directly from the public npm registry, along with the registry's published ECDSA public keys.

Results:
- All seven package versions report `gitHead = 379a6ba6faeb6dfcf5252a74fbeaf66e7d9cb84a`, matching the inspected signed upstream v2.0.0 source tag.
- Every package publishes a SHA-512 `dist.integrity` value and two ECDSA registry signatures under key ID `SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U`.
- Independently verified both ECDSA signatures for each of the seven package versions against the npm registry public key and the documented signed message `name@version:dist.integrity`. All 14 signature checks passed.
- Queried the public npm attestation endpoint for all seven exact package versions. Each returned HTTP 404; no npm provenance attestations were published at those endpoints at the time of verification.
- Registry signatures authenticate the registry's package-name/version/integrity tuple; they do **not** prove the build workflow/source origin. The signed GitHub source tag and registry `gitHead` linkage provide separate source evidence, but do not replace missing Sigstore/SLSA provenance attestations.

**Updated supply-chain conclusion:** registry ECDSA signatures and all seven registry integrity metadata values are verified; npm provenance attestations are absent. This is a documented residual supply-chain risk, not a registry-signature failure. The SDK remains uninstalled pending a deliberate acceptance decision and additional native binary/package review. No dependency was added and no package tarball was executed.


## Static inspection of upstream v2.0.0 native build artifacts — 2026-12-03

The six GitHub Actions artifacts from the upstream signed release commit `379a6ba6faeb6dfcf5252a74fbeaf66e7d9cb84a` were downloaded as ZIP files and inspected without loading or executing any native module. All six corresponding build checks and the upstream `Publish all SDKs` check completed successfully on that exact source commit.

The six SDK native binaries were present and their static file formats/architectures matched their artifact target names:

| Target | Binary size (bytes) | Static format |
|---|---:|---|
| x86_64-apple-darwin | 9,016,208 | Mach-O 64-bit x86_64 |
| aarch64-apple-darwin | 7,802,624 | Mach-O 64-bit arm64 |
| x86_64-unknown-linux-gnu | 8,716,800 | ELF64 x86-64 |
| aarch64-unknown-linux-gnu | 8,394,872 | ELF64 AArch64 |
| x86_64-unknown-linux-musl | 8,413,968 | ELF64 x86-64 |
| aarch64-unknown-linux-musl | 8,524,176 | ELF64 AArch64 |

SHA-256 of the native files extracted from the upstream GitHub Actions artifacts:

- x86_64-apple-darwin: `d6f4136db576e07d0d345bd5bb6c48bb65cc41b2e9e05cb012d3a96282495cb5`
- aarch64-apple-darwin: `a83a3226248de6681184bd0eb2528aa236ef9038d503023c82d2b8a9fb0ad516`
- x86_64-unknown-linux-gnu: `1b3028c93cab10ca8a8d3d9ca20de53c2d3baf5e6260d5276cfc26ddafa30bf6`
- aarch64-unknown-linux-gnu: `65a97340ae59302969addc3fc631eb5848ae1eb99c51efc57104156f9eafca43`
- x86_64-unknown-linux-musl: `23e6c13117da40dd6bdd5569283ba092289893ea6a94870cd4ef0f3f73e5e99d`
- aarch64-unknown-linux-musl: `158fb1eaad7834713c3b855489ca4769812dc27fb93d6876aca3f4b613a8b36c`

The GNU Linux binaries declare `libc.so.6`, `libm.so.6`, and `libgcc_s.so.1` (x86_64 also declares `ld-linux-x86-64.so.2`); the highest observed GNU libc symbol version is GLIBC_2.34. The musl binaries declare their architecture-specific musl libc and `libgcc_s.so.1`, with no glibc runtime dependency observed. This is static ELF inspection only; no binary was loaded, executed, or tested on its target operating system.

The registry metadata for each platform package reports exactly two packed files and an unpacked size that equals the corresponding native binary size plus a small package manifest. The upstream release script also explicitly copies only the exact target SDK `.node` file into each platform package. This is consistent with the unrelated native helper files being excluded from the published SDK package, but it is not a byte-for-byte comparison of the published tarball against the CI artifact.

### Build-pipeline dependency script note

The upstream JavaScript lockfile marks three packages with install scripts:
- `protobufjs@7.5.3` is a runtime dependency; its inspected `postinstall` script only checks a dependent's version scheme and may print a compatibility warning.
- `bufferutil@4.0.9` and `utf-8-validate@5.0.10` are optional development-only packages pulled through the SDK test dependency tree. Their inspected install scripts invoke `node-gyp-build`.
- The Linux GNU/musl matrix build commands run `npm install` without `--ignore-scripts`; the other matrix install step uses `--ignore-scripts`. The downloaded Linux build artifacts consequently contain additional `bufferutil` and `utf-8-validate` prebuilt native files alongside the SDK binary.
- The upstream release packager selects only the exact `laserstream-napi.<target>.node` file and constructs the two-file platform package, so those extra helper binaries are not selected for publication by the reviewed script.

This is a documented build-isolation consideration, not evidence that the extra helper binaries are malicious or included in the published SDK packages. For our own dependency onboarding, keep scripts disabled during metadata/integrity review and allow only a deliberately reviewed install/build step in an isolated environment.

### Remaining binary gate

The six artifacts now have verified architecture/format, measured size, and recorded artifact SHA-256 values. The remaining unclosed step is to retrieve each exact npm platform tarball and compare its extracted native binary byte-for-byte against the corresponding GitHub artifact. Registry SHA-512 integrity and ECDSA signatures authenticate each published tarball's registry integrity tuple, but they do not themselves establish that its embedded native binary equals the corresponding CI artifact. Do not mark this gate complete until that direct comparison is available.

No SDK or native binary was added to this repository. No package tarball was executed. No API key, provider connection, Cloudflare resource, deployment, signing, transaction submission, or Mainnet action was performed.


## Follow-up: latest PR CI and npm provenance endpoint checks — 2026-12-03

For repository commit `7b742ea7ec2ff4ac1a56f4e33d8858ca225ba8f6`, all three PR workflows completed successfully:
- `test`: success
- `validate-new-worker`: success (Worker build only; no deploy)
- `devnet-read-only`: success, including Devnet cluster identity and read-only RPC validation. The funded Devnet lifecycle remained skipped because no explicit opt-in was supplied.

The npm registry provenance-attestation endpoint was queried for each of the seven exact packages at version `2.0.0`:
- `helius-laserstream`
- `helius-laserstream-darwin-arm64`
- `helius-laserstream-darwin-x64`
- `helius-laserstream-linux-arm64-gnu`
- `helius-laserstream-linux-arm64-musl`
- `helius-laserstream-linux-x64-gnu`
- `helius-laserstream-linux-x64-musl`

All seven `https://registry.npmjs.org/-/npm/v1/attestations/{package}@2.0.0` requests returned HTTP 404 / page_not_found. Therefore no npm provenance attestation was available to verify for these exact package versions at the time of this inspection. This does not negate the separate registry ECDSA signature and SHA-512 integrity checks; it means source-build provenance remains unverified. npm documentation distinguishes registry signatures from provenance attestations and documents `npm audit signatures` as the verification path for both when attestations exist.

The direct byte-for-byte comparison of each published platform tarball's native binary against its corresponding GitHub Actions artifact is also still outstanding. Do not install or integrate the SDK until both provenance and binary correspondence are resolved or explicitly accepted as residual risks.


## npm registry package metadata cross-check — 2026-12-03

Read-only npm registry metadata was retrieved for all seven `2.0.0` packages. All seven report the same upstream source `gitHead`: `379a6ba6faeb6dfcf5252a74fbeaf66e7d9cb84a`, matching the upstream release commit used for the six inspected GitHub Actions native build artifacts. Each package has two registry ECDSA signature entries and a SHA-512 SRI value.

| npm package | Published unpacked size (bytes) | Registry SHA-512 SRI |
|---|---:|---|
| `helius-laserstream` | 92,162 | `sha512-wASiI0surQuOhIP3r0fil68UI1QooZCTihVNCvd714S4hfcLsXRHjrkBrV+1SOWYO0uQllsfr//WblA6+mt9kQ==` |
| `helius-laserstream-darwin-arm64` | 7,803,152 | `sha512-W4JrxTrJ9Qfh/f2BlVJkrX7CbaGRVaBdt0qe6YN0ZFKQxemwoZonORrYUSHEx87VlKzXIfWozzGdMJxxWgpPXg==` |
| `helius-laserstream-darwin-x64` | 9,016,729 | `sha512-cNVLSRo7AzeOCbyTl5h72m5no5XLej9vPyDgiaXNGeVVs5iLuULKzKtVWA8Xjf1tVegBuMnewIhKx0DtfvEnEg==` |
| `helius-laserstream-linux-arm64-gnu` | 8,395,410 | `sha512-9SSDXFo6elo6x/a8WzNGu/jurZdqIElAemk4dtm9GRTylHVoRPnchxa4vtDviDw6NqpbvkWBfkGGmslDABlWdQ==` |
| `helius-laserstream-linux-arm64-musl` | 8,524,717 | `sha512-5Md6KEhztyRxMkWKN0UfGChOcUeClXz0PmNmsPNrx1n52Y3x29s+imSzzEdl17JQrE+XQRplCHqTxwMVMlBWRg==` |
| `helius-laserstream-linux-x64-gnu` | 8,717,331 | `sha512-tR0IpK0MbNJ6xabzPfO0bTSW1Ec6TmmtVjWtGHHL56ESa3K3DVcxEDaUeqfYgTsic1/ZccQDMhyE3NDUm41oHw==` |
| `helius-laserstream-linux-x64-musl` | 8,414,502 | `sha512-dXohta3whmJ8ArdBFqf9WN3+/HHtOsZhClgmn+tvi6Kag4KzfoF1eCs0M4eJcb+NW5S/Jv7RVNWd2lsz5UF23w==` |

Each platform package reports exactly two files. Its unpacked size differs from the corresponding GitHub Actions native artifact size only by approximately 521–541 bytes, consistent with a small package manifest. The upstream release script inspected earlier selects exactly one target-specific `.node` file and writes the platform package manifest, which is consistent with these metadata sizes and file counts.

This corroborates package identity, source commit linkage, registry integrity metadata, and the expected two-file package layout. It does **not** substitute for downloading each npm tarball, extracting its native binary, and comparing its SHA-256 byte-for-byte with the corresponding GitHub Actions artifact. That direct binary comparison remains open.

For the latest repository commit `3aa6d7c7bbeff63d9ae97590eb58cd7c6190f06d`, all three PR workflows completed successfully: Node tests, Cloudflare Worker build validation, and Devnet read-only validation. Funded Devnet lifecycle was skipped; no transaction was signed or submitted.


## Independent npm registry ECDSA signature verification — 2026-12-03

The npm registry signing-key endpoint `https://registry.npmjs.org/-/npm/v1/keys` was queried read-only. The package metadata signing key ID `SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U` is present in the registry's published key list (ECDSA P-256 / `ecdsa-sha2-nistp256`).

Following npm's documented signature payload format, `${package.name}@${package.version}:${package.dist.integrity}`, the two ECDSA signatures published for each of the seven exact `2.0.0` package versions were independently verified against that registry public key using SHA-256 and P-256 ECDSA verification.

**Result: 14 of 14 registry ECDSA signatures verified successfully.** This confirms that the npm registry metadata's package-name/version/SHA-512-integrity tuples are correctly signed by a key currently published by npm. It is a registry-integrity check; it is not build provenance, a malware assessment, or proof that the npm tarball's native binary is byte-identical to the corresponding GitHub Actions artifact.

The npm documentation specifies both the signed payload format and the public-key endpoint:
- https://docs.npmjs.com/about-registry-signatures/
- https://docs.npmjs.com/verifying-registry-signatures/

The previously observed absence of provenance attestations remains a separate unresolved issue. The direct native-binary comparison also remains open because the exact npm tarball could not be retrieved in the current inspection environment; no binary equality claim is made.

## Latest PR validation — 2026-12-03

For commit `1c769415863020f820d3c44914ca3f80733e2dbc`, all three PR workflows completed successfully:
- `test`: success, including isolated Durable Objects runtime tests and dependency audit enforcement.
- `validate-new-worker`: success; Worker build only, no deployment.
- `devnet-read-only`: success; Devnet cluster identity and read-only RPC checks completed.
- `funded-devnet-lifecycle`: skipped because explicit opt-in was not supplied.

PR #114 remains Open and Draft. No merge, production deployment, Mainnet enablement, signing, or transaction submission was performed.


## Exact-head validation follow-up — 2026-12-03

For repository commit `7e3c137b6c3e9bd6d4050c759d187eb18f2c04e7`, the dedicated `Helius LaserStream npm binary parity` GitHub Actions workflow completed successfully. Its script downloaded all seven exact npm v2.0.0 tarballs, verified each package's SHA-512 SRI and upstream `gitHead`, and compared the six extracted native `.node` files byte-for-byte (SHA-256) against the corresponding pinned GitHub Actions artifacts. All six native comparisons passed. This closes the previously open direct npm-tarball-to-build-artifact binary correspondence gate for the exact package versions and artifacts recorded in the script.

This does not create npm build provenance. The seven npm attestation endpoints previously returned HTTP 404, so Sigstore/SLSA provenance remains absent/unverified and is a residual supply-chain risk. Registry ECDSA signatures authenticate the registry integrity tuple, not the upstream build process. Keep the SDK uninstalled until this residual risk is explicitly reviewed and accepted; no dependency onboarding is implied by the parity check.

## Adapter boundary: replay duplicates and slot order

The adapter serializes delivery in callback arrival order and applies bounded backpressure, but it is not a replay deduplication engine or a slot-continuity validator. It intentionally preserves duplicate notifications for a downstream idempotency layer and does not reorder or certify slot monotonicity. Callback order must never be treated as slot order. A future collector/normalizer must define a stable event identity using the provider's verified fields, make replay ingestion idempotent, validate slot/parent continuity and finalized progression, and quarantine gaps, regressions, ambiguous identities, and retention-window failures. Until that layer is implemented and tested, provider completeness and historical account-state trust remain false.

New regression tests explicitly verify that duplicate callbacks are preserved (not silently deduplicated) and that out-of-order slot notifications are passed through without being marked trusted. These tests document the adapter's deliberately narrow transport contract; they do not claim replay completeness, duplicate suppression, or slot-order correctness.


## Provider error callback hardening — 2026-12-03

A final callback-boundary review found that the SDK's `onError` callback read `error.code` without a guard and was declared async. A hostile error object (for example, a proxy or throwing getter) could therefore produce a rejected promise that the SDK wrapper does not await. The callback is now synchronous, safely inspects the optional provider code inside try/catch, falls back to a generic fault code on inspection failure, and always returns undefined. Regression tests cover both proxy traps and throwing getters. This protects the callback boundary only; it does not authenticate provider error content or change any trust flags.


## Supply-chain audit fetch boundary — 2026-12-03

The npm parity audit now validates both the metadata/tarball URL and the final response URL after redirects. Only HTTPS requests to the exact `registry.npmjs.org` origin are accepted; credentials and non-default ports are rejected. This prevents registry metadata or a redirect from silently steering the CI audit runner to an unrelated host. Tarball SHA-512 integrity and native binary SHA-256 comparisons remain required.


## Immutable request validation hardening — 2026-12-03

A trust-boundary review found that request validation previously read caller properties before cloning them. A Proxy `get` trap could therefore present a valid FINALIZED commitment during validation while the own data descriptor copied into the SDK request contained a different value. Validation now snapshots the request first and validates that exact frozen snapshot. Config fields are read only from own enumerable data descriptors, so getters are not invoked. Sparse arrays are rejected rather than silently preserved as holes. Regression tests cover a deceptive Proxy and sparse request arrays.


## Source-derived LaserStream v2.0.0 event normalizer — 2026-12-03

Added `helius-laserstream-event-normalizer.mjs`, a pure normalizer reviewed against the immutable upstream SDK tag `v2.0.0` (commit `379a6ba6faeb6dfcf5252a74fbeaf66e7d9cb84a`) and its shipped `javascript/proto/geyser.proto` and `javascript/client.d.ts`.

The normalizer accepts only the SDK's decoded `account`, `transaction`, or `slot` oneof and derives versioned identities from source fields:

- **Account write:** `account.pubkey + account.slot + account.account.writeVersion + optional bankId`. The optional account transaction signature is preserved as a base58 payload field, but is not fabricated when absent.
- **Transaction:** `transaction.transaction.signature + transaction.slot + transaction.transaction.index + optional bankId`.
- **Slot status:** `slot.slot + slot.status + optional parent + optional bankId`. Only the exact protobuf `SLOT_FINALIZED = 2` status sets `finalized: true`; finalized observations require a source parent lower than the slot.

The SDK v2 declarations state that decoded protobuf uint64 values are decimal strings and byte values are Uint8Array/Buffer. The normalizer validates canonical uint64 strings and bounds the slot/index values to JavaScript's safe integer range required by the existing collector. Pubkey/signature bytes are converted to base58 for identity; all byte arrays in retained payloads become base64 so the payload remains deterministic plain data for canonical SQLite serialization. No callback counter, arrival order, wall-clock timestamp, or generated UUID is used.

The normalizer rejects unknown envelope fields, multiple active variants, missing identity fields, invalid byte lengths, malformed uint64s, unsafe slot/index values, unknown slot statuses, accessors, sparse arrays, cycles, and unsupported payload objects. It is fixture-tested only. No real provider stream has been opened, and this code does not authenticate the hosted provider's schema/build or prove event completeness.

The immutable SDK source used for this review:
- https://github.com/helius-labs/laserstream-sdk/tree/v2.0.0/javascript
- https://github.com/helius-labs/laserstream-sdk/blob/v2.0.0/javascript/proto/geyser.proto
- https://github.com/helius-labs/laserstream-sdk/blob/v2.0.0/javascript/client.d.ts

Until an endpoint-specific Devnet smoke test and independent finalized-ledger corroboration are completed, provider completeness, historical account state, and trading trust remain false. The SDK remains uninstalled; no credentials or live provider calls were made.


## Replay retention gate implemented — 2026-12-03

Added `helius-laserstream-replay-policy.mjs` and unit tests. The pure policy compares the durable finalized checkpoint with the exact `firstAvailable` decimal string returned by LaserStream v2.0.0 `subscribeReplayInfo()`:

- If the provider lower bound is at or before the checkpoint, it returns `fromSlot = checkpoint.lastFinalizedSlot` so the checkpoint slot itself is replayed and source-identity deduplication can handle duplicates.
- If the provider lower bound is later than the checkpoint, it returns a retention-gap rejection with the exact missing slot interval. It never clamps the request forward.
- If `firstAvailable` is absent, malformed, or outside the safe supported slot range, it rejects rather than assuming replay is available.
- Every outcome keeps provider completeness, historical account state, and `verified` false.

This policy does not make the RPC call and is not yet wired to a live SDK client. A future process must call `subscribeReplayInfo()` against the selected authenticated Devnet endpoint immediately before subscribing, pass the returned lower bound into this policy, and quarantine any rejected result. The helper's passing unit tests prove only the local decision logic, not endpoint replay availability or completeness.


## Read-only pipeline composition — 2026-12-03

Added `helius-laserstream-readonly-pipeline.mjs` to compose the dependency-injected SDK adapter boundary, pinned v2.0.0 event normalizer, and durable collector. The pipeline loads the durable checkpoint before starting the injected subscription; each accepted raw notification is normalized and committed through the collector. A transport, normalization, or collector fault latches the adapter and stops/drains the collector. The pipeline exposes combined status but keeps all verification flags false.

The new pipeline tests use only a fake `subscribe` function and a temporary local SQLite database. They exercise finalized-slot ingestion, source-derived account identity, durable checkpoint advancement, orderly stop/cancel, and fail-closed cancellation on an unsupported notification.

This is the first local end-to-end composition of the three modules, not a real provider integration. The SDK remains uninstalled and injected; there is no live LaserStream connection, no `subscribeReplayInfo()` call, and no credential or Cloudflare resource use.


## Bounded reconnect decision policy — 2026-12-03

Added `helius-laserstream-reconnect-policy.mjs` and deterministic tests. The policy prepares a single reconnect attempt only when:
- the previous and next stream epochs exactly match the durable checkpoint epoch;
- the retry attempt is within a caller-configured bound (1–10);
- the freshly obtained provider `firstAvailable` lower bound still covers the checkpoint.

A permitted reconnect always resumes from the durable checkpoint slot so source-identity deduplication can handle replay duplicates. Missing/malformed replay metadata, a retention gap, epoch change, invalid retry limit, or exhausted attempts are rejected. The policy does not sleep, open a stream, advance a checkpoint, or mark provider completeness/historical state verified. The caller remains responsible for obtaining authenticated replay metadata immediately before reconnect and for quarantining every rejection.

Tests cover covered replay, retention gap, absent/malformed lower bounds, epoch mismatch, retry exhaustion, false trust flags, and checkpoint immutability. This is a local decision policy only; it is not yet wired to a live SDK or provider.


## Replay-gated startup and SQLite restart recovery — 2026-12-03

The pipeline now requires an injected `getReplayInfo()` boundary and calls it after loading the durable SQLite checkpoint but before constructing/starting the stream adapter. The returned `{ firstAvailable }` value is evaluated by the bounded reconnect policy. If replay metadata is missing/malformed, the retention window has advanced past the checkpoint, or the epoch/retry gate rejects, the collector is stopped and the SDK subscribe callback is never invoked.

When accepted, the pipeline creates a fresh immutable subscription request with numeric `fromSlot` equal to the durable finalized checkpoint. The adapter now validates that optional `fromSlot` is a non-negative safe integer. This matches the LaserStream v2 JavaScript SubscribeRequest contract; the checkpoint is never silently clamped forward.

Integration tests now cover:
- replay metadata is fetched before subscribe and `fromSlot` is pinned to the durable checkpoint;
- retention gaps and missing replay metadata prevent subscription and stop the collector;
- process restart by closing/reopening the same SQLite database, replaying the checkpoint slot, deduplicating its byte-identical source identity, and advancing only on the next contiguous finalized slot.

The replay-info function remains injected. No SDK client is created by this repository code, no provider credentials are read, and no real endpoint is queried. The stream epoch is a caller-pinned local epoch identifier, not an authenticated provider-side epoch. The SDK's replay lower bound does not prove there are no missing slots above that lower bound, so completeness and historical-state trust remain false.


The replay gate also snapshots the subscription request using own enumerable data descriptors and reads `firstAvailable` only from an own data descriptor. Accessor-backed replay metadata is treated as unavailable; request getters are not invoked while adding the pinned `fromSlot`. This preserves the adapter's existing no-getter trust-boundary guarantee across the pipeline composition.


## Finalized slot-progress watchdog — 2026-12-03

The read-only pipeline now has a process-local finalized-slot progress watchdog. Its default timeout is 60 seconds, checked every second. It is armed only after the subscription handshake succeeds and uses the durable finalized checkpoint as its initial progress baseline. Only a newly committed finalized slot that advances the durable checkpoint refreshes the watchdog; account/transaction notifications, duplicate replayed slots, and non-advancing slot observations do not. If the timeout expires, the pipeline latches `slot-progress-timeout`, cancels the stream, stops collector ingestion, reports the fault, and keeps every trust flag false. The timeout, check interval, clock, and timer functions are injectable for deterministic tests.

This detects a stalled finalized-slot feed; it does not prove provider completeness, detect every missing intermediate event when later slots continue, establish historical account state, or replace independent archive corroboration. A production service must monitor the watchdog fault and quarantine affected ranges. No SDK was installed, no provider stream was opened, and no signing, submission, Mainnet, deployment, or Cloudflare resource change is part of this implementation.


## Full-block transaction coverage requirement — 2026-12-04

Any subscription intended to compare its per-slot transaction list with Solana `getBlock(..., transactionDetails: "full")` must be configured to receive **every transaction in the slot**, including vote and failed transactions. Yellowstone transaction-filter fields such as `vote: false` or `failed: false` are exclusions, not neutral defaults; setting them can silently produce a subset that can never be expected to equal the archive's full block list. Leave those optional selectors unset when full-slot coverage is required, and do not apply account/signature include/exclude filters that narrow the transaction set. Preserve the exact request in the evidence record and independently review its effective filter semantics against the pinned SDK/protobuf version.

This is a necessary subscription configuration condition, not proof of provider delivery completeness. Replay lower bounds and a progressing finalized-slot watchdog do not prove that no individual transaction notification was omitted. Any filtered or ambiguous subscription must not be fed into full-block equality comparison.


## Runtime enforcement of full-slot transaction coverage — 2026-12-04

The mockable read-only adapter now validates every transaction filter before any subscription call. It rejects defined vote or failed selectors, non-empty signature/account include/exclude/required selectors, malformed filter objects, and unknown selector keys that could narrow or make coverage ambiguous. Empty account-selector arrays are accepted; optional selectors must remain unset.

This is local request-shape enforcement against the pinned adapter contract. It does not prove that the provider delivers every transaction, authenticate the remote endpoint, or raise any completeness/trust flag. Full-block corroboration remains unavailable until provider delivery is independently verified.
