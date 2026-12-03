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
- requests `getBlock` with `commitment: finalized`, full transaction details, JSON encoding, rewards disabled, and transaction version 1 support (legacy, v0, and v1 transactions);
- validates JSON-RPC response IDs, HTTP success, and block parent/transaction signature presence; it reads the HTTP body as a byte stream, cancels the reader as soon as the configured response-byte ceiling is crossed, and rejects non-streaming response bodies rather than buffering them without a bound;
- returns the first transaction signature for each full transaction entry, preserving block order.

Production requests now use `geyser-archive-pinned-https-transport.mjs`, not global `fetch`. The transport:
- resolves the hostname afresh for each RPC request and inspects the complete A/AAAA answer set;
- rejects the whole set if any answer is malformed, special-use, non-global, IPv4-mapped IPv6, or otherwise outside the conservative public-unicast policy;
- pins the selected validated address in the actual HTTPS socket lookup callback, so the socket does not perform a second unconstrained DNS lookup;
- preserves the original hostname as TLS SNI and leaves certificate verification enabled (`rejectUnauthorized: true` and Node hostname verification);
- disables connection pooling for this one-request socket, rejects redirects, and bounds DNS, connect/TLS, total request, and response-body time/size.

The resolver and HTTPS request implementation remain injectable for deterministic tests; the address-policy override is explicitly named `addressValidatorForTests` and is used only by the loopback TLS integration harness. No DNS or socket operation occurs at construction. The legacy injected `fetchImpl` option is retained only as an explicit test seam. The exact hostname allowlist remains an operator policy input, not an independence attestation. This transport reduces DNS-rebinding exposure but is not a replacement for network egress controls, provider review, or independent data-lineage verification. Automated tests now include a real local HTTPS/TLS socket integration: the transport connects through its pinned lookup callback to a loopback test server, the server observes the expected remote address and original SNI hostname, the self-signed test certificate is trusted only by the test request wrapper, and a mismatched hostname is rejected by certificate hostname verification. The test-only address-policy override is required because production policy correctly rejects loopback addresses. No live archive provider handshake has been run.

The archive client is not yet wired into the LaserStream pipeline or comparator. No real archive provider has been selected or queried in this change. The public Solana Devnet endpoint must not be assumed to provide archival retention or independent data lineage without separate verification. No trust flags are raised by this client.


## Transaction-version compatibility update — 2026-12-04

The read-only archive client and its request-shape test now set `maxSupportedTransactionVersion: 1`. Current Solana `getBlock` documentation defines values `0` and `1`; value `1` permits legacy, v0, and v1 transactions, while a block containing a transaction above the requested version fails the entire call. OrbitFlare's current historical-data guide specifically instructs clients to set `1` because its archive may return v1 transactions. This setting broadens decoding compatibility; it does not prove that a particular Devnet endpoint has genesis retention, complete historical coverage, or independent data lineage. The Devnet archive remains unapproved pending endpoint-specific retention tests and operator/data-lineage review. See [Solana getBlock](https://solana.com/developers/docs/rpc/http/getblock) and [OrbitFlare historical-data guide](https://orbitflare.com/help/solana-rpc/solana-historical-data-archive).


## Finalized-slot orchestration

`geyser-finalized-ledger-corroboration.mjs` composes the archive RPC client with the transaction-list comparator for one explicitly supplied finalized slot. It verifies the archive cluster identity first, fetches the finalized block second, then compares the supplied stream transaction signatures and source indices against the archive's ordered signatures.

The orchestration returns comparison evidence and always leaves source independence, provider completeness, historical account state, and overall verification false. It refuses to fetch a block when the archive genesis hash does not match the pinned cluster. Its unit tests use a fake archive client; the orchestration has not been run against a live provider or connected to the LaserStream pipeline.

This remains a per-slot transaction-list check. It does not establish account-write completeness, historical account state, or canonical chain history across a range. A production evidence workflow still needs a vetted independent archive operator, immutable raw evidence capture, sampling/range policy, and explicit handling for skipped slots, retention gaps, and inconsistent responses.


## Archive retention preflight

Before each `getBlock`, the archive client now calls `getFirstAvailableBlock` and rejects a requested slot below the reported retention floor. The floor is returned with the block evidence. This is only a necessary preflight: a provider can report a low floor while an individual block is still unavailable or incomplete, so the actual full-block request must also succeed and its complete transaction list must match.

## Provider research snapshot — 2026-12-03

- Solana's provider-selection guidance says to verify the required cluster, history depth, method coverage, and known historical blocks against the exact endpoint; `getFirstAvailableBlock` alone does not guarantee that every old block is retrievable. See [Solana RPC provider guidance](https://solana.com/developers/docs/rpc/providers) and [getBlock](https://solana.com/developers/docs/rpc/http/getblock).
- QuickNode's published network matrix says its Devnet endpoint is pruned and does not provide archive history. It is therefore **not selected** as the Devnet archive corroborator. See [QuickNode Solana RPC docs](https://www.quicknode.com/docs/solana).
- Alchemy publishes a Solana Devnet RPC endpoint and separately documents archival block/transaction history. The reviewed public material does not yet establish that its Devnet endpoint provides the required full historical retention for our target slots. Treat Alchemy as an **unverified candidate only**, not as an approved independent source. See [Alchemy Solana Devnet endpoint](https://www.alchemy.com/rpc/solana-devnet), [Solana archival data overview](https://www.alchemy.com/overviews/solana-archival-data), and [Solana API FAQ](https://www.alchemy.com/docs/solana-api-faq).

No provider account, API key, endpoint, or historical Devnet slot has been tested in this work. No claim of source independence or archival completeness is made. Before selecting a source, confirm the Devnet-specific retention floor and fetch a known historical finalized block with full transactions, then review operator ownership and data lineage against the Helius stream path.


## Devnet archive-provider due diligence — 2026-12-03

### Decision

**No independent provider is currently approved for Devnet finalized-block corroboration.** Public documentation reviewed on this date does not identify a managed provider whose Devnet endpoint offers the required archival `getBlock` history. Do not add a provider hostname to production policy or claim source independence based on vendor name or a distinct URL alone.

### Provider findings

| Provider / source | Published Devnet history capability | Disposition |
|---|---|---|
| QuickNode | Its Solana network matrix marks Devnet `Archive: No` and documents a rolling pruning window of approximately 6,578,505 slots. | **Not an archive source.** Could only be evaluated as a recent-history RPC endpoint, not as archival corroboration. |
| Blockdaemon | Its historical-data matrix describes Solana Devnet RPC as a rolling local-ledger window with no historical storage. | **Not an archive source.** |
| Triton One / Superbank | Triton's current historical-data docs state that Superbank's managed historical methods are routed on mainnet endpoints; Devnet and testnet endpoints are not served by Superbank. Old Faithful is documented as a public Solana ledger archive, but the reviewed docs do not establish Devnet coverage. | **Not approved for Devnet.** Do not infer Devnet support from mainnet archive claims. |
| Alchemy | Alchemy publishes a Devnet RPC endpoint and general Solana archival-block documentation, but the reviewed block-history examples use the Mainnet endpoint and do not establish Devnet archival retention. Its separate Account Archive is for historical account-state methods, not a substitute for full-block `getBlock` corroboration. | **Unverified candidate only.** Require written Devnet-specific method/retention confirmation and a real endpoint test before allowlisting. |
| Official Solana Devnet RPC | Useful as a cluster/reference endpoint, but no archival-retention guarantee has been established for the historical range required here. | **Reference only, not independent archive evidence.** |

Sources:
- [Solana RPC provider selection guidance](https://solana.com/developers/docs/rpc/providers)
- [QuickNode Solana network and pruning matrix](https://www.quicknode.com/docs/solana)
- [Blockdaemon historical-data matrix](https://docs.blockdaemon.com/docs/historical-data)
- [Triton historical-data and Superbank deployment scope](https://docs.triton.one/solana/historical-data.md)
- [Alchemy Solana Devnet endpoint](https://www.alchemy.com/rpc/solana-devnet)
- [Alchemy Solana archival block-data overview](https://www.alchemy.com/overviews/solana-archival-data)
- [Alchemy Solana Account Archive scope and API](https://www.alchemy.com/docs/solana/account-archive)

### Why no live historical-block test was run

The current work has no approved, Devnet-archive-capable endpoint or provider credential. No API key was guessed, extracted from repository secrets, or requested from a connected account. A public Devnet RPC response would not establish archive capability or independence, and a recent block fetched from a pruned endpoint would not satisfy the historical corroboration requirement.

Accordingly, no live archive RPC request was made, no raw provider response was fabricated, and no provider was added to the hostname allowlist. The fake-fetch unit tests remain protocol tests only; they are not represented as provider validation.

### Required acceptance gate for a future candidate

Before testing or approving a provider, obtain its Devnet HTTPS RPC endpoint through an operator-controlled secret store and verify, using read-only requests only:

1. `getGenesisHash` equals the pinned Devnet genesis hash `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`.
2. `getFirstAvailableBlock` is at or below an explicitly selected, independently known historical finalized slot.
3. `getBlock(slot, { commitment: "finalized", transactionDetails: "full", maxSupportedTransactionVersion: 1 })` returns a non-null complete block with parent slot and ordered transaction signatures.
4. The same known slot is fetched from the Devnet reference endpoint for comparison, while documenting that this reference is not the archive source and may have a different retention boundary.
5. The provider documents operator ownership, upstream ingestion, replication, and any relationship to Helius; distinct hostnames alone do not satisfy independence.
6. Raw request/response evidence, timestamps, provider plan/retention terms, and any error or missing-slot behavior are preserved in a redacted immutable artifact.

Until every gate is satisfied, keep `sourceIndependenceVerified`, `providerEventCompletenessVerified`, `historicalAccountStateVerified`, and `verified` false. No provider endpoint is selected by this research.


### Additional provider lead: GetBlock — research only

GetBlock's current Solana product page advertises shared Solana endpoints on Mainnet, Devnet, and Testnet. Separately, its April 8, 2025 announcement says its Solana Archive RPC node can retrieve data from genesis, but describes it as a dedicated node deployed on request through its contact process.

These two statements do **not** establish that the archive product is available on Devnet. The product page's general Devnet support may describe standard RPC access only. Therefore:

- GetBlock is added as a **commercial candidate to ask**, not as an approved Devnet archive.
- Obtain written confirmation that the dedicated Archive RPC product can be provisioned specifically for **Solana Devnet**, and that it supports `getFirstAvailableBlock` plus finalized `getBlock` with full transaction details for the requested historical range.
- Confirm the archive's Devnet genesis identity, retention start, skipped-slot behavior, versioned-transaction support, rate limits, and whether the endpoint is a dedicated archive rather than a standard pruned node.
- Review ownership and upstream ledger ingestion against the Helius stream path before treating it as independent.

References:
- [GetBlock Solana Archive RPC announcement (2025-04-08)](https://getblock.io/blog/solana-archive-nodes-at-getblock/)
- [GetBlock current Solana RPC product page](https://getblock.io/nodes/sol/)

No GetBlock account, API key, endpoint, or contact request was used. No live request was made. **Current disposition remains: no approved Devnet archive provider.**


#### GetBlock catalogue clarification — 2026-12-03

A further check of GetBlock's current product catalogue narrows the candidate finding above:

- Its current Solana RPC API catalogue lists Solana mode as **Full** (not Archive), while listing Mainnet and Devnet network access.
- The current Solana product page's dedicated-node configurator likewise shows a **Full** node type for Solana; it does not expose an Archive choice in the published Solana configuration.
- GetBlock's generic archive-node FAQ and its 2025 Solana Archive announcement are not sufficient to override this chain-specific catalogue.

Sources:
- [GetBlock Solana RPC API catalogue](https://getblock.io/rpc-api/)
- [GetBlock Solana product/configurator](https://getblock.io/nodes/sol/)
- [GetBlock 2025 Solana Archive announcement](https://getblock.io/blog/solana-archive-nodes-at-getblock/)

**Updated disposition: GetBlock is not a currently documented Devnet archive option.** It may only be reconsidered if GetBlock support confirms in writing that a custom Solana Devnet Archive node is available, despite the public catalogue showing Full mode only. Do not request or configure an endpoint on the assumption that its standard Devnet RPC has historical retention.


### Chainstack Devnet archive claim — documentation conflict resolved

A provider-specific review found a material conflict between Chainstack's October 13, 2026 marketing article and its current technical documentation:

- The marketing article says Chainstack serves Solana archive nodes on Mainnet and Devnet and gives a full-ledger `getBlock` example.
- The technical [Solana archive nodes documentation](https://docs.chainstack.com/docs/solana-archive-nodes-the-backbone-of-solanas-data-availability-and-developer-tooling) explains Solana archive access and lists supported methods, but the current [Solana method limits and archive availability page](https://docs.chainstack.com/docs/limits), last modified November 30, 2026, explicitly states: **there are no Solana archive nodes for Devnet**. The same page says its Solana archive-method availability applies only to Mainnet.

**Decision: Chainstack is not approved for Devnet archive corroboration.** The more specific, current technical availability statement overrides the broad marketing wording for this integration decision. A future written support confirmation would need to identify a custom Devnet archive deployment and its actual retention/endpoint contract; absent that, do not provision or allowlist a Chainstack Devnet endpoint as an archive source.

Sources:
- [Chainstack — What is an archive node? (2026-10-13)](https://chainstack.com/what-is-an-archive-node/)
- [Chainstack — Solana archive nodes: data availability & tooling](https://docs.chainstack.com/docs/solana-archive-nodes-the-backbone-of-solanas-data-availability-and-developer-tooling)
- [Chainstack — Throughput guidelines / Solana archive method availability (updated 2026-11-30)](https://docs.chainstack.com/docs/limits)

No Chainstack account, endpoint, credentials, or live RPC request was used. No provider is approved by this finding.


### Streaming response-size enforcement — 2026-12-03

The archive RPC client previously called `response.text()` and checked the byte length only after the complete response had been buffered. That limited JSON parsing size but did **not** enforce a memory bound while receiving an oversized response.

The client now requires a readable response body and incrementally counts each `Uint8Array` chunk before decoding it. If the configured byte ceiling is crossed, it cancels the reader and rejects the response immediately. It does not fall back to `response.text()`, because that fallback cannot enforce a pre-buffering bound. Decoded chunks are joined once after the stream completes.

The unit tests now exercise a chunked response that crosses the byte ceiling and assert that the reader is cancelled, plus malformed JSON, unsuccessful HTTP, and non-streaming response rejection. These are fake-stream tests only; they do not constitute a live provider test or prove a provider's archive completeness. The configured maximum remains capped at 20 MiB, and all trust flags remain false.


### OnFinality Devnet capability clarification — 2026-12-03

A review of OnFinality's current chain-specific pages separates its Devnet RPC offering from its archive claim:

- The dedicated [Solana Devnet RPC page](https://www.onfinality.io/en/networks/solana-devnet) publishes the endpoint `https://solana-devnet.api.onfinality.io/public`, identifies the network as Solana Devnet, and lists API capabilities as **Full**. It documents ordinary Devnet connection and cluster checks, but does not state that Devnet has archive retention or that historical `getBlock` requests are served from an archive.
- The separate [Solana RPC page](https://www.onfinality.io/en/networks/solana) explicitly labels its network reference as **Solana Mainnet** and marks Archive Access as supported there. The same page lists Devnet as supported, but that does not extend the Mainnet archive claim to Devnet.
- Therefore, OnFinality is a valid **Devnet standard-RPC test candidate**, but it is **not an approved Devnet archive corroboration source** on the reviewed public evidence.

Before reconsidering it for archive use, obtain written confirmation that the exact Devnet product/plan supports historical finalized `getBlock` for the selected slot range, `getFirstAvailableBlock` semantics, retention guarantees and gap behavior. Then test a known historical Devnet slot using an operator-provisioned endpoint and preserve redacted request/response evidence. Do not infer archive capability from the word "Full", the presence of `getBlock` in the standard method list, or Mainnet archive support.

No OnFinality account, API key, authenticated endpoint, or live RPC request was used. No endpoint was added to the hostname allowlist, and no provider was approved by this finding.

Sources:
- [OnFinality — Solana Devnet RPC endpoint and API](https://www.onfinality.io/en/networks/solana-devnet)
- [OnFinality — Solana RPC endpoint and API for Mainnet](https://www.onfinality.io/en/networks/sol)


### Additional Devnet RPC capability review — 2026-12-03

The following current provider documentation was reviewed to avoid treating ordinary Devnet RPC method support as archive capability:

| Provider | Public documentation evidence | Disposition for independent Devnet archive corroboration |
|---|---|---|
| OnFinality | Its chain-specific Devnet page publishes `https://solana-devnet.api.onfinality.io/public` and lists API capabilities as **Full**, but does not claim Devnet archive access. Its separate Solana page explicitly identifies **Mainnet**, where Archive Access is marked supported. | **Devnet RPC candidate only; archive not established.** Do not transfer the Mainnet archive claim to Devnet. Ask OnFinality for written Devnet historical-retention confirmation before any archive test. |
| Nodit | Its Solana RPC method reference publishes both Mainnet and Devnet endpoint bases and documents `getFirstAvailableBlock`. The method description says it returns the lowest confirmed block not purged from the ledger. The reviewed page does not advertise a Devnet archive product or a Devnet retention guarantee. | **Devnet RPC candidate only; archive not established.** A method reference and a current lowest-retained-block response do not establish deep historical availability. |
| QuickNode | Its current Solana API overview explicitly lists Mainnet Archive = Yes, Devnet Archive = No, with Devnet pruning of 6,578,505 slots. | **Not an archive candidate for Devnet** under the published product matrix. |
| Official Solana Devnet RPC | Solana's own docs show `getFirstAvailableBlock` against the public Devnet endpoint and explicitly warn that the retention-floor methods do not guarantee every historical method or transaction is available. | **Reference endpoint only**, not independent archive evidence. |

For OnFinality or Nodit to advance beyond candidate status, require written confirmation of Devnet historical finalized `getBlock` availability for the target range, full transaction details and version support, actual retention start, skipped/missing-slot behavior, and operator/data-lineage independence from Helius. Then perform the previously specified read-only test with an operator-provisioned endpoint and preserve redacted request/response evidence. Never treat a `getFirstAvailableBlock` result alone as proof of archive completeness.

Sources:
- [OnFinality — Solana Devnet RPC endpoint and API](https://www.onfinality.io/en/networks/solana-devnet)
- [OnFinality — Solana Mainnet RPC and Archive Access](https://www.onfinality.io/en/networks/solana)
- [Nodit — Solana getFirstAvailableBlock method (Mainnet and Devnet endpoints)](https://developer.nodit.io/en/chains/solana/rpc-api/getfirstavailableblock/)
- [QuickNode — Solana API overview and network archive/pruning matrix](https://www.quicknode.com/docs/solana/api-overview)
- [Solana — Choosing an RPC provider and checking history](https://solana.com/developers/docs/rpc/providers)
- [Solana — getFirstAvailableBlock](https://solana.com/developers/docs/rpc/http/getfirstavailableblock)

No provider account, credential, API key, endpoint secret, or live RPC request was used. No provider was added to the hostname allowlist, and no archive provider is approved by this review.


### Alchemy Devnet archive claim re-check — 2026-12-03

A fresh review of Alchemy's current public Solana pages confirms a Devnet RPC product, but still does not close the Devnet archive gate:

- Alchemy's [Solana Devnet endpoint page](https://www.alchemy.com/rpc/solana-devnet) publishes a Devnet RPC URL and advertises private endpoints with "archive data and more". The page does not explicitly state that the Devnet endpoint's archive service supports historical finalized `getBlock` for arbitrary Devnet slots, nor does it publish a Devnet retention floor or gap policy.
- Alchemy's [Solana archival-data overview](https://www.alchemy.com/overviews/solana-archival-data) documents full block and transaction history and illustrates `getBlock` against the **Mainnet** hostname. That is not sufficient evidence to transfer the capability to Devnet.
- Alchemy's [Solana API FAQ](https://www.alchemy.com/docs/solana-api-faq) describes archival transaction and block history generally, but the reviewed FAQ does not provide a Devnet-specific historical retention commitment.
- Alchemy's separate [Solana Account Archive documentation](https://www.alchemy.com/docs/solana/account-archive) concerns historical account-state methods, with coverage described as beginning in July 2025. It is a distinct product and must not be confused with full-block archival `getBlock` evidence for this comparator.

**Updated disposition: Alchemy remains an unverified Devnet candidate, not an approved archive source.** Before any endpoint is allowlisted, obtain written confirmation for the exact Devnet plan and hostname covering historical finalized `getBlock`, `getFirstAvailableBlock`, full transaction details/versioned transactions, target-slot retention, missing-slot behavior, and operator/data-lineage independence from Helius. Then test a known historical finalized Devnet slot using an operator-provisioned credential and read-only calls only.

No Alchemy account, API key, endpoint secret, or live RPC request was used. No provider was approved, and all trust/completeness flags remain false.


### OrbitFlare Devnet archive lead — 2026-12-03

A new provider lead was identified during the follow-up review of OrbitFlare's current public Solana product pages.

Public documentation currently states:
- The Solana RPC plans page says every plan includes archival data and a Devnet endpoint; the Free and Developer plans also list Devnet gRPC.
- The separate Historical Data page describes Solana historical data as covering Genesis to present, advertises block/transaction history, and links a `getBlock` method reference.
- The RPC plans page describes Devnet endpoint access separately from the historical-data product, but the reviewed public pages do not explicitly state that the advertised archival retention is available on Devnet, nor do they publish a Devnet-specific retention floor, skipped-slot policy, or full historical finalized `getBlock` guarantee.

Sources reviewed:
- https://orbitflare.com/products/rpc-nodes
- https://orbitflare.com/products/historical-data
- https://docs.orbitflare.com/rpc/http/getBlock (the method-reference page was not accessible to this review tool)

**Disposition: OrbitFlare is a promising commercial candidate to ask, not an approved Devnet archive source.** The wording “every plan includes archival data” alongside “a devnet endpoint” is not enough to prove that the archive tier covers Devnet; the historical-data page's Genesis-to-present claim is chain-wide and does not name the cluster. Do not add an OrbitFlare hostname to the allowlist and do not promote source independence from its separate vendor identity.

Before reconsidering OrbitFlare, obtain written confirmation from its support/engineering team for the exact Solana Devnet product and endpoint covering:
1. historical finalized `getBlock` for the target slot range, with `transactionDetails: "full"` and supported transaction versions;
2. `getFirstAvailableBlock` semantics and actual Devnet retention start;
3. skipped/missing-slot and partial-history behavior;
4. whether archival data is served from independent ledger storage on Devnet or only on Mainnet;
5. provider/operator ownership, validator and archive ingestion lineage, replication dependencies, and any relationship to Helius;
6. a reproducible read-only known-historical-slot test with redacted raw request/response evidence.

No OrbitFlare account, API key, endpoint, or live RPC request was used. No hostname was allowlisted, no provider was approved, and all source-independence, provider-completeness, historical-account-state, and overall verification flags remain false. This research does not authorize SDK installation, provider connection, deployment, signing, submission, Mainnet, or live-state changes.


### OrbitFlare documentation follow-up — 2026-12-03

A newer OrbitFlare Help Center article, “Solana Historical Data: What the OrbitFlare Archive Returns” (published four days before this review), makes the provider's general archive claim more concrete: it says historical Solana blocks and transactions extend to genesis on every plan and lists `getBlock`, `getBlocks`, `getFirstAvailableBlock`, and transaction-history methods as archive-backed. It also says historical account state is not provided and must be reconstructed from transactions.

A separate current OrbitFlare help article identifies `devnet.rpc.orbitflare.com` as the Devnet endpoint and says Devnet access is included on every plan. The provider's Free-plan guide separately lists “Archive data since genesis” and “Devnet endpoint” as included features.

This strengthens the case that OrbitFlare has both (a) a Solana archive product and (b) a Devnet RPC endpoint. However, the reviewed public docs still do not explicitly state that the Devnet endpoint is backed by the genesis archive, rather than the archive applying only to Mainnet while Devnet is a separate standard endpoint. The docs also do not state a Devnet-specific retention floor or Devnet historical-slot gap policy. Therefore the disposition remains **candidate only; not approved** until OrbitFlare confirms in writing that historical finalized `getBlock` works on its Devnet endpoint from the required slot range.

Additional sources:
- https://orbitflare.com/help/solana-rpc/solana-historical-data-archive
- https://orbitflare.com/help/getting-started/first-rpc-request
- https://orbitflare.com/help/getting-started/free-solana-rpc-plan

No endpoint request, account signup, credential use, hostname allowlisting, or provider connection was performed. No trust or completeness flag changes.


### OrbitFlare Devnet/archive evidence re-check — 2026-12-04

A fresh review of OrbitFlare's current first-party Help Center pages narrows the remaining question but does not close the archive approval gate.

**Newly confirmed from first-party documentation:**
- The “OrbitFlare Free Plan” guide, updated 2026-12-03, lists both “Archive data since genesis” and a “Devnet endpoint” as included plan features. It also says Devnet gRPC is available on the Free plan.
- The “OrbitFlare Endpoints and Region Codes” guide, updated 2026-12-03, identifies the exact HTTPS Devnet RPC hostname as `devnet.rpc.orbitflare.com` and the Devnet Yellowstone gRPC endpoint separately.
- The “Solana Historical Data: What the OrbitFlare Archive Returns” guide, updated 2026-12-02, says historical Solana data extends to genesis on every plan, read from full archive nodes, and explicitly lists `getBlock`, `getBlocks`, `getBlocksWithLimit`, `getBlockTime`, and `getFirstAvailableBlock` as archive methods. It also says historical account state is not returned by current-account RPC methods and must be reconstructed from transactions.

**Remaining ambiguity — do not approve yet:** these pages establish that OrbitFlare advertises (a) genesis archive data on every plan and (b) a Devnet HTTPS RPC endpoint on every plan. They still do not explicitly say that `devnet.rpc.orbitflare.com` is backed by the advertised genesis archive, nor do they specify Devnet historical finalized `getBlock` coverage, Devnet retention floor, skipped-slot behavior, or the exact archive ingestion/replication lineage. The endpoint list and archive feature list appear on separate documentation pages; their coexistence is not sufficient proof that the Devnet endpoint serves the archive tier.

**Disposition: OrbitFlare remains a stronger candidate, not an approved independent Devnet archive source.** Keep the hostname out of the allowlist. Before reconsideration, obtain written confirmation from OrbitFlare support/engineering for the exact Devnet HTTPS endpoint and target slot range, covering:
1. historical finalized `getBlock` with `transactionDetails: "full"`, `encoding: "json"`, and `maxSupportedTransactionVersion: 1`;
2. `getFirstAvailableBlock` semantics and the actual Devnet archive retention start;
3. skipped/missing slots, unavailable blocks, and partial-history behavior;
4. whether Devnet is served from the same genesis archive tier or a separately pruned Devnet node;
5. archive operator, validator, ingestion, storage, and replication lineage, including any shared upstream dependencies with Helius;
6. a reproducible read-only known-historical-slot test with redacted raw request/response evidence, after the documentation and lineage gates are met.

Sources reviewed (first-party OrbitFlare):
- https://orbitflare.com/help/getting-started/free-solana-rpc-plan
- https://orbitflare.com/help/getting-started/orbitflare-endpoints-region-codes
- https://api.orbitflare.com/help/solana-rpc/solana-historical-data-archive

No account was created, no API key was requested or used, no endpoint was contacted, no DNS allowlist was changed, and no provider was approved. All source-independence, provider-completeness, historical-account-state, and overall verification flags remain false. This research does not authorize SDK installation, provider connection, deployment, signing, submission, Mainnet, or live-state changes.


## Full-block comparison requires an unfiltered transaction stream — 2026-12-04

The comparator compares a stream list against the archive's **entire** ordered block transaction list. Therefore its stream input is eligible only when the exact LaserStream transaction subscription is configured to include every transaction, including vote and failed transactions. Optional Yellowstone `vote: false` and `failed: false` selectors exclude those categories; account/signature filters can also narrow delivery. Such a filtered stream is not a valid full-block comparison input, even if the subset it delivered matches some archive entries. For full-block comparison, leave vote/failed selectors unset and avoid narrowing transaction filters; record and review the exact effective subscription request.

The pipeline's test request fixture was corrected to omit the `vote: false` and `failed: false` exclusions. This only makes the fixture represent an unfiltered request shape. No live provider subscription has been made, and no provider-completeness claim is made. The adapter still accepts caller-supplied filters and the archive comparator is not wired into the live pipeline; production use remains blocked until exact provider filter semantics and delivery completeness are independently established.


## Reject unrecognized persisted transaction identities — 2026-12-04

Persisted finalized-slot extraction now reads every transaction observation recorded for the requested stream epoch and slot, then rejects any row whose identity scheme is not the pinned Helius LaserStream v2 transaction scheme. Previously the SQL query selected only the expected scheme, which could silently omit unexpected transaction rows from the comparison input. A regression test inserts an additional transaction row with a different identity scheme and verifies that corroboration fails before contacting the archive source.

This is a fail-closed storage-contract check only. It does not establish that the provider delivered every transaction, authenticate an archive operator, or promote source independence, provider completeness, historical account state, or overall verification. No live archive RPC was called.
