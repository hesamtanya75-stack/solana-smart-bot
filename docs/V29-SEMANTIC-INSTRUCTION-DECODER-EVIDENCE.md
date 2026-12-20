# V29 Semantic Instruction Decoder — Standards Evidence and Gate Requirements

Date: 2026-12-19

## Scope and disposition

This is an implementation-evidence and remaining-gate note for PR #139. It is not an independent security audit, ABI approval, or authorization to sign or submit transactions.

Current disposition:

- PR #139 stays Draft, Open, and Unmerged.
- The production program manifest stays empty and fail-closed.
- The unsigned builder remains construction-only and non-authorizing.
- No wallet signing, RPC transaction submission, Mainnet trading, Production deployment, or live-state access is permitted by this work.

## Primary-source requirements

### 1. Token accounts and associated token addresses

Solana token accounts hold a balance for one mint and token-account owner. An associated token address is derived from the wallet owner, token-program ID, and mint under the Associated Token Program. Classic Token and Token-2022 are distinct programs; the selected token program is part of the derivation.

Before any future authorization, a complete policy must:
- Bind the mint account's owning token program using authenticated, sufficiently fresh account evidence.
- Derive the expected ATA using the immutable wallet owner, mint, and exact token-program ID.
- Compare the derived address with the account address actually referenced by the compiled instruction.
- Validate the fetched token account's outer program owner, internal mint, token-account owner, state, and all policy-relevant extensions.
- Reject ambiguous or unsupported Token-2022 extensions.

Sources:
- https://solana.com/developers/docs/tokens
- https://solana.com/developers/docs/payments/how-payments-work
- https://solana.com/developers/docs/tokens/basics/create-token-account

### 2. Transfer instruction semantics

TransferChecked carries the mint and decimals so the token program can check mint identity and token precision. Token-2022 has additional extension-aware transfer paths and behaviors; decoding the base TransferChecked layout is not equivalent to understanding every Token-2022 mint/account extension.

A complete policy must:
- Decode exact instruction variants and reject unknown, trailing, or malformed encodings.
- Bind source token account, mint, destination token account, authority, atomic amount, and decimals to authenticated immutable order intent.
- Validate distinct account roles and signer/writable privileges.
- Account for transfer-fee, transfer-hook, permanent-delegate, confidential-transfer, and other relevant extensions; reject unsupported paths.

Sources:
- https://solana.com/developers/docs/tokens/basics/transfer-tokens
- https://github.com/solana-program/token/blob/main/interface/src/instruction.rs
- https://spl.solana.com/token/

### 3. Jupiter Swap API v2 /build and CPI

Jupiter /build returns raw instructions and may include compute-budget, setup, swap, cleanup, other instructions, and address lookup tables. Integrators assemble the transaction and remain responsible for validation and simulation. Program labels are descriptive metadata, not a reviewed ABI or trust root.

A complete transaction policy must treat every instruction as untrusted, resolve all compiled account indexes, validate each top-level instruction and the transitive CPI call graph, and reject unknown programs, variants, account roles, privileges, and ALT state. Simulation is not semantic proof and must never sign or submit.

Sources:
- https://developers.jup.ag/docs/swap/build
- https://developers.jup.ag/docs/api-reference/swap/program-id-to-label
- https://developers.jup.ag/docs/swap

## Implemented offline/test-only components at this revision

### ATA derivation

`solana-associated-token-address.js` derives the ATA PDA using the canonical seed order [owner, tokenProgramId, mint] under the Associated Token Program. It uses Node built-ins and local Base58/Ed25519 point checks, requires an explicit supported token program, and does not default to classic Token. Tests include a pinned classic-token reference vector and a distinct Token-2022 derivation. Derivation alone does not prove mint ownership, account existence, account state, or authorization.

### Raw token-account binding

`solana-token-account-verifier.js` is an offline parser for caller-supplied raw account bytes; it makes no RPC call and proves no freshness. It checks the derived ATA address, outer account program owner, internal mint, token-account owner, initialized state, and base-layout COption tags.

For classic Token it accepts exactly the 165-byte base layout. For Token-2022 it accepts only the exact 170-byte base-plus-zero-length-ImmutableOwner layout (account type 2 and extension type 7); other lengths, extension types, and TLV layouts fail closed. This is deliberately not a general Token-2022 TLV parser and does not verify transfer-fee, transfer-hook, permanent-delegate, or other mint/account extension semantics. Successful output remains non-authorizing.

### Narrow TransferChecked decoding and intent comparison

`solana-token-instruction-decoder.js` decodes only the standard single-authority TransferChecked wire layout (tag 12, exact 10-byte payload, four account roles) for classic Token and Token-2022. It rejects multisig, unknown variants, malformed layouts, and extra bytes. It does not decode extension-specific transfer instructions or establish deployed program identity, CPI behavior, or account state.

`solana-token-intent-validator.js` compares the decoded token program, source, mint, destination, authority, atomic amount, and decimals with a frozen, flat intent object. It proves only equality of supplied values at comparison time; it does not authenticate the intent's origin or prove the decoded values came from a trusted order store.

### Compiled top-level instruction decoding

`solana-compiled-token-instruction-decoder.js` accepts a bounded canonical serialized unsigned v0 transaction, derives program/account keys and signer/writable flags from the compiled message plus supplied ALT objects, and decodes supported top-level TransferChecked instructions. It does not accept caller-supplied normalized instruction metadata.

The helper does not authenticate ALT account ownership or freshness, transaction provenance, account-state freshness, program deployment identity, CPI behavior, Token-2022 extension semantics, or transaction-wide economic meaning. A successful decode is descriptive only.

### CPI trace account-index resolution and stack-height sanity

`solana-cpi-trace-resolver.js` resolves bounded RPC inner-instruction program/account indexes against the exact unsigned compiled v0 message and matching supplied ALT account objects. It validates top-level group ordering, index bounds, duplicate groups, and available stack-height metadata. When stack height is present, it requires an inner level of at least 2, caps depth at 64, and rejects upward jumps greater than one level between adjacent entries that both provide stack-height metadata. Missing values break the comparison chain; no depth is inferred across a gap. Regression coverage exercises missing metadata before and between known values.

This is structural trace validation only. The RPC trace is not authenticated by this helper; it does not prove that the trace is complete, establish actual CPI invocation semantics, decode inner instruction ABIs, bind nested token movements to the order, or verify deployed program identity. It explicitly returns cpiSemanticsVerified=false and authorization=false. Missing stackHeight values remain unknown, not verified.

### Program manifest

`solana-program-manifest.js` keeps the production instruction manifest empty. It requires deployment identity, code/IDL/schema hashes, discriminator, loader, and upgrade-authority fields for any future entry, and provides an all-or-nothing instruction-set gate. No DEX program or instruction is approved at this revision. Caller-provided allowlists cannot populate or override the manifest.

## Remaining blockers — not verified

1. Independently governed, immutable deployed-program identities and canonical ABI/account-role schemas for each supported DEX instruction.
2. A complete transaction-wide semantic decoder that derives every instruction from the serialized message, including nested CPI, and verifies the entire transitive program/instruction/account-role graph against the reviewed manifest.
3. Authenticated and sufficiently fresh RPC evidence for mint/account ownership, token-account state, ALT owner/content/deactivation/warm-up state, and transaction provenance.
4. Full reviewed Token-2022 mint/account TLV and transfer-extension handling, or an explicit policy that rejects every unsupported extension-bearing asset/path.
5. Authenticated immutable order-intent provenance and end-to-end binding of all token movements, fees, slippage, and destinations to that intent.
6. Independent security review and separate explicit approval before any future signing/submission implementation.

No semantic approval can be responsibly inferred from documentation, labels, a matching program ID, or structural CPI index resolution. The production manifest must remain empty until independent deployment and ABI evidence is reviewed and pinned.

## Test evidence and safety

Focused tests exist for ATA derivation, raw account binding, TransferChecked decoding, frozen-intent comparison, compiled-message decoding, CPI index resolution/stack-height bounds, and the empty manifest's fail-closed behavior. Their status is established only by CI runs attached to the exact current PR head SHA; prior-SHA runs are stale.

All helpers remain offline or read-only and non-authorizing. No production program ID, RPC endpoint, credential, private key, trusted-time root, Cloudflare resource, or live-state value is added or modified by this evidence note. No merge, deployment, signing, submission, or Mainnet action is performed.

## Exact-head review checkpoint — 2026-12-19

The following additional raw token-account canonicalization rule is implemented in `solana-token-account-verifier.js`: when a base-layout COption tag declares `None`, its associated payload bytes must also be all zero. The rule covers the delegate payload, native-reserve payload, and close-authority payload. Non-zero payload bytes are rejected rather than silently accepted as a non-canonical absent value. Regression tests cover all three payload ranges. This remains an offline parser of caller-supplied bytes; it does not authenticate an RPC account response or establish account freshness.

Exact PR #139 head at this checkpoint: `d253936090f6e1b938074a10b8ea6b12b939676e`. The six check-runs attached to that exact SHA completed successfully: order policy, signature reconciliation, unsigned transaction construction (two workflow check-runs), Worker State, and GNPK RFC 10049 v1 live UDP/TCP probes. The PR metadata remains Open / Draft / Unmerged.

The successful checks do not change the semantic release gates above. In particular, the program manifest remains empty; the compiled decoder only describes supported top-level TransferChecked instructions; CPI trace handling remains structural and unauthenticated; and the GNPK result remains one candidate root with four transport/port probes, not an independent multi-operator quorum. The PR is not approved for signing, submission, Mainnet trading, or Production deployment.


## Exact-head review checkpoint — 2026-12-20

The semantic implementation review re-checked the current compiled-message decoder, narrow token instruction decoder, CPI trace resolver, unsigned simulation boundary, and their focused tests. The implementation remains deliberately limited: the compiled decoder describes supported top-level TransferChecked instructions only; the CPI resolver binds RPC-supplied indexes to message keys and checks available stack-height metadata but does not authenticate trace completeness or decode nested CPI semantics; and the simulator treats RPC-returned logs and inner-instruction traces as untrusted evidence. These components continue to report non-authorization and do not sign or submit transactions.

Exact PR #139 head at this checkpoint: `1ea738952381a175244f4c2f6a2b1eac0f4608c6`. All five check-runs attached to this exact SHA completed successfully: GNPK RFC 10049 v1 live UDP/TCP candidate probes, fail-closed order policy tests, Worker state tests, fail-closed unsigned transaction construction tests, and fail-closed signature reconciliation tests. The Worker state job also completed its Worker/Cloudflare runtime regression tests, Deno-to-Cloudflare migration-helper syntax check, and Worker/Durable Object build validation successfully. This is CI evidence for the exact commit only; it is not independent security approval or production readiness evidence.

The GNPK result remains one candidate root/provider with four transport/port probes, not proof of independent operators, root-key custody, upstream independence, or clock provenance, and it is not approved for quorum or production. The production program manifest remains empty and fail-closed. The semantic release blockers listed above remain open, including reviewed deployed-program/ABI identities, transaction-wide nested-CPI semantics, authenticated fresh account/ALT/RPC evidence, complete Token-2022 extension policy, authenticated order-intent provenance, and independent security review.

PR #139 remains Open / Draft / Unmerged. No signing, transaction submission, Mainnet trading, Production deployment, Cloudflare resource mutation, or live-state access was performed.


## Exact-head review checkpoint — 2026-12-20 (RPC/ALT and reconciliation boundary)

A further source-and-test review checked the compiled v0 decoder, CPI account-index resolver, wallet reconciliation, finalized-signature reconciler, and Live Order Durable Object.

- The compiled decoder and CPI resolver require supplied ALT objects to match the lookup-table keys in the unsigned message, but those objects are caller-supplied inputs. Neither helper authenticates the ALT account owner, fetched bank context, deactivation state, extension/warm-up state, or freshness. Their outputs explicitly leave ALT authenticity/freshness false and remain non-authorizing.
- CPI trace handling resolves indexes and applies bounded structural/stack-height checks only. RPC-provided inner-instruction data is not authenticated, trace completeness is not established, and nested instruction ABIs or economic effects are not decoded.
- Finalized signature reconciliation fetches both status and finalized transaction metadata, checks signature/slot/error consistency, and compares canonical transaction metadata across two HTTPS hostnames. This is transport-level corroboration only: distinct DNS hostnames do not establish independent ownership, hosting, upstream, or control-plane independence.
- Critically, `LiveOrderLedgerObject` defaults `rpcProviderPairPolicy` to a function that approves no pair. Without an independently reviewed policy, the terminal reconciler is not installed and the reconcile endpoint fails closed. Existing tests explicitly cover distinct hostnames without approval and a single-provider configuration.
- Wallet reconciliation orders finalized reads using monotonic `minContextSlot`, but the reads are sequential, not an atomic snapshot. Its output is read-only and non-authorizing. Finalized token settlement checks owner token-balance deltas for the two specified mints; it does not establish complete transaction-wide economic semantics or inspect every Token-2022 transfer extension.

No code, provider configuration, Cloudflare resource, secret, or live state was changed during this review. These boundaries reinforce the existing blockers: independently reviewed RPC provider governance, authenticated fresh account/ALT evidence, complete transaction/CPI semantics, Token-2022 extension policy, and independent security approval. PR #139 must remain Open / Draft / Unmerged; signing, submission, Mainnet trading, and Production deployment remain disabled.
