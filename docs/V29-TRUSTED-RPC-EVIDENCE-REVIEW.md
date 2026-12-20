# V29 Trusted RPC, SlotHashes, and ALT Evidence Review

## Status

**PARTIAL — isolated verifiers and synthetic regression tests now cover signed RPC account attestations, V0 lookup descriptors, ALT account resolution, and SlotHashes sysvar parsing. Production provider provenance, collector/key operations, integration with the live Worker, and V0 activation remain BLOCKED. The isolated verifier modules have passed a local Cloudflare workerd smoke test.**

Review branch: `v29-tx-guard-signing-boundary-review`  
Base branch: `v29-tx-guard-isolated`

This is an isolated code-review and test record. It does not authorize signing, submission, deployment, Mainnet activation, or trading.

## Work verified on this branch

### 1. Trusted RPC evidence envelope

`trusted-rpc-evidence-verifier.js` validates project-defined Ed25519-signed account evidence against an explicit provider/operator registry. It requires at least two distinct configured operator identities and distinct attestation public keys, a canonical finalized `getAccountInfo` request, recent observations, acceptable context-slot skew, matching account owner and raw account bytes, and valid signatures.

**Trust boundary:** this is not a Solana JSON-RPC signature standard and ordinary RPC nodes do not emit this envelope. The public keys in `policy.providers` must be provisioned through a separately trusted, immutable configuration path. If a caller can choose or replace that policy, the verifier does not establish provider trust. A passing signature proves only that the configured attestor key signed the captured response; it does not independently prove upstream RPC truth or provider independence. No production provider keys, collector service, key custody, rotation, revocation, or operator-independence evidence has been approved.

### 2. V0 message and ALT descriptor binding

`v0-alt-transaction-binding.js` parses an unsigned V0 transaction, enforces the V0 runtime ceilings (1,232 serialized bytes, 12 signatures, 64 resolved account keys, and at most 64 top-level instructions), rejects nonzero signature slots, non-canonical compact lengths, unsupported/legacy versions, duplicate table descriptors, duplicate/overlapping indexes, malformed lengths, and trailing bytes. These limits are format-specific: the larger 4,096-byte transaction size applies to v1, not v0. It extracts the exact lookup table public keys and writable/readonly index arrays, parses compiled instructions, rejects duplicate static/resolved account keys, validates every program/account index against the final Solana account-key ordering (static keys, all loaded writable keys, then all loaded readonly keys), and computes SHA-256 over the exact serialized message bytes.

For each lookup table, it verifies signed finalized account evidence, checks that the evidence public key is the exact table key in the transaction, and resolves only the indexes listed in that descriptor against the authenticated raw ALT account bytes. The returned binding includes the transaction message digest and resolved index/address data. The regression suite covers the exact 64-account boundary and rejects 65, more than 12 signatures, and payloads over 1,232 bytes.

### 3. SlotHashes sysvar evidence

`slot-hashes-evidence-verifier.js` verifies a separate signed finalized `getAccountInfo` quorum for the canonical SlotHashes sysvar address. It checks the Sysvar Program owner, canonical base64, bincode vector length, the configured maximum entry count, safe u64 slot values, and strictly descending unique slot order. It retains each 32-byte bank hash with its slot in the immutable parsed result.

The V0 binding now requires ALT and SlotHashes provider evidence to report the **same exact evaluation bank slot**. The RPC evidence verifier is given that slot as its minimum context requirement, and the V0 binder additionally requires the quorum minimum and maximum context values to equal the requested evaluation slot exactly. Provider context values that differ from the requested evaluation slot are rejected, even if their skew would otherwise fit the general RPC policy. This intentionally strict rule avoids combining an older ALT account snapshot with a newer SlotHashes snapshot and silently missing a later ALT deactivation.

The V0 size, signature, and account ceilings are checked against the [Solana constants reference](https://solana.com/developers/docs/core/constants-reference) and [Solana transaction-size upgrade notes](https://solana.com/upgrades/larger-transaction-sizes): the V0 limit remains 1,232 bytes and 64 account locks, while the 4,096-byte increase applies to V1. The SlotHashes account identity and purpose are documented by the [Solana account types documentation](https://solana.com/developers/docs/core/accounts/account-types). The serialized account is parsed as the SlotHashes vector; the Solana SDK documentation describes retrieving the account through RPC and deserializing it as `SlotHashes` ([SDK SlotHashes module](https://docs.rs/solana-sdk/latest/solana_sdk/sysvar/slot_hashes/index.html)).

### 4. ALT deactivation and warm-up

The authenticated SlotHashes slot list is passed into `verifyAltSnapshot`, not caller-supplied slot numbers. A deactivating table is accepted only if its deactivation slot is still represented in the authenticated recent SlotHashes list (or equals the evaluation slot, per ALT rules). A deactivation slot absent from that list fails closed. Same-slot extension warm-up and selected index bounds remain enforced by the ALT verifier.

## CI evidence

- GitHub Actions run 36 passed on commit `f39250c7413ba65c667532fa81636c5d20257343`: 54 tests passed, 0 failed, including the original Trusted RPC evidence suite.
- GitHub Actions run 41 passed on commit `cb271bb3bb890e83159a70b009c79b45bad108cb`: 64 tests passed, 0 failed, including the initial V0/ALT binding suite.
- GitHub Actions run 49 passed on commit `2ea4047921e560098db195b33b09acde63984458`: 74 tests passed, 0 failed. This run preceded the final exact-bank-context tightening and the added SlotHashes suite; it is not evidence for the latest head.
- The workflow now runs the Tx Guard/signature-boundary, CPI, ALT snapshot, Trusted RPC evidence, V0/ALT binding, and SlotHashes evidence suites. - GitHub Actions run 57 passed on commit `b686e4d3f3340f11174210aeb12f21aa47af01dc`: 75 tests passed, 0 failed, including the new SlotHashes verifier and exact-bank-context binding tests.

- GitHub Actions run 60 passed on commit `dd4c226829a46d405ee806963a7fd0db49533391`: 77 tests passed, 0 failed. This includes the additional V0 compiled-instruction index and final resolved-account-order regression cases.

- GitHub Actions run 64 passed on commit `63ad06bd62d111e2ce246fd9702ba945a6e3303f`: 77 tests passed, 0 failed, on the complete Node.js regression suite.
- The separate [Cloudflare workerd compatibility run 1](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/50627565326) passed on the same commit. It executed the verifier modules inside a local workerd runtime and confirmed Ed25519, SHA-256, base64 globals, V0 parsing, the synthetic two-operator Trusted RPC quorum, SlotHashes parsing, and complete V0-to-ALT binding. The smoke harness uses only synthetic ephemeral keys and fabricated data; it is not a deployment and does not import or mutate the live `worker.js` or production Wrangler configuration.

- GitHub Actions run 66 passed on commit `14ccf0da7bb89b8a4cc362da0363a05bf8326bf3`: 78 tests passed, 0 failed. The added signing-boundary regression confirms that V0 still cannot reach the injected signer.

- GitHub Actions run 73 passed on commit `0626b0f74da50b8c73c8b52f40fec9f747ab83e5`: 81 tests passed, 0 failed. New regressions enforce the V0 1,232-byte packet ceiling, 12-signature ceiling, and exact 64-account boundary (65 is rejected).
- The isolated [Cloudflare workerd compatibility run 10](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/50628638270) passed on the same commit. It revalidated Ed25519, SHA-256, base64, V0 parsing, the synthetic Trusted RPC quorum, SlotHashes, and ALT binding inside local workerd.

- GitHub Actions run 75 passed on commit `c85bdd45fcc7488ae3ddebbcfba6d696135da9a1`: 81 tests passed, 0 failed. Boundary tests now prove that exactly 1,232 bytes and 12 signatures are accepted by the parser, while 1,233 bytes and 13 signatures are rejected; the resolved account-key boundary accepts 64 and rejects 65.
- The isolated [Cloudflare workerd compatibility run 12](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/50628768135) passed on the same commit, confirming the verifier bundle remains compatible with local workerd after the V0 limit hardening.

- GitHub Actions run 79 passed on commit `afe6a29d218828dbcbb7bf5ca159f451847af3e8`: 82 tests passed, 0 failed. A new two-ALT regression confirms Solana's global loaded-key order (all writable keys across tables, then all readonly keys) and validates compiled instruction indexes against that final order. Resolved ALT address records are now individually frozen.
- The isolated [Cloudflare workerd compatibility run 16](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/50629035826) passed on the same commit.

- GitHub Actions run 84 passed on commit `514a5f04e71bb6f6a27f358e036c0fab37fb3836`: 83 tests passed, 0 failed. The parser now also enforces the 64 top-level instruction ceiling; exactly 64 is accepted and 65 is rejected.
- The isolated [Cloudflare workerd compatibility run 21](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/50629281062) passed on the same commit.

- GitHub Actions run 86 passed on commit `ef48ad4d38295a36cb0e64192610fe3005c25d58`: 83 tests passed, 0 failed. The Node regression suite still enforces the 64-instruction boundary.
- The isolated [Cloudflare workerd compatibility run 23](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/50629553641) passed on the same commit. The worker smoke test now also verifies fail-closed rejection of 65 instructions, 13 signatures, and an oversized V0 packet inside local workerd, in addition to Ed25519, SHA-256, base64, V0 parsing, Trusted RPC quorum, SlotHashes, and ALT binding.

- GitHub Actions run 89 passed on branch head `287a18b15478770a8610b9b1fec0666a0da6d9ed`: 83 tests passed, 0 failed. This includes the latest exact V0 instruction-boundary test and the clarified runtime-trace documentation.
- The isolated [Cloudflare workerd compatibility run 26](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/50629649740) passed on the same head. The smoke test accepted exactly 64 top-level instructions and rejected 65, 13 signatures, and oversized V0 packet input within workerd.

The successful runs validate the isolated code and local runtime harness. This stage remains partial because production provider provenance and live Worker integration are still blocked.

The parser's 64 top-level-instruction ceiling is a conservative structural upper bound. Solana's runtime `MAX_INSTRUCTION_TRACE_LENGTH` counts the combined top-level and CPI trace, so a transaction with 64 top-level instructions can still fail during execution if it invokes any CPI. Parser acceptance is not runtime execution acceptance. The V0 packet/signature/account ceilings are cross-checked against the [official Solana runtime constants reference](https://solana.com/developers/docs/core/constants-reference) and [transaction pipeline](https://solana.com/developers/docs/core/transactions/transaction-pipeline). The 4,096-byte larger-transaction upgrade applies to transaction v1; it does not relax the legacy/V0 1,232-byte packet ceiling.

All fixtures use ephemeral synthetic Ed25519 keys and fabricated account bytes. They validate local parsing and verification behavior only; they are not live RPC collection, production trust, or on-chain truth evidence.

## Remaining blockers

1. No production-approved provider/operator registry, independently governed attestor keys, key rotation/revocation process, or real collection service.
2. No authenticated live RPC evidence collected from independent production providers.
3. No independent verification of provider/operator independence or upstream RPC truth.
4. No integration evidence for the live Worker or its production Cloudflare bindings. The isolated workerd harness tests only the verifier modules.
5. The binding result is not consumed by `tx-guard.js`, `tx-guard-signing-boundary.js`, or `worker.js`. A new signing-boundary regression proves that a V0 message is rejected before the injected signer is invoked. The workerd smoke harness is isolated and test-only.
6. V0 remains rejected by the existing transaction guard. The new V0 verifier is isolated test/review code, not authorization to sign.
7. No real wallet-signing boundary test, transaction submission, or Mainnet readiness proof has been performed.

## Required next gates

- Re-run the complete isolated CI suite on the latest branch head and inspect all job logs.
- Independently review the SlotHashes binary layout and ALT deactivation semantics against the exact Solana runtime version targeted by the project.
- Define and approve immutable production trust-policy provisioning and attestor key custody before accepting any real provider evidence.
- Prove Worker runtime support for the verifier APIs without modifying live Worker/Cloudflare state.
- Perform a separate threat-model review of the transaction/message binding and signer boundary before considering any integration.
- Keep V0 disabled until all of those gates are complete and explicitly approved.

## Non-actions and release boundary

- No PR was created, merged, approved, or marked ready.
- No production deployment was performed.
- No wallet secret, private key, or signing credential was requested or used.
- No Mainnet signing, transaction submission, or trading was performed.
- `worker.js`, KV, Durable Objects, secrets, Cloudflare Namespace, and live state were not changed.
- The existing transaction guard continues to reject V0.
