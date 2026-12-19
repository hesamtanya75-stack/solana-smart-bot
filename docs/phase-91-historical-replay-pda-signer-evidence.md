# Phase 91 — Historical replay schema-v2 PDA signer evidence binding

Status: **schema-v2 replay validator consumes runtime signer authorization records as untrusted observations; trust flags remain fail-closed**.

## A — Analyze

Phase 89 added a runtime-owned signer authorization record at Agave's CPI privilege verifier. Phase 90 added a detached-signature boundary for runtime trace artifacts. The historical replay schema-v2 validator is a separate consumer boundary and must not silently drop or ignore the new signer authorization records when a runtime trace is carried into a historical replay artifact.

The pinned runtime emits a signer authorization collection on every frame. Root frames and ordinary CPI frames may legitimately contain an empty list. A child-only signer must have exactly one matching runtime authorization record when the collection is present; inherited message signers must not be misclassified as PDA signers.

## B — Build

Updated `solana-agave-historical-replay-evidence.js` to validate optional `signerAuthorizations` arrays on schema-v2 frames.

For each record, the validator requires:
- Exact fields: caller program ID, callee program ID, transaction account index, and public key.
- The caller ID matches the exact parent frame.
- The callee ID matches the child frame.
- The transaction account index resolves to the canonical SDK-decoded transaction account key.
- The child frame reports that account as signer.
- The caller frame does not already report that account as signer.
- Authorization account indexes are unique within the child frame.

When a frame includes the new collection, missing child-only signer records, duplicate records, malformed records, mismatched caller/callee IDs, and records attached to root frames fail closed. Empty root-frame collections and inherited signer observations are accepted.

The validator exposes `runtimeAcceptedInvokeSignedObservationCount` as a diagnostic count. It does not set signer verification or producer trust flags.

Regression coverage now includes valid PDA signer evidence, inherited signer distinction, empty root/ordinary CPI arrays, and mismatched/duplicate/missing/root-attached authorization records. The v1 runtime trace validator was also corrected to accept empty root-frame authorization arrays, matching the pinned Agave frame representation.

## C — Confirm / limits

The schema-v2 validator still reports:
- `signerPrivilegesVerified: false`
- `writablePrivilegesVerified: false`
- `producerAuthenticityVerified: false`
- `historicalReplayVerified: false`
- `execution: not-authorized`

A structurally consistent record does not authenticate the Agave producer or prove external historical-ledger provenance. Phase 90's detached signature check proves only that the supplied key verifies the signature over the canonical payload; it does not authenticate the key registry or verifier context origin.

## Remaining gates

1. Connect the schema-v2 historical replay artifact to the canonical runtime trace export without caller-supplied privilege records.
2. Bind the exact replay artifact, pinned Agave source/patch/binary provenance, and verifier-owned nonce/audience through an independently governed producer key registry.
3. Authenticate trusted time, revocation, and durable anti-rollback state outside the application and artifact-submitter trust boundary.
4. Reproduce the same schema-v2 artifact through the concrete read-only canonical ledger replay adapter and verify its manifest and bank hashes.
5. Promote no privilege or execution flag until the external trust gates pass.

## Safety

PR #133 remains Open/Draft/unmerged. No signing, transaction submission, Mainnet activation, Production deployment, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret/state mutation, or live-state migration. Paper Trading and Dashboard remain preserved. Always keep `execution: not-authorized`.
