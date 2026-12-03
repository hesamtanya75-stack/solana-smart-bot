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
