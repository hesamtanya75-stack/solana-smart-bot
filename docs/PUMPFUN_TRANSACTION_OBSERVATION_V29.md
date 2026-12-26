# V29 Pump.fun Transaction Observation

## Scope and status

This is a read-only explorer observation for the Raydium Classic (RAYC) mint. It records the account ordering shown by Solscan for one successful Pump.fun Buy instruction. It is **not** a raw JSON-RPC transaction proof, a Pump.fun instruction decoder, pool-state proof, or execution allowlist entry.

- Mint: `3Vg9auz3GbPoXSdUsW4eSnYEHT9MvWgUZ6j5Mxx1pump`
- Token program shown by Solscan: Token-2022 (`TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`)
- Transaction: `62kqNBVyt2j6EyvuWsyxsWKBy5E5xUjKUNstV2krMNGKF1zMbdbP7M27hoDbXZNHW6m4LXePe2GpchTarP1nhgoE`
- Slot: `484450040`
- Explorer result: successful / finalized
- Top-level instruction: Instruction #4, Pump.fun Buy
- Program ID: `6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P`
- Explorer account numbering: one-based (#1–#18). The raw compiled-message account indexes, if reconstructed, are zero-based (#0–#17).

Source: [Solscan transaction](https://solscan.io/tx/62kqNBVyt2j6EyvuWsyxsWKBy5E5xUjKUNstV2krMNGKF1zMbdbP7M27hoDbXZNHW6m4LXePe2GpchTarP1nhgoE)

## Observed ordered instruction accounts

| Solscan index | Role | Address | Observed privilege |
|---:|---|---|---|
| #1 | Global | `4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf` | — |
| #2 | Fee Recipient | `2aSWZ3QXsNLVVBr1UB1HxSw7sqMRR2pv2qa5ohsTi5Gp` | Writable |
| #3 | Mint | `3Vg9auz3GbPoXSdUsW4eSnYEHT9MvWgUZ6j5Mxx1pump` | — |
| #4 | Bonding Curve | `8bxg5PqL56cyBvxQeo9WMEuQokyNXG8yEbw3sUUbMfK1` | Writable |
| #5 | Associated Bonding Curve | `6gRCxFxp9qf8apxDDtUT1pHCEAXYDSfadV7wcR41FC2M` | Writable |
| #6 | Associated User | `4DXjbz3vJN8LhwyoG79TzBugTruEofKbB1cmRm4kxmKd` | Writable |
| #7 | User | `JA4NLaibPpJMoemTD1AvcS8s2J7F8HVmbQEWyDfa5g9t` | Writable, signer, fee payer |
| #8 | System Program | `11111111111111111111111111111111` | Program |
| #9 | Token Program | `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb` | Program |
| #10 | Creator Vault | `FQ9T5FGR2td9Qqo77yG9VQXSP3Ew1pJSgLjqja6LGh1Z` | Writable |
| #11 | Event Authority | `Ce6TQqeHC9p8KetsN6JsjHK7UTZk7nasjjnr7XxXp9F1` | — |
| #12 | Pump.fun Program | `6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P` | Program |
| #13 | Global Volume Accumulator | `Hq2wp8uJ9jCPsYgNHex8RtqdvMPfVGoYwjvF1ATiwn2Y` | — |
| #14 | User Volume Accumulator | `A888Sz9aKpCoFg5sWYePSy589ZTYPGi3HfJQgm8VWYVp` | Writable |
| #15 | Fee Config | `8Wf5TiAheLUqBrKXeYg2JtAFFMWtKdG2BSFgqUcPVwTt` | — |
| #16 | Fee Program | `pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ` | Program |
| #17 | Account | `2gA6pMSHy43aB4SKf4skS6yHjUnCejLb3B2xEoJUmMZc` | — |
| #18 | Buyback Vault | `5cjcW9wExnJJiqgLjq7DEG75Pm6JBgE1hNv4B2vHXUW6` | Writable |

## V29 interpretation

- The user's requested Pump.fun Bonding Curve account number **#4** matches this observed Buy instruction.
- Associated Bonding Curve is a separate account at **#5**; do not confuse it with the Bonding Curve at #4.
- Solscan's one-based #4 corresponds to raw compiled account index 3 only after the instruction's account-index vector is reconstructed and checked against the message key list. The explorer display alone does not establish that raw mapping.
- The account order is specific to this Pump.fun Buy instruction and must not be reused for Pump.fun Sell, create, migrate, or other instruction variants without their own pinned schema and fixtures.
- PumpSwap is a separate program and is not verified by this transaction.

## Explicit blockers

The observation does not implement or prove:
- raw `getTransaction` JSON-RPC message/account-index reconstruction;
- pinned Pump.fun instruction schema and discriminator decoding;
- signer/writable privilege reconstruction from the compiled message;
- Bonding Curve PDA derivation and on-chain account owner/layout validation;
- Token-2022 extension policy for Pump.fun execution paths;
- Stage 11 / Stage 16 opaque evidence binding or Transaction Guard integration;
- historical pool/bonding-curve state at the transaction slot.

Fail-Closed remains mandatory. Execution approval remains `BLOCKED`; no signing, submission, mainnet trading, PR merge, or production deployment is authorized.
