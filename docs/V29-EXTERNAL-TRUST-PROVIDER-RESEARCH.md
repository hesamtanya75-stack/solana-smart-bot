# V29 External Trust Provider Research — 2026-12-19

## Decision summary

This research narrows the provider choices but does **not** approve a production trust root or authorize signing, submission, Mainnet use, or deployment.

| Gate | Research outcome | Current disposition |
|---|---|---|
| Program manifest / instruction allowlist | Jupiter Swap API V2 is the current documented API. Its build path returns raw instruction groups and address lookup tables; the program-ID-to-label endpoint is a discovery aid, not a semantic authorization policy. Legacy Jupiter V6 IDL material exists, but must not be silently treated as the complete/current V2 ABI. | **BLOCKED** — no production program or instruction variant approved. |
| Trusted time | Cloudflare Roughtime, roughtime.se, int08h, time.txryan.com, and SIDN Labs TimeNL are five candidates for the exact-three-source V2 contract. Two operators clearly publish RFC 10049 v1 endpoints with TCP support: time.txryan.com:5319 and rough.time.nl:5319. int08h is a provisional third v1 candidate: Roughenough 2.2.0 implements RFC 10049 and its client examples target roughtime.int08h.com:5319, but the public service's published root key and historical endpoint refer to port 2002; the current docs describe a UDP server, while this repository's transport is TCP-only. Its exact public endpoint, root-key binding, and TCP availability therefore remain unconfirmed. The remaining candidates advertise draft or unspecified IETF revisions. The two confirmed TCP-compatible candidates are documented by their operators, but their live operation, key control, and operational independence are not yet proven; a separate gateway must qualify three compatible providers before issuing this project's nonce-bound Ed25519 attestation. | **DESIGN SELECTED; NOT PROVISIONED** — gateway, key custody, and runtime verification remain outstanding. |
| RPC independence | Helius and Alchemy are the preferred commercial candidates to qualify as separate operators; QuickNode is an alternative third candidate. Public company/product pages establish separate vendor identities and describe their own infrastructure, but do not prove the absence of shared upstreams, resellers, or subcontracted infrastructure. | **BLOCKED** — require provider-specific written ownership/upstream evidence before treating a pair as independent. |

## 1. Program manifest and instruction allowlist

### Current official integration surface

- Jupiter's current Swap API documentation identifies Swap API V2 at `https://api.jup.ag/swap/v2`.
- The V2 `/build` path returns raw instruction groups (compute budget, setup, swap, cleanup, other instructions) and address lookup tables for integrators to compose and submit using their own RPC.
- Jupiter's `/program-id-to-label` endpoint maps program IDs to labels. A label is not proof of ABI, account semantics, CPI behavior, or safety.
- Jupiter's older V1 common-errors page links the Jupiter Swap V6 IDL and identifies the legacy program address `JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4`. That legacy reference is useful for historical identification only; do not assume it is a complete V2 manifest or approve it without confirming the current deployed program, version, IDL, and upgrade authority.
- Solana's official program deployment documentation explains that upgradeable programs can change while retaining their Program ID. A manifest therefore needs deployment/ProgramData identity, upgrade-authority status, and reviewed version/hash—not only a base58 address.

### Required manifest format

Each approved entry must be reviewed and versioned with at least:

- cluster (Mainnet/Devnet) and exact program ID;
- official source URL, source commit/tag, IDL/ABI digest, and review date;
- on-chain executable/program-data account and loader;
- upgrade authority and explicit policy for mutable vs immutable deployments;
- instruction discriminator/variant and exact data schema;
- ordered account-role schema, signer/writable constraints, owner/mint/token-program constraints, and amount/slippage invariants;
- permitted address lookup tables and their resolved addresses;
- CPI/inner-instruction policy, including all reachable downstream programs;
- positive and adversarial negative fixtures tied to the reviewed ABI version.

### Fail-closed disposition

Do not create a production allowlist from a Jupiter quote, a program label, a sample transaction, or a caller-provided list. The route may include DEX programs and token/account-management instructions beyond the Jupiter router. Unknown programs, unreviewed variants, unresolved lookup-table indexes, unexpected signers/accounts, and unsupported CPI paths must reject. The existing caller-supplied `expected.allowedProgramIds` remains input validation only and must never authorize a signer.

**Implementation gate:** first obtain a canonical, versioned V2 transaction/IDL contract from Jupiter for the exact integration path, then independently verify every program and deployed version on-chain. Until that evidence exists, keep the production manifest empty and execution unsigned-only.

## 2. Independent trusted-time gateway

### Three-source contract selected — not provisioned or production-approved

The V2 contract and local tests require exactly three distinct operator identities. Current documentation identifies five plausible candidates; two publish explicit RFC 10049 v1 endpoints, while the other three remain protocol-version-incompatible or unconfirmed for the current parser. This is documentation-level evidence only; it does not prove live reachability or operational independence:

1. **Cloudflare Roughtime** — `roughtime.cloudflare.com:2003`; documented root key `0GD7c3yP8xEc4Zl2zeuN2SlLvDVVocjsPSL8/Rl/7zg=`. Cloudflare describes an anycast service, marks it beta, and warns its root key may change. Its ecosystem page says its IETF implementation is draft-08.
2. **roughtime.se** — `roughtime.se:2002`; root key `S3AzfZJ5CjSdkJ21ZJGbxqdYP/SoE8fXKY0+aicsehI=`. The Cloudflare ecosystem describes it as a stratum-1 service hosted by STUPI AB in Stockholm and directly connected to atomic clocks. Its operator site and DNS TXT record are the stated key-publication locations.
3. **int08h (provisional RFC 10049 candidate; not yet usable by this TCP-only adapter)** — the operator's current Roughenough 2.2.0 documentation identifies the implementation as RFC 10049, says the server answers only version 1, and gives `roughtime.int08h.com:5319` in its client examples. The same documentation describes the server as UDP-based. The Cloudflare ecosystem and the operator's 2018 public-server post publish the long-term key `AW5uAoTSTDfG5NfY1bTh08GUnOqlRb+HVhbJ3ODJvsE=` for the historical `:2002` service. No source currently binds that published key to the `:5319` service, and no source confirms TCP on that endpoint. The old operator post identifies a Google Compute Engine instance synchronized from Google's public NTP; the ecosystem later describes DigitalOcean NYC hosting and multiple public NTP upstreams. Resolve endpoint/key mapping, transport support, and hosting/upstream discrepancies directly with the operator before relying on this candidate.
4. **time.txryan.com** — `time.txryan.com:5319` explicitly advertises RFC 10049 version 1; the operator publishes root key `iBVjxg/1j7y1+kQUTBYdTabxCppesU/07D4PMDJk2WA=`. The operator site describes a stratum-2 service on OVH infrastructure in Quebec, with GNSS and national-metrology upstreams (NIST/NRC), and says no uptime or accuracy guarantee is offered. Port `2002` is a separate Flex endpoint for drafts/Google Roughtime; use port `5319` for the v1 parser.
5. **SIDN Labs TimeNL** — `rough.time.nl:5319` explicitly advertises RFC 10049 version 1 over both TCP and UDP. Its operator page publishes the Ed25519 root key `v2CievhgKsxzlWPwIkYFUXeA51Akhkv5uhJCj1/kbiY=` and identifies the implementation as `tannerryan/roughtime v1.28.0`. The page describes four TimeNL stratum-1 NTS servers with Galileo/GPS, DCF77/rubidium holdover, and UTC(VSL) atomic-clock references, but explicitly labels the Roughtime service experimental and says to use it at one's own risk. SIDN Labs describes itself as SIDN's research and development team. This is a second documented v1 candidate, not an approval: its exact Roughtime host placement, signing-key custody, live reachability, and independence from the txryan operator/upstreams still require direct qualification.

**Key-attribution correction:** the earlier evidence pack assigned `iBVjxg/1j7y1+kQUTBYdTabxCppesU/07D4PMDJk2WA=` to int08h. The current Cloudflare ecosystem and the operator's own site associate that key with `time.txryan.com`; int08h has the distinct `AW5u...` key above. Do not provision the earlier int08h key.

The protocol versions and transports must not be conflated. Cloudflare's ecosystem documents draft-08 support; roughtime.se's operator site identifies draft-15; int08h's current Roughenough software implements RFC 10049 v1, but its public endpoint/key mapping and TCP availability are unconfirmed. `time.txryan.com:5319` and `rough.time.nl:5319` explicitly support RFC 10049 version 1 over TCP; the txryan port 2002 is a separate Flex endpoint for drafts/Google Roughtime. RFC 10049 (published October 2026) is Experimental, not Internet Standards Track. For the repository's current TCP adapter, only two operator-documented v1/TCP endpoints are qualified at the documentation level. Do not count int08h toward the three-source quorum until its operator confirms the exact public endpoint, matching root key, and TCP support (or a separately reviewed UDP adapter is implemented), and a live response verifies successfully.

**RFC 10049 v1 code status:** the repository now contains `roughtime-rfc10049-v1.js`, a pure packet/request builder and verifier for version 1. It checks packet/message framing, canonical tag ordering and offsets, request `SRV` pin, response nonce and type, root-signed delegation, online response signature, delegated-key validity interval, Merkle inclusion proof, nonzero bounded radius, safe timestamp interval, and response-not-larger-than-request. Its two-round sequence verifier validates six ordered probes across three distinct operator labels and three distinct pinned root public keys, response-derived nonce chaining, unique 32-byte random values, stable operator roots/order across rounds, and RFC causal-time ordering. The distinct-root check prevents three labels from reusing one key, but it does not independently prove that the key owners are separate legal or operational entities. Synthetic Ed25519 fixtures test valid and malformed cases. This is not a live Roughtime test or a complete gateway: it does not implement draft-08/draft-15 compatibility, UDP/TCP transport, live provider reachability/ownership checks, or conversion of the six verified samples into a reviewed production V2 quorum attestation.

The gateway must run outside the bot Worker's Cloudflare account/runtime trust boundary. It must obtain fresh nonces, validate each server's protocol response, verify response signatures and delegation chains against separately pinned operator roots, and verify the three uncertainty intervals intersect. It must reject missing, duplicate, stale, malformed, unverified, or disagreeing sources. A boolean `verified: true` assertion is not a substitute for cryptographic verification.

The gateway then returns the V2 contract:
- exact echoed 256-bit request nonce;
- integer Unix timestamp in milliseconds derived from the three-way interval intersection;
- bounded uncertainty in milliseconds;
- exactly three distinct, sorted source-operator IDs;
- Ed25519 signature over the canonical V2 payload, including domain/version, key ID, nonce, timestamp, uncertainty, and all three operator IDs.

The gateway signing private key must remain in its own KMS/HSM or protected secret store. Only the corresponding 32-byte public key is pinned in Worker configuration. Key rotation requires an explicit reviewed overlap/rollover procedure; never place private material in Git, Worker plaintext environment variables, logs, or test fixtures.

### Important limitations and evidence gaps

- The exact-head CI includes a live, nonce-bound RFC 10049 v1 cryptographic probe of the single `roughtime.gnpk.zip` candidate. At the recorded successful run, all four advertised transport/port combinations (UDP/TCP on 5319/2002) verified against the candidate root key. This proves only that those responses validated under that pinned candidate key at probe time; it does not prove operator key custody, clock provenance, legal/operational independence, or a three-operator quorum. The other provider research remains documentation-level evidence, and no production gateway or provider quorum has been provisioned.
- SIDN Labs TimeNL labels its Roughtime service experimental and disclaims warranty; its published time-source details concern the TimeNL NTS pool and do not, by themselves, prove the exact Roughtime instance's clock feed.
- Independence of all three operators, including shared upstream clocks, hosting, routing, or operational control, has not been proven; public ecosystem descriptions are not an independent audit.
- Cloudflare's service is beta and its root key can change; every root key must be re-confirmed from the operator's current publication before pinning.
- Cloudflare's reference client supports draft-08 and draft-11 and carries a "do not use in production software" notice. It is not an approved production gateway implementation; RFC 10049 version 1 requires separate compatibility verification.
- The evidence pack notes Cloudflare Workers cannot send UDP; a separate relay may transport packets, but cryptographic verification and trust decisions must remain inside the trusted gateway, not in an untrusted relay.
- Roughtime is rough-time evidence, not a precision clock. Preserve source uncertainty and fail closed when it exceeds the reviewed bound.

### Runtime acceptance tests

- all three upstream signatures, delegations, protocol versions, and pinned root keys validated;
- operator ownership and infrastructure independence documented for the exact endpoints;
- nonce freshness, request/response binding, replay rejection, and no-store behavior;
- three-way uncertainty interval intersection and reviewed maximum disagreement;
- stale, future, excessive-uncertainty, source-disagreement, wrong-key, malformed-packet, timeout, and any single-provider outage all fail closed;
- gateway KMS key inaccessible to Worker and repository;
- gateway-host outage and key rotation tested;
- Worker and Durable Object watermark checks pass across restart/replay tests.

**Provisioning status:** no gateway has been deployed, no keypair has been generated, no provider has been approved as an independent production operator, and no Worker secret/binding has been changed.

## 3. RPC provider identity and independence

### Preferred candidates to qualify

- **Helius** — Solana-focused operator; its public materials describe RPC nodes, validator operations, and its own infrastructure.
- **Alchemy** — separate blockchain infrastructure company; its public Solana materials describe purpose-built Solana RPC/streaming infrastructure.
- **QuickNode** — alternative candidate; its public materials describe itself as an infrastructure operator running its stack.

These public materials support treating the vendors as separate commercial operators for procurement discovery. They do **not** establish that two specific endpoints have independent physical nodes, cloud accounts, upstream validator feeds, data vendors, routing layers, or subcontractors.

### Required evidence before a pair can be trusted

Obtain from each selected provider, in writing and tied to the exact service/plan/endpoint:

- legal operating entity and confirmation it directly operates the endpoint;
- whether the endpoint is first-party infrastructure, reseller, proxy, or white-label;
- node ownership/operation model and upstream validator/data dependencies;
- cloud/region/account and control-plane dependencies relevant to correlated failure;
- whether any shared third-party RPC, validator, archive database, or routing provider is used by the other selected endpoint;
- incident/status history and contractual service/SLA identity;
- endpoint-to-provider binding and rotation notice process.

Then bind reviewed provider identities to immutable server-side configuration. A caller must not be able to claim that an arbitrary hostname belongs to a trusted provider. Distinct hostnames remain a necessary hygiene check, not proof of independence.

### Candidate recommendation

Start qualification with **Helius + Alchemy** and keep **QuickNode** as a replacement/third-party candidate if either vendor cannot provide adequate upstream-independence evidence. Do not mark this pair independent based only on their public marketing pages. Do not use the public Solana endpoints or PublicNode as the second independent corroborator unless their operator/upstream identity is separately established. Public/fallback RPC endpoints may remain read-only availability fallbacks, but must not count as independent corroboration.

### Runtime acceptance tests

- pinned provider identity and exact endpoint binding;
- reject aliases, redirects, shared provider IDs, unknown endpoints, and configuration drift;
- compare finalized status, slot, and canonical transaction metadata;
- disagreements, stale data, outage, malformed data, and partial responses leave orders uncertain and do not advance terminal state;
- provider identity changes require explicit review and a new evidence record.

## Sources

### Solana and Jupiter
- Solana Program Deployment: https://solana.com/developers/docs/core/programs/program-deployment
- Solana Programs overview: https://solana.com/developers/docs/core/programs
- Jupiter Swap API V2 documentation: https://developers.jup.ag/docs/swap
- Jupiter Swap V2 program-ID-to-label reference: https://developers.jup.ag/docs/api-reference/swap/program-id-to-label
- Jupiter legacy V1 common errors / V6 IDL reference: https://developers.jup.ag/docs/swap/v1/common-errors
- Jupiter official docs repository (Swap API V2 contract): https://github.com/jup-ag/docs/blob/main/swap/index.mdx

### Trusted time
- SIDN Labs TimeNL Roughtime endpoint, root key, protocol version, and operator caveat: https://nts.time.nl/
- int08h Roughenough 2.2.0 RFC 10049 implementation and endpoint example: https://github.com/int08h/roughenough
- int08h historical public-server endpoint and root-key publication (port 2002): https://int08h.com/post/public-roughtime-server/
- int08h public Roughtime server's older port/key publication: https://int08h.com/post/public-roughtime-server/
- SIDN Labs organizational description: https://www.sidnlabs.nl/en/about-sidnlabs
- Cloudflare Time Services: https://www.cloudflare.com/time/
- Cloudflare Roughtime configuration and pinned key: https://developers.cloudflare.com/time-services/roughtime/recipes/
- Cloudflare Roughtime usage: https://developers.cloudflare.com/time-services/roughtime/usage/
- int08h Roughtime ecosystem entry: https://github.com/cloudflare/roughtime/blob/master/ecosystem.md
- IETF RFC 10049 (Roughtime): https://www.rfc-editor.org/rfc/rfc10049.html
- IETF RFC 8915 (NTS): https://www.rfc-editor.org/rfc/rfc8915.html

### RPC candidates
- Helius company and infrastructure: https://www.helius.dev/about
- Helius Trust Center: https://security.helius.dev/
- Alchemy company: https://www.alchemy.com/company
- Alchemy Solana infrastructure: https://www.alchemy.com/solana
- QuickNode company and infrastructure: https://www.quicknode.com/about

## Safety status

- PR remains Draft/Open and unmerged.
- No production deployment.
- No Mainnet trading, signing, or transaction submission.
- No Cloudflare namespace, KV, Durable Object binding, secret, or live-state changes.
- No live-state migration or inspection.
- No real gateway, provider credentials, or signing key provisioned.


## 2A. Gateway-side three-source interval policy — implemented, verifier still outstanding

A pure gateway-side policy module now accepts exactly three upstream time samples only after the caller's Roughtime verifier has authenticated each response against a separately pinned operator root. It rejects unverified samples, duplicate operator identities, malformed timestamps/uncertainties, uncertainty above 10 seconds, and non-overlapping three-way intervals. For overlapping intervals it returns the midpoint and the half-width uncertainty of the intersection.

**Critical boundary:** `trusted-time-quorum-policy.js` does not parse Roughtime packets and does not verify signatures, root delegations, or operator identity. Its `verified: true` input is an internal assertion from the future cryptographic verifier, not proof by itself. Do not expose this helper to untrusted callers or treat its unit tests as evidence that either upstream is authenticated.

The Worker now uses the V2 nonce-bound Ed25519 attestation contract, including bounded uncertainty and all three source identities, and advances the coordinator's V2 interval watermark. This is runtime integration of the gateway assertion only; it does not authenticate upstream Roughtime packets or establish operator independence. The external gateway must not discard interval uncertainty when producing an attestation.

### Quorum policy tests

The V29 workflow now runs `tests/trusted-time-quorum-policy.test.mjs` for both push and pull-request changes. These tests validate interval arithmetic and fail-closed policy behavior only; they do not constitute end-to-end Roughtime cryptographic verification or gateway provisioning.


## 2B. V2 signed evidence contract — implemented as isolated verifier primitive

The branch now contains `trusted-time-attestation-v2.js` and its unit tests. The canonical Ed25519 payload binds the domain/version, key ID, request nonce, timestamp, bounded uncertainty, and three distinct sorted source-operator IDs. Verification requires an expected key ID and a public key supplied from trusted out-of-band pinning configuration; a self-supplied key or an unpinned key ID is rejected.

**Scope boundary:** the V2 client and coordinator path are now wired into the Worker policy path, with no V1 downgrade. V2 still does not fetch or parse upstream Roughtime packets, validate upstream signatures/root delegations, prove operator independence, manage production key rotation, or provision an external gateway. The client verifies the gateway's signed payload against deployment-provided pinned configuration; a passing unit test proves only this contract behavior, not upstream time authenticity.

Before V2 can be treated as a production trust gate, implement and test a protocol-version-aware Roughtime packet parser and upstream fetch path inside the external gateway; bind the gateway key ID and public key to deployment-controlled configuration; add freshness checks over the full uncertainty interval, replay/nonce handling, and a reviewed key-rotation policy; and connect only after all three upstream roots, delegations, and operator identities have been independently verified. The Worker-side V2 gateway client is integrated, but the upstream Roughtime verifier and production gateway remain absent, so the trusted-time production gate remains blocked.

## 2C. RFC 10049 transport clarification and int08h qualification update — 2026-12-19

The final RFC 10049 text explicitly permits Roughtime packets over UDP datagrams or TCP streams. Section 5 says servers SHOULD support both transports; it does not make a UDP-only implementation protocol-invalid. IANA registered the Roughtime service on port 5319 for both TCP and UDP. Therefore, the earlier shorthand that int08h is "protocol-version-incompatible" must not be read as a protocol violation: its current documented UDP-only server is potentially RFC 10049 v1 compatible, but it is not compatible with this repository's current TCP-only transport adapter.

Updated int08h disposition:
- RFC 10049 v1 implementation: documented by the current Roughenough project.
- Client example endpoint `roughtime.int08h.com:5319`: documented, but the operator documentation describes UDP server transport.
- Historical root key `AW5uAoTSTDfG5NfY1bTh08GUnOqlRb+HVhbJ3ODJvsE=`: documented for the historical public service on port 2002; no reviewed evidence binds it to the current :5319 endpoint.
- Current TCP adapter compatibility: not established.
- A UDP adapter could be considered as a separately reviewed implementation path, but adding it does not resolve endpoint-to-key attribution, live reachability, operator ownership, or upstream independence.

**Decision remains BLOCKED / NOT QUALIFIED.** Do not add int08h to the exact-three-source quorum, pin its historical key to :5319, or treat an unverified UDP response as trusted time. Qualification requires the operator to confirm the deployed endpoint, supported transport(s), and the exact long-term root key for each endpoint; then perform fresh-nonce live response verification and independently assess operator/key custody and upstream dependencies.

The RFC's transport requirements and IANA registration are documented at:
- https://www.rfc-editor.org/rfc/rfc10049.html (Section 5 and Section 12.1)
- https://www.iana.org/assignments/service-names-port-numbers/

This is a documentation correction only. No network probe, live Roughtime request, UDP adapter implementation, provider approval, production key pinning, gateway provisioning, or runtime configuration change was performed.

## 2D. Cloudflare Roughtime-2 — third-source documentary candidate — 2026-12-19

A stronger third-source candidate is now documented by Cloudflare itself (not merely an aggregator):

- Operator: Cloudflare, via its official Time Services documentation.
- Endpoint: `roughtime.cloudflare.com:2003`.
- Transport: UDP only in the published client configuration.
- Public key (Ed25519): `0GD7c3yP8xEc4Zl2zeuN2SlLvDVVocjsPSL8/Rl/7zg=`.
- Cloudflare's usage documentation explicitly supplies the endpoint and matching key and shows a client invocation that uses that key. It also states the service is in beta and the root public key may change.
- Cloudflare's official ecosystem configuration independently lists the same endpoint/key.
- This is a different named service/operator from time.txryan.com and SIDN Labs TimeNL. Cloudflare documents its service as using its anycast network.

Evidence:
- Cloudflare usage docs: https://developers.cloudflare.com/time-services/roughtime/usage/
- Cloudflare Roughtime docs: https://developers.cloudflare.com/time-services/roughtime/
- Cloudflare official ecosystem config: https://github.com/cloudflare/roughtime/blob/master/ecosystem.json.go
- Cloudflare service overview: https://www.cloudflare.com/en-gb/time/

Assessment:
- Operator identity and endpoint/key association: DOCUMENTED by the operator; independent external ownership audit/key-custody attestation not obtained.
- RFC 10049 v1 profile: Cloudflare's current docs identify the service as Roughtime; verify actual on-wire v1 response in a live test before marking runtime verified.
- Transport fit: UDP-only in official configuration. RFC 10049 supports UDP and TCP and recommends servers support both, so UDP-only is not an RFC violation. It does not work with this branch's current TCP-only adapter without a separately reviewed UDP transport implementation.
- Live reachability, fresh-nonce response, delegated certificate chain, signature, Merkle inclusion proof, timestamp/radius bounds, and key-rotation behavior: NOT TESTED in this documentation review.

**Disposition: DOCUMENTED THIRD-SOURCE CANDIDATE; NOT LIVE-VERIFIED; NOT YET APPROVED FOR THE GATEWAY.** Do not count it as an operationally verified quorum source until the UDP adapter (or operator-confirmed TCP endpoint) is reviewed and a live cryptographic verification is recorded. Because Cloudflare labels the service beta and warns that its root key may change, production pinning must include an authenticated key-update/rotation process and fail-closed behavior.

No live probe was run and no runtime, manifest, allowlist, key pin, secret, Cloudflare resource, or Mainnet setting was changed.

## 2E. Cloudflare Workers outbound UDP capability gate — 2026-12-19

Reviewed the V29 branch runtime and the current official Cloudflare Workers protocol/socket documentation.

**Runtime finding (official Cloudflare documentation, updated 2026-12-16):**
- Workers support outbound TCP sockets through `connect()` / `cloudflare:sockets`.
- Workers do **not** support outbound UDP sockets.
- UDP is supported only for inbound UDP flows delivered through a Spectrum application to a Worker's `connect()` handler; the Worker can reply on that same inbound flow. This does not let the Worker initiate a UDP request to an arbitrary Roughtime server.
- Service-binding forwarding also supports TCP only; UDP payloads can be passed to another Worker/DO over RPC, but that does not create an outbound UDP socket.

Official references:
- https://developers.cloudflare.com/workers/reference/protocols/
- https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/
- https://developers.cloudflare.com/workers/runtime-apis/handlers/connect/

**Impact on V29:**
- The existing `roughtime-rfc10049-tcp-transport.js` correctly accepts an injected TCP connector, which is compatible with the Workers outbound TCP API.
- Cloudflare Roughtime at `roughtime.cloudflare.com:2003` is documented as UDP-only. A UDP adapter implemented inside this Worker cannot reach it because the runtime has no outbound UDP API.
- Therefore Cloudflare Roughtime remains a documentary candidate only; do not attempt a fake UDP-to-TCP shim, use HTTP timestamp substitution, or route through an unverified proxy.
- A future path would require either (a) an independently documented third Roughtime operator that accepts TCP and can be contacted through Workers outbound TCP, or (b) a separately operated external UDP-capable verifier/gateway with its own independently pinned source roots, fresh-nonce handling, full RFC 10049 verification, operator attribution, signed attestation, and end-to-end review. Option (b) adds another trust boundary and is not approved by this note.

**Disposition:** No UDP adapter should be added to the Worker. Keep the current fail-closed policy and do not count Cloudflare as a live operational quorum source. The current branch's TCP adapter remains the viable in-Worker transport path.

No runtime code, bindings, secrets, Cloudflare resources, production settings, signing/submission settings, or Mainnet configuration were changed. No live Roughtime network probe was performed.

## 2F. Additional operator candidates reviewed — roughtime.se and SturdyStatistics — 2026-12-19

A further candidate sweep found two separately operated services. Neither currently qualifies as the third V29 in-Worker RFC 10049 v1/TCP source.

### roughtime.se / STUPI AB
- Current operator page says the service is hosted by STUPI AB and directly connected to atomic clocks tracking UTC.
- Published endpoint: `roughtime.se:2002`.
- Published long-term key: `S3AzfZJ5CjSdkJ21ZJGbxqdYP/SoE8fXKY0+aicsehI=`; the operator says the key is also published as a DNS TXT record.
- The operator page identifies the implementation as Roughtime draft-15, not RFC 10049 version 1.
- Cloudflare's current ecosystem list advertises this endpoint as UDP only.
- Disposition: potentially valuable independent operator and time-source candidate, but protocol version and transport do not match the current V29 verifier/Worker TCP adapter. Do not pin or count it for the v1 quorum until the operator publishes RFC 10049 v1, a TCP endpoint, and the current root key/endpoint association for that deployment.

### SturdyStatistics RoughTime
- Operator page says it is operated by SturdyStatistics for community synchronization, timestamping, and testing.
- Endpoint: `roughtime.sturdystatistics.com:2002`.
- Published key: `NqIjwLopQn6yQChtE21Mb97dAbAPe5UOuTa0tOakgD8=`; the operator page instructs users to verify it via DNS TXT.
- Published protocol is UDP and the live example identifies Revision 15 (`0x8000000c`), not RFC 10049 v1.
- Disposition: a distinct documentary operator candidate, but not compatible with the current V29 RFC 10049 v1/TCP path. No pinning or quorum credit.

Primary operator references:
- roughtime.se: https://roughtime.se/
- SturdyStatistics: https://roughtime.sturdystatistics.com/
- Cloudflare ecosystem inventory: https://github.com/cloudflare/roughtime/blob/master/ecosystem.json

### Current conclusion
The candidate pool now includes additional named operators, but no third source has been established that simultaneously meets all V29 gates: RFC 10049 v1 on wire, outbound TCP reachable from Workers, current operator-published root key bound to that endpoint, fresh-nonce live cryptographic verification, and operator independence. The exact three-source quorum remains BLOCKED. Do not downgrade protocol checks, silently reinterpret draft versions as v1, or treat UDP endpoints as TCP.

No live network probe was performed. No root keys were pinned, no allowlist/manifest/gateway configuration was changed, and no runtime or infrastructure resource was touched.

## 2G. gnpk.zip / roughtime.gnpk.zip — RFC 10049 v1 TCP candidate — 2026-12-19

The current public Roughtime ecosystem inventory maintained in the `tannerryan/roughtime` project lists a materially better candidate than the UDP-only and draft-profile services:

- Endpoint: `roughtime.gnpk.zip:5319`
- Listed version: `1` (RFC 10049 v1)
- Listed Ed25519 public key: `nfvS0Ds8q3bSIgwDmnNn+xPUj68K5W4upHuJIJ/QrSM=`
- Listed transports: both UDP and TCP.
- The same ecosystem inventory lists the current TimeNL service as UDP-only, and the existing time.txryan endpoint separately with its own TCP entry. The candidate is therefore a distinct endpoint and is advertised as RFC 10049 v1/TCP.

Operator attribution evidence found:
- PeeringDB identifies AS218248 as "GavinPhratsachack", organization Gavin Phratsachack, with company website `https://gnpk.zip`; technical and abuse contacts are published under the same domain.
- This suggests a separately administered network/domain from the TXRyan/OVH and SIDN/TimeNL operators. It is not, by itself, an independent audit of the Roughtime daemon, key custody, or time-source upstream.
- The public ecosystem list is maintained by a third-party Roughtime implementation project, not the candidate operator. A direct operator-authored endpoint/key statement was not located in this review.

Evidence:
- Maintained ecosystem inventory: https://github.com/tannerryan/roughtime/blob/main/ecosystem.json
- Relevant inventory entry (version/key/UDP+TCP): https://github.com/tannerryan/roughtime/blob/main/ecosystem.json
- PeeringDB operator/network record: https://www.peeringdb.com/asn/218248
- Operator domain: https://gnpk.zip/

**Historical disposition at the time of the original research: PRIORITY RFC 10049 v1/TCP CANDIDATE — DOCUMENTED IN THIRD-PARTY ECOSYSTEM INVENTORY; OPERATOR KEY ATTESTATION AND LIVE VERIFICATION PENDING.** The later V29 CI live probe is recorded in section 2H; it verifies endpoint behavior for the tested key, not operator key custody or trust-root provenance.

This candidate is now the best next endpoint to qualify through the existing TCP transport. Before adding it to any trusted manifest, obtain operator confirmation of (1) endpoint and transport, (2) exact current root public key and authenticated rotation process, (3) protocol version 1, (4) time-source/upstream, and (5) operational contact/incident process. Then perform a fresh-nonce live request and validate the full RFC 10049 v1 chain, signatures, Merkle inclusion proof, timestamp/radius bounds, and retry behavior. Verify operator independence from TXRyan and SIDN rather than assuming that separate DNS names imply independent upstreams.

At the time of this original research entry, no live network probe had been performed. A later V29 CI run performed the endpoint probe; see section 2H for its scope and limitations. Do not pin this key or count this server in the trusted quorum. Keep the Program Manifest/Instruction Allowlist empty. No runtime, secret, Cloudflare resource, signing, submission, Mainnet, merge, or production deployment change was made.


## 2H. GNPK operator, NTP provenance, hosting, and trust-root review — 2026-12-19

This review records additional documentary findings supplied for the GNPK candidate. These findings refine operator attribution but do not qualify GNPK as an authenticated time authority.

### NTP/time-source provenance — NOT ESTABLISHED

- The related `ntp.gnpk.zip` service is reported as NTP Stratum 2. Stratum 2 means it synchronizes from one or more upstream NTP sources; it does **not** by itself prove that the upstream lacks GPS or an atomic-clock reference.
- The public `gnpk.zip/ntp` page does not identify the upstream servers or publish sufficient Stratum/provenance detail to trace the chain to UTC.
- No operator statement or technical evidence currently establishes which clock source feeds `roughtime.gnpk.zip`.
- It is unknown whether the Roughtime service and NTP service share a VM, host, upstream, or reference clock. Any such relationship is a hypothesis until the operator confirms it.

**Disposition:** NTP Stratum 2 is contextual evidence only. It is not proof of a primary time source, and it is not proof that the Roughtime service uses the same source.

### Operator identity — GOOD DOCUMENTARY EVIDENCE, NOT A CUSTODY AUDIT

- The `gnpk.zip` website identifies itself as the personal website of Gavin Phratsachack and associates him with network AS218248 in Minnesota.
- A separate public GitLab Alpine request reportedly lists Gavin Phratsachack as maintainer with `me@gnpk.zip`, linking the name and domain.
- The GitHub profile `gncnpk` reportedly identifies Minnesota and `gc-p.zip`; it does not independently establish control of `gnpk.zip`.

**Disposition:** The supplied evidence supports a reasonable operator-identity association. It does not prove that the named person exclusively controls the Roughtime signing key, host, clock source, or operational process.

### Hosting attribution — PARTIAL

- The related `ntp.gnpk.zip` service is reported on a VPS in Düsseldorf, Germany, associated with AS218248.
- A public-ntp-servers PR discussion reportedly says the observed IP addresses originate in AS34872 rather than AS218248. The hosting company's full legal identity was not established.
- No service-specific hosting evidence has been established for `roughtime.gnpk.zip`; NTP hosting observations must not be silently transferred to the Roughtime endpoint.

**Disposition:** Hosting attribution remains partial and applies only to the evidence scope stated. It does not establish Roughtime host identity, isolation, or independence.

### Root key and delegation — NOT ESTABLISHED

- No operator-authored GNPK documentation was found publishing the current Roughtime root key or a certificate/delegation chain.
- The public `tannerryan/roughtime` ecosystem entry and maintainer-merged PR #17 associate `roughtime.gnpk.zip` with key `nfvS0Ds8q3bSIgwDmnNn+xPUj68K5W4upHuJIJ/QrSM=`.
- The upstream implementation's certificate-refresh support is not evidence that GNPK operates that mechanism, uses a particular delegation chain, or rotates its key securely.

**Disposition:** The ecosystem entry is useful third-party endpoint/key attribution, but operator confirmation and independently verifiable root/delegation evidence are still required. Do not treat implementation capability in the client as proof of server configuration.

### Updated GNPK qualification decision

| Gate | Current assessment |
|---|---|
| RFC 10049 v1 endpoint and UDP/TCP live probes | LIVE-VERIFIED by the V29 CI probe for the tested endpoint/key |
| Operator identity association | GOOD DOCUMENTARY EVIDENCE |
| Operator control of Roughtime service/key | NOT INDEPENDENTLY CONFIRMED |
| NTP upstream / traceability to UTC | NOT ESTABLISHED |
| Roughtime clock-source provenance | NOT ESTABLISHED |
| Roughtime-specific hosting attribution | NOT ESTABLISHED |
| Root/delegation chain and rotation practice | NOT ESTABLISHED |
| Independence from other quorum operators/upstreams | NOT ESTABLISHED |
| Trusted-time quorum eligibility | BLOCKED |

### Required evidence before reconsideration

1. Operator-authored confirmation of the Roughtime endpoint, protocol version, current root key, key custody, and authenticated rotation procedure.
2. A verifiable description of the clock source feeding Roughtime, including upstream/reference-clock provenance and whether it is shared with the NTP service.
3. If NTP is offered as supporting evidence, the actual upstream chain and relevant Stratum/reference-source details; do not infer GPS or atomic-clock use from Stratum alone.
4. Roughtime-specific hosting/provider and network attribution, plus confirmation of any shared infrastructure with other candidate operators.
5. The deployed certificate/delegation chain and a fresh live verification against the operator-confirmed root, including signature and Merkle-proof validation.
6. Independent review of operator and upstream independence from the other quorum members.

**Final disposition: GNPK remains a live-verified RFC 10049 v1 endpoint candidate, but is NOT an approved trusted-time authority and receives NO quorum credit.** Keep the V29 quorum fail-closed. Do not pin a production root, provision a gateway trust key, populate Program Manifest or Instruction Allowlist, or enable signing/submission/Mainnet based on this evidence.

This is a documentation-only qualification update. No live provider was contacted during this documentary review; no runtime code, root pin, secret, Cloudflare resource, live state, signing, submission, deployment, or merge setting was changed.

## 2I. Supplied operator and Solana program evidence review — 2026-12-19

This section reviews the additional public-documentation findings supplied for V29. It is a documentary assessment, not an independent security audit, key-custody audit, provider-independence attestation, or live probe. Claims are deliberately separated from what the repository can safely configure.

### A. Seven Solana core-program IDs — documented, not a project allowlist

Solana's current official Core Programs page lists these seven IDs and links source code for each:

| Program | ID | Documentary status |
|---|---|---|
| System | `11111111111111111111111111111111` | VERIFIED against official Solana docs |
| Vote | `Vote111111111111111111111111111111111111111` | VERIFIED against official Solana docs |
| Stake | `Stake11111111111111111111111111111111111111` | VERIFIED against official Solana docs |
| Config | `Config1111111111111111111111111111111111111` | VERIFIED against official Solana docs |
| Compute Budget | `ComputeBudget111111111111111111111111111111` | VERIFIED against official Solana docs |
| Address Lookup Table | `AddressLookupTab1e1111111111111111111111111` | VERIFIED against official Solana docs |
| ZK ElGamal Proof | `ZkE1Gama1Proof11111111111111111111111111111` | VERIFIED against official Solana docs |

Primary source: https://solana.com/developers/docs/core/programs/builtin-programs

Terminology note: the current Solana documentation page calls this collection "Core Programs". Do not infer that every listed program is necessarily a native runtime builtin in the strict implementation sense; Solana's program/runtime classification can evolve.

**V29 decision: do not add these seven IDs to `solana-program-manifest.js` or to the unsigned builder's caller-supplied `allowedProgramIds` as an authorization shortcut.** Their canonical IDs are protocol documentation, not evidence that a particular transaction instruction is safe. A future manifest entry still requires exact deployed identity, loader/program-data identity where applicable, code hash, canonical instruction ABI/discriminator, account-role/signer/writable constraints, amount/mint/owner binding, ALT rules, CPI policy, upgrade-authority assessment, and independent review. The current production manifest remains intentionally empty and execution authorization remains false.

### B. Roughtime source candidates — endpoint/key evidence is not quorum approval

| Candidate | Official/documentary evidence | Compatibility with current V29 path | Disposition |
|---|---|---|---|
| Cloudflare | Official docs publish `roughtime.cloudflare.com:2003` and Ed25519 key `0GD7c3yP8xEc4Zl2zeuN2SlLvDVVocjsPSL8/Rl/7zg=`; the service is explicitly beta and the key may change. | Published configuration specifies UDP; Cloudflare's client docs say currently only UDP is supported. V29's in-Worker transport is outbound TCP. | DOCUMENTED candidate only; not reachable through the current Worker TCP adapter and not live-verified by this branch. Could be considered only behind a separately reviewed UDP-capable external gateway, which is not provisioned. |
| Netnod / STUPI AB (`roughtime.se`) | Operator page publishes port 2002 and key `S3AzfZJ5CjSdkJ21ZJGbxqdYP/SoE8fXKY0+aicsehI=`, says hosted by STUPI AB, and describes direct atomic-clock connection. | The operator page explicitly identifies the implementation as Roughtime draft-19, not the RFC 10049 v1 profile used by V29. | DOCUMENTED operator/key; NOT compatible with the current v1 verifier contract without operator-confirmed protocol support and a reviewed adapter. No quorum credit. |
| int08h | Operator-authored post publishes `roughtime.int08h.com:2002` and key `AW5uAoTSTDfG5NfY1bTh08GUnOqlRb+HVhbJ3ODJvsE=`; it says the service runs on Google Compute Engine in us-central1 and sources time from Google's public NTP servers. | This is historical endpoint/key documentation (2018). The current deployment's protocol version, transport compatibility with the current V29 TCP adapter, current endpoint/key binding, and present operational state have not been established by this review. | DOCUMENTED historical candidate; not live-verified for this branch and not approved for quorum. Obtain current operator confirmation and fresh RFC 10049 v1/TCP verification before reconsideration. |
| GNPK | Earlier V29 CI recorded successful fresh-nonce cryptographic endpoint probes for the configured candidate. | Endpoint probe success is not independent evidence of operator key custody, upstream time provenance, or governance. | LIVE-VERIFIED endpoint candidate only; still receives no trusted-time quorum credit. |

Primary references:
- Cloudflare client configuration and UDP-only transport note: https://developers.cloudflare.com/time-services/roughtime/recipes/
- Cloudflare current usage/key and beta warning: https://developers.cloudflare.com/time-services/roughtime/usage/
- Netnod/STUPI operator page: https://roughtime.se/
- int08h operator post and historical key/time-source description: https://int08h.com/post/public-roughtime-server/
- RFC 10049: https://www.rfc-editor.org/rfc/rfc10049.html

The three names supplied do not form a usable V29 quorum as-is. Netnod's published draft-19 profile does not match the current RFC 10049 v1 verifier; Cloudflare's published endpoint is UDP-only and the Worker cannot originate outbound UDP; int08h's supplied endpoint/key are historical and current compatibility has not been re-established. Do not silently change protocol versions, transport, endpoint, or key associations to make the list appear compatible.

### C. RPC provider candidates — vendor distinction does not establish infrastructure independence

Helius and Triton One are reasonable candidates for a future read-only RPC provider evaluation. The supplied corporate and founder details may help identify the vendors, but different legal entities, founders, or countries do not prove that their RPC endpoints use independent data centres, cloud accounts, network transit, upstream validators, or operational control planes.

Solana's official provider guidance recommends comparing actual workload requirements, methods, history, limits, freshness, transaction-delivery behavior, regions, reliability, access controls, and portability. Solana's public data dashboard also benchmarks providers including Helius and Triton, but comparative performance data is not an ownership or infrastructure-independence audit.

- Solana RPC provider evaluation guidance: https://solana.com/developers/docs/rpc/providers
- Solana live provider data: https://solana.com/data
- Triton describes Dragon's Mouth / Yellowstone gRPC as its Geyser-based streaming stack: https://www.triton.one/who-we-are and https://blog.triton.one/announcing-rpc-2-0-with-solana-foundation-rethinking-their-solana-read-layer-from-the-ground-up/

**Disposition:** keep Helius and Triton as unselected evaluation candidates. Do not hardcode endpoint URLs, credentials, or provider preference from this research. Before using two RPCs as independent reconciliation witnesses, obtain provider-specific evidence for legal/operator identity, hosting/cloud/network dependencies, upstream data sources, regions, failover, and incident/control-plane separation; then test identical finalized queries and disagreement behavior. Distinct hostnames alone remain insufficient.

### D. Security assurance evidence

- **Helius SOC 2 Type II:** VERIFIED as a vendor-published claim. Helius's own announcement dated 2025-06-05 says a SOC 2 Type II audit was performed by Sensiba LLP and reports a clean opinion with no noted exceptions. This is useful assurance evidence, but the actual report, system scope, audit period, exceptions, and bridge/currentness should be reviewed through the vendor Trust Center before relying on it.
  - Vendor announcement: https://www.helius.dev/blog/soc2
  - Trust Center: https://security.helius.dev/
- **Triton One SOC 2:** UNVERIFIED in this review. No conclusion is made that Triton lacks a report; obtain a direct vendor statement or report under NDA.
- **Independent review of Solana Smart Bot V29:** NOT FOUND / NOT PROVIDED. Vendor SOC 2 reports do not constitute an audit of this repository, transaction policy, signing boundary, or deployment.

No independent V29 security review is claimed or implied by this section.

### E. Code-level implications confirmed at the current PR head

Inspection of `solana-program-manifest.js`, `trusted-time-quorum-policy.js`, `trusted-time-gateway-v2-service-core.js`, `trusted-time-gateway-v2-service.js`, and the associated tests at the reviewed PR head confirms:

1. The program manifest is frozen and empty (`blocked-no-reviewed-programs`); `executionAuthorization` is false. This is the correct fail-closed state. Do not populate it from the seven Solana core IDs alone.
2. The quorum policy requires three verified samples with distinct operator ID strings and intersecting bounded intervals. The gateway config additionally requires three distinct operator IDs, endpoint tuples, root keys, legal-entity IDs, operational-control IDs, hosting-control IDs, and disjoint upstream-time-source ID sets.
3. The independence identifiers in gateway configuration are explicitly documented in code as assertions from a reviewed provisioning record, **not proof of real-world independence**. The code validates distinct labels; it cannot establish their factual truth. External evidence review remains mandatory.
4. The production gateway entry point fixes the cryptographic collector and does not accept a caller-supplied collector. The gateway still requires provisioned operator roots, endpoint/transport configuration, a TCP connector, and gateway signing key; no such production trust configuration is approved by this research.
5. The unsigned swap builder still treats `expected.allowedProgramIds` as caller-provided input and explicitly reports `semanticVerification: "not-performed"`. It is not a production allowlist and must not authorize a signer.

No code change is justified by the supplied documentation alone. In particular, no new Program ID, Roughtime root, RPC URL, gateway key, operator-independence label, or vendor credential was added to runtime configuration.

### Final disposition

- Solana core IDs: VERIFIED as official protocol identifiers; NOT approved as a V29 transaction allowlist.
- Cloudflare / Netnod / int08h: DOCUMENTED candidates with compatibility and current-verification gaps; no three-source quorum.
- GNPK: prior live endpoint verification only; no proof of key custody/upstream provenance; no quorum credit.
- Helius / Triton: RPC evaluation candidates; no proven independent infrastructure pair.
- Helius SOC 2 Type II: vendor-published assurance claim verified; underlying report scope still needs review.
- Triton SOC 2 and independent V29 audit: not established in this review.

**V29 remains BLOCKED for live signing, trading, and submission.** Keep the program manifest empty, trusted-time quorum fail-closed, RPC reconciliation read-only, PR #139 Draft/Open/Unmerged, and all production/Mainnet/Cloudflare/live-state restrictions unchanged.

This section is documentation-only. No live provider probe, external gateway provisioning, root-key pinning, RPC credential setup, Cloudflare resource change, live-state access, signing, submission, merge, or production deployment was performed.

## 2H. GNPK RFC 10049 v1 live UDP/TCP probe — 2026-12-19

A GitHub Actions live-candidate probe completed successfully on PR head `22d174d6a1bea7d8dbfbb68ad5f0b54093a96dee` (PR workflow run `50517257741`, job `155874453568`). The job ran the UDP transport regression suite (7/7 passed) and then performed fresh nonce-bound live requests against the published GNPK candidate.

Observed live results:
- `roughtime.gnpk.zip:5319` over UDP — RFC 10049 v1, cryptographic verification PASS.
- `roughtime.gnpk.zip:5319` over TCP — RFC 10049 v1, cryptographic verification PASS.
- `roughtime.gnpk.zip:2002` over UDP — RFC 10049 v1, cryptographic verification PASS.
- `roughtime.gnpk.zip:2002` over TCP — RFC 10049 v1, cryptographic verification PASS.
- All four responses were marked nonce-bound fresh requests; reported uncertainty was 3000 ms for each response.

The workflow output itself records the root-key source as an upstream maintainer-merged ecosystem entry and explicitly says operator custody and clock provenance are pending. It also labels the result: **CANDIDATE ONLY — NOT APPROVED FOR QUORUM OR PRODUCTION**.

Important independence boundary: these four endpoint/transport combinations all belong to the same hostname and the same GNPK candidate. They count as one candidate/operator identity, not four independent time sources. This probe does not prove operator key custody, clock provenance, independent upstream time sources, or independence from other providers. It does not satisfy the exact-three-independent-operator V2 quorum.

This live probe supersedes earlier statements in this document that no live probe had yet been performed, but only for the four GNPK endpoint/transport combinations listed above. It does not change the trust disposition: GNPK remains a live-verified technical candidate only; Trusted Time quorum remains BLOCKED. No production root was approved or provisioned, no manifest or allowlist was changed, and no signing, submission, deployment, Cloudflare resource, secret, or live-state action occurred.
