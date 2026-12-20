# V29 Trusted RPC Evidence Review

## Status

**PARTIAL — signed-attestation verification and an isolated V0-to-ALT evidence binding verifier now have regression coverage. Production provider provenance, authenticated SlotHashes, live integration, and V0 activation remain BLOCKED.**

Review branch: `v29-tx-guard-signing-boundary-review`  
Reviewed head: `610a8d242529031f33ded956845fd7b7769dc009`  
Base branch: `v29-tx-guard-isolated`

This is a read-only security review record. It does not authorize signing, submission, deployment, Mainnet activation, or trading.

## Repository evidence

The review branch contains the standalone `alt-snapshot-verifier.js`, `cpi-trace-verifier.js`, `tx-guard.js`, and their isolated tests. It does not contain a Trusted RPC evidence collector/verifier or a V0 transaction parser that consumes verified ALT evidence.

The new `trusted-rpc-evidence-verifier.js` validates a signed Ed25519 attestation envelope against a supplied provider/operator registry, requires at least two distinct configured operator identities, enforces a finalized `getAccountInfo` request, checks observation age and context-slot skew, compares raw account bytes and owner across providers, and returns a deeply frozen result. Its tests cover valid quorum, duplicate identities/evidence, non-finalized requests, invalid signatures, stale evidence, slot disagreement, provider disagreement, untrusted providers, and malformed data. CI run 36 passes all 54 tests across the four isolated suites.

**Important trust boundary:** this is a project-defined collector/attestor envelope, not a Solana JSON-RPC standard and not a signature emitted by ordinary RPC nodes. The public keys in `policy.providers` must be provisioned through a separately trusted, immutable configuration path. If a caller can choose or replace that policy, the verifier does not establish provider trust. Even a valid collector signature proves only that the configured attestor signed the captured response; it does not independently prove upstream RPC truth or provider independence. No production provider keys or attestor service have been approved or configured.

The new `v0-alt-transaction-binding.js` parses an unsigned V0 wire transaction, rejects pre-existing signatures and non-canonical compact lengths, extracts exact ordered lookup-table descriptors, rejects duplicate tables/indexes, hashes the exact message bytes with SHA-256, verifies the pinned-provider finalized account-evidence quorum for each referenced ALT table, and passes the authenticated account owner/data into the ALT structural verifier. It checks the table key against the transaction descriptor and resolves the descriptor's exact writable/readonly indexes against that one snapshot. Its regression suite covers valid binding, missing evidence, table-key mismatch, future context, pre-existing signatures, legacy/unsupported versions, duplicate descriptors/indexes, malformed/trailing bytes, and out-of-range indexes.

GitHub Actions run 41 passed on `cb271bb3bb890e83159a70b009c79b45bad108cb`: 64 tests passed, 0 failed, including 10 V0/ALT binding tests. This is isolated test evidence only; the existing production transaction guard still rejects V0.

**Important limitation:** the binding verifier currently passes an empty SlotHashes list to the ALT verifier. Therefore only active ALTs can pass; deactivated/deactivating ALTs fail closed until SlotHashes account data is independently authenticated and decoded. The binding result is an in-memory evaluation result and is not yet consumed by `tx-guard.js` or any signing boundary.

The ALT verifier explicitly consumes caller-supplied values. It does not fetch RPC data, authenticate the RPC provider, authenticate SlotHashes provenance, or prove that the supplied snapshot belongs to the bank/state used to evaluate a particular transaction.

The ALT verifier checks useful structural properties, including the Address Lookup Table Program owner value, canonical base64 encoding, ALT account layout, initialized state, address-vector bounds, context/evaluation slot freshness, last-extension warm-up, selected indexes, and deactivation against supplied SlotHashes values. Those checks do not establish the authenticity of the supplied RPC response.

The verifier input does not bind evidence to a transaction signature, serialized message digest, recent blockhash, or the transaction's exact compiled address-table lookup descriptors. The transaction guard therefore continues to reject V0 messages before attempting lookup resolution. This fail-closed behavior must remain in place.

The current branch has no worker integration for `tx-guard.js` or `tx-guard-signing-boundary.js`; a source scan of `worker.js` found no references to these modules or their exported functions. No Worker or Cloudflare configuration changes were made during this review.

## Remaining requirements before production use

The current verifier is not called by `worker.js`, `tx-guard.js`, or the signing boundary. It is not a live RPC collector and it does not enable V0. Its result is not yet transaction-bound. No production provider registry, attestation key lifecycle, rotation/revocation process, or operator-independence evidence has been approved.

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

- GitHub Actions run 28 completed successfully for code commit `dfe75d2a17b8738cd0bb521a1361039eef8142ea`. The isolated `tx-guard-signing-boundary` job completed the original Tx Guard/signature-boundary, CPI, and ALT test files.
- Run 28's documentation states the three suites contain 21, 10, and 11 tests respectively (42 total).
- GitHub Actions run 30 also completed successfully on the reviewed documentation-only head `610a8d242529031f33ded956845fd7b7769dc009`; its isolated test job passed.
- GitHub Actions run 36 passed on commit `f39250c7413ba65c667532fa81636c5d20257343`: 54 tests passed, 0 failed, including 12 new Trusted RPC evidence tests. This validates the pure verifier and its synthetic Ed25519 fixtures only.
- GitHub Actions run 41 passed on commit `cb271bb3bb890e83159a70b009c79b45bad108cb`: 64 tests passed, 0 failed, including 10 V0/ALT binding tests.
- These workflow runs validate the isolated Node.js regression command only. They do not validate real RPC providers, upstream data truth, production attestor key custody, V0 activation, SlotHashes provenance, Worker integration, Cloudflare runtime compatibility, signing against a real wallet, transaction submission, or Mainnet readiness.
- The separate Deno Deploy status was reported as failed on the tested code commit. No deployment was initiated by this review.

## Non-actions and release boundary

- No PR was created, merged, approved, or marked ready.
- No production deployment was performed.
- No wallet secret, private key, or signing credential was requested or used.
- No Mainnet signing, transaction submission, or trading was performed.
- `worker.js`, KV, Durable Objects, secrets, Cloudflare Namespace, and live state were not changed.
- V0 transactions remain rejected.
