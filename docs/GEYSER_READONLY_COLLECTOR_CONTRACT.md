# Read-only Geyser collector core contract

**Status:** initial dependency-injected collector core; not a provider integration, production store, or completeness verifier.

## Scope

`geyser-readonly-collector.mjs` accepts already-normalized observations from a separately reviewed provider normalizer. It does not connect to Helius, import an SDK, read credentials, infer transaction indices, or manufacture event identifiers.

Every observation must include:
- an explicit provider-normalizer-supplied `sourceIdentity.scheme` and `sourceIdentity.key`;
- the pinned `streamEpoch`;
- a safe integer source slot;
- an event kind (`account`, `transaction`, or `slot`);
- a plain-data payload.

The collector copies and freezes the observation, rejects accessors, sparse arrays, cycles, unsupported object types, wrong epochs, and missing identities. It preserves the supplied source identity unchanged. Calls accepted before `stop()` are drained; `stop()` rejects only subsequent calls. It does not treat a local counter, callback order, timestamp, or generated UUID as source identity.

## Durable store contract

The injected store must implement:
- `loadCheckpoint()`;
- `commitObservation({ observation, expectedCheckpoint, nextCheckpoint })`.

The second operation MUST be one atomic durable transaction that:
1. checks the complete provider-derived source identity first;
2. returns `inserted: false` for an identical previously stored observation, without reapplying its old checkpoint transition;
3. rejects reuse of an identity with different canonical bytes;
4. for a new observation, compares the stored checkpoint with `expectedCheckpoint`;
5. for a new finalized slot, requires `expectedParentSlot === checkpoint.lastFinalizedSlot` and a strictly increasing slot;
6. appends the observation and writes `nextCheckpoint` atomically;
7. changes neither the event log nor checkpoint if any step fails.

Identity-first ordering is required so a replayed finalized-slot notification remains idempotent after the durable checkpoint has advanced. The collector serializes local writes, but the store must enforce uniqueness and compare-and-swap transactionally across processes.

The included fake store is a test double only. No SQLite, Postgres, Durable Object, filesystem, or Cloudflare storage backend is included. The core cannot claim durability unless a production store implements and independently tests this transaction contract.

## Slot / parent continuity

A slot observation may advance the checkpoint only when the normalizer explicitly marks it finalized and supplies a source-derived `parentSlot`. Its parent must equal the last finalized slot in the durable checkpoint. A gap, regression, or conflicting parent quarantines the collector and leaves the checkpoint unchanged.

This check is deliberately limited: it does not prove the provider delivered every slot notification, authenticate the finalized status, verify blockhashes, or establish canonical ledger history. The provider normalizer and an independent finalized/archive source remain separate trust gates.

## Replay and deduplication

Replay idempotency is delegated to the durable store's unique source-identity constraint. The collector never invents an identity. The store must compare bytes for a duplicate key and reject identity collisions. A provider normalizer must define and test identity schemes from actual pinned source fields for each event kind before connecting this core to a real stream.

Do not assume LaserStream exposes a universal event ID. If a source event lacks enough stable fields to derive an unambiguous identity, quarantine it rather than substitute local sequence, callback order, or wall-clock time.

## Explicit non-claims

The core does not:
- connect to a provider or validate a real provider identity;
- establish replay lower bounds or completeness;
- implement reconnect recovery or gap backfill;
- provide a concrete durable storage backend;
- prove blockhash/parent-chain canonicality;
- reconstruct transaction-boundary account state;
- mark provider completeness, historical account state, or trading trust true.

No SDK dependency, credentials, provider connection, Worker route, Cloudflare resource, KV, Durable Object, secret, deployment, signing, transaction submission, Mainnet, or live-state mutation is part of this implementation.
