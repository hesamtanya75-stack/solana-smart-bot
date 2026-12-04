# Historical capture cursor regression hardening

## Scope

This phase adds regression coverage for cursor behavior under operator-key rotation, stream identity rotation, rooted-chain forks, and sequence gaps. It does not add a production route, Durable Object binding, namespace, secret, or deployment configuration.

## Added cases

The cursor suite now includes the original eight cases plus four additional cases:

1. A changed operator public key cannot silently replace the key pinned into an initialized cursor.
2. A changed stream ID cannot reuse or reset the old stream cursor.
3. A manifest with a valid operator signature but a discontinuous parent hash is rejected and leaves sequence, revision, and prior digest unchanged.
4. A correctly signed manifest that starts after the expected sequence is rejected without advancing the cursor.

The rotation tests assert that the persisted record remains intact and that the cursor returns fail-closed rather than initializing a replacement record.

## Review corrections

During source review, two correctness issues were found and corrected:

- Literal escaped newline sequences in the cursor bounds checks were converted to actual source line breaks so the module parses as JavaScript.
- The composed evidence validator now preserves the manifest-authentication and rooted-chain-authentication flags when later transaction binding or structural evidence checks reject the evidence. Its overall `verified` result remains `false`.

The composition regression test asserts this distinction.

## Validation status and limits

These are source-level additions and review corrections. No local Node test execution or exact-head GitHub Actions run has been confirmed. Do not treat the new cases as passed until the repository's test workflow executes against the exact branch head.

The cursor remains isolated and unbound. No merge, production deploy, Mainnet trading/signing/submission, Cloudflare resource or secret mutation, or live-state migration is included.


## Server-side event digest binding — 2026-12-04

The internal cursor `/commit` contract accepts exactly one field: `manifest`. Before either a first commit or an idempotent replay can be acknowledged, the cursor reads the requested ordered range from the server-owned event store and calls `recomputeHistoricalCaptureEventRange()` on those retained records. A digest mismatch, missing sequence, invalid event envelope, target-transaction mismatch, or trust-pin mismatch is rejected without advancing the cursor. Event arrays submitted directly to `/commit` are rejected.

The server-side trust loader now requires these additional independent environment pins:

- `HISTORICAL_CAPTURE_CLUSTER_GENESIS_HASH` — canonical 32-byte Base58 genesis hash
- `HISTORICAL_CAPTURE_PROVIDER_ID` — exact provider identity
- `HISTORICAL_CAPTURE_STREAM_EPOCH` — exact provider stream epoch
- `HISTORICAL_CAPTURE_ALLOWED_EVENT_KINDS` — comma-separated, unique allowlist

The event-range verifier still reports `providerEventCompletenessVerified: false` and `verified: false`. The separate event-ingest credential provides an internal authentication boundary, but it does **not** cryptographically authenticate the upstream provider, establish provider delivery completeness, or prove canonical ledger provenance. The durable store is an isolated source primitive and is not wired to a production provider adapter or Worker route.

Regression cases cover missing stored event ranges, altered payload/digest mismatch, missing sequence records, replay with altered retained bytes, separate ingestion credentials, idempotent and conflicting ingestion, stream-epoch rotation, stored-record tampering, and competing concurrent manifests. The cursor remains unbound from `wrangler.jsonc` and is not called by `worker.js`; no Cloudflare binding or resource was changed.

Validation is pending until Node tests and the relevant build-only workflow complete on the exact resulting branch SHA. No test pass is claimed here.


## Append-only server event store — 2026-12-04

The isolated cursor Durable Object source now has a separate `/ingest` operation protected by `HISTORICAL_CAPTURE_EVENT_INGEST_TOKEN`, distinct from the cursor read/initialize/commit credential `HISTORICAL_CAPTURE_CURSOR_INTERNAL_TOKEN`.

The ingestion API requires a stable 16–128 character `batchId` and a bounded event array. It validates normalized event schema, cluster genesis hash, provider ID, stream ID, stream epoch, event-kind allowlist, and bounded JSON structure. It discards caller-supplied `sequence` values and assigns its own contiguous sequence range. The canonical batch receipt, assigned event rows, stream metadata, and sequence/revision advance are written in one storage transaction. A retry with the same batch ID and identical canonical input returns the original assigned records; reuse of that ID with different input fails closed. The batch ID is only an idempotency key, not a provider event identity.

The `/commit` request accepts only the signed manifest. It reads the requested range from the append-only server-owned event store and recomputes the event digest from those stored records before manifest authentication and cursor CAS. Caller-supplied event arrays on `/commit` are rejected. Reads and replay paths validate exact stored-record and batch-receipt schemas, canonical event bytes, metadata trust pins, and sequence range availability.

The store is bounded to 1,000,000 retained events and 256 MiB of canonical retained event payload per stream. Both counters are advanced atomically with the event rows and batch receipt; ingestion stops at either limit rather than silently pruning evidence. No deletion or archival operation is provided; a separately reviewed retention/archival design is required before operating beyond that bound.

**Trust limitation:** the distinct ingestion bearer token authenticates possession of an internal server-configured credential. It does not cryptographically authenticate the upstream Geyser provider, prove upstream delivery completeness, or prove canonical ledger provenance. Server-assigned contiguous sequence numbers describe local ingestion order only; they do not prove that the provider delivered every event. A provider-native event identity/offset, watermark/gap protocol, authenticated adapter, and independent completeness proof remain outstanding. Therefore `providerEventCompletenessVerified`, `historicalAccountStateVerified`, and `verified` remain false.

The Event Store and Cursor remain isolated source primitives: no production provider-ingestion pipeline or Worker route is wired, and no Durable Object binding or `wrangler.jsonc` change was made. No Cloudflare resource, secret, KV, Durable Object, binding, or live state was changed.

Regression coverage includes distinct ingestion credentials, exact batch retry, conflicting batch-ID reuse, caller-sequence discard/server sequence allocation, metadata and receipt corruption, event-record tampering, storage-write failure, manifest-only commits, digest mismatch, missing stored ranges, replay, and concurrent commits. Validation is pending until Node tests and relevant build-only workflows complete on the exact head; no runtime test pass is claimed from source edits alone.
