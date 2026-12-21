# Jupiter V6 Decoder Scope — V29 Isolated

## Purpose

`jupiter-v6-instruction-decoder.js` is a read-only, fail-closed decoder for a
narrow subset of Jupiter Aggregator V6 instruction data. It does not approve a
transaction, validate every account meta, resolve CPI, verify ALT state, sign,
or submit.

## Pinned schema source

- Repository: `jup-ag/jupiter-cpi`
- File: `idl.json`
- Commit: `12bc5f67b94a2c3edc74d6e721a19442124a0bad`
- Program ID: `JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4`
- License declared by upstream repository: Apache-2.0

The IDL is a pinned historical schema snapshot. It must not be assumed to
describe every future deployment or every Jupiter Swap V2 route.

## Supported instruction layouts

Only these five legacy V6 route instructions are decoded:

- `route`
- `route_with_token_ledger`
- `shared_accounts_route`
- `shared_accounts_route_with_token_ledger`
- `shared_accounts_exact_out_route`

The decoder checks the 8-byte discriminator, exact account count from the
pinned IDL, Borsh route-plan structure, known swap enum tags, bounded route
length, 100-percent route split, amount fields, basis-point fields, and exact
end-of-buffer. Unknown tags, trailing bytes, malformed values, and unsupported
instructions are rejected.

## Jupiter Swap V2 compatibility boundary

The current V2 Order API can choose among four router families:

- `metis`
- `jupiterz`
- `dflow`
- `okx`

This module deliberately accepts only an explicitly supplied `router: "metis"`
together with the exact Jupiter V6 program ID. It rejects JupiterZ, Dflow, OKX,
missing router identity, and all other program IDs. It does not decode RFQ
payloads or other router-specific transaction formats.

The router string is response metadata and is not itself trusted proof. A
future signing-boundary integration must independently parse the serialized
transaction, bind the actual invoked program ID to a reviewed manifest, verify
all account keys/privileges and token accounts, and reconcile CPI/ALT evidence.
Until those independent checks are implemented and tested, the transaction
guard must continue to reject the transaction.

## Operational restrictions

- No signing or submission.
- No Worker, KV, Secret, Namespace, Durable Object, or Live State changes.
- No production deploy or PR merge.
- Mainnet Trading / Signing / Submission remain disabled.
