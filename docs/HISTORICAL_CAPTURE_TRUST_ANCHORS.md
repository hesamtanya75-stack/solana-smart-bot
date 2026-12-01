# Historical capture trust-anchor provisioning

## Phase 1 implementation contract

`historical-token-account-capture-trust.mjs` reads the operator identity and initial rooted-chain anchor from server-side Worker environment bindings. It never reads the manifest, HTTP request, browser state, or capture-store data. It does not generate or accept private keys.

Required bindings:

| Binding | Purpose |
| --- | --- |
| `HISTORICAL_CAPTURE_TRUST_CONFIG_VERSION` | Must be `1` |
| `HISTORICAL_CAPTURE_OPERATOR_KEY_ID` | Auditable operator-key identifier |
| `HISTORICAL_CAPTURE_OPERATOR_PUBLIC_KEY` | Canonical base58 Ed25519 public key |
| `HISTORICAL_CAPTURE_STREAM_ID` | Exact configured capture stream |
| `HISTORICAL_CAPTURE_ROOT_ANCHOR_ID` | Auditable bootstrap-anchor identifier |
| `HISTORICAL_CAPTURE_ROOT_ANCHOR_SLOT` | Canonical non-negative decimal slot |
| `HISTORICAL_CAPTURE_ROOT_ANCHOR_BLOCKHASH` | Canonical base58 32-byte blockhash |

The loader returns a frozen trust-anchor object only when every binding is present and valid. Missing or malformed configuration returns `configured: false`; it never falls back to manifest-supplied values. The result deliberately reports `verified: false`: syntax validation is not proof that the operator key belongs to an authorized organization or that the root anchor is canonical.

## Operational provisioning requirements (not performed by this PR)

1. Obtain the operator's Ed25519 public key through an independently authenticated operator/key-management channel. Keep the corresponding private key outside this repository and outside the Worker runtime.
2. Review and approve the key ID, public key, stream ID, and rotation/revocation policy through the project's independent change-control process.
3. Obtain the bootstrap root slot and blockhash from an independently trusted finalized Solana source. Record the source, observation time, cluster identity, and reviewer approval alongside the anchor ID in the operator's external audit record.
4. Configure these non-secret trust values as server-side Worker environment bindings through the authorized deployment/change process. This code change does not edit Wrangler bindings, Cloudflare resources, secrets, namespaces, KV, Durable Objects, or production state.
5. Verify the values independently before enabling any consumer. Until all bindings are provisioned and reviewed, the loader remains unconfigured and all manifest authentication consumers must fail closed.

The root anchor is not self-authenticating merely because it is configured. Cluster identity and canonicality remain external trust decisions. Key rotation or anchor replacement must be explicit, reviewed, and auditable; never silently accept a new key or anchor from a submitted manifest.

## Separation from later phases

This module does not create the durable stream cursor, expected next sequence, or previous-manifest digest. Those belong to Phase 2's separately protected atomic cursor. It is not wired into the historical evidence validator, settlement, cost reconciliation, coordinator, or any live route. A successful configuration load alone must never set historical evidence `verified`, semantic CPI verification, settlement readiness, or live-trading readiness.

No private key is committed. No merge, deployment, signing, submission, Mainnet activation, or live-state mutation is part of this phase.


## Loader input-boundary review — 2026-12-01

The Worker-environment loader now bounds Base58 input length before BigInt decoding. A 32-byte Ed25519 public key or blockhash cannot require more than 44 Base58 characters; longer values are rejected as an invalid trusted-anchor encoding before numeric conversion. Regression coverage includes oversized operator-key and root-blockhash bindings.

The manifest verifier was also reviewed at source level: it snapshots hostile input through own data descriptors before validation or canonicalization, rejects accessors/proxies that cannot be safely inspected, enforces exact envelope/payload/trust shapes, verifies the pinned Ed25519 signature over canonical JSON, binds stream sequence and previous-manifest digest, and checks rooted parent-slot/blockhash continuity including the exact target transaction slot and blockhash.

The loader's configured result and the manifest's authenticated-operator-attestation result deliberately remain `verified: false`. These checks do not prove operator authorization beyond the independently provisioned key pin, Geyser event completeness, event-range digest recomputation, bootstrap-anchor canonicality, or historical account-state provenance. No downstream evidence or live-trading gate may be promoted from these results.

The trust-loader and manifest-authentication test files currently declare 6 and 20 Node tests respectively (26 total, counted from source). The new oversized-input regression has been added but has not been executed in this review. Exact-head GitHub Actions validation remains required.

No Worker binding, Cloudflare resource, secret, cursor storage, deployment, signing, submission, Mainnet setting, or live state was changed.


## Isolated cursor integration review — 2026-12-01

A source-level review of `historical-token-account-capture-cursor.mjs` and its test file found the cursor boundary remains isolated and fail-closed:

- Reads do not initialize state; initialization is a separate authenticated POST with no body.
- Commits require an existing cursor, an exact one-field JSON envelope, bounded streamed body size, fatal UTF-8 decoding, duplicate-key rejection at every object depth, and valid JSON media type.
- Cursor records are checked against the currently provisioned operator key, stream ID, root anchor, and exact field set. Configuration rotation does not silently reset persisted state.
- Manifest authentication occurs before state advancement. The transaction re-reads the record and compares revision, next sequence, and predecessor digest before atomically writing the next cursor.
- Identical concurrent commits cannot advance the cursor twice. A lost successful response can be recovered only when the exact manifest digest and resulting sequence match the current persisted cursor.
- Sequence/revision exhaustion, malformed records, invalid manifests, and storage errors remain fail-closed. Responses retain `verified: false`.

The cursor test file currently declares 29 Node tests by source inspection. This count is not an execution result. The class comment and Worker configuration confirm it is not yet bound in `wrangler.jsonc` or invoked from `worker.js`; therefore these source-level properties do not establish deployed Durable Object behavior, real storage transaction semantics, configured secrets, or operational readiness.

No concrete cursor defect was established in this read-only pass, so no cursor source change was made. The cursor must remain isolated until the production trust-provisioning, authenticated server-side invocation, durable-state lifecycle/backup, and exact-head CI requirements are independently addressed. No Cloudflare resource, binding, secret, deployment, signing, submission, Mainnet setting, or live state was changed.
