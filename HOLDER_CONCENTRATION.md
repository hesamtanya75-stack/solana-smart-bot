# Holder Concentration Evidence

## Metric definition

The current implementation computes a **bounded lower-bound sample**, not a complete holder census.

- Source: Solana RPC `getTokenLargestAccounts`, which returns at most 20 largest token accounts for a mint.
- Identity: each returned token account is resolved at the same finalized RPC slot; its parsed `info.owner` is used as the controlling owner address for aggregation.
- Per-owner sample balance: exact sum of the raw integer balances of the sampled token accounts whose parsed `info.owner` values match.
- Largest sampled owner: the greatest per-owner sum among owners represented in the sample.
- Top-ten sampled owners: sum of the ten greatest per-owner sums among owners represented in the sample.
- Denominator: the mint's raw total supply, reconciled against the mint account's binary supply and decimals.
- Arithmetic: raw quantities, sums, and threshold comparisons use `BigInt`; basis-point values are truncated for display only.

## Threshold semantics

The risk flags use strict greater-than comparisons:

- `largestOver30Percent`: largest sampled owner's balance is greater than 30% of total mint supply.
- `topTenOver50Percent`: the sum for the ten largest sampled owners is greater than 50% of total mint supply.

These flags can identify a concentration risk within the sample. A negative result does **not** prove that the true largest wallet or true top-ten wallets are below the thresholds.

## Coverage and exclusions

The sample is incomplete by construction. It may omit token accounts and owners outside the RPC's top-20 token-account result. One owner may control multiple token accounts, including accounts not returned in that sample. Therefore aggregation of returned accounts cannot establish complete wallet-level ranking.

No owner categories are excluded. Program-controlled, exchange, escrow, burn, liquidity-pool, vesting, and other addresses remain included if they appear as parsed token-account owners. The implementation does not classify these addresses as human wallets and does not infer beneficial ownership.

## Fail-closed policy

The assessment always returns `status: "bounded-sample"` and `complete: false`. Candidate inspection adds a blocking reason for incomplete holder evidence, and automatic approval defers the candidate rather than marking it permanently scanned. A bounded sample must never be relabelled as verified concentration.

Malformed or misaligned account responses, duplicate token-account addresses, mint/program mismatches, decimals mismatches, inconsistent raw amounts, supply overflow, and inconsistent finalized context slots are rejected. The mint's binary supply and decimals must also match `getTokenSupply`.

## Snapshot and source limitations

The current worker requests finalized mint account, largest-account, and supply data and requires their context slots to match. It then resolves sampled token accounts using `getMultipleAccounts` with `minContextSlot` and requires the returned context slot to equal the same slot.

This validates snapshot alignment reported by the RPC; it does not independently attest that the RPC provider is honest, complete, or censorship-free. The current worker does not enumerate all token accounts for the mint. No signing, transaction submission, or live trading is part of this evidence path.

## What is still required for verification

The `holder-census.mjs` verifier is now wired into `worker.js`. The worker calls `getProgramAccounts` against the mint's actual token program, with `jsonParsed`, `finalized`, `withContext: true`, `minContextSlot` set to the mint/supply snapshot, and a memcmp filter for the mint at byte offset 0. It requires the census response context slot to equal the mint-account and `getTokenSupply` slots exactly. The verifier validates every returned parsed token account, parser/program identity, mint, owner, state, decimals, duplicate address, and raw integer amount; it aggregates all account balances by token-account owner and requires the exact sum to reconcile to mint supply. Any RPC/provider error, response over the shared 2 MiB bound, parser fallback, slot mismatch, or supply mismatch throws and leaves the candidate deferred. The snapshot is persisted in the scan report only after strict sanitization.

The RPC method has no standard pagination. Therefore a provider that cannot return the entire result within the response limit fails closed. Supply reconciliation detects omitted nonzero balances in the returned set, but does not cryptographically prove provider completeness or beneficial ownership; the owner field is the token-account authority, which may be a program or multisig. Token-2022 features that prevent full parsed account visibility or make spendable balances fail reconciliation remain unsupported and are blocked rather than silently accepted. These limitations are explicit in the code and tests.
