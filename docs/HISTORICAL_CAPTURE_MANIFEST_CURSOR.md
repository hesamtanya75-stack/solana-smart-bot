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
