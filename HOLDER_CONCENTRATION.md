# Holder Concentration Evidence

## Production evidence path

The worker now requires a complete RPC token-account census before holder-concentration evidence can pass. It does not use the former top-20 sample as a production approval signal.

1. Read the mint account and `getTokenSupply` at `finalized`; require their context slots to match and reconcile binary mint supply/decimals with the RPC supply response.
2. Call `getProgramAccounts` on the mint's actual SPL Token or Token-2022 program with `encoding: "jsonParsed"`, `withContext: true`, `commitment: "finalized"`, `minContextSlot` equal to the mint/supply slot, and a mint memcmp filter at token-account byte offset 0.
3. Require the census response context slot to equal the mint/supply slot exactly.
4. Validate every returned record's unique account address, account program owner, parsed program/type, mint, token-account authority, initialized/frozen state, decimals, and canonical raw integer amount.
5. Aggregate every token account by its parsed token-account authority and require the sum of all returned raw balances to equal mint supply exactly.
6. Calculate and retain the exact raw largest-authority and top-ten balances with `BigInt`; threshold comparisons are strict greater-than 30% and 50%, respectively. Basis-point display values are floored, so Worker and PaperTradingState sanitizers recompute threshold flags from exact raw amounts rather than rounded BPS.

The authority is the token-account authority, not proof of a natural person or beneficial owner. Program, exchange, escrow, multisig, liquidity-pool, vesting, and burn-related authorities are not classified or excluded.

## Fail-closed behavior and limitations

Any RPC/provider error, malformed response, duplicate account, parser/program mismatch, mint mismatch, decimals mismatch, invalid raw amount, supply overflow/underflow, or slot mismatch rejects the evidence and defers the candidate. The provider response is read through the shared 2 MiB bounded JSON reader; an oversized response fails closed. The RPC method has no standard pagination, so a provider that cannot return the entire account set within that limit cannot pass the gate.

A supply sum that reconciles is a strong consistency check, but it is not cryptographic proof that an RPC provider returned every account or is censorship-free. The system trusts the RPC provider's `getProgramAccounts` enumeration and reported context. This limitation is documented rather than represented as independently proven completeness.

Token-2022 mint extensions remain blocked by the existing policy until each extension is explicitly reviewed. Token-account extensions or program-specific behavior that causes parsed account visibility or supply reconciliation to differ will fail closed. No extension is silently accepted.

## Historical bounded-sample helper

`holder-concentration.mjs` retains the prior top-20 helper and its unit tests for comparison/regression coverage. `worker.js` no longer uses that helper as the production holder-evidence path. A top-20 sample is inherently incomplete and must never be described as a complete census.

## State and execution boundaries

The validated census summary is retained in the scan report through strict sanitization in both the Worker and `PaperTradingState`. This is evidence metadata only. It does not authorize signing, transaction submission, Mainnet activation, or live trading. The PR remains Draft; no Production deployment is part of this work.
