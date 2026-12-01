# Historical capture cursor regression hardening

## Scope

This phase adds regression coverage for cursor behavior under operator-key rotation, stream identity rotation, rooted-chain forks, and sequence gaps. It does not add a production route, Durable Object binding, namespace, secret, or deployment configuration.

## Added cases

The cursor suite now includes the original eight cases plus four additional cases:

1. A changed operator public key cannot silently replace the key pinned into an initialized cursor.
2. A changed stream ID cannot reuse or reset the old stream cursor.
3. A manifest with a valid operator signature but a discontinuous parent hash is rejected and leaves sequence, revision, and prior digest unchanged.
4. A correctly signed manifest that starts after the expected sequence is rejected without advancing the cursor.

The rotation tests assert that the persisted record remains intact and that the cursor returns fail-closed rather than initializing a replacement record.

## Review corrections

During source review, two correctness issues were found and corrected:

- Literal escaped newline sequences in the cursor bounds checks were converted to actual source line breaks so the module parses as JavaScript.
- The composed evidence validator now preserves the manifest-authentication and rooted-chain-authentication flags when later transaction binding or structural evidence checks reject the evidence. Its overall `verified` result remains `false`.

The composition regression test asserts this distinction.

## Validation status and limits

These are source-level additions and review corrections. No local Node test execution or exact-head GitHub Actions run has been confirmed. Do not treat the new cases as passed until the repository's test workflow executes against the exact branch head.

The cursor remains isolated and unbound. No merge, production deploy, Mainnet trading/signing/submission, Cloudflare resource or secret mutation, or live-state migration is included.
