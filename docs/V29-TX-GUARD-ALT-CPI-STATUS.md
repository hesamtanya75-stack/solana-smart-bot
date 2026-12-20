# V29 Tx Guard: ALT and CPI Safety Status

## Scope

This note records the isolated review state on branch
`v29-tx-guard-signing-boundary-review`. It does not authorize signing,
submission, deployment, or production activation.

## Address Lookup Tables (ALT)

Versioned Solana transactions are rejected by `tx-guard.js` until a separate
verified ALT snapshot path exists.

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
inner-instruction metadata, unique/in-range outer indexes, and in-range
program/account indexes. It resolves account indexes in Solana's ordered
sequence: static keys, loaded writable keys, then loaded readonly keys.

The verifier preserves outer instruction index, inner instruction index,
program ID, account-index mapping, and loaded-address provenance. A supplied
stack height must be an integer of at least 2; when absent it is explicitly
marked unavailable and is never inferred. Missing inner-instruction metadata
fails closed. A present empty array is distinguished as "trace metadata
present, no CPI observed" rather than being confused with missing evidence.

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
  signed payload preserves the exact guarded message, and rejects an empty
  signature slot. It does **not** cryptographically verify Ed25519 signatures
  and is not an integrated production signer.
- The CPI verifier consumes caller-supplied RPC-shaped data only; it does not
  access RPC or establish RPC provider trust.
- No keys are loaded, no RPC is accessed, and no transaction is submitted.

## Verification status

The branch contains 20 Tx Guard regression tests plus 10 CPI trace verifier
regression tests (30 total). GitHub Actions run 19 completed successfully,
including both test files. The isolated test workflow completed successfully: run 19, job
`tx-guard-signing-boundary`, including the Node.js test command for both
files. This is evidence that the 30 tests passed in that CI run. The separate
Deno Deploy status remains failed and is not evidence of a test failure; no
deployment was initiated as part of this work.

## Explicit non-actions

- No pull request was merged.
- No production deployment was performed.
- No wallet secret or private key was requested or used.
- No signing, transaction submission, or Mainnet trading was performed.
- `worker.js`, KV, Durable Objects, secrets, and live state were not changed.
