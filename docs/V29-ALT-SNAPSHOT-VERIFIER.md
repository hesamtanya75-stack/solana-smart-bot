# V29 ALT snapshot verifier — evidence boundary

The `solana-alt-snapshot-verifier.js` helper performs a conservative, read-only consistency check over an already decoded `AddressLookupTableAccount` snapshot and the RPC response context slot supplied by its caller.

It rejects a snapshot when:
- the supplied account key does not match the transaction's expected lookup-table key;
- the RPC context slot is older than the simulation slot;
- the table has a finite deactivation slot (including a deactivating table);
- the table was extended at or after the simulation slot;
- a requested index is malformed, duplicated, or absent from the snapshot.

The helper deliberately does **not** fetch RPC data. Its caller must obtain the object from a finalized `Connection.getAddressLookupTable` response and pass the associated `context.slot`. The helper cannot prove that the caller actually used that API, authenticate the RPC provider, establish provider independence, independently verify the account owner or raw account bytes, or prove the fetched data is canonical. For that reason, a successful result reports only slot-consistency and decoded deactivation-state checks; it deliberately leaves `lookupTableFreshnessVerified` and `lookupTableDeactivationVerified` false. Accordingly, successful output explicitly leaves `lookupTableAccountOwnerVerified`, `canonicalAccountDataVerified`, `rpcProviderIndependenceVerified`, semantic verification, and authorization false.

The extension rule is intentionally stricter than the runtime's potentially usable same-slot prefix: all tables extended at or after the simulation slot are rejected. This avoids accepting addresses whose activation timing has not been independently established.

This helper is not wired into a signing or submission path. It does not authorize transactions. Execution remains `not-authorized`, and signing/submission remain false. Exact-head GitHub Actions are required before considering even this narrow helper validated.
