# Finalized ledger corroboration comparison contract

**Status:** local comparison primitive and unit tests only. It is not connected to a live archive RPC, the LaserStream pipeline, or a trust decision.

## Purpose

`geyser-finalized-ledger-compare.mjs` compares one finalized slot's ordered transaction-signature list captured from the stream with the ordered transaction-signature list returned by a separately queried archive/block source.

The comparison requires:
- the expected cluster genesis hash and the genesis hash observed from the archive source to match;
- distinct caller-supplied source identifiers;
- the same finalized slot and parent slot in stream and archive evidence;
- stream transaction indices to be contiguous from zero and each transaction to name the target slot;
- equal transaction counts and exact signature equality at every ordered index;
- each signature to be canonical base58 encoding of exactly 64 bytes.

It returns explicit mismatch codes rather than attempting to repair, sort, truncate, or infer missing records.

## Important trust boundary

A different source identifier does **not** prove independent infrastructure or independent data lineage. Before treating an archive source as independent, an operator must document and review:
- provider and legal-entity ownership;
- RPC endpoint/operator and underlying validator/archive infrastructure;
- upstream data ingestion and replication dependencies;
- whether the archive source is merely proxying or reselling the same LaserStream feed;
- cluster identity evidence and the finalized commitment used;
- request/response capture, timestamps, and reproducible raw evidence.

The helper intentionally always returns:
- `sourceIndependenceVerified: false`;
- `providerEventCompletenessVerified: false`;
- `historicalAccountStateVerified: false`;
- `verified: false`.

A matching signature list is evidence that the two supplied lists agree for that one slot. It does not prove that the stream delivered all account writes, reconstruct account state, authenticate the source, or prove any other slot. The primitive is not wired to the collector and does not update checkpoints or trust flags.

## Required future live validation

Before integrating this primitive:
1. Select an archive source with independently reviewed ownership and data lineage.
2. Query cluster genesis identity from the archive source and pin it to the expected cluster.
3. Obtain a finalized block response for the exact slot, with the full ordered transaction list and parent slot. Preserve the raw response in a redacted, immutable evidence artifact.
4. Extract the stream's transaction signature and source transaction index without deriving either from callback order.
5. Compare every sampled finalized slot; quarantine the entire affected range on any missing, duplicate, reordered, malformed, or mismatched transaction.
6. Test pagination, skipped/empty slots, versioned transactions, provider rate limits, archive retention gaps, and inconsistent finalized responses.
7. Keep account-write completeness and historical account state unverified until a separate account-write/state reconciliation design is implemented.

No network call, provider credential, SDK install, signing, transaction submission, Mainnet activity, deployment, Cloudflare resource change, or live-state mutation is authorized by this contract.


## Read-only archive RPC client

`geyser-finalized-archive-rpc.mjs` adds a dependency-injected JSON-RPC client for finalized block evidence. It:
- requires HTTPS and an explicit exact-hostname allowlist;
- rejects embedded URL credentials and Helius LaserStream hostnames;
- makes no request at construction time;
- requires `getGenesisHash` to match the pinned cluster before any block request;
- requests `getBlock` with `commitment: finalized`, full transaction details, JSON encoding, rewards disabled, and transaction version 0 support;
- validates JSON-RPC response IDs, HTTP success, bounded response size, block parent, and transaction signature presence;
- returns the first transaction signature for each full transaction entry, preserving block order.

The client accepts an injected fetch implementation so unit tests can prove request shape and fail-closed behavior without network access. It does not provide credentials, auto-discover providers, retry across endpoints, or decide whether the selected hostname is truly independent. The exact hostname allowlist is an operator policy input, not an independence attestation.

The archive client is not yet wired into the LaserStream pipeline or comparator. No real archive provider has been selected or queried in this change. The public Solana Devnet endpoint must not be assumed to provide archival retention or independent data lineage without separate verification. No trust flags are raised by this client.


## Finalized-slot orchestration

`geyser-finalized-ledger-corroboration.mjs` composes the archive RPC client with the transaction-list comparator for one explicitly supplied finalized slot. It verifies the archive cluster identity first, fetches the finalized block second, then compares the supplied stream transaction signatures and source indices against the archive's ordered signatures.

The orchestration returns comparison evidence and always leaves source independence, provider completeness, historical account state, and overall verification false. It refuses to fetch a block when the archive genesis hash does not match the pinned cluster. Its unit tests use a fake archive client; the orchestration has not been run against a live provider or connected to the LaserStream pipeline.

This remains a per-slot transaction-list check. It does not establish account-write completeness, historical account state, or canonical chain history across a range. A production evidence workflow still needs a vetted independent archive operator, immutable raw evidence capture, sampling/range policy, and explicit handling for skipped slots, retention gaps, and inconsistent responses.
