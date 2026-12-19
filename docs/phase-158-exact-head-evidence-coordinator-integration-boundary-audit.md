# Phase 158 — Exact-Head Evidence-to-Coordinator Integration Boundary Audit

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133 — keep Open / Draft / Unmerged
- Branch: `security/settlement-proof-ledger-enforcement`
- Audited head before this document: `a3b4898aacf6e6eecf750cd788072c7e895189d6`
- Scope: re-audit the production evidence request, Jupiter quote shape, wallet proof binding, and atomic order/budget coordinator after Phase 157's fee-ceiling hardening.
- Disposition: **The coordinator is instantiated and its internal route is tested, but the production evidence route still bypasses it. Do not wire it until canonical settlement and wallet-binding inputs are defined. Gate 4 remains INCOMPLETE / NON-AUTHORIZING.**

## 1. Exact-head validation observed

On exact head `a3b4898aacf6e6eecf750cd788072c7e895189d6`:

- Live Order Policy Tests — success; 515 tests passed, 0 failed. The new regression `Miniflare SQLite coordinated reservation rejects a fee below the configured conservative ceiling` passed.
- Worker state initialization tests — success.
- Cloudflare Worker Validation (No Deploy) — success.
- Live Order Reconciliation Tests — success.
- Agave Historical Replay Evidence Tests — success.
- RFC 3161 TSA Verifier Tests — success.
- Independent Monotonic Anchor Contract Tests — success.
- Mainnet Read-only Program Identity — success.
- Manual funded Devnet lifecycle workflow — validation, test, and Worker build jobs succeeded; explicit-confirmation and funded-Devnet lifecycle jobs were skipped. No funded Devnet lifecycle ran.
- Live Order Execution Simulation Tests — unsigned transaction simulation job succeeded; pinned Agave runtime patch/compile and runtime trace regressions were still in progress at the time of this audit.
- Combined commit status separately reports the external Deno deployment context as failed. This is not a GitHub Actions test failure and is not a deployment result. No Deno deployment was attempted.

No results from earlier SHAs are reused.

## 2. Production route still writes evidence-only order state

The production Worker `POST /api/live-order/evidence` currently:

1. Requires the authenticated dashboard session.
2. Strictly parses only `idempotencyKey`, `inputMint`, `outputMint`, and `amountAtomic`.
3. Fetches read-only risk and Jupiter quote evidence and creates a server HMAC attestation.
4. Calls the Durable Object internal `/reserve-evidence` endpoint with only `binding` and `attestation`.

The Durable Object `/reserve-evidence` endpoint calls `reservePreparedEvidence(... ledger: this.ledger ...)`. That helper verifies the attestation and persists a basic `created` record with evidence digest and timestamps through `ledger.create()`.

It does not call `/reserve-coordinated-order`, does not reserve the budget, and does not persist an immutable settlement binding containing owner, mints, exact debit, minimum output, and fee ceiling.

## 3. Inputs that are not yet sufficient for safe canonical mapping

### Wallet owner and session

- The evidence request parser does not accept a wallet owner.
- The Worker already derives `sessionBinding = SHA-256(Bearer session token)` for wallet-ownership and budget routes; this must remain server-derived and must never be accepted from a client field.
- Wallet ownership proof is stored under the exact owner and bound to the derived session. The budget ledger verifies the HMAC-authenticated proof inside the transaction.
- The evidence route currently does not obtain or forward an owner, nor does it prove that the evidence request is bound to the same consumed wallet proof/session.

### Settlement minimum output

- The Jupiter quote client returns `outputAmountAtomic` (provider field `outAmount`) and explicitly labels it `provider-response-unverified`.
- It does not return a policy-approved `minimumOutputAtomic` or a trusted slippage contract.
- Do not silently equate quoted output with minimum output. Do not derive an execution-safe minimum from an untrusted provider response without an explicit slippage policy and immutable binding contract.

### Budget denomination and fee

- The coordinated route currently limits the input mint to wrapped SOL because the budget ledger is denominated in lamports.
- The policy is server-controlled and requires configured maximum order, daily, fee, and open-position limits; missing or invalid configuration disables coordinated reservation.
- Phase 157 now requires the reserved fee ceiling to equal the configured `policy.maxFeeLamports`, not merely be less than it. The runtime regression proves a lower supplied fee is rejected before order, reservation, or budget state is written.
- This is conservative budget reservation only. It does not prove the actual network/priority fee or quote authenticity; actual finalized fee checks remain a separate settlement/reconciliation concern.

## 4. Safe next implementation prerequisites

1. Define an exact request contract for wallet owner and evidence intent. Validate the owner as a Solana public key; derive session binding only from the authenticated Bearer token.
2. In the Worker, obtain the verified wallet status for that exact owner and derived session before allowing any coordinated reservation. The Durable Object must independently re-check the HMAC-authenticated wallet proof inside the same SQLite transaction as order and budget writes.
3. Define a policy-owned slippage/minimum-output rule. Never accept a client-supplied minimum as trusted and never equate quote output with minimum output.
4. Preserve the wrapped-SOL-only budget restriction until a separately reviewed valuation policy exists.
5. Define one canonical record mapping for order ID, owner, input/output mints, input debit, minimum output, configured fee ceiling, evidence digest, evidence expiry, and request hash. Reject any mismatch across evidence, record, and budget objects.
6. Replace the production evidence-only persistence call with a single internal coordinated reservation only after steps 1–5 are implemented and reviewed. Avoid a two-step write that can leave orphaned evidence or budget state.
7. Add production Worker-handler + real Durable Object Miniflare SQLite tests for missing/expired/wrong-session proof, owner mismatch, quote tampering/staleness, unsupported mint denomination, missing slippage policy, fee mismatch, concurrent budget exhaustion, rollback, idempotency, and restart recovery.
8. Re-run all relevant workflows and verify every result against the exact resulting PR head SHA.

## 5. Safety disposition

- Gate 4: **INCOMPLETE / NON-AUTHORIZING**.
- Gate 5: **INCOMPLETE**.
- Quote provenance: **provider-response-unverified**.
- Settlement proof must not be promoted to cryptographic proof of provider completeness, wallet account ownership, swap instruction execution, or CPI route correctness.
- `execution = "not-authorized"`.
- PR #133 remains Open / Draft / Unmerged.
- No merge, Preview/Production deployment, Deno deployment, Mainnet activation/trading, signing, transaction submission, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret/state mutation, or live-state migration.

This audit records source-backed integration blockers. It does not claim that the production Worker-to-coordinator path is implemented or authorized.
