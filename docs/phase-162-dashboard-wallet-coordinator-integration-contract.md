# Phase 162 — Dashboard and Wallet-Bound Coordinator Integration Contract

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133 — keep Open / Draft / Unmerged
- Branch: `security/settlement-proof-ledger-enforcement`
- Audited head: `a5c6f264fd1ef9e5e4bd2286bcadbed58ae36ca0`
- Scope: read-only review of the dashboard wallet ownership flow, evidence request parser, evidence endpoint, coordinator endpoint, and exact-head CI.
- Decision: **Wallet ownership proof is exposed in the dashboard, but the dashboard has no live-order evidence/coordinator submission flow. The evidence parser also has no owner field. Do not connect this path by guessing UI intent or reusing wallet state implicitly. Gate 4 and Gate 5 remain incomplete/non-authorizing.**

## A — Audit

### 1. Dashboard wallet proof exists and is session-bound

The dashboard:
- Obtains the connected Phantom public owner.
- Requests a server-issued wallet challenge.
- Signs only the challenge message through the wallet provider.
- Sends the signature for verification.
- Queries the wallet ownership status endpoint.
- Displays that ownership verification does not authorize transactions.
- Invalidates the displayed verification state when the wallet changes or disconnects.

The Worker derives the session binding from the authenticated Bearer token for challenge, verification, and status operations. The Durable Object stores and verifies the wallet proof under the exact owner/session binding.

### 2. Dashboard does not call either order preparation route

A source scan of `index.html` found no call to:
- `/api/live-order/evidence`
- `/api/live-order/coordinator/reserve`

The UI currently contains a wallet ownership verification flow, but no end-to-end user action that creates a live-order evidence request and then reserves the order/budget through the coordinator.

### 3. Evidence request schema is missing owner binding

`live-order-evidence-request.js` currently permits only:
- `idempotencyKey`
- `inputMint`
- `outputMint`
- `amountAtomic`

It rejects additional fields. The authenticated evidence handler therefore cannot obtain a wallet owner from its parsed request and still calls the evidence-only `/reserve-evidence` path.

The separate coordinator endpoint does accept the public owner and derives session binding on the server. Its Durable Object transaction checks the HMAC-authenticated wallet proof. These pieces are not yet joined into one canonical UI/API flow.

### 4. Do not infer current wallet ownership from UI display state

A browser-side label or previously verified owner is not a trust boundary. Any future order request must carry the intended public owner as an explicit field; the Worker must validate it, derive session binding from the current authenticated Bearer token, and rely on the Durable Object transaction to re-check the exact owner/session proof at reservation time.

The dashboard must clear or invalidate order preparation state on account change, disconnect, session replacement, or expired ownership proof. The server-side proof check remains authoritative even if the browser UI is stale.

## B — Safe integration sequence

1. Extend the strict evidence request schema with an explicit public `owner` field only as part of a reviewed API change.
2. In the Worker, derive session binding from the authenticated Bearer token and require the current wallet proof for that exact owner/session.
3. Prepare read-only risk and quote evidence server-side.
4. Send the evidence attestation and immutable settlement binding directly to the Durable Object atomic coordinator exactly once. Do not first create an evidence-only order with the same order ID.
5. Ensure the coordinator validates configured budget policy, exact fee ceiling, wrapped-SOL denomination, evidence expiry/digest, owner/session binding, and immutable settlement fields.
6. Update the dashboard with an explicit preparation/reservation action only after the API contract and UX are reviewed. It must state clearly that reservation is bookkeeping and does not authorize transaction execution.
7. Add real Worker-handler + production Durable Object Miniflare SQLite tests for first-call success, duplicate idempotency, wallet switch, stale proof, wrong session, insufficient budget, policy mismatch, conflict, rollback, concurrent requests, and restart recovery.
8. Keep the policy execution blockers: independent provider quote authenticity, trusted time, anti-rollback authority, and the remaining settlement/CPI trust requirements are not satisfied.

## C — Exact-head CI at audited SHA

At `a5c6f264fd1ef9e5e4bd2286bcadbed58ae36ca0`:
- Agave Historical Replay Evidence Tests — success.
- Independent Monotonic Anchor Contract Tests — success.
- RFC 3161 TSA Verifier Tests — success.
- Live Order Reconciliation Tests — success.
- Live Order Policy Tests — success.
- Worker state initialization tests — success.
- Cloudflare Worker Validation (No Deploy) — success.
- Manual funded Devnet lifecycle validation/test/build jobs — success; funded lifecycle and explicit-confirmation jobs skipped.
- Live Order Execution Simulation — unsigned transaction simulation success; pinned Agave patch/compile/runtime job remained in progress at the time of this audit.
- Mainnet Read-only Program Identity — failure. The job checked out the exact SHA and the read-only RPC helper rejected the JSON-RPC response because it contained an error or did not match the expected JSON-RPC response shape. No signing or transaction submission occurred. This failure is not evidence that program identity verification passed; it must be investigated as an RPC/response failure before treating the gate as green.
- Combined commit status separately reports the external Deno Deploy context as failed. It is not a GitHub Actions workflow result; no Deno deployment was attempted.

The new documentation commit requires a fresh complete exact-head CI run. No prior-SHA results may be reused.

## Gate disposition and safety

- Gate 1 — independent provider/quote trust: **BLOCKED**.
- Gate 2 — trusted time: **BLOCKED**.
- Gate 3 — independent anti-rollback authority: **BLOCKED**.
- Gate 4 — authenticated atomic order/budget and settlement authorization: **INCOMPLETE / NON-AUTHORIZING**.
- Gate 5 — dashboard/product integration and release: **INCOMPLETE**.
- Quote evidence remains `provider-response-unverified`.
- All trust flags remain false; `execution = "not-authorized"`.

PR #133 remains Open / Draft / Unmerged. No merge, Preview or Production deployment, Mainnet activation/trading, signing, transaction submission, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret/state mutation, Deno deployment, or live-state migration was performed.
