# Geyser finalized-event log adapter contract

**Status:** no provider adapter is implemented or trusted. An isolated local-record digest recomputation primitive exists; it is not an ingestion adapter or completeness verifier.

## Purpose and non-goals

Define the minimum source contract required before a finalized-event collector can supply inputs to historical token-account evidence or Native Cost reconciliation.

This document does not provision a Geyser/Yellowstone endpoint, choose a provider, authenticate an operator, establish a canonical root, prove complete validator delivery, or enable a trading gate. The existing manifest signature and cursor authenticate operator attestations and sequence advancement only. They do not establish event completeness.

## Required source identity and protocol pin

A future collector MUST record, outside caller-controlled request data:

- cluster identity and expected genesis hash;
- provider identity and independently reviewed endpoint identity;
- exact Yellowstone/Geyser protobuf package version and immutable source revision;
- authenticated transport configuration and certificate/identity validation policy;
- collector build/version and event schema version;
- a separately provisioned operator signing-key ID and public-key pin;
- a separately corroborated finalized bootstrap slot and blockhash.

Changing provider, cluster, protocol revision, operator key, or bootstrap anchor is a reviewed trust-root rotation. A manifest MUST NOT be allowed to supply or rotate these values.

The selected provider/protocol revision must be reviewed against its actual protobuf definitions before implementation. Do not infer fields from a different Yellowstone release or flatten unknown protobuf variants into a known event type.

## Append-only event envelope

The collector MUST normalize each source notification into a versioned envelope with these logical fields:

| Field | Requirement |
| --- | --- |
| `schema` | Exact event-envelope schema identifier |
| `clusterGenesisHash` | Exact configured cluster identity |
| `providerId` | Exact configured provider identity |
| `streamId` | Exact configured stream identity |
| `streamEpoch` | New unique epoch after every reconnect/restart that cannot prove continuity |
| `sequence` | Monotonic unsigned integer allocated once at durable ingestion |
| `eventKind` | Explicit allowlisted protobuf oneof/event variant |
| `slot` | Source slot, when the event type has one |
| `transactionSignature` | Canonical base58 signature, when present |
| `transactionIndex` | Source transaction index, only when explicitly supplied and validated |
| `writeVersion` | Source account write version, only when explicitly supplied and validated |
| `payload` | Typed, schema-versioned normalized event data; binary values use canonical base64 |
| `sourceContext` | Source commitment/finality and notification context, not caller supplied |

Do not manufacture absent transaction indices, write versions, parent hashes, account owners, or finality labels. Unknown oneof variants, unknown fields that can affect semantics, malformed keys, or missing required fields are retained as explicit unsupported observations or make the capture unusable; they are never silently discarded.

## Deterministic serialization and digest

The implementation MUST define one versioned canonical serialization before accepting any event range:

1. Snapshot plain data records and dense arrays from own data descriptors. Reject accessors, proxies that cannot be safely inspected, sparse/decorated arrays, unsupported values, duplicate keys, excessive depth, and oversized payloads.
2. Serialize only the explicit normalized envelope fields for the pinned schema. Sort object keys by a specified bytewise ordering; preserve array order. Encode binary values as canonical base64 and integers as canonical decimal strings where JSON number precision is not guaranteed.
3. Exclude nondeterministic transport details (receive timestamps, retry counters, connection-local diagnostics) from the semantic event digest. Preserve them separately in append-only audit metadata.
4. Compute SHA-256 over the exact canonical byte sequence for the ordered event list. The algorithm identifier and schema version are part of the manifest contract.
5. Recompute the digest from the retained event records during verification; never accept the manifest's digest as its own evidence.

The verifier MUST require exact equality between the actual record count and `eventCount`, and between the actual first/last sequence and `sequenceStart`/`sequenceEnd`. It MUST reject gaps, duplicates, reordered records, cross-stream or cross-epoch records, out-of-range records, and any serialization-version mismatch.

A contiguous local sequence proves only that the collector persisted a contiguous local log. It does not prove that the upstream provider delivered every validator event.

## Durability, reconnects, replay, and retention

- Persist the complete normalized event before acknowledging durable ingestion or signing a manifest that covers it.
- Store append-only event bytes plus their schema/version and integrity metadata; retain the exact bytes used to compute the digest for independent replay.
- Allocate sequence numbers atomically with durable append. A crash must not reuse a sequence for different content.
- On reconnect, start a new stream epoch unless the provider offers an independently verifiable resume token and the retained log proves exact continuity. Mark the interval between streams as a gap until reconciled.
- Deduplicate only with a documented stable source event identity. Same sequence with different bytes is a hard integrity failure. Repeated notifications must not silently overwrite prior records.
- Retention expiry, missing segments, corrupt records, storage rollback, or an unprovable resume MUST invalidate every manifest range that depends on the missing interval.
- Cursor advancement occurs only after independent digest recomputation and all manifest bindings succeed. A cursor is not a substitute for retaining source events.

## Independent completeness and finalized-ledger corroboration

Before a capture can be used as historical account-state evidence, an independent verifier must corroborate, for the exact target transaction:

- cluster genesis hash, transaction signature, slot, transaction index, and blockhash;
- canonical finalized slot/blockhash lineage from an independently trusted bootstrap anchor;
- all transaction and account-update events relevant to the target slot, including account write-version ordering;
- pre-state and post-state bytes and owner program for each account at the target transaction boundary;
- provider delivery continuity and all reconnect, startup-snapshot, overflow, backpressure, and retention gaps.

The verification plan must compare the retained stream against a canonical archival/finalized-ledger source or independently operated provider quorum. Operator-supplied booleans such as `accountUpdatesComplete: true` and an empty `gaps` array are not independent corroboration.

If the independent source cannot provide exact transaction-boundary account history, do not infer it from latest account snapshots or from a transaction's pre/post balances.

## Required deterministic regression suite

The adapter and verifier must include fixtures for:

- correct canonical digest and exact sequence range;
- one missing event, one duplicate, swapped order, duplicate sequence with altered payload;
- wrong stream, wrong epoch, wrong cluster, wrong schema, and unsupported event variant;
- malformed/noncanonical base64, integer overflow, invalid public keys, and accessor/proxy inputs;
- truncation, retention loss, restart/reconnect, replay, and ambiguous durable-write outcome;
- event digest tampering and manifest signature tampering;
- valid local sequence with independently detected upstream omission (must remain untrusted);
- transaction signature/slot/index/blockhash mismatch and account write-version mismatch.

Tests must assert that every rejection leaves the manifest cursor unchanged. Passing unit tests prove implementation behavior against fixtures, not real provider completeness or canonicality.

## Trust-state boundary

Until the producer, durable log, deterministic verifier, independently provisioned trust roots, and external completeness corroboration are implemented and reviewed:

- `eventRangeDigestRecomputed` remains false;
- `providerEventCompletenessVerified` remains false;
- `rootAnchorCanonicalityVerified` remains false unless independently established;
- `historicalAccountStateVerified` remains false;
- `verified` remains false;
- Native Cost coverage attestations remain false/unknown unless independently proven by their own evidence;
- no settlement, reservation, signing, submission, Mainnet, or live-trading gate may consume this design document as evidence.

No provider credentials, Worker bindings, Cloudflare resources, secrets, Durable Objects, KV, deployments, or live state are part of this contract.


## Isolated local event-range digest primitive — 2026-12-03

`historical-token-account-event-range.mjs` adds a standalone, bounded verifier for a caller-supplied normalized event array. It snapshots plain data records and dense arrays from own data descriptors, enforces an explicit event schema and verifier-supplied cluster/provider/stream/epoch/event-kind pins, checks contiguous sequence numbers and the target transaction signature/slot/index, canonicalizes object keys by UTF-8 byte order, enforces a 4 MiB aggregate string-data ceiling, and recomputes SHA-256 over the ordered records.

The result may report `eventRangeDigestRecomputed: true` only when the supplied bytes match the manifest digest. It always retains `providerEventCompletenessVerified: false`, `historicalAccountStateVerified: false`, and `verified: false`. This helper does not fetch or retain provider events, authenticate provider delivery, establish the canonical root, or advance the manifest cursor. It is not connected to a Worker route or any settlement/cost/trading gate.

Regression coverage was added in `tests/historical-token-account-event-range.test.mjs` for canonical key ordering, digest recomputation, gaps/duplicates/reordering, provider/cluster/epoch/event-kind mismatches, target transaction binding, payload tampering, hostile accessors, and oversized string payload rejection. The exact-head workflow result is pending; no passing test count is claimed until GitHub Actions reports against the resulting SHA.
