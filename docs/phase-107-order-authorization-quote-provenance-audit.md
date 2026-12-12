# Phase 107 — order authorization and quote provenance audit

Status: **repository audit recorded; independent quote/provider trust remains blocked; execution remains not-authorized.**

## A — Analyze: exact predecessor head

Audited PR #133 on branch `security/settlement-proof-ledger-enforcement` at predecessor head:

`1a5927132bfbdd045b908debc5d85ba6af94925f`

The PR was Open, Draft, and unmerged at audit time.

### Quote provenance

- `jupiter-quote-client.js` calls the Jupiter Swap API v2 quote endpoint without a taker, rejects transaction payloads, validates requested mints and exact input amount, bounds response size, and labels the result `provider-response-unverified`.
- It deliberately does not promote provider-supplied signature, attestation, trust-root, or `trusted` fields into verified output. The regression suite covers spoofed trust claims.
- `live-order-evidence-attestation.js` creates a server-side HMAC over the request binding, quote observation, and risk snapshot. This authenticates the application's own envelope against its configured HMAC secret; it does not authenticate Jupiter, its transport identity, or the truth/completeness of provider data.
- `live-order-evidence-service.js` obtains risk data server-side and requests the quote. The resulting evidence is read-only and short-lived.
- `live-order-policy.js` unconditionally rejects authorization because no cryptographic quote verifier is connected at the execution boundary. A caller-controlled `trusted` flag or provenance label cannot bypass this check.

### Independent trust and time

The Phase 80 design and Phase 94/95 gate records require independently administered provider identity and transport bootstrap, provider signing-key custody/rotation/revocation, verifier-owned nonce and audience, independently trusted time, and external atomic anti-rollback state. The current repository audit does not establish those dependencies or provide a reviewed evidence package. No endpoint, key, provider identity, trusted clock, or registry is to be invented.

### Authorization and execution boundary

- The evidence route is read-only preparation; durable reservation creates an evidence-only `created` record.
- Evidence-only records cannot advance into the execution lifecycle.
- Live Buy remains paper-only in the scheduled Worker path.
- Live Sell specification/lifecycle remains isolated and non-authorizing.
- No signer, transaction builder, or submitter is authorized by this phase.

## B — Build: safe disposition

No execution, policy, quote, signer, Worker, ledger, Dashboard, or Paper Trading code was changed. The audit found no repository-only change that can honestly establish independent provider authenticity, trusted time, or external anti-rollback guarantees. Replacing those missing trust dependencies with a mock, HMAC, repository constant, CI variable, or caller assertion would weaken the security boundary.

This phase records the audit only. It does not add provider integrations, credentials, secrets, endpoints, keys, storage, or runtime capabilities.

## C — Confirm: required exact-head validation

This documentation commit must receive its own GitHub Actions validation on its resulting exact commit SHA. Predecessor CI must not be counted as validation of the documentation commit.

At predecessor SHA `1a5927132bfbdd045b908debc5d85ba6af94925f`, the observed PR workflows were:
- Live Order Execution Simulation Tests — success.
- Agave Historical Replay Evidence Tests — success.
- Live Order Reconciliation Tests — success.
- Live Order Policy Tests — success.
- Worker state initialization tests — success.
- Manual funded Devnet lifecycle — workflow success; explicit-confirmation and funded-lifecycle jobs were skipped.
- Cloudflare Worker Preview — skipped.
- External Deno Deploy combined status — failure, separate from GitHub Actions.

These predecessor results are not evidence for the new commit.

## Safety disposition

Keep PR #133 Open/Draft/unmerged. Keep `execution: not-authorized`. Do not merge, deploy, activate Mainnet, sign or submit transactions, run funded Devnet lifecycle, mutate Cloudflare namespaces/KV/Durable Objects/secrets/live state, or migrate live state. Preserve Paper Trading and Dashboard.