# Historical token-account capture-manifest authentication

## Scope

`historical-token-account-capture-manifest.mjs` adds a standalone verifier for a signed Geyser capture-manifest. It is deliberately not wired into settlement, native-cost reconciliation, principal evidence, the coordinator, or any live-trading path.

The verifier checks three distinct claims:

1. **Pinned operator authentication.** An Ed25519 signature is checked against `trust.pinnedOperatorPublicKey`, supplied by verifier-owned configuration. The operator key carried in the manifest is never trusted as its own pin.
2. **Stream continuation.** The stream ID, next expected sequence, and previous manifest digest must match verifier-owned continuation state. The signed sequence range must be dense and its declared event count must equal the inclusive range length.
3. **Rooted parent continuity.** Every supplied rooted checkpoint must link to the immediately preceding checkpoint by both parent slot and parent blockhash, beginning at the configured trusted root anchor. The target transaction's exact slot and blockhash must occur in that chain.

## Manifest contract

The signed payload schema is `solana-historical-capture-manifest/v1`. It binds the operator public key, stream ID, event sequence range/count/digest, previous manifest digest, target transaction signature/slot/index/blockhash, capture coverage assertions, and rooted checkpoint chain. The signature is over deterministic canonical JSON with recursively sorted object keys.

The trust input is separate from the untrusted manifest and must contain:

- `pinnedOperatorPublicKey`: the operator's 32-byte Ed25519 public key in canonical base58.
- `expectedStreamId`: the configured stream identity.
- `expectedNextSequence`: the next sequence expected by the verifier's durable trusted cursor.
- `expectedPreviousManifestSha256`: the digest of the previously accepted manifest, or a separately provisioned initial anchor digest.
- `rootAnchor`: a trusted slot and blockhash provisioned independently of the submitted manifest.

Do not populate these trust fields from the manifest itself, an HTTP request, a browser, or the same untrusted capture store. Persist and advance the accepted manifest digest/next sequence only in a separately protected verifier-owned store, with atomic compare-and-swap semantics. A reset or operator-key rotation requires an explicit, audited trust-anchor change.

## Fail-closed behavior and limitations

Malformed envelopes, unknown keys, mismatched pins/cursors, invalid signatures, coverage gaps, non-dense event sequence ranges, broken rooted parent links, or a target transaction absent from the rooted chain are rejected.

Even a successful result reports `verified: false`. A valid signature authenticates what the pinned operator attested; it does not independently prove that the operator captured every validator event. The event-range digest is not recomputed without the underlying event log. Root continuity is linked to the configured anchor, whose canonicality must be established out of band. This verifier also does not reconstruct historical token-account bytes or correlate account writes with the target transaction; those remain separate requirements.

The existing historical token-account evidence validator must continue to return `verified: false`. Do not clear `historical-token-account-state-at-transaction-slot-not-verified`, set semantic verification, or enable settlement/reservation based only on this manifest result.

## Regression coverage

`tests/historical-token-account-capture-manifest.test.mjs` covers a valid signed manifest, signature tampering, unpinned operator identity, replayed/skipped sequence, rooted parent discontinuity, target-transaction chain binding, coverage gaps, and previous-manifest digest mismatch.

Tests are not considered passed until GitHub Actions reports results for the exact commit SHA. No merge, deployment, signing, submission, Mainnet activation, or live-state mutation is part of this work.


## Defensive input snapshot boundary — 2026-12-01

The public manifest verifier now copies the manifest and verifier-owned trust input using own data descriptors before validation, canonical JSON construction, or signature verification. It does not re-read caller objects through ordinary property access after descriptor inspection. This prevents Proxy `get` traps from substituting a different operator key, transaction binding, rooted-chain entry, signature, or trust pin after the descriptor values were inspected.

The snapshot rejects accessors, hidden/decorated fields, sparse/decorated arrays, non-plain records, unsupported value types, excessive nesting, and oversized array/object structures. Reflection traps that throw are converted to a stable `manifest-input-inspection-failed` rejection.

Regression coverage includes spoofing Proxy get traps on the manifest envelope, nested payload, rooted-chain array, and trust object, plus a throwing `ownKeys` trap. The verifier still returns `verified: false`: authenticated operator attestation is not proof of event completeness, canonical ledger history, or historical account-state provenance.

Tests are added but are not claimed to have executed until exact-head CI reports results. No Worker binding, Durable Object, cursor state, Cloudflare resource, or production configuration was changed.


## Explicit authenticated-attestation limitations — 2026-12-02

Successful manifest authentication now exposes four separate false-valued diagnostic fields: `eventRangeDigestRecomputed`, `providerEventCompletenessVerified`, `rootAnchorCanonicalityVerified`, and `historicalAccountStateVerified`. These make the existing limitations machine-readable rather than requiring consumers to infer them from prose. The manifest signature, pinned operator match, stream sequence, and supplied parent-hash chain may authenticate successfully while these independent evidence claims remain unverified. The overall `verified` result remains false; no downstream evidence, settlement, reservation, or live-trading gate is promoted.

Regression coverage asserts all four fields remain false for a valid signed manifest. This is diagnostic output only; it does not create an event-log serialization contract, recompute event digests, authenticate provider completeness, prove bootstrap-anchor canonicality, or independently verify historical account state.

No Worker binding, Durable Object, KV, namespace, secret, cursor/live state, deployment, signing, submission, Mainnet setting, or PR merge was changed.
