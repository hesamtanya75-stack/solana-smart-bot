# V29 — CPMM live capture evidence addendum

Date: 2026-12-22  
Repository: `hesamtanya75-stack/solana-smart-bot`  
Branch: `v29-completion-isolated`  
Pool: `uQSejNKHSTUSxKz3a33G9ZT5F3YFN4HaUG1aYZMkFye`

## Result

**Forward/live capture: CAPTURED.** The GitHub Actions workflow `CPMM capture #1` completed successfully. The attached workflow artifact `cpmm-capture.zip` contains `cpmm-capture.json`.

- Transaction signature: `3GHTEVD1pMePA6NocZVanJkixFLqyF2AW3Eg7A6hvZzyYUFkJE3joPr6RzeoFCBFSHDpyiSvdKKLTDDWqm7osGGV`
- Transaction slot: `484609318`
- Snapshot context slots: before `484609309`; after `484609333`.
- Transaction metadata: `meta.err = null`.
- The transaction contains a top-level instruction for the canonical CPMM program `CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C`, with exactly 13 accounts; the PoolState account in that instruction is the pool recorded above.
- Execution approval in the artifact: `BLOCKED`.

## Raw account snapshot checks

The capture contains raw Base64 account data and SHA-256 values for both snapshots. Recomputing SHA-256 over each decoded byte array matched every recorded hash.

| Account | Address | Owner | Data length | Before SHA-256 | After SHA-256 |
|---|---|---|---:|---|---|
| PoolState | `uQSejNKHSTUSxKz3a33G9ZT5F3YFN4HaUG1aYZMkFye` | CPMM program | 637 | `8a3ed5157232dec56eba080380a3aab5f69fedae68c26f28dc10484ff738fc06` | `d00dcdaac7c40897fae86901ddcebed23290b0b8a0bff265919eb92499f70499` |
| AmmConfig | `CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ` | CPMM program | 236 | `4dd92e898a9bddfce868707efe2a810ba7d31761caf66c6f6b90001005d6ed76` | unchanged |
| vault0 (Token-2022 / ZOGE) | `26QLF4guM2yBdTPrMwhgWQJwo39epbWC9BwSmGC19UP1` | Token-2022 | 178 | `97a22a08012b15776bb467855141225377eabbaeb2d5c44a4371857a1bd74060` | `d2fb4d1559e865e5da78f97314a52b6e18f6fae89693c6819489791c162e1acb` |
| vault1 (SPL Token / ZEC) | `7QJKkmssbZDMN9kyTiNyhSzoNTkD1YeAbfWk9zjzkoCZ` | SPL Token | 165 | `f519c7434899d82f8854e7d21f3e68cc9e0590fc5729eb192928e74581625824` | `4b35fbebd929ad58e05bba9be97bfdc53c78d098bb23a1dac57ed2afaee57d63` |

The capture's owner checks passed: PoolState and AmmConfig are owned by the canonical CPMM program; vault0 is owned by Token-2022; vault1 is owned by the classic SPL Token program. The account byte lengths are observations from the captured raw data.

## Transaction-to-snapshot vault balance cross-check

The raw token amount at byte offset 64 in each vault snapshot was compared with the transaction's pre/post token-balance metadata. Both matched exactly:

| Vault | Before raw amount | Transaction pre → post | After raw amount | Delta |
|---|---:|---:|---:|---:|
| vault0 / ZOGE (Token-2022) | 31,785,774,208,255 | 31,785,774,208,255 → 31,785,741,388,752 | 31,785,741,388,752 | -32,819,503 |
| vault1 / ZEC (SPL Token) | 4,608,064,469 | 4,608,064,469 → 4,608,069,287 | 4,608,069,287 | +4,818 |

This is a successful cross-check for this captured transaction window. It is not a reconstruction of any earlier slot.

## Artifact integrity

- JSON SHA-256: `72781696c38ecda9224b74e936adf8d8f12652ced00d592df7313534bd6afaf8`
- ZIP SHA-256: `28273fefbc7909e4e08ef2cd7cb5439b8c5acf86c04391be582e4fc8c9d9993d`

## Evidence boundary and remaining blockers

This result is a **forward/live capture** at slot `484609318`. It does **not** satisfy the historical raw-account evidence request for slot `484262363`. Do not relabel this capture as historical evidence, and do not use current or later snapshots as a substitute for transaction-time state at the earlier slot.

This addendum does not close the historical PoolState/AmmConfig/vault/TLV evidence gate, the Audit-to-Live 0/14 traceability gate, or the Jupiter route_v2 minimum-output / Token-2022 fee-semantics gate. It does not establish execution approval or deployed-binary provenance.

### Historical provider prerequisite (checked 2026-12-22)

Helius documents `getHistoricalAccountInfo` as a Mainnet beta available on Business plans and above, with historical coverage beginning at slot `444959999`. The requested slot `484262363` is inside that documented slot range, but this does not imply that a Free-plan API key can call the method. The V29 historical verifier has now been extended to request PoolState, AmmConfig, Vault0, and Vault1 at the same exact `{ slot, transactionIndex }` position. Its vault checks enforce the pinned token-program owner, mint, initialized state, raw byte length, token amount extraction, last-write cursor, and SHA-256. The historical verifier independently derives the canonical CPMM vault authority PDA and checks both vault token-account owner fields against that PDA; it also checks each vault mint, initialized state, base-layout option tags, byte length, and (for Token-2022 vault0) the TransferFeeAmount TLV. These are local verifier checks; they become historical evidence only after a real provider response passes them. No live historical provider response has yet been obtained, so the historical evidence gate remains BLOCKED until the provider returns all four accounts and the checks pass. No latest-state snapshot or later capture may substitute.

The documented API references are Helius Historical Account State and Helius SDK historical account methods. If the available provider credential cannot call the beta method, the correct result is `BLOCKED`—not a fallback to `getAccountInfo`, `minContextSlot`, or a later snapshot.

## Safety

Fail-Closed: **ON**.  
Execution Approval: **BLOCKED**.  
Mainnet trading, signing, and submission: **OFF**.  
PR merge and production deploy: **NOT PERFORMED**.  
`worker.js`, Cloudflare KV, Secrets, Namespace, Durable Objects, and Live State: **NOT TOUCHED**.

## Verifier implementation and CI checkpoint (2026-12-22)\n\nThe isolated V29 branch now includes the four-account historical fetch and vault validation tests. GitHub Actions Node tests run #3879 completed successfully: **282 passed, 0 failed**. This is test-fixture/logic coverage only; it is not a live Helius historical response and does not change the historical evidence status.\n\nThis is a V29 evidence-recording addendum only; no new stage is introduced.
