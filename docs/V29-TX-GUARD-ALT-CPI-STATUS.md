# V29 Tx Guard: ALT and CPI Safety Status

## Scope

This note records the isolated review state on branch
`v29-tx-guard-signing-boundary-review`. It does not authorize signing,
submission, deployment, or production activation.

## Address Lookup Tables (ALT)

Versioned Solana transactions remain rejected by `tx-guard.js`. A standalone
pure verifier now exists in `alt-snapshot-verifier.js`, with tests in
`tests/alt-snapshot-verifier.test.cjs`. It validates the supplied account
owner, canonical ALT account-data layout, initialized state, address-vector
length, snapshot freshness, last-extension metadata, same-slot warm-up
visibility, selected indexes, and deactivation status against supplied
SlotHashes evidence.

This is structural validation of caller-supplied data only. It does not fetch
or authenticate the RPC account response, authenticate SlotHashes provenance,
or prove the snapshot belongs to the transaction's bank. It is not connected
to the v0 parser and does not authorize enabling versioned transactions.

The current caller-supplied ALT configuration is not sufficient evidence for
signing because it does not establish, by itself:

- that the table account is owned by the Address Lookup Table Program;
- that the table state and address vector came from a trusted RPC account
  response at a recorded context slot;
- that writable and readonly indexes resolve against one canonical ordered
  address vector;
- that the table is active and not deactivated;
- that recently extended addresses satisfy the slot warm-up rule;
- that the snapshot is fresh enough for the signing decision.

Until those properties are validated, accepting v0 transactions would be
unsafe. This is an intentional fail-closed restriction, not completed ALT
support.

## CPI and inner-instruction evidence

An isolated, pure metadata verifier now exists in `cpi-trace-verifier.js`,
with regression coverage in `tests/cpi-trace-verifier.test.cjs`. It accepts
an already-fetched getTransaction-style result and checks the expected
transaction signature and slot, successful execution status, presence of
inner-instruction metadata, unique/in-range outer indexes in canonical
ascending order, and in-range program/account indexes for both outer and inner
instructions. It also
requires the expected transaction ID and RPC first signature to be canonical
base58 encodings of exactly 64 bytes, and each compiled instruction's data to
be a canonical base58 string. This is structural signature-format validation,
not cryptographic transaction-signature verification.
It resolves account indexes in Solana's ordered
sequence: static keys, loaded writable keys, then loaded readonly keys. Every
static and loaded account key must also be a canonical base58 encoding of
exactly 32 public-key bytes; arbitrary non-empty strings are rejected.

The verifier preserves outer instruction index, inner instruction index,
program ID, account-index mapping, and loaded-address provenance. It enforces
the 64-account resolved-key ceiling and the runtime's 64-entry maximum across
the combined top-level and CPI instruction trace. A supplied stack height must
be an integer of at least 2; when absent it is explicitly marked unavailable
and is never inferred. Missing
inner-instruction metadata fails closed. A present empty array is
distinguished as "trace metadata present, no CPI observed" rather than being
confused with missing evidence.

This is structural verification only. It does not fetch RPC data, authenticate
the RPC provider, cryptographically verify the transaction signature, prove
metadata completeness against a validator, or connect CPI results to a live
signer. It must not be used as production authorization. Policies depending on
CPI still require a trusted RPC/evidence acquisition path and independent
validation of completeness and provenance.

## Current guard boundary

- Only one required signature is accepted: the configured writable fee payer.
- Pre-existing nonzero signature bytes are rejected.
- Program IDs must be in a non-empty configured allowlist.
- Instruction account references must be the wallet, an allowlisted program,
  or a pinned expected swap account.
- Transactions with no instructions are rejected.
- Compact-u16 lengths and base64 inputs must use canonical encodings.
- Instruction program accounts must be readonly.
- System Program SOL transfers must originate from the configured wallet, use
  writable source/destination accounts, and target a pinned expected account.
- Versioned transactions are rejected pending verified ALT snapshots.
- The signing boundary requires an explicitly injected signer, checks that the
  signed payload preserves the exact guarded message, rejects an empty
  signature slot, and verifies the Ed25519 signature against the configured
  wallet public key using WebCrypto. It snapshots and deep-freezes the validated
  policy before crossing the asynchronous signer boundary, then verifies the
  result against that immutable wallet key; caller mutation of the original
  config while the signer is pending cannot change the verification identity.
  A regression test covers this mutation race. This is still a standalone test
  boundary, not an integrated production signer or approval to sign live
  transactions.
- The CPI and ALT verifiers consume caller-supplied RPC-shaped data only; they
  do not access RPC or establish RPC provider/SlotHashes trust.
- The ALT verifier is not wired into the v0 transaction parser; v0 remains
  rejected.
- The only private key used in regression tests is a deterministic,
  test-generated Ed25519 fixture; it is not a user wallet key.
- No production wallet keys are loaded, no RPC is accessed, and no transaction
  is submitted.

## Verification status

The latest verified parent before this change was
`9c5b81ee4590b728087655a00bec7fac5745c085`. The previous isolated Node
workflow passed 83 tests and the Cloudflare Workerd compatibility workflow
passed. This change adds regression coverage for the combined 64-instruction
trace ceiling; the updated CI runs must pass before this change is considered
verified. The separate Deno Deploy status was previously failed and remains
outside the two isolated GitHub Actions workflows.

## Explicit non-actions

- No pull request was merged.
- No production deployment was performed.
- No wallet secret or private key was requested or used.
- No signing, transaction submission, or Mainnet trading was performed.
- `worker.js`, KV, Durable Objects, secrets, and live state were not changed.


## CPI loaded-address metadata completeness checkpoint

The CPI trace verifier now cross-checks raw JSON `message.addressTableLookups`
descriptors against `meta.loadedAddresses`. It rejects malformed lookup
descriptors, non-byte lookup indexes, absent loaded-address metadata when
lookup indexes are declared, and writable/readonly loaded-address counts that
do not match the descriptor totals. This prevents a structurally plausible CPI
trace from silently treating a truncated loaded-address list as complete.

This remains a structural consistency check, not proof that an RPC provider
returned honest or complete transaction metadata. Parsed RPC encodings may
represent resolved keys directly in `message.accountKeys`; the verifier does
not independently authenticate that representation. The separate Trusted RPC
attestation verifier currently covers finalized `getAccountInfo` account
evidence, not `getTransaction` CPI metadata. Production provenance for CPI
metadata therefore remains BLOCKED pending an independently governed
attestation/collection design and live provider evidence.

Regression coverage added for missing loaded-address metadata, mismatched
descriptor counts, and malformed lookup indexes. CI status for these new
changes is pending until a new exact-head GitHub Actions run completes.


## Additional CPI ALT descriptor provenance guard

The verifier now also fails closed when an RPC transaction explicitly reports
version `0` but omits `message.addressTableLookups`. It rejects any response
that includes `meta.loadedAddresses` without the corresponding raw lookup
descriptors, even when the top-level transaction version is omitted. This
prevents accepting resolved writable/readonly keys without a descriptor
envelope that can be cross-checked.

This remains a structural RPC-response consistency check. It does not
cryptographically authenticate `getTransaction` metadata or establish that
the RPC provider is independent. Parsed/normalized responses and upstream
collector provenance remain outside the verifier's trust boundary and must
remain blocked for production use until independently attested.


The regression fixtures use Solana's JSON `getTransaction` response shape:
the transaction version is a top-level response field, while
`message.addressTableLookups` belongs to the transaction message. The 64-key
boundary case also aligns descriptor index counts with the corresponding
loaded writable/readonly metadata counts. Exact-head CI for this follow-up
fixture correction must complete before this checkpoint is marked PASS.
