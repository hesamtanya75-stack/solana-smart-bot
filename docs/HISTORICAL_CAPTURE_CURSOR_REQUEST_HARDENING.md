# Historical capture cursor request-boundary hardening

## Scope

This phase hardens the isolated cursor's request boundary. It does not expose or bind the Durable Object, add a Worker route, or change any Cloudflare resources.

## Request handling

The `POST /commit` endpoint now:

- Requires `Content-Type: application/json` (parameters such as charset are permitted).
- Rejects a malformed declared `Content-Length`.
- Rejects declared bodies larger than 1 MiB before reading them.
- Enforces the 1 MiB limit while streaming, so a missing or understated length cannot bypass the cap.
- Uses fatal UTF-8 decoding before JSON parsing; invalid byte sequences are rejected.
- Keeps the existing exact top-level request shape: only `{ "manifest": ... }` is accepted.
- Returns 405 for unsupported methods on known paths and 404 for unknown paths.
- Does not initialize cursor storage for rejected media types, malformed JSON, invalid UTF-8, or oversized bodies.

The stream reader preserves the 413 response even if cancellation itself fails.

Persisted cursor records are now checked against an exact plain-data schema
before they are exposed or advanced. Unexpected keys, accessors, inherited
properties, and non-plain record prototypes fail closed rather than being
silently accepted as cursor state. Internal bearer-token configuration is
bounded to 32–256 characters. Commits stop before sequence or revision
counters can advance into an unusable terminal value.

## Regression coverage

Regression coverage includes non-JSON media type, malformed JSON and invalid UTF-8, a body exceeding 1 MiB, unsupported HTTP methods, rotation/fork/sequence protection, unexpected persisted cursor fields, counter exhaustion, and oversized internal-token configuration. The cursor test file now contains 23 cases.

## Safety and validation status

The cursor remains isolated and unbound in the Worker configuration. No secrets, Durable Object namespaces/bindings, KV, live state, or production settings were changed.

These tests have been added but have not been executed locally or by GitHub Actions against the current exact branch head. Do not treat them as passing until exact-head CI or an approved local test run confirms them. The Deno Deploy billing suspension is separate from Node test execution.


## Read-only retrieval and explicit initialization — 2026-12-01

The cursor route now separates retrieval from initialization:

- `GET /cursor` never creates or updates cursor state. An absent or invalid record returns 503.
- `POST /initialize` is the only initialization route. It requires the internal bearer token, accepts no request body, and initializes only from trusted server-side bindings.
- `GET /initialize` and body-bearing initialization requests are rejected without creating state.

This makes state creation explicit instead of hiding a write behind a GET request. The new tests assert that an initial GET leaves storage empty and that only the authenticated bodyless POST initializes the cursor. The Durable Object remains unbound and no Cloudflare configuration or live state is touched.


## Duplicate-key and parser-budget hardening — 2026-12-01

The bounded JSON request reader now rejects duplicate object keys at every nesting level before passing the text to `JSON.parse`. Key comparison uses the decoded JSON string value, so escaped aliases such as `"a"` and `"\\u0061"` are treated as the same key and rejected. This avoids parser/intermediary ambiguity where different components might select different values for a duplicate property.

The scanner also enforces a maximum nesting depth of 64 and 30,000 JSON values, in addition to the existing 1 MiB streaming byte limit. Invalid JSON remains rejected by the final native `JSON.parse` validation. Regression tests cover duplicate top-level and nested keys, escaped-equivalent keys, excessive depth, and excessive node counts; all cases assert that rejected input does not initialize cursor storage.

These are added tests only. They have not been executed locally or by CI against the current exact branch head.


## Internal bearer-token comparison hardening — 2026-12-01

Internal bearer-token comparison now hashes both the supplied candidate and configured token with SHA-256, then compares the two fixed 32-byte digests using a full-length XOR accumulation loop. This avoids a direct character-by-character comparison whose work scales with the longer input and whose early length mismatch would reveal more about token length. Candidate tokens outside the configured 1–256 character comparison bound are rejected. Digest-operation failures return 503 and fail closed rather than escaping the request handler.

Regression coverage checks valid-token authentication separately from uninitialized-cursor behavior, rejects a wrong token, same-prefix shorter and longer tokens, and oversized candidates. Tests remain unexecuted pending an exact-head test run; this change does not provision or rotate any secret.

## Explicit initialization required before commit — 2026-12-01

`POST /commit` now requires an already initialized, valid persisted cursor. It reads the current record and fails closed with 503 when the cursor is absent or invalid; it never calls the initialization path. Only the separate authenticated, bodyless `POST /initialize` route can create the initial record.

This prevents a validly shaped but unauthenticated, malformed, or otherwise rejected manifest request from creating persistent cursor state as a side effect. Callers must explicitly initialize first, then submit commits. Regression coverage checks that both a valid commit attempt and a tampered-manifest attempt leave an uninitialized store empty, and that a commit succeeds after explicit initialization.

The existing transaction still performs the final compare-and-swap checks on revision, next sequence, and previous-manifest digest before writing the next cursor record. The commit remains observation/authentication bookkeeping only; its response keeps `verified: false` and does not establish provider completeness or historical ledger truth.

## Corrupt falsy cursor values fail closed — 2026-12-01

Cursor initialization now distinguishes a missing storage key (`undefined`) from a present but invalid value such as `null`, `false`, `0`, or an empty string. Both the initial read and the transaction's re-check reject any present value that does not match the cursor record schema. This prevents initialization from silently replacing a corrupted persisted record with a fresh cursor.

Regression coverage checks falsy persisted values and a race where a corrupt value appears between the initial read and the initialization transaction. In each case initialization fails closed and preserves the existing value. Tests are added but remain unexecuted pending a run against the exact branch head.

## Bearer authorization whitespace parsing correction — 2026-12-01

A source audit found that the bearer-token regular expression had been double-escaped inside its character class. That pattern did not express the intended non-whitespace check and could reject valid tokens containing the letter `s` while allowing whitespace in other positions. It is corrected to use the `\S` non-whitespace token matcher after the exact `Bearer ` prefix. Regression cases now reject embedded and trailing spaces while preserving the valid-token authentication check. The change does not alter the configured secret or any deployment binding. Tests remain unexecuted against this exact branch head.
