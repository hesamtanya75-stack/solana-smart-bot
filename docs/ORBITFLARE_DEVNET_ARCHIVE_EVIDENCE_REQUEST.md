# OrbitFlare Devnet archive evidence request

**Purpose:** determine whether `https://devnet.rpc.orbitflare.com` is suitable as an independently operated, read-only finalized-ledger corroboration source for Solana Devnet.

**Current disposition:** candidate only — NOT APPROVED. Do not add this hostname to the archive allowlist or contact the endpoint until written provider answers and lineage evidence have been reviewed.

## Provider questions (request written answers from support/engineering)

1. Is `devnet.rpc.orbitflare.com` backed by the genesis-history archive tier described in your archive documentation, or by a separately pruned Devnet RPC cluster?
2. Does this exact HTTPS hostname support historical **finalized** `getBlock` requests for arbitrary retained Devnet slots, with:
   - `encoding: "json"`
   - `transactionDetails: "full"`
   - `rewards: false`
   - `maxSupportedTransactionVersion: 1`
3. What does `getFirstAvailableBlock` report for Devnet? Is it a hard retention floor for full finalized blocks on this exact hostname, and can it change during service operation?
4. How are skipped slots, slots with no produced block, temporarily unavailable blocks, partial history, and archival backfill represented? Please distinguish a genuinely skipped slot from pruning, indexing lag, and provider errors.
5. What is the oldest Devnet slot for which you can currently return a complete finalized block with every transaction signature and stable parent metadata? Please provide a bounded, representative slot range rather than a general “since genesis” statement.
6. Identify the operator and relevant data lineage: validator/RPC infrastructure, archive ingestion source, storage operator, replication path, and any upstream data vendors. Is any component or upstream data feed shared with Helius?
7. Can you provide a reproducible read-only test procedure and redacted raw JSON-RPC request/response examples for (a) `getGenesisHash`, (b) `getFirstAvailableBlock`, and (c) a known historical finalized `getBlock` on this exact Devnet hostname?
8. Do responses preserve the complete ordered transaction signature list, exact parent slot, and block identity without silently truncating or synthesizing data? Describe documented limits and error behavior.

## Required evidence before any endpoint test

- Written provider response tied explicitly to `devnet.rpc.orbitflare.com`, not merely to the general OrbitFlare product or archive tier.
- Confirmation of Devnet historical finalized-block coverage and retention semantics.
- A documented explanation of skipped/missing-slot behavior.
- Sufficient operator and ingestion/replication lineage to assess independence from Helius.
- A preselected, independently known historical Devnet slot and expected cluster genesis hash.
- A read-only test plan using no wallet, signing key, transaction submission, or production credential.

## Read-only validation procedure (only after the evidence gate is approved)

1. Configure the exact hostname in a local test-only allowlist; never broaden the allowlist to a wildcard or parent domain.
2. Verify `getGenesisHash` equals the pinned Devnet genesis hash before requesting any block or retention metadata.
3. Query `getFirstAvailableBlock`; reject malformed values and any target slot below the reported floor.
4. Fetch the preselected historical slot using finalized commitment, JSON encoding, full transaction details, rewards disabled, and max transaction version 1.
5. Preserve the raw response securely with credentials redacted; record request parameters, timestamp, endpoint hostname, returned slot, parent slot, block hashes, and the complete ordered transaction signature list.
6. Compare that result against persisted stream evidence for the same finalized slot. Any mismatch, missing transaction, ambiguous skipped slot, or incomplete response fails closed.
7. Repeat on a second independently selected historical slot to reduce the chance of accepting a one-off cache or indexing anomaly.

## Acceptance and non-claims

A successful RPC response alone does **not** establish provider independence, archive completeness, historical account state, or production suitability. Distinct source IDs and different hostnames are not proof of independent data lineage.

Approval requires explicit review of the written answers, infrastructure/data-lineage evidence, and reproducible read-only historical-slot results. Until then:

- Keep OrbitFlare out of the archive hostname allowlist.
- Do not create an account, request or store API credentials, or contact the endpoint as part of automated CI.
- Do not install or download the Helius SDK while its separate provenance gate remains open.
- Keep provider-completeness, source-independence, historical-account-state, and overall verification flags false.
- No Mainnet, signing, transaction submission, Production deployment, Cloudflare resource/secret changes, live-state migration, or PR merge is authorized by this document.


## Public documentation review — 2026-12-04

Reviewed OrbitFlare's current public help-center material. It narrows the questions but does not close the evidence gate:

- The [endpoint guide](https://api.orbitflare.com/help/getting-started/orbitflare-endpoints-region-codes) identifies `https://devnet.rpc.orbitflare.com` as the Devnet RPC endpoint and says it is available on every plan. It does not explicitly state that this exact Devnet host is backed by the archive tier.
- The [historical-data guide](https://api.orbitflare.com/help/solana-rpc/solana-historical-data-archive) says Solana historical blocks and transactions go back to genesis on every plan and lists `getBlock` and `getFirstAvailableBlock`. It does not explicitly bind that retention guarantee to the Devnet endpoint or provide Devnet-specific retention measurements.
- The [historical-data product page](https://orbitflare.com/products/historical-data) similarly advertises full Solana history since genesis, but does not establish Devnet-specific archive coverage or independent data lineage.
- The endpoint setup guide shows an `api_key` query parameter for RPC authentication. The current pinned archive client intentionally rejects endpoint query strings so credentials cannot be embedded in or leaked through the endpoint URL. Do not weaken that restriction or place a license key in source, CI logs, or this repository. Before any endpoint test, ask OrbitFlare for a supported non-URL credential mechanism (for example, a documented authorization header) and confirm that it works on the exact Devnet archive host.
- OrbitFlare's historical-data guide explicitly says ordinary account RPC methods return current account state, not historical account state. Historical account-state claims therefore remain out of scope; they would require a separately validated reconstruction process.

**Updated disposition:** public documentation makes OrbitFlare a more plausible archive candidate, but it is still **NOT APPROVED**. Written confirmation for the exact Devnet hostname, finalized full-block retention behavior, missing/skipped-slot semantics, a credential-safe authentication method, and operator/data-lineage independence from Helius are still required. No endpoint was contacted, no account or key was created, and no hostname was added to the allowlist.


## Authentication documentation re-check — 2026-12-04

A further first-party documentation check found that OrbitFlare's Solana RPC error-code guide documents both query-string authentication and an `x-api-key` HTTP header for RPC requests. This is a documented non-URL authentication option at the general Solana RPC service level; it removes the earlier assumption that query-string authentication is the only published method. It has **not** been tested against `https://devnet.rpc.orbitflare.com`, and no API key was requested, created, stored, or sent.

The Free Plan guide also lists both “Archive data since genesis” and a “Devnet endpoint” as included features, while the historical-data guide lists `getBlock` and `getFirstAvailableBlock` as archive methods. These separate statements strengthen the candidate case but still do not explicitly bind archive-backed finalized full-block history to the exact Devnet hostname, state a Devnet retention floor or missing-slot policy, or establish independent operator/ingestion lineage relative to Helius.

**Disposition remains NOT APPROVED.** Before any endpoint request, obtain written confirmation for the exact Devnet hostname and target slot range, confirm that `x-api-key` is accepted on that hostname (or another credential-safe method), and review operator/data-lineage evidence. Keep the hostname out of the allowlist and all independence/completeness flags false. No endpoint was contacted.

First-party sources reviewed:
- https://orbitflare.com/help/solana-rpc/solana-rpc-error-codes
- https://orbitflare.com/help/getting-started/free-solana-rpc-plan
- https://orbitflare.com/help/getting-started/orbitflare-endpoints-region-codes
- https://api.orbitflare.com/help/solana-rpc/solana-historical-data-archive
