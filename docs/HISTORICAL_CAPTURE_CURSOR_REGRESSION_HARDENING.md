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

The isolated cursor Durable Object source now has a separate `/ingest` operation protected by `HISTORICAL_CAPTURE_EVENT_INGEST_TOKEN`, distinct from the cursor read/initialize/commit credential. Ingestion validates the event schema, configured cluster/provider/stream/epoch pins, allowed event kinds, contiguous sequence, bounded payload structure, and exact replay identity before appending records and advancing the store metadata in one storage transaction.

The `/commit` operation now accepts only a manifest. It reads the requested sequence range back from the server-owned append-only event store and recomputes the signed manifest's event-range digest from those stored records. Caller-supplied event arrays on `/commit` are rejected. Store replay is idempotent only for byte-identical canonical event records; conflicting, partial, gapped, or trust-pin-mismatched ingestion fails closed. The store has a bounded per-batch size and a hard one-million-record retention ceiling; no pruning or deletion operation is provided.

**Important trust limitation:** the distinct ingestion bearer token authenticates possession of a server-configured internal credential; it does not cryptographically authenticate the upstream Geyser provider, prove provider delivery completeness, or prove canonical ledger provenance. The current cursor and event-store modules remain isolated source primitives: there is no Worker route or Durable Object binding added here, no production ingestion pipeline wired, and no Cloudflare resource/configuration changed. Until an independently authenticated provider adapter and completeness proof are integrated, `providerEventCompletenessVerified`, `historicalAccountStateVerified`, and `verified` remain false.

Regression coverage now exercises the separate ingestion credential, append-only idempotency/conflict behavior, sequence-gap rejection without metadata initialization, rejection of event arrays at commit, and successful digest recomputation from retained server-side records. Exact-head CI must run before any test pass is claimed.


## Append-only server event store — 2026-12-04

The cursor now has an isolated `/ingest` operation guarded by a distinct server-side `HISTORICAL_CAPTURE_EVENT_INGEST_TOKEN`; cursor reads/initialization/commits continue to require `HISTORICAL_CAPTURE_CURSOR_INTERNAL_TOKEN`. Ingestion validates the normalized event schema, cluster genesis hash, provider ID, stream ID, stream epoch, event-kind allowlist, contiguous sequence numbers, bounded JSON shape, and exact replay bytes. A Durable Object storage transaction appends the complete batch and advances a separate event-store sequence/revision atomically. Exact replays are idempotent; conflicting, partial, or gapped replays reject without advancing the store.

The `/commit` request now accepts only the signed manifest. It reads the requested sequence range from the append-only server-owned event store and recomputes the event digest from those stored records before manifest authentication and cursor CAS. Caller-supplied event arrays on `/commit` are rejected. Stored ranges are checked for missing records, metadata trust-anchor mismatch, decorated/corrupt records, and canonical-byte mismatch. Event ingestion storage failures return unavailable rather than an accepted result.

Regression coverage now includes distinct ingest credentials, stable batch-ID retries, conflicting batch-ID reuse, server-assigned sequence allocation, and append/receipt atomicity, store-backed manifest-only commits, caller event-field rejection, corrupted store metadata, and simulated storage-write failure. Existing digest mismatch, missing range, replay alteration, and concurrent commit cases remain.

**Trust limitation remains explicit:** the append-only store establishes server-side retention and byte identity only. The `/ingest` credential is an internal service boundary; it is not itself cryptographic proof that the events came from the claimed upstream Geyser provider. There is still no independently authenticated live provider adapter, durable ingestion worker, or proof of upstream delivery completeness/canonical ledger history. Therefore `providerEventCompletenessVerified`, `historicalAccountStateVerified`, and `verified` remain false. The Event Store and Cursor are still not bound/routed through `worker.js` or `wrangler.jsonc`; no Cloudflare configuration or resource was changed.

Validation remains pending until exact-head Node tests and relevant build-only workflows complete. No runtime test pass is claimed by source edits alone.


The append-only store is bounded to 1,000,000 retained events per stream in this isolated implementation. It stops accepting new records at the configured code limit rather than silently pruning evidence; a separately reviewed archival/retention design is required before operating beyond that bound.


The ingest API now requires a stable 16–128 character batch ID. The receipt, canonical input, assigned sequence range, event records, and updated stream metadata are written in one storage transaction. A retry with the same batch ID and identical canonical input returns the original assigned event records even after later batches have been appended; the same batch ID with different input is rejected. The batch ID is an idempotency key only and is not treated as a provider event identity or source authenticity proof.


The ingestion boundary assigns its own contiguous storage sequence; any caller-supplied `sequence` is discarded before retention. A caller must provide a stable opaque `batchId`; the store records a canonical-input receipt in the same atomic transaction as the assigned event rows and metadata. Exact retries with the same batch ID and bytes return the original assigned range, while reusing that ID with different bytes fails closed. This prevents client-selected sequence numbers and makes ingestion retries idempotent, but a new batch ID can still represent duplicate upstream events; provider-native event IDs/offsets and gap/watermark proofs remain part of the unimplemented provider adapter.
