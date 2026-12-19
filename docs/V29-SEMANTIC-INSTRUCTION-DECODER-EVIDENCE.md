# V29 Semantic Instruction Decoder — Standards Evidence and Gate Requirements

Date: 2026-12-19

## Scope and disposition

This is a standards-evidence and implementation-requirements note for PR #139. It is not an implementation, security audit, ABI approval, or authorization to sign or submit transactions.

Current disposition remains:

- PR #139 stays Draft, Open, and Unmerged.
- The production program manifest stays empty and fail-closed.
- The unsigned builder remains construction-only and non-authorizing.
- No wallet signing, RPC submission, Mainnet trading, Production deployment, or live-state access is permitted by this work.

## Primary-source findings

### 1. Token accounts and associated token addresses

Solana's token documentation states that a token account holds one owner's balance for one mint, and that an associated token account (ATA) is derived deterministically using the wallet owner, mint, and token-program address. The original Token Program and Token-2022 are distinct programs; the correct token program is part of the derivation.

Required verifier behavior before any future authorization:

- Decode and bind the mint account's owning token program.
- Derive the expected ATA using the immutable wallet owner, mint, and that exact token-program ID.
- Compare the derived address to the account address actually referenced by the instruction.
- Independently validate the fetched token account's account owner program, internal token-account owner, mint, state, and relevant extensions.
- Reject ambiguous or unsupported Token-2022 extensions rather than treating them as ordinary SPL Token accounts.

Sources:
- https://solana.com/developers/docs/tokens
- https://solana.com/developers/docs/payments/how-payments-work
- https://solana.com/developers/docs/tokens/basics/create-token-account

### 2. Transfer instruction semantics

Solana's token transfer documentation describes TransferChecked as requiring the mint and decimals, so the token program can check the expected mint and token precision. The Token-2022 documentation recommends checked transfer variants rather than the unchecked Transfer instruction.

Required decoder behavior:

- Decode the exact instruction variant and reject unknown/trailing or malformed encodings.
- Bind source token account, mint, destination token account, authority, amount, and decimals to the immutable order intent.
- Verify the source and destination are distinct where the policy requires an actual transfer.
- Validate signer and writable flags for every account role.
- Account for Token-2022 transfer-fee, transfer-hook, permanent-delegate, and other relevant extensions; reject unsupported extension paths.

Sources:
- https://solana.com/developers/docs/tokens/basics/transfer-tokens
- https://github.com/solana-program/token/blob/main/interface/src/instruction.rs
- https://spl.solana.com/token/

### 3. Jupiter Swap API v2 /build

Jupiter documents /build as a raw-instruction route (Metis on-chain routing). The response can contain compute-budget, setup, swap, cleanup, other instructions, and address lookup tables. Integrators assemble the transaction and are responsible for their own simulation and transaction landing. Jupiter's /program-id-to-label endpoint maps program IDs to human-readable labels; labels are descriptive metadata, not a reviewed instruction ABI or trust root.

Required verifier behavior:

- Treat every returned instruction as untrusted input, including setup, cleanup, and other instructions.
- Resolve each instruction's program ID from the compiled transaction message, including address lookup table indexes.
- Require a separately reviewed program identity and exact instruction ABI/discriminator for every instruction that may be authorized.
- Validate every account role, signer/writable privilege, mint, owner, amount, fee, and destination against immutable order evidence.
- Reject unknown programs, unknown instruction variants, unreviewed CPI paths, and unreviewed ALT usage.
- Simulate only the exact serialized unsigned transaction through an explicitly injected read-only transport; simulation is not proof of semantic safety and must never sign or submit.
- Do not treat Jupiter labels, route labels, or caller-supplied allowedProgramIds as authorization.

Sources:
- https://developers.jup.ag/docs/swap/build
- https://developers.jup.ag/docs/api-reference/swap/program-id-to-label
- https://developers.jup.ag/docs/swap

## Repository implications

The current unsigned builder accepts a caller-provided allowedProgramIds set to perform a bounded envelope check. That set is not an independently governed trust root. The builder reports semanticVerification = "not-performed", quoteAuthenticityVerified = false, execution = "not-authorized", authorization = false, signed = false, and submitted = false.

The new `solana-token-instruction-decoder.js` decodes only the base single-authority `TransferChecked` layout (tag 12, exact 10-byte data, four account metas) for the original Token Program and Token-2022. It deliberately rejects multisig, Token-2022 extension instructions, and all other variants. Its output explicitly marks account state, ATA, deployment identity, CPI, and authorization as unverified/false.

The new `solana-associated-token-address.js` derives the ATA PDA using the canonical seed order `[owner, tokenProgramId, mint]` under the Associated Token Program. It uses Node's built-in `node:crypto` SHA-256 plus local Base58 and Ed25519 compressed-point checks; it does not rely on an undeclared `@solana/web3.js` package. It requires an explicit allowlisted token program and never defaults to classic Token. Its tests pin a classic-token reference vector and check that Token-2022 derives a distinct address for the same owner/mint. The result is only a deterministic address; it does not establish mint ownership, account existence, account initialization, or execution authorization.

The current program manifest is intentionally empty. Its identity fields (cluster, program ID, ProgramData address, loader ID, deployed code hash, IDL hash, instruction discriminator, account-schema hash, and upgrade authority) are appropriate evidence categories, but no DEX instruction is approved merely because its program ID or display label is known.

No code-level semantic approval can be responsibly added from the documentation alone. The exact deployed program identity, canonical ABI/IDL, account-role schemas, CPI behavior, upgrade authority, and token/ALT behavior must be independently reviewed for each supported instruction variant.

## Next implementation sequence — offline/test-only

1. Define a typed decoded-instruction representation whose source is the compiled unsigned transaction, not caller-supplied instruction metadata.
2. Add a reviewed decoder for narrowly scoped standard Token and Token-2022 instructions, with explicit supported-variant tables and negative tests.
3. Add ATA derivation and token-account state binding tests for both token programs.
4. Keep all Jupiter/DEX program instructions rejected until exact deployed identity and canonical ABI/account-role/CPI evidence has been reviewed and pinned in a separately governed manifest.
5. Add tests for unknown discriminators, malformed data, wrong mint, wrong owner, wrong token program, wrong ATA, incorrect decimals, unsupported extensions, extra signers, writable escalation, unknown CPI, and ALT index resolution.
6. Preserve the empty production manifest and all non-authorizing result flags until a separate independent review approves a complete instruction policy.

## Safety statement

This note changes no runtime behavior and authorizes no transaction. No production program ID, RPC endpoint, credential, private key, trusted-time root, Cloudflare resource, or live-state value is added or modified. No merge, deployment, signing, submission, or Mainnet action is performed.


### 4. Offline raw token-account binding verifier

The new `solana-token-account-verifier.js` accepts an already-fetched raw account record and performs no RPC or other network access. It checks that the account address equals the deterministically derived ATA, the outer account program owner equals the explicitly selected Token or Token-2022 program, and the base-layout internal mint and token-account owner equal the expected mint and wallet. It also checks the base account state and COption tags.

The parser intentionally accepts only the exact 165-byte base token-account layout. It rejects longer Token-2022 records, including extension-bearing ATAs, until a complete and reviewed TLV extension parser exists. It does not infer that the base prefix is sufficient to understand Token-2022 extension semantics. The result is a verification of the supplied byte record only; it is not an RPC freshness guarantee, deployed-program identity check, semantic instruction approval, or transaction authorization. All result flags retain `authorization: false`.

The corresponding tests cover correct binding, mismatched outer program owner, mismatched internal mint/owner, wrong address, uninitialized/frozen state, malformed option tags, and fail-closed rejection of extension-bearing Token-2022 data.


### 5. Offline TransferChecked order-intent binding

The new `solana-token-intent-validator.js` compares the narrow decoder's seven output fields (token program, source, mint, destination, authority, atomic amount, and decimals) against a frozen, flat order-intent object. It rejects missing/extra fields, unfrozen objects, malformed values, and any mismatch. This proves only that the supplied decoded fields equal the supplied frozen object at comparison time.

It does not authenticate who created the intent, prove that it came from a trusted order store, derive the decoded instruction from the compiled transaction, verify account state/ATA/program deployment/CPI, or authorize signing/submission. All successful results continue to report `authorization: false`, `signed: false`, and `submitted: false`. This helper is an offline policy-binding primitive, not a production semantic approval gate.


### 6. Compiled-message-derived top-level TransferChecked decoding

The new `solana-compiled-token-instruction-decoder.js` accepts only a bounded, canonical base64 serialized unsigned v0 transaction. It deserializes the actual message, resolves compiled instruction program/account indexes from the message plus explicitly supplied AddressLookupTableAccount objects, and derives signer/writable privileges from the compiled message before passing the normalized instruction to the narrow TransferChecked decoder. It does not accept caller-supplied decoded instruction metadata.

The focused tests construct a real unsigned v0 message and check that the decoded token accounts, mint, authority, amount, and decimals come from the compiled message. Signed transactions and malformed serialized input are rejected. The helper reports only supported top-level TransferChecked decodes; it does not decode CPI instructions.

Important limitations remain: supplied ALT objects are not independently authenticated or freshness-verified; transaction origin and intent provenance are not authenticated; RPC simulation and account-state freshness are not established; CPI semantics, program deployment identity, Token-2022 extensions, and transaction-wide economic meaning are not verified. A successful decode remains descriptive and non-authorizing (`authorization: false`, `signed: false`, `submitted: false`). The production program manifest remains empty.
