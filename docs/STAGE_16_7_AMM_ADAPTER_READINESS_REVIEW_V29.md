# V29 Stage 16.7 — AMM Adapter Implementation Readiness Review

## Review scope and result

Reviewed branch: `v29-completion-isolated`

Reviewed base commit: `2bc512a1448140d7d92a1cd9e2e7690dfcbab89f`

Reviewed files:
- `docs/AMM_SPECIFIC_EVIDENCE_DESIGN_V29.md`
- `solana-stage11-binding.js`
- `solana-stage16-route-binding.js`
- `solana-cpi-evidence.js`
- `solana-account-evidence.js`
- `tests/solana-stage11-binding.test.mjs`
- `tests/solana-cpi-evidence.test.mjs`

**Decision: NOT READY FOR AMM ADAPTER IMPLEMENTATION OR PROMOTION. Design review only. Pool identity, AMM authority, destination-vault authority, and execution approval remain BLOCKED.**

This review does not modify runtime code or authorize any protocol. It records the current trust boundaries and the prerequisites for a narrowly scoped future implementation.

## 1. Existing controls confirmed by source inspection

### Stage 11 transaction evidence
- Stage 11 fetches the confirmed transaction by requested signature and validates the returned signature and transaction slot.
- It validates ALT account ownership, deactivation/extension constraints, and resolved loaded addresses.
- Verified Stage 11 evidence is module-branded using private module state; cloned evidence is rejected.
- The verified transaction snapshot is frozen before exposure.
- CPI trace groups are associated with outer instruction indexes in the transaction snapshot.

### Stage 16 route binding
- Stage 16 requires genuine opaque Stage 11 evidence and the immutable transaction snapshot.
- It requires one pinned Jupiter V6 route instruction and one corresponding inner-instruction group.
- It checks quote signature, transaction slot, route plan, hop count, route percentages, aggregate amounts, mint-path continuity, and the appearance of the quoted AMM key in exactly one invocation in the Jupiter CPI group.
- It deliberately leaves `poolIdentityVerified`, `mintBindingVerified`, and token-transfer binding false.
- Route-account and wallet-token evidence interfaces are separate and retain `executionApproval: "BLOCKED"`.
- Destination-vault binding rejects when independent AMM vault-authority provenance is unavailable.

### Standalone CPI evidence module
- `solana-cpi-evidence.js` validates transaction success, inner-instruction group structure, account indexes, stack-height bounds, and explicit program allowlists.
- This module currently accepts allowlists from its caller and returns ordinary result objects. It is not an opaque Stage 11 evidence object and is not itself an independently reviewed AMM manifest.

## 2. Blocking gaps

### G1 — No AMM program-to-protocol authority mapping
Stage 16 compares the quote label to the decoded Jupiter route variant and verifies CPI association of the quote's `ammKey`. It does not prove that the CPI program ID is the canonical program for that protocol variant. A quote label is metadata, not a trust anchor.

**Required before implementation:** a protocol-specific registry pinned to exact program IDs, with independent deployment/source provenance and an explicit reviewed protocol/version mapping.

### G2 — Pool account owner and state layout are not verified
The current route binding does not fetch the AMM pool account, verify its RPC owner against a pinned AMM program, or decode a protocol-specific pool-state layout.

**Required before implementation:** independently sourced schema/IDL, immutable source commit and digest, supported account discriminator/length/version, bounded decoder, and reviewed positive/negative fixtures.

### G3 — Mint and vault identities are not derived from pool state
The quote's input/output mints are checked for route continuity, but are not proven against decoded pool-state mint fields. The current token-account evidence cannot establish that a pool's vault addresses are the vaults committed by its pool state.

**Required before implementation:** decode pool state, fetch both mint accounts and both pool vault accounts, and verify token-program owner, mint, authority, account state, and protocol-specific account roles.

### G4 — Vault authority is not independently established
The current destination-vault API intentionally rejects caller-supplied authority as proof and reports the independent AMM authority provenance as unavailable.

**Required before implementation:** protocol-specific authority/PDA derivation with independently reviewed seeds, program ID, bump semantics, and known-answer test vectors. Never accept an authority copied from a caller or unverified pool account as its own proof.

### G5 — CPI allowlist is not a formal program manifest
The standalone CPI verifier's allowlist is supplied by its caller. Stage 16 consumes the CPI trace captured by Stage 11 and checks observed program IDs, but there is no pinned AMM adapter manifest linking route variant, exact program ID, CPI account roles, and pool-state schema.

**Required before implementation:** immutable, reviewed manifest entries keyed by exact program ID; no wildcard, label-only, caller override, or fallback behavior.

### G6 — Transaction-time account state is not established
A normal confirmed account read at a later RPC context slot does not prove that the returned pool/vault bytes were the state used at the transaction slot.

**Required before promotion:** explicit temporal provenance classification. If historical state cannot be independently proven, current-state identity checks must not be represented as transaction-time pool/vault proof; route-level historical proof remains blocked.

### G7 — Evidence object provenance needs a single join boundary
Stage 11 evidence is opaque, but the standalone CPI verifier returns ordinary objects. Future adapter outputs must not be forgeable by object construction, cloning, mixing evidence from different transactions, or mutable nested structures.

**Required before implementation:** module-branded immutable outputs bound to the exact Stage 11 signature, slot, top-level Jupiter instruction index, hop index, program ID, pool, mint pair, vault pair, and snapshot provenance.

## 3. Required implementation order (future stage)

1. Independently collect and review one protocol's canonical program deployment/source identity. Do not select a protocol from quote labels alone.
2. Pin its immutable schema/IDL and exact supported pool versions.
3. Specify account roles and a protocol-specific decoder without runtime integration.
4. Specify authority derivation and independently sourced known-answer vectors.
5. Specify mint/vault semantics and supported token-program layouts/extensions.
6. Define a branded evidence API consuming genuine Stage 11 evidence and internally verified RPC account records.
7. Add adversarial fixtures for wrong owner, discriminator, version, mint order, vault address/mint/authority, PDA seeds/bump, CPI association, ALT resolution, mixed signatures/slots, cloned evidence, and RPC failures.
8. Run the complete Node test suite and relevant focused tests on the exact resulting commit SHA.
9. Obtain independent review before any protocol identity component can be marked PASS.

Do not implement more than one protocol adapter in the first implementation slice. If independent protocol source/schema evidence is missing, stop before coding and retain BLOCKED.

## 4. Test and CI interpretation

The GitHub Actions Node tests workflow completed successfully on:
`2bc512a1448140d7d92a1cd9e2e7690dfcbab89f`

This establishes only that the configured Node test workflow passed for that exact commit. It does not establish AMM protocol correctness, deployment identity, pool ownership, vault authority, transaction-time state, or execution readiness.

The repository's combined commit status may include unrelated external status contexts. Do not combine those contexts with the Node test conclusion or claim the entire repository status is green.

## 5. Explicit safety invariants

- Fail-Closed remains mandatory.
- Mainnet Trading, Signing, and Submission remain OFF.
- Execution Approval remains BLOCKED.
- Pool Identity and Vault Authority remain BLOCKED / unproven.
- No changes to `worker.js`, `live-trading.mjs`, Cloudflare KV, Secrets, Namespace, Durable Objects, or Live State.
- No PR merge, production deployment, signing, transaction submission, or live execution.
- No unverified protocol IDs, schemas, seeds, account layouts, or authority claims are introduced.

**Stage 16.7 result: REVIEW COMPLETE — IMPLEMENTATION NOT AUTHORIZED.** The next permitted step is evidence collection for one explicitly selected AMM protocol, followed by independent review; it is not an adapter implementation or a PASS promotion.

## Follow-up evidence collection — Raydium CLMM (no adapter promotion)

This follow-up records evidence collection only; the Stage 16.7 decision above remains NOT READY for adapter promotion and no pool-identity flag is promoted.

- Exact upstream source at `raydium-io/raydium-clmm@6d7a0f82d2f293c553c69aaf943377367c6c4cc6` was inspected. `PoolState::seeds()` confirms the `pool` seed, AmmConfig, ordered mint pair, optional nonzero `seed_index`, and stored bump. The client derives token vaults from `[pool_vault, pool, mint]`.
- `CreateAmmConfig` confirms config PDA seeds `[amm_config, index.to_be_bytes()]`, with the account storing `bump` and `index`.
- The current V29 verifier validates AmmConfig owner, exact length, and discriminator but does not derive that config PDA or validate its stored bump/index. This is now explicitly exposed as `configPdaVerified:false` and `configPdaVerificationImplemented:false`. Do not treat the current config check as complete config identity proof.
- Source equivalence for the pinned Raydium source is independently recorded as PASS by workflow run `50757285880`; this does not establish historical transaction-time pool/vault state or complete ProgramData/upgrade-authority provenance.
- Pool identity remains false, transaction-time state remains false, and execution approval remains blocked. No AMM adapter promotion or runtime signing integration is authorized by this follow-up.
