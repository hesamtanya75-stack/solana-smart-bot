# Historical Capture Manifest and Evidence Input Hardening

## Scope

This change hardens the signed historical capture-manifest verifier, the
historical token-account evidence structural validator, and their composition.
It does not change Worker routing, Durable Object bindings, deployed
configuration, trust anchors, or any live-trading behavior.

## Changes

- Base58 identifiers are length-bounded before conversion to `BigInt`, preventing
  oversized untrusted strings from causing disproportionate decoding work.
  Public keys/blockhashes remain 32-byte values and signatures remain 64-byte values.
- Manifest signature verification uses canonical JSON with sorted object keys;
  regression coverage confirms harmless property insertion-order changes do not
  alter signature verification.
- Rooted parent chains reject any repeated blockhash, including reuse of the
  configured anchor hash, even when the operator signature is otherwise valid.
- Manifest rooted-chain arrays must be dense arrays with ordinary data elements;
  sparse arrays, accessors, custom array properties, and non-plain root records
  are rejected before canonicalization or signature verification. Every root
  record is preflighted before any of its fields enter the signed payload.
- Stream identifiers are validated against the same bounded character set and
  length used by the Worker trust-anchor loader. The manifest verifier accepts
  its optional validated root-anchor `id` alongside slot and blockhash, so the
  server-loaded anchor shape can be composed without silently dropping identity.
- Historical token-account evidence is limited to 512 writes across the whole
  evidence bundle, in addition to the existing per-account and account-count
  limits. This bounds aggregate snapshot validation work.
- Caller-supplied expected transaction bindings must be plain data records
  containing only the supported own data properties. Accessor-backed and
  inherited properties are rejected.
- Evidence records must be plain data records, and account/write arrays must be
  dense ordinary arrays without accessors or custom properties. Sparse and
  accessor-backed arrays are rejected without invoking getters.
- The authenticated evidence composer validates the top-level evidence,
  transaction, and capture records before reading their fields. Accessor-backed
  records are rejected without invoking getters.
- Regression tests cover oversized Base58 inputs, aggregate write limits,
  canonical property ordering, duplicate rooted hashes, sparse/accessor arrays,
  pre-canonicalization root-record checks, non-plain records, and accessor-backed
  evidence/expected-binding objects.

## Verification boundary

The tests are committed but are not claimed as executed or passing until a
GitHub Actions run is attached to the exact branch-head commit. These
validators continue to report `verified: false`; signed operator
attestation and structural evidence are not independent proof of validator
event completeness, account-state provenance, or ledger truth.

The manifest cursor remains isolated and is not wired into `worker.js`.
No Durable Object binding or route is added.

## Safety

No PR merge, production deployment, Mainnet trading, signing, transaction
submission, Cloudflare resource/secret mutation, or live-state migration is
performed by this change. PR #109 must remain Open and Draft.
