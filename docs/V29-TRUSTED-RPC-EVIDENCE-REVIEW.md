# V29 Trusted RPC Evidence Review

## Status

**BLOCKED — trusted RPC provenance and transaction-bound ALT evidence are not implemented on this review branch.**

Review branch: `v29-tx-guard-signing-boundary-review`  
Reviewed head: `610a8d242529031f33ded956845fd7b7769dc009`  
Base branch: `v29-tx-guard-isolated`

This is a read-only security review record. It does not authorize signing, submission, deployment, Mainnet activation, or trading.

## Repository evidence

The review branch contains the standalone `alt-snapshot-verifier.js`, `cpi-trace-verifier.js`, `tx-guard.js`, and their isolated tests. It does not contain a Trusted RPC evidence collector/verifier or a V0 transaction parser that consumes verified ALT evidence.

The ALT verifier explicitly consumes caller-supplied values. It does not fetch RPC data, authenticate the RPC provider, authenticate SlotHashes provenance, or prove that the supplied snapshot belongs to the bank/state used to evaluate a particular transaction.

The ALT verifier checks useful structural properties, including the Address Lookup Table Program owner value, canonical base64 encoding, ALT account layout, initialized state, address-vector bounds, context/evaluation slot freshness, last-extension warm-up, selected indexes, and deactivation against supplied SlotHashes values. Those checks do not establish the authenticity of the supplied RPC response.

The verifier input does not bind evidence to a transaction signature, serialized message digest, recent blockhash, or the transaction's exact compiled address-table lookup descriptors. The transaction guard therefore continues to reject V0 messages before attempting lookup resolution. This fail-closed behavior must remain in place.

The current branch has no worker integration for `tx-guard.js` or `tx-guard-signing-boundary.js`; a source scan of `worker.js` found no references to these modules or their exported functions. No Worker or Cloudflare configuration changes were made during this review.

## Required evidence contract before implementation can be considered

A future Trusted RPC evidence implementation must, at minimum:

1. Use an explicit, immutable trust policy for provider identities and operator ownership. Distinct hostnames alone must never be treated as proof of independent providers.
2. Preserve the exact RPC method, canonical request parameters, endpoint identity, commitment level, response context slot, collection time, and account address for every evidence item.
3. Require the configured finality policy (normally `finalized` for this signing-boundary evidence); reject missing, weaker, inconsistent, or downgraded commitment evidence.
4. Validate provider provenance against the configured trust policy. A collector HMAC can authenticate the collector's envelope, but by itself does not prove the upstream RPC provider's identity, independence, or truthfulness.
5. Require the configured independent-provider quorum and compare the relevant account owner and canonical raw account bytes. A provider quorum must not be inferred from multiple URLs operated by the same entity.
6. Validate SlotHashes evidence from the same authenticated provenance path and the same coherent bank/context policy. Caller-supplied slot numbers alone are insufficient.
7. Bind the ALT snapshot to the exact transaction being evaluated: transaction/message digest, recent blockhash, lookup-table account key, and the ordered writable/readonly index arrays must match the transaction's compiled lookup descriptors exactly.
8. Decode and validate the ALT account data, then resolve all indexes against one canonical ordered address vector. Reject duplicate table descriptors, duplicate/overlapping indexes, missing tables, out-of-range indexes, unavailable warm-up addresses, stale snapshots, and deactivated tables.
9. Fail closed on provider disagreement, missing evidence, malformed data, unsupported commitment, stale context, unverifiable provenance, or any transaction/evidence binding mismatch.
10. Keep the verified evidence object immutable and scoped to that exact transaction evaluation. It must not be reusable as authorization for a different transaction.

Transport security, collector authentication, provider identity, provider independence, and on-chain account-data correctness are separate claims and must be evidenced separately. Do not describe one as proof of another.

## CI evidence recorded

- GitHub Actions run 28 completed successfully for code commit `dfe75d2a17b8738cd0bb521a1361039eef8142ea`. The isolated `tx-guard-signing-boundary` job completed the Node.js test command for the Tx Guard/signature-boundary, CPI, and ALT test files.
- Run 28's documentation states the three suites contain 21, 10, and 11 tests respectively (42 total).
- GitHub Actions run 30 also completed successfully on the reviewed documentation-only head `610a8d242529031f33ded956845fd7b7769dc009`; its isolated test job passed.
- These workflow runs validate the isolated Node.js regression command only. They do not validate Trusted RPC provenance, V0 activation, Worker integration, Cloudflare runtime compatibility, signing against a real wallet, transaction submission, or Mainnet readiness.
- The separate Deno Deploy status was reported as failed on the tested code commit. No deployment was initiated by this review.

## Non-actions and release boundary

- No PR was created, merged, approved, or marked ready.
- No production deployment was performed.
- No wallet secret, private key, or signing credential was requested or used.
- No Mainnet signing, transaction submission, or trading was performed.
- `worker.js`, KV, Durable Objects, secrets, Cloudflare Namespace, and live state were not changed.
- V0 transactions remain rejected.
