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


## Source-interface binding for transaction-boundary account writes

The normalized envelope must preserve the distinction between the Geyser account notification and the transaction notification. Do not flatten them into one assumed-complete event.

### Source fields and permitted normalization

The upstream Solana Geyser interface definitions currently expose the following fields. The exact Agave/Solana source revision and Yellowstone protobuf version MUST be pinned by the adapter before implementation; this contract does not select or authenticate a provider revision:

- The account callback is `update_account(account, slot, is_startup)`. Preserve the callback slot and startup marker as source context. Startup snapshot notifications are not transaction-caused writes and MUST NOT be assigned a transaction signature or transaction index.
- For the pinned Agave Geyser interface 8.0.0, prefer `ReplicaAccountInfoV4`: it carries pubkey, lamports, owner program ID, executable, rent epoch, raw data, `write_version`, optional sanitized `txn`, and optional `txn_index`. Preserve the raw bytes and exact write version. `txn_index` is the causing transaction's block index and is `None` when no transaction caused the update or the validator was not tracking indices.
- Pair it with `ReplicaTransactionInfoV4` (or a separately reviewed compatible V5 transaction adapter): it carries the transaction signature, message hash, versioned transaction, status metadata, and block transaction `index`. Preserve the source index; do not infer it from callback order, local sequence, or signature-list position.
- For a transaction-bound account update, require `is_startup === false`, non-null `txn`, non-null `txn_index`, exact callback slot, and a transaction notification whose canonical signature, slot, and `index` all match. Derive the signature from the source transaction reference using the pinned interface's canonical transaction representation; do not substitute a caller-provided manifest signature. If any field is absent, conflicting, or ambiguous, classify the update as unbound.
- `ReplicaAccountInfoV3` carries `txn` but no `txn_index`; `ReplicaTransactionInfoV2` carries the block index. A V3-only account stream therefore needs a separately reviewed exact transaction-reference join to the transaction callback; it must not guess an index. Prefer V4 where the validator exposes it.
- Preserve the distinction between transaction slot and rooted/finalized slot. A rooted notification later in time is not the transaction's execution slot and cannot be substituted for it.

### Subscription and callback-correlation requirements

A Geyser collector MUST explicitly enable both `account_data_notifications_enabled()` and `transaction_notifications_enabled()`. The upstream trait defaults transaction notifications to disabled; an account-only subscription cannot provide the transaction notification and block index required by this contract. The collector must record the negotiated/implemented interface versions and fail closed if either stream is unavailable.

The account-update and transaction callbacks are separate notifications. Do not correlate them by callback arrival order, adjacent local sequence numbers, or wall-clock timestamps. Correlate only from the source transaction reference carried by the account update, its callback slot, and the independently captured transaction notification's signature/slot/index. If any part is absent, conflicting, or ambiguous, mark the account update unbound. The V4 `txn` field is a reference to a `SanitizedTransaction`; its paired `txn_index` is the source block index. The corresponding transaction callback must independently agree on `ReplicaTransactionInfoV4.index`.

### Required normalized account-update payload

For a supported V3 transaction-caused account update, the typed `account.update` payload MUST retain exactly the source-derived fields needed to reconstruct the account record:

- canonical account pubkey;
- canonical owner program ID;
- non-negative lamports;
- executable boolean;
- non-negative rent epoch;
- canonical base64 of the complete raw account data;
- source write version;
- source startup marker (which must be false for a transaction-caused write).

The event envelope's transaction signature, slot, and transaction index are a separate correlation tuple. The normalized payload must not silently copy these from the manifest. Unknown source variants or absent source fields remain unsupported observations.

### Transaction-boundary reconstruction rules

1. Require one authenticated source transaction notification for the exact target signature, slot, and transaction index, plus every account-update event required by the pinned source contract for that transaction.
2. Require each candidate account write to carry a source transaction reference that joins to that exact notification. A matching signature string alone is insufficient if the slot or source transaction index is absent or ambiguous.
3. Group by account pubkey and retain every write version. Reject duplicate write versions with different bytes, non-monotonic ordering, conflicting transaction joins, and any gap or reconnect interval that intersects the target slot.
4. To derive pre-state and post-state at the target transaction boundary, retain the last independently sourced write before the target transaction and the complete ordered target-transaction write set. A post-transaction write without a trustworthy prior state is not enough; a later latest-state RPC read is not a substitute.
5. The Geyser account notification's optional transaction reference and write version provide correlation/order evidence, not proof of complete upstream delivery. The transaction callback's index does not prove that all account writes were delivered. Require independent source completeness and canonical finalized-ledger corroboration before any result can be accepted as historical account state.
6. If the pinned Geyser interface revision does not provide the required account-update transaction reference or transaction index correlation, the adapter must report the target account history as unavailable. It must not synthesize a join from arrival order.

### Regression cases required before implementation

- startup snapshot update with no transaction reference is never attributed to a transaction;
- V3 account update with no transaction reference remains unbound;
- transaction reference with matching signature but wrong slot is rejected;
- transaction notification with wrong/missing block index is rejected;
- duplicate or conflicting write versions are rejected;
- multiple writes to one account in one transaction preserve source write-version order;
- a missing prior account write leaves pre-state unavailable;
- reconnect, startup resnapshot, stream epoch change, or gap at the target slot invalidates the target range;
- valid local digest with an independently detected missing source event remains unverified.

This section is a source-mapping contract only. No Geyser adapter, provider connection, historical state service, event-store binding, Worker route, Durable Object, cursor integration, settlement integration, or trading gate is implemented by documenting it.


### Upstream interface references

- Solana Geyser plugin documentation: https://github.com/solana-labs/solana/blob/master/docs/src/validator/geyser.md
- Geyser plugin interface definitions (including `ReplicaAccountInfoV3` and `ReplicaTransactionInfoV2`): https://github.com/solana-labs/solana/blob/master/geyser-plugin-interface/src/geyser_plugin_interface.rs

These are discovery references on a moving upstream branch, not immutable implementation pins. A production adapter must record the exact reviewed source commit and exact protobuf/package revision in verifier-owned configuration before accepting any event.


### Pinned Agave interface source reviewed for this contract

The source-field mapping above was checked against the versioned `agave-geyser-plugin-interface 8.0.0` source, not only the older Solana V3/V2 interface:

- `ReplicaAccountInfoV4` includes `txn` and `txn_index: Option<usize>`; the source comment explicitly states that `txn_index` is the block index of the causing transaction and may be `None` when not tracked or when no transaction caused the update.
- `ReplicaTransactionInfoV4` includes the transaction signature, message hash, versioned transaction, status metadata, and block `index`.
- The same versioned source also exposes V5 account/transaction variants. V5 account omits `rent_epoch`; do not silently normalize V5 as if it were V4. Either require V4 for this evidence schema or define and review a separate V5 schema with an explicit field-availability policy.
- The Geyser trait's transaction-notification opt-in remains explicit. The collector must verify its actual negotiated callback versions at startup and reject unsupported versions rather than silently downgrading.

Versioned source: https://docs.rs/crate/agave-geyser-plugin-interface/8.0.0/source/src/geyser_plugin_interface.rs

The versioned crate source is a schema reference only. It does not prove which Agave binary/provider is running, that the provider enabled V4 notifications, or that its stream is complete. The adapter must pin the actual validator build and interface crate revision in verifier-owned configuration and independently attest provider identity and delivery continuity.


## Isolated transaction-bound account-write correlation primitive — 2026-12-04

`historical-account-write-event-correlation.mjs` now provides a bounded, fail-closed join between retained target-transaction `account.update` events and account write rows in the historical evidence bundle. It requires the exact transaction signature/slot/index, source write version, canonical account and owner public keys, a non-startup marker, canonical base64 account bytes, and exact equality of lamports, owner, executable flag, rent epoch, data bytes, and SHA-256 digest. The join is one-to-one: duplicate event/write keys, unmatched event records, missing retained writes, accessors, malformed bytes, or mismatched state reject.

The composite evidence verifier invokes this primitive after event-range digest recomputation and signed manifest/account evidence binding. A successful join reports `accountWriteEventsCorrelated: true` and a matched write count, but it deliberately leaves `providerEventCompletenessVerified`, `historicalAccountStateVerified`, and `verified` false. This does not derive a missing pre-state, prove that all upstream events were delivered, authenticate the provider independently, or corroborate canonical finalized ledger history. No provider adapter, durable event store, cursor integration, Worker route, settlement integration, or trading gate is added.


### Tracked-account scope refinement — 2026-12-04

The isolated correlation helper scopes its one-to-one join to the token-account pubkeys explicitly present in the historical account evidence bundle. Other account-update events for the same target transaction are not incorrectly treated as missing token-account evidence; their transaction signature, slot, and index are still checked, and a conflicting tuple for the target signature rejects. Every tracked account write must still have exactly one matching source event and byte-identical retained state. This scope rule does not imply that the full transaction's account-update stream is complete.


### Transaction identity validation at correlation boundary — 2026-12-04

The exported account-write correlation helper now independently validates the target signature as a canonical 64-byte Base58 value, the transaction blockhash as a canonical 32-byte Base58 value, a positive safe-integer slot, and a non-negative safe-integer transaction index. This avoids relying solely on the composite caller to validate the transaction tuple. Regression cases reject malformed signatures/blockhashes and negative slot/index values. The helper remains consistency evidence only; it does not authenticate event provenance or completeness.


### Explicit schema pinning in account-write correlation — 2026-12-04

The exported correlation helper now requires the historical token-account evidence envelope schema `solana-historical-token-account-state-evidence/v1` and each normalized event schema `solana-historical-capture-event/v1`. Unknown schema versions reject before correlation. Regression coverage checks unsupported evidence and event schema versions. This prevents the helper from silently interpreting a future or unrelated schema as the currently reviewed field contract; it does not authenticate the source or prove completeness.

### Exact-head verifier boundary review — 2026-12-04 (PR #109)

A source-level comparison of the current `historical-token-account-event-range.mjs` implementation against the envelope contract above found an additional integration gap:

- The verifier requires `sourceContext` to be a non-array object, but does not validate an exact source-context schema or require a recognized commitment/finality value, notification variant, startup marker, bank identity, or provider subscription/filter identity.
- The transaction-bound account-write correlator validates the target transaction tuple, startup marker in the account payload, write version, and byte/state equality for tracked accounts. It still does not independently validate the provider notification's commitment/finality provenance or prove that both required source streams were actually negotiated and delivered.
- The event-range digest is over caller-supplied normalized records. A well-formed `sourceContext` object, signed manifest, contiguous local sequence, and recomputed digest therefore remain operator-supplied consistency evidence, not provider-authenticated source evidence.

Required next change before any adapter can claim source-context integrity:

1. Define a new, explicitly versioned `sourceContext` schema from the exact pinned Yellowstone protobuf/provider revision. Do not retrofit undocumented fields into the current v1 event schema.
2. Pin allowed commitment/finality states, notification kind, startup status, and any bank/slot context in verifier-owned trust configuration. Reject unknown, absent, conflicting, or caller-overridable values for event types that require them.
3. Preserve the distinction between transaction notifications and account notifications; prove both subscriptions/filters were enabled from provider-side configuration/attestation, not merely from an event array containing both event kinds.
4. Add deterministic negative tests for missing commitment, unsupported commitment, wrong notification kind, startup account event, conflicting bank/slot context, and provider filter/stream mismatch. Keep provider completeness false even when these local schema tests pass.

No provider adapter or source-context authentication is implemented by this review. Do not set `providerEventCompletenessVerified`, `historicalAccountStateVerified`, or `verified` to true on this basis. No provider, credentials, endpoint, Worker route, Cloudflare resource, secret, Durable Object, KV, deployment, settlement integration, signing, submission, or live state is changed.


## Current isolated event-store implementation boundary — 2026-12-04

An isolated Durable Object event-store primitive and cursor integration source now exist on the PR branch. The cursor's `/ingest` operation uses a distinct server-configured bearer credential, validates configured trust pins and contiguous event sequence values, and appends canonical event records without an overwrite/delete path. `/commit` accepts only a manifest, reads the requested retained range, recomputes its digest, and then attempts cursor advancement. The store is bounded to one million retained records and rejects trust-anchor rotation against existing metadata.

This is **not yet a conforming provider adapter**:

- The isolated ingestion operation authenticates possession of an internal bearer credential, not the upstream provider's TLS identity or signed provider delivery.
- The current isolated store now discards caller-provided sequence values and allocates a contiguous sequence range atomically with the append and idempotency receipt. A stable batch ID is required for retry-safe acknowledgement.
- It has no Yellowstone/Geyser protobuf decoder, no pinned provider endpoint/protocol revision, no reconnect/resume implementation, no independently verified overflow/backpressure signal, and no archival-provider completeness comparison.
- The Durable Object class is not bound into `wrangler.jsonc` and no Worker route or production provider pipeline calls it. It remains isolated and un-deployed.
- The one-million-record cap is a fail-closed ceiling, not a retention/pruning policy. No records are automatically deleted.

The next implementation step cannot safely select or implement a provider protocol by guesswork. It requires a reviewed provider identity, endpoint/TLS authentication contract, exact Yellowstone protobuf package/version and immutable source revision, and a corroborated bootstrap anchor. Until those are selected and reviewed, provider completeness, historical account-state verification, and overall verification must remain false.


## Server-assigned sequence allocation update — 2026-12-04

The isolated event-store ingestion API now allocates the durable sequence range inside the same storage transaction that appends the event records and advances store metadata. Caller-supplied `sequence` values are discarded before canonical storage; the ingestion response returns the assigned ordered events and sequence start/end. A stable caller-provided batch ID is required for retry safety: the first append persists a receipt with the canonical input, assigned range, and batch ID in the same transaction. An exact retry returns the original assigned records; reuse of a batch ID with different input is rejected. Concurrent exact retries serialize through the Durable Object storage transaction and advance the sequence only once.

This closes the earlier local sequence-allocation gap, but not upstream source authenticity or completeness. The batch ID is an idempotency key, not a provider event identity. The provider adapter must still establish source continuity, detect upstream omissions, and bind the normalized events to independently authenticated provider notifications. The isolated Durable Object remains unbound and unused by the production Worker.


### Batch receipt replay binding hardening — 2026-12-04

A receipt retry now validates that its assigned range is within the retained stream bounds and that every retained event record, after removing the store-assigned sequence field, canonically matches the exact normalized input associated with the batch ID. A structurally valid receipt can therefore no longer redirect an idempotent retry to a different, otherwise valid retained batch. Regression coverage mutates a receipt to point at another stored batch and requires fail-closed rejection. This remains local durable-store integrity; it does not authenticate the upstream provider or prove delivery completeness.


### Retained payload byte budget — 2026-12-04

The isolated append-only Event Store now enforces two independent retention limits: at most 1,000,000 retained events and at most 256 MiB of accounted canonical payload bytes. The byte budget includes each batch's canonical receipt input plus the canonical stored event and canonical pre-sequence input for every retained record. The counter advances atomically with event writes, metadata, and the batch receipt; an append that would exceed the budget is rejected without advancing the sequence or revision. The metadata schema validates the counter and fails closed on malformed or legacy metadata. This is an accounted payload bound, not a claim that it exactly measures underlying Durable Object storage overhead.
