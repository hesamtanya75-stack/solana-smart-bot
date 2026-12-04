# Live-trade security review — PR #18

Review target: `live-trade-coordinator-prep` at the current PR head.

## Decision

**NOT APPROVED for Mainnet, signing, or transaction submission.** The coordinator is an isolated reservation primitive, not an end-to-end trading system. Keep the PR in Draft and keep the emergency stop enabled.

## Findings requiring resolution before any live integration

### Critical — no end-to-end live-trade path exists

The Worker does not call `LiveTradeCoordinator`; no route exposes it. The parent branch contains `live-trading.mjs`, which can retrieve and parse an unsigned Jupiter V2 order, but `executeLiveOrder()` deliberately throws and there is no transaction message decoder, signer, submitter, confirmation reconciler, or chain-state settlement verification. This is safe as a preparation prototype, but it does not demonstrate that a live order can be constrained end to end.

### High — trusted quote and risk evidence is now server-side, but end-to-end integration remains blocked

The current `reserve()` path calls `fetchTrustedLiveEvidence()` inside the coordinator. It no longer trusts browser-supplied `solUsd`, `quoteTimestamp`, `quoteId`, or `riskPassed`; it checks the Coinbase SOL/USD quote identity and fetch time, exact output-mint match, risk evidence freshness, and all required risk flags before reserving. The latest code also blocks reservation when any check is false or missing.

Holder concentration now uses paginated Alchemy DAS token-account data, aggregates balances by owner, requires the total to reconcile exactly with on-chain supply, and applies an integer-only 50% threshold. This is stronger than the earlier top-20-account estimate, but still depends on the completeness and integrity of the upstream provider response; it is not an independent proof of all token ownership.

Remaining boundary: `getJupiterOrder()` still accepts an `eligibility` object as a function argument. Any future Worker integration must construct that object from trusted, fresh server-side evidence and serialized spend state, never browser input. The Jupiter order remains unsigned and semantically unverified; sell-route verification stays false, so the coordinator reservation path remains fail-closed.

Pre-buy route evidence is now separated from executable sell verification. `fetchTrustedTokenRisk()` requests a quote-only Jupiter exit route for a bounded $3 candidate-token amount (capped at 1% of supply) and deliberately omits `taker`; it therefore does not require the bot wallet to own the token before purchase and does not request a transaction. This proves only that a provider quote exists. `preBuyExitRouteAvailable` may be true, but `sellRouteAvailable` remains false because semantic instruction verification is not implemented. The coordinator therefore continues to reject reservations. Do not treat quote availability as executable sell safety; instruction/program/recipient and lookup-table verification remains a separate required gate, followed by a wallet-owned post-buy exit check.

### High — coordinator endpoints require a provisioned internal credential

The Durable Object now requires a constant-time-checked Bearer credential of at least 32 characters for every endpoint, including status. Missing or invalid credentials receive HTTP 401. The secret is intentionally not configured in this PR or production Worker, so the isolated coordinator remains inaccessible until a trusted server-side integration is separately reviewed. This is defense in depth, not a substitute for operator-only authorization of kill-switch changes. The `/kill-switch` endpoint now permits only activation (`enabled: true`); attempts to re-arm (`enabled: false`) are rejected until separate operator authorization/MFA and append-only audit logging are implemented. This keeps the API one-way toward the safer state.

### High — lifecycle transitions are not chain-verified

`/confirm`, `/close`, and `/fail` are now deliberately disabled: the coordinator rejects every settlement transition until a trusted reconciler verifies transaction outcome against the correct cluster and finalized chain. Caller-provided signatures, reasons, or `definitelyNotSubmitted` booleans are not proof and cannot release capacity. The implementation and tests preserve pending spend/position reservations on these requests.

### High — idempotency now binds the immutable order intent, but caller evidence remains untrusted

The coordinator now requires and compares amount, input mint, output mint, destination, slippage basis points, and quote identity for every idempotency key. Reuse with any changed field is rejected. However, this fingerprint does not authenticate the quote or prove that risk checks ran; those values remain caller-supplied. Do not integrate reservations until trusted server-side quote/risk evidence is generated and bound to the order.

### Medium — reservation history is stored as one unbounded object

The full reservation map is read and rewritten under one storage key. It grows indefinitely and makes each transaction increasingly expensive. Use indexed SQLite tables with bounded retention/archival and database constraints; test migrations and recovery.

### Medium — holder concentration depends on complete provider pagination

The current implementation requests paginated Alchemy DAS token-account data for the mint, aggregates multiple token accounts by wallet owner, and rejects the evidence unless the summed balances exactly equal on-chain supply. The top-ten threshold is compared with integer arithmetic, avoiding percentage-rounding errors. Treat this as provider-backed evidence, not an independently authenticated ownership census; provider completeness, account ordering, and source integrity remain assumptions that require independent review.

### Medium — external market/risk feeds are not a complete security oracle

DexScreener liquidity/volume/sells and RugCheck score are useful signals, not proof of safe liquidity, fair pricing, ownership, or absence of malicious behavior. The selected highest-liquidity pair is not independently checked for quote-token quality, price impact, pool lock/burn status, or executable exit liquidity. Fail closed on missing, stale, contradictory, or malformed data.

## Existing safeguards verified in code

- Kill switch defaults active.
- Per-trade cap is $3; daily cap is $5; open-position cap is 10.
- Trusted Coinbase quote and token-risk evidence are fetched server-side and checked for source identity, freshness, exact mint, and required risk flags before reservation. The 30-second freshness limit is applied to server-recorded fetch times.
- Idempotency binds amount, input/output mint, destination, slippage, and quote identity; changed immutable order intent is rejected.
- Settlement transitions (`/confirm`, `/close`, `/fail`) fail closed until trusted finalized-chain reconciliation exists; caller assertions cannot release reserved spend or position capacity.
- Storage mutations use a Durable Object storage transaction.
- Coordinator routes require a dedicated internal Bearer secret; no secret is configured, so the isolated coordinator fails closed. No live route, signing, or transaction submission is present.

## Devnet validation boundary

The Devnet preflight workflow added with this review successfully checked the official Devnet genesis hash, RPC health, confirmed slot, parsed mint data, token program, supply, and a positive SOL/USD spot quote from Coinbase. The reference Devnet USDC mint reports both mint and freeze authorities present, so it would not pass the current strict authority-safety rule. The public Devnet RPC returned HTTP 429 for largest-account enumeration; holder concentration is therefore **not validated**. The Coinbase quote check verifies source connectivity and response schema only; it is not wired into the coordinator's reservation calculation. The workflow performs **zero signing and zero transaction submissions**.

Devnet does not provide representative mainnet liquidity or a dependable market-risk dataset. DexScreener/RugCheck mainnet market results must not be presented as Devnet risk validation. A real Devnet transaction lifecycle test would require an explicitly provisioned Devnet-only test wallet and a separately reviewed transaction harness; no private key or wallet secret is included in this repository change.

## Release gate

Do not merge this PR, enable Mainnet, add a public coordinator route, or enable signing until all High findings are fixed, migrations/recovery are tested, an independent reviewer approves the complete order path, and Devnet-only signed transaction tests pass using a dedicated test wallet.
