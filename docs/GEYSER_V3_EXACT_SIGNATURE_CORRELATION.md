# Yellowstone Geyser V3 exact-signature correlation

**Status:** isolated deterministic correlation helper; caller-supplied fixtures only. No provider adapter or live subscription is implemented.

## Source contract

The reviewed Yellowstone V3 account notification provides the account-side transaction signature, slot, startup marker, and write version. Its separate transaction notification provides the transaction signature, slot, and block transaction index.

The helper `geyser-v3-exact-signature-correlation.mjs` joins records by exact `(signature, slot)` and, when present, exact `bankIdentity` to disambiguate fork observations. It copies `transactionIndex` only from the uniquely matching transaction notification. It never derives the index from callback order, local sequence, timestamps, or signature-list position.

## Input requirements

Account updates must contain exactly:
- `accountPubkey`: canonical base58 32-byte public key;
- `slot`: positive safe integer;
- `isStartup`: exactly `false`;
- `transactionSignature`: canonical base58 64-byte signature;
- `writeVersion`: non-negative safe integer;
- optional `bankIdentity`: non-empty string up to 128 characters.

Transaction updates must contain exactly:
- `signature`: canonical base58 64-byte signature;
- `slot`: positive safe integer;
- `transactionIndex`: non-negative safe integer supplied by the transaction notification;
- optional `bankIdentity`, with the same semantics.

Unknown fields, accessors, sparse/decorated arrays, malformed keys, invalid indexes, and oversized event counts are rejected. Duplicate transaction notifications for the same signature, slot, and bank identity are rejected. The same signature and slot may be represented separately only when each observation carries a distinct explicit bank identity; mixing identified and unidentified observations is rejected as ambiguous. Distinct signatures claiming the same transaction index within one slot and bank identity are also rejected; identical indexes are permitted only when distinct explicit bank identities distinguish fork observations. Every account update must match exactly one transaction notification at the same signature, slot, and bank identity. If bank identity appears on either side it must appear on both and match exactly.

For each account, slot, and explicit bank identity, input write versions must be strictly increasing. Distinct bank identities are tracked independently so a fork's write sequence cannot contaminate another fork. Duplicate or out-of-order versions are rejected rather than silently sorted.

## Result boundary

A successful result means only that the supplied records passed local shape validation and exact signature/slot correlation. It does not prove the records came from the claimed provider, that the provider delivered every event, that the stream has no reconnect/overflow/retention gaps, or that the transaction is in canonical finalized history.

The helper always returns:
- `providerEventCompletenessVerified: false`;
- `historicalAccountStateVerified: false`;
- `verified: false`.

It is not connected to a Worker route, manifest cursor, Durable Object, settlement, Native Cost, signing, submission, or trading gate.

## Regression coverage

`tests/geyser-v3-exact-signature-correlation.test.mjs` covers a successful join, source-index preservation, multiple writes and ordering, missing signature/slot matches, duplicate transaction notifications, startup snapshots, bank identity mismatch/presence mismatch, invalid indexes, malformed keys/signatures, and hostile accessor rejection.

## Next gates

1. Pin and independently authenticate the actual provider endpoint, validator build, plugin build, interface ABI, and protobuf revision.
2. Capture actual subscription negotiation and prove both account and transaction streams are enabled.
3. Build a separate provider adapter that preserves raw source fields and durable stream continuity.
4. Add integration tests for provider restart, reconnect, backpressure, overflow, truncation, and same-slot multi-transaction interleaving.
5. Corroborate exact transaction-boundary account writes against an independent finalized archival source before any historical account state can be trusted.

No endpoint, credential, secret, Cloudflare resource, Worker binding, Durable Object, KV namespace, deployment, transaction, or live state is used by this helper.
