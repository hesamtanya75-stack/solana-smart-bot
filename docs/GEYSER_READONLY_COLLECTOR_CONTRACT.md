# Read-only Geyser collector core contract

**Status:** dependency-injected collector core with a local Node.js SQLite store; not a provider integration, production deployment, or completeness verifier.

## Scope

`geyser-readonly-collector.mjs` accepts already-normalized observations from a separately reviewed provider normalizer. It does not connect to Helius, import an SDK, read credentials, infer transaction indices, or manufacture event identifiers.

Every observation must include:
- an explicit provider-normalizer-supplied `sourceIdentity.scheme` and `sourceIdentity.key`;
- the pinned `streamEpoch`;
- a safe integer source slot;
- an event kind (`account`, `transaction`, or `slot`);
- a plain-data payload.

The collector copies and freezes the observation, rejects accessors, sparse arrays, cycles, unsupported object types, wrong epochs, and missing identities. It preserves the supplied source identity unchanged. Calls accepted before `stop()` are drained; `stop()` rejects only subsequent calls. It does not treat a local counter, callback order, timestamp, or generated UUID as source identity.

## SQLite durable store

`geyser-readonly-sqlite-store.mjs` implements the collector store contract for a local Node.js process using the built-in `node:sqlite` API (Node.js 22.16+). It creates an append-only observation table with a unique key over stream epoch + identity scheme + identity key, and a checkpoint table. Each new observation and any finalized-slot checkpoint advancement commit in one `BEGIN IMMEDIATE` SQLite transaction. WAL mode uses `synchronous=FULL` and an explicit WAL auto-checkpoint threshold to request durable commits from SQLite. An optional `maxPageCount` constructor setting can enforce a SQLite page ceiling for bounded-storage deployments and deterministic exhaustion tests.

A new database has no trusted starting cursor by default. The operator/test harness must explicitly call `initializeCheckpoint({ streamEpoch, lastFinalizedSlot })` using an independently established anchor before starting the collector. The store refuses to silently select a slot or reset an existing checkpoint. Reopening the same database preserves observations and checkpoint.

This is a local Node.js persistence adapter only. It is not wired into the Cloudflare Worker, does not add a Worker binding, and does not modify Cloudflare resources or live state. It is not yet a production multi-host deployment design. The SQLite online-backup helper creates a consistent snapshot, verifies `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, the expected schema and the single pinned checkpoint, then publishes without overwriting an existing backup. Restore validates the source and copied database, then atomically publishes only to a new destination path. Crash-recovery tests terminate a writer before COMMIT and verify that neither its event nor checkpoint update survives, and terminate a writer immediately after COMMIT to verify that both survive together. An injected write failure during checkpoint advancement verifies rollback of the earlier event insert. A `max_page_count`-based disk-full simulation verifies SQLite returns a storage-full error while preserving the prior checkpoint and leaving no partial observation. The backup API requires Node.js 22.16+. The injected write failure exercises transaction rollback but is not a physical disk-full test. These tests do not replace disk-full, filesystem/power-loss, storage-device, or multi-host operational drills.

## Durable store contract

The injected store implements:
- `loadCheckpoint()`;
- `initializeCheckpoint({ streamEpoch, lastFinalizedSlot })` for explicit one-time bootstrap;
- `commitObservation({ observation, expectedCheckpoint, nextCheckpoint, expectedParentSlot })`.

The commit operation MUST be one atomic durable transaction that:
1. checks the complete provider-derived source identity first;
2. returns `inserted: false` for an identical previously stored observation, without reapplying its old checkpoint transition;
3. rejects reuse of an identity with different canonical bytes;
4. for a new observation, compares the stored checkpoint with `expectedCheckpoint`;
5. for a new finalized slot, requires `expectedParentSlot === checkpoint.lastFinalizedSlot` and a strictly increasing slot;
6. appends the observation and writes `nextCheckpoint` atomically;
7. changes neither the event log nor checkpoint if any step fails.

Identity-first ordering is required so a replayed finalized-slot notification remains idempotent after the durable checkpoint has advanced. The collector serializes local writes, while SQLite enforces uniqueness and compare-and-swap transactionally.

## Slot / parent continuity

A slot observation may advance the checkpoint only when the normalizer explicitly marks it finalized and supplies a source-derived `parentSlot`. Its parent must equal the last finalized slot in the durable checkpoint. A gap, regression, or conflicting parent quarantines the collector and leaves the checkpoint unchanged.

This check is deliberately limited: it does not prove the provider delivered every slot notification, authenticate the finalized status, verify blockhashes, or establish canonical ledger history. The provider normalizer and an independent finalized/archive source remain separate trust gates.

## Replay and deduplication

Replay idempotency is delegated to the durable store's unique source-identity constraint. The collector never invents an identity. The store canonicalizes the validated observation and compares its bytes for a duplicate key; identity collisions reject. A provider normalizer must define and test identity schemes from actual pinned source fields for each event kind before connecting this core to a real stream.

Do not assume LaserStream exposes a universal event ID. If a source event lacks enough stable fields to derive an unambiguous identity, quarantine it rather than substitute local sequence, callback order, or wall-clock time.

## Explicit non-claims

The core and local SQLite store do not:
- connect to a provider or validate a real provider identity;
- establish replay lower bounds or completeness;
- implement reconnect recovery or gap backfill;
- prove provider event completeness or historical account state;
- prove blockhash/parent-chain canonicality;
- reconstruct transaction-boundary account state;
- mark provider completeness, historical account state, or trading trust true.

No SDK dependency, credentials, provider connection, Worker route, Cloudflare resource, KV, Durable Object, secret, deployment, signing, transaction submission, Mainnet, or live-state mutation is part of this implementation.
