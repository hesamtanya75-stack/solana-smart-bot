# Historical capture manifest cursor

## Scope and isolation

`historical-token-account-capture-cursor.mjs` implements a single-stream Durable Object class that serializes accepted-manifest cursor updates. It is intentionally **not** added to `wrangler.jsonc`, is not exported from `worker.js`, and is not called by any HTTP route or scheduled task in this phase. This avoids creating a Durable Object namespace or changing Cloudflare bindings.

A future integration must assign a stable Durable Object ID per configured stream and call it only from trusted server-side code. The endpoint additionally requires a dedicated internal bearer token of at least 32 characters. No token or trust-anchor value is provisioned by this code change.

## Required server-side bindings

In addition to the Phase 1 trust-anchor bindings, the isolated class requires:

| Binding | Purpose |
| --- | --- |
| `HISTORICAL_CAPTURE_CURSOR_INTERNAL_TOKEN` | Internal caller authentication; keep as a server-side secret |
| `HISTORICAL_CAPTURE_INITIAL_SEQUENCE` | Independently approved first expected event sequence |
| `HISTORICAL_CAPTURE_INITIAL_PREVIOUS_MANIFEST_SHA256` | Independently approved initial previous-manifest digest |

Missing or malformed bindings cause HTTP 503. There is no default cursor, generated digest, request-controlled initialization, or automatic reset.

## Cursor semantics

The Durable Object persists one record containing the stream ID, operator key ID and public-key pin, root-anchor ID/slot/blockhash, next expected sequence, previous accepted manifest digest, and monotonic revision.

- `POST /initialize` initializes the record exactly once from trusted server bindings and returns a redacted cursor view. The request must have no body.
- `GET /cursor` is read-only: it returns the existing redacted cursor view or 503 if no valid record exists. It never initializes or mutates storage.
- `POST /commit` accepts only a `manifest` field. It reads the current cursor, authenticates the signed manifest with the Phase 1 operator pin and root anchor, and checks the exact next sequence and previous digest.
- The commit then enters a Durable Object storage transaction and compares the revision, next sequence, and previous digest against the snapshot it authenticated. Only an exact match can advance the cursor.
- A successful commit stores `sequenceEnd + 1`, the digest of the accepted signed manifest, and an incremented revision in the same atomic transaction.
- A replay, invalid signature, sequence gap, prior-digest mismatch, or root-chain failure is rejected without advancing the cursor. A concurrent stale writer receives 409 or fails the verifier's cursor binding check.

The verifier's result remains `verified: false`. Cursor acceptance means only that the configured operator's signed manifest passed the current cryptographic and cursor checks. It does not prove Geyser event completeness, recompute the event-range digest, establish independent root-anchor canonicality, reconstruct token-account bytes, or verify transaction write semantics.

## Fail-closed persistence rules

The cursor is initialized only when no record exists. If a persisted record does not match the configured stream, operator key ID/public key, or root-anchor identity, the object returns 503 and does not overwrite or reset it. Key rotation, stream replacement, cursor recovery, and anchor migration require a separately reviewed procedure; none is implemented as a caller-accessible reset operation.

The internal token must be provisioned independently before a future caller is connected. Never send it to a browser, expose it in a response, or accept it from request JSON. The class is currently unbound, so these endpoints are not reachable through the deployed Worker.

## Tests

`tests/historical-token-account-capture-cursor.test.mjs` covers trusted initialization, a successful signed-manifest commit, replay rejection, concurrent duplicate commits, signature tampering, internal authorization, invalid initial bindings, and changed-anchor fail-closed behavior.

No Wrangler binding, namespace, KV, secret, deployment, signing, transaction submission, Mainnet activation, or live state is changed by this isolated implementation.


## Explicit initialization and read-only retrieval — 2026-12-01

Cursor initialization is now an explicit authenticated `POST /initialize` operation. It accepts no request body and can only seed an absent record from trusted server bindings. `GET /cursor` no longer creates state; an uninitialized or invalid cursor returns 503 without writing storage. This avoids hidden state mutation through a retrieval request and makes the initialization boundary auditable.

Regression tests verify that GET on an uninitialized cursor leaves Durable Object storage empty, explicit POST initialization creates the trusted initial cursor, GET subsequently reads it, and GET initialization or body-bearing initialization requests are rejected. The Durable Object remains unbound and no Cloudflare resources or persisted live cursor state were touched.


## Static security review — 2026-12-01

A source-level review of `historical-token-account-capture-cursor.mjs` and
its 29 declared `node:test` cases at the reviewed branch head found the
following implemented protections:

- The Durable Object class is isolated: it is not bound in
  `wrangler.jsonc`, exported from `worker.js`, or called by a Worker route.
- `GET /cursor` is read-only and does not initialize state. Initialization
  requires an authenticated, body-less `POST /initialize`.
- `POST /commit` requires JSON, caps streamed body size at 1 MiB, rejects
  duplicate JSON keys (including escaped-equivalent keys), invalid UTF-8,
  excessive nesting/node counts, and extra top-level request fields.
- Internal bearer-token comparison hashes both values and compares fixed-size
  digests; malformed or oversized configured tokens fail closed.
- Manifest authentication happens against the current cursor snapshot. The
  write transaction re-reads the cursor and compares revision, sequence, and
  previous digest before advancing it.
- Replays are accepted idempotently only when the exact signed manifest is
  still the latest committed item. A stale retry cannot be reported as the
  latest duplicate after a later commit.
- Failed writes, ambiguous write outcomes, concurrent duplicate submissions,
  changed trust anchors, changed operator keys, changed stream IDs, malformed
  persisted records, and exhausted counters have explicit regression cases.
- Responses use `Cache-Control: no-store` and do not expose the pinned
  operator public key or internal token in the cursor view.

### Remaining verification boundary

This review does **not** establish that the cursor is ready for production:

1. The current regression tests use an in-memory storage adapter. They are
   useful deterministic logic tests, but they do not replace execution against
   the actual Cloudflare Durable Object runtime and its transaction semantics.
2. The class remains intentionally unbound and has no production caller.
   Binding it would create operational Cloudflare resource/configuration work
   and is outside this safe review.
3. The cursor authenticates operator attestations and protects sequence/digest
   advancement. It does not prove Geyser event completeness, independently
   recompute event-range digests, establish canonicality of the bootstrap root,
   or prove historical account state against finalized ledger execution.
4. The verifier continues to report `verified: false`. No downstream
   settlement, native-cost, CPI, coordinator, or live-trading gate may be
   promoted by cursor acceptance.

No source code, Worker binding, Durable Object namespace, secret, cursor
storage, Cloudflare resource, or production configuration was changed by this
review. The 29 tests are counted from source declarations only; they have not
been executed in this review. Exact-head CI remains required before any test
pass can be claimed.
