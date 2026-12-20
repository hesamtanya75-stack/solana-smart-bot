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

No independently validated CPI trace capture/resolver has been added in this
isolated branch. A future implementation must not infer CPI execution solely
from top-level instructions. It must preserve transaction signature, slot,
outer instruction index, inner instruction index, stack height (when supplied),
program ID, account-index mapping, and loaded-address provenance. Missing,
inconsistent, or truncated trace data must fail closed for any policy that
depends on CPI behavior.

The trace evidence must be bound to the exact unsigned message being reviewed;
it must not be treated as proof that a later-mutated transaction has the same
execution path.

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
- No keys are loaded, no RPC is accessed, and no transaction is submitted.

## Verification status

The branch contains 20 focused Node.js regression tests and a dedicated
GitHub Actions workflow. At the time this note was written, no workflow run
was returned for the latest push commit, so the tests are **not yet verified
as passing**. The latest commit still has no associated Actions run in the
available GitHub run query. A reported Deno Deploy status failure is not
evidence that these tests ran; no deployment was initiated as part of this work.

## Explicit non-actions

- No pull request was merged.
- No production deployment was performed.
- No wallet secret or private key was requested or used.
- No signing, transaction submission, or Mainnet trading was performed.
- `worker.js`, KV, Durable Objects, secrets, and live state were not changed.
