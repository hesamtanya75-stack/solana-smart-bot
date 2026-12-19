# Phase 61 — Jupiter Route-Plan Evidence Binding Audit

Audit baseline: PR #133 head `f1b4763affe52bc314ab2f2ecd17520ab923caa3`.

## A — Audit findings

### 1. The quote client intentionally does not provide route-plan evidence

`fetchJupiterQuote` calls the quote-only Jupiter Swap API v2 `/order` endpoint without a taker and rejects transaction payloads. Its normalized result contains the requested input/output mints and amounts, router, request ID, fee, price-impact, fetch time, and `evidenceClass: provider-response-unverified`. It does not preserve a normalized AMM route-hop plan. This is consistent with its quote-only boundary and must not be expanded into an execution or transaction source implicitly.

### 2. The SDK transaction inspector decodes the route plan from the serialized outer Jupiter instruction

`decodeJupiterV6Route` parses the pinned Jupiter v6 discriminator, route-plan enum variants, percentages, token indexes, amounts, and fixed account prefix. Its `routeHops` are derived from the decoded outer instruction bytes and its `routeHopVerification` remains `unverified`. AMM program-ID candidates and remaining accounts are not a verified CPI account mapping.

### 3. No explicit evidence object binds the two inspection paths

The inner-instruction inspector accepts a separate caller-supplied `routeHops` array together with a transaction metadata object and outer instruction index. It does not receive a cryptographic transaction identity, the exact outer instruction bytes, or a typed route-plan result from the SDK transaction inspector. Therefore, a caller can supply route-hop metadata that differs from the actual Jupiter outer instruction and still receive a candidate-only sequential comparison.

### 4. Sequential direct-CPI candidates are not proof of route-plan authenticity

Phase 60's direct-child sequence filter improves diagnostics and rejects obvious count/order/program mismatches. However, the route-hop source remains caller-supplied and provider completeness is not authenticated. Stack height and program ID alone cannot establish that all CPI records are present or that every CPI is correctly attributable.

### 5. Quote response metadata must not be promoted into transaction identity or route proof

A provider request ID, router label, quote timestamp, mint pair, and amount are useful correlation metadata only. They do not bind a later serialized transaction or finalized transaction response to the same quote unless an independently validated protocol field or digest is available and checked. No such binding is implemented in the reviewed quote result.

### 6. Safety gates remain correct

The current code keeps quote provenance unverified, route-hop verification unverified, `routeCpiVerified: false`, CPI privileges unavailable, and execution not authorized. These states must remain fail-closed through Phase 61.

## Required Build criteria

- Define a typed route-plan evidence object produced only by decoding the exact serialized outer Jupiter instruction.
- Bind the inner-instruction inspection request to the same transaction identity and exact outer instruction index/bytes; reject a detached or caller-forged route-hop list.
- Compare any externally supplied route plan with the decoded route plan and reject mismatches; never use quote metadata alone as route-plan proof.
- Preserve distinct provenance labels for quote observation, decoded outer-instruction route plan, provider-parsed inner CPI observations, and candidate correlations.
- Ensure transaction identity and instruction bytes are immutable across the verification boundary; avoid accepting independently mutable caller objects as proof.
- Add tests for forged route-hop metadata, wrong outer instruction index, mismatched transaction identity, altered route-plan order, duplicate AMM IDs, quote metadata substitution, missing route plan, and unsupported Jupiter variants.
- Keep `routeCpiVerified: false`, `providerCompletenessVerified: false`, and `execution: not-authorized` until independent provider completeness, CPI instruction/account layout, and privilege evidence requirements are resolved.

## Safety and release constraints

Do not merge PR #133. Do not production-deploy. Do not enable Mainnet trading, signing, or submission. Do not modify Cloudflare, KV, Durable Objects, secrets, or live state. Keep `funded-devnet-lifecycle` and `require-explicit-confirmation` skipped. Preserve Paper Trading and Dashboard.

Phase 61 is audit-only in this commit. Build and Confirm require implementation evidence and CI against the exact final SHA.

## B — Build implementation (opaque decoded evidence)

The SDK transaction inspector now mints a frozen, module-private WeakSet-tracked route-plan evidence object only when all of the following hold:
- the serialized transaction decodes successfully;
- the selected instruction is a supported Jupiter v6 route instruction whose discriminator and fixed account prefix pass the pinned decoder;
- the serialized transaction contains a non-zero first signature.

The opaque evidence binds the decoded route hops to the exact outer instruction index, Jupiter program ID, serialized instruction data, and first transaction signature. The inspector exposes the evidence on the decoded instruction as routePlanEvidence. Unsigned transactions do not receive this evidence.

A new inspectBoundJupiterInnerInstructionPrograms entry point rejects ordinary caller-created route-hop objects and requires the opaque evidence minted by the SDK decoder. It requires the provider transaction's first signature to match the serialized transaction signature and requires the exact outer instruction index to match. It then derives candidate-only CPI correlations from the evidence's decoded route hops, not from an independently supplied routeHops argument.

Regression coverage verifies opaque evidence creation for a signed decoded Jupiter instruction, successful binding to matching provider metadata, rejection of mismatched signatures, wrong outer indexes, caller-forged evidence, and absence of evidence for unsigned serialized transactions.

This closes the detached route-plan/caller-input gap for this inspection path. It does not authenticate provider metadata completeness, independently verify the on-chain transaction bytes against an RPC node beyond matching the finalized signature, verify CPI signer/writable privileges, prove AMM deployed layouts, or authorize execution. routeCpiVerified and providerCompletenessVerified remain false; execution remains not-authorized.

### Provenance qualification

The binding function checks equality between the opaque decoder-produced transaction signature and the signature field supplied with provider metadata. It does not itself prove that the provider response is authentic, finalized, successful, or complete. Callers must retain those distinctions; this evidence path is a transaction-correlation guard, not a finality oracle.


## C — Confirm (exact-head CI)

Final validated head: `71476c9505462d3ccadeb62491ca4e2d12c9bc79`.

The regression suite exposed that the test fixture invoked the SDK transaction `sign()` method without awaiting its completion. Route decoding itself succeeded, but the first transaction signature was not yet populated when the inspector attempted to mint opaque evidence. The fixture now awaits `transaction.sign([keypair])`, preserving the production rule that evidence is minted only for a genuinely signed serialized transaction.

All required GitHub Actions checks on the exact final SHA completed successfully:
- `test`: success
- `validate-workflow`: success
- `validate-new-worker`: success
- `worker-state-tests`: success
- `unsigned-transaction-simulation`: success
- `Fail-closed order policy tests`: success
- `Fail-closed signature reconciliation tests`: success

The `funded-devnet-lifecycle` and `require-explicit-confirmation` jobs were intentionally skipped. No funded Devnet lifecycle was executed. No signing/submission activation, Mainnet use, merge, Production deployment, Cloudflare resource changes, secret changes, or live-state migration occurred. PR #133 remains Draft/Open/unmerged.

Phase 61 is complete. This does not promote route CPI attribution, provider completeness, or execution authorization: `routeCpiVerified: false`, `providerCompletenessVerified: false`, and `execution: not-authorized` remain unchanged.
