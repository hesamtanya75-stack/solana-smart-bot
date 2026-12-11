# Phase 161 — Evidence-to-Coordinator Production Path Collision Audit

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133 — keep Open / Draft / Unmerged
- Branch: `security/settlement-proof-ledger-enforcement`
- Audited head: `67b1439dd0c79ab3cb61ede6184a707a25891ce4`
- Scope: read-only audit of the production evidence endpoint, the new authenticated coordinator reservation endpoint, Durable Object order creation, and fail-closed execution policy.
- Decision: **Phase 160's coordinator route is present and its isolated route tests pass, but the ordinary production evidence flow is not yet wired through it. A same-key evidence-first flow can pre-create an incompatible order record. Gate 4 remains INCOMPLETE / NON-AUTHORIZING.**

## A — Audit findings

### 1. The existing evidence endpoint still persists an evidence-only order

At the audited head, `POST /api/live-order/evidence`:
1. Authenticates the dashboard session.
2. Validates the evidence request containing idempotency key, input/output mints, and atomic input amount.
3. Fetches risk and Jupiter quote evidence and creates a Worker HMAC attestation.
4. Calls the Durable Object `/reserve-evidence` route with `{ binding, attestation }`.

The Durable Object's `/reserve-evidence` handler uses `reservePreparedEvidence`, which creates a `status: "created"` order record containing evidence digest and timestamps, but no immutable settlement binding, wallet owner, session binding, or budget reservation.

### 2. The new coordinator endpoint is a separate route, not the evidence endpoint's persistence path

The new `POST /api/live-order/coordinator/reserve` route:
- Authenticates the dashboard session.
- Requires owner, wrapped-SOL input, exact amount, idempotency key, and a Worker-issued HMAC attestation.
- Derives minimum output using the configured server slippage ceiling.
- Derives the session binding from the authenticated Bearer token.
- Sends a settlement-bound order record and fee-inclusive budget payload to `/reserve-coordinated-order`.

Inside the Durable Object, the coordinator verifies the HMAC-authenticated wallet ownership proof for the exact owner/session inside the shared SQLite transaction, reserves budget, and creates the order atomically. It returns `execution: "not-authorized"`.

### 3. Same-idempotency-key collision risk

The evidence endpoint and coordinator endpoint use the same logical order ID derived from the idempotency key, but they persist different record shapes through different paths.

If a client first calls the current evidence endpoint, `/reserve-evidence` creates the evidence-only order. A subsequent coordinator reservation with the same key attempts to create a settlement-bound order with budget state. The existing order is not equivalent to the complete coordinated record; the coordinator must not silently upgrade or overwrite it. This is a fail-closed conflict, but it means the ordinary evidence-first request sequence cannot be treated as a successful integrated reservation path.

No source change was made in this audit to bypass that conflict or to weaken ledger immutability.

### 4. Execution policy remains independently fail-closed

`validateLiveOrderPolicy` still unconditionally rejects because:
- Atomic budget/open-position reservation is not integrated into the policy authorization boundary.
- Quote authenticity has no cryptographic provider verifier at the execution boundary.

The Jupiter quote remains `provider-response-unverified`. A Worker HMAC attestation binds fetched evidence to the request; it does not prove that Jupiter signed the quote or that provider data is complete. The coordinator route is bookkeeping only and does not authorize transaction construction, signing, or submission.

## B — Safe implementation contract for the next phase

Before changing the production path:
1. Select one canonical authenticated request flow. Prefer a single Worker evidence handler that prepares risk/quote evidence and then calls the atomic coordinator exactly once, or a clearly staged API where the first stage is strictly non-persistent.
2. Include the public wallet owner in the strict request contract; derive session binding only from the authenticated Bearer token.
3. Require the consumed HMAC-authenticated wallet proof for that exact owner/session inside the same SQLite transaction as budget and order writes.
4. Ensure no earlier evidence-only `ledger.create()` occupies the same order ID before coordinated reservation.
5. Preserve immutable settlement binding, server-owned slippage and fee policy, wrapped-SOL-only budget denomination, and server-derived request fingerprint.
6. Add Miniflare SQLite integration tests through the real Worker handler and production Durable Object class for first-call success, duplicate idempotency, evidence-only collision rejection, wrong/expired wallet proof, owner/session mismatch, insufficient budget, fee/slippage policy failure, transaction abort rollback, concurrency, and restart recovery.
7. Keep the policy authorization errors in place until independent quote authenticity and all other trust requirements are met.

## C — Exact-head confirmation

At the audited SHA `67b1439dd0c79ab3cb61ede6184a707a25891ce4`, all 10 discovered pull-request GitHub Actions workflows completed successfully:
- Agave Historical Replay Evidence Tests
- Independent Monotonic Anchor Contract Tests
- RFC 3161 TSA Verifier Tests
- Live Order Reconciliation Tests
- Mainnet Read-only Program Identity
- Manual funded Devnet lifecycle
- Worker state initialization tests
- Live Order Policy Tests
- Cloudflare Worker Validation (No Deploy)
- Live Order Execution Simulation Tests

In the Manual funded Devnet workflow, the explicit-confirmation and funded-lifecycle jobs were skipped; no funded lifecycle ran. Cloudflare validation was no-deploy validation only. The separate external Deno Deploy commit status remains failed and is not a GitHub Actions test result; no deployment was attempted.

The new audit document itself requires fresh exact-head CI after its documentation commit. No prior-SHA result is carried forward.

## Gate disposition and safety

- Gate 1 — independent provider trust: **BLOCKED**; no cryptographic Jupiter quote verifier or accepted independent provider trust evidence.
- Gate 2 — trusted time: **BLOCKED**; no accepted independent operator evidence/bootstrap.
- Gate 3 — anti-rollback authority: **BLOCKED**; no qualified independently governed monotonic authority and restore/rollback evidence.
- Gate 4 — integrated budget/risk/quote/settlement authorization: **INCOMPLETE / NON-AUTHORIZING**; coordinator exists, but production evidence flow is not yet unified with it and quote authenticity remains unverified.
- Gate 5 — product/release integration: **INCOMPLETE**.
- All trust flags remain false; `execution = "not-authorized"`.

PR #133 remains Open / Draft / Unmerged. No merge, Preview or Production deployment, Mainnet activation/trading, signing, transaction submission, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret/state mutation, Deno deployment, or live-state migration was performed.
