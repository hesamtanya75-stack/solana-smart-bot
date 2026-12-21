# V29 Program Manifest and Approval Gate

## Current status

**BLOCKED — independent execution approval has not been granted.**

`program-manifest.js` is the machine-readable inventory for the isolated V29 review. It pins the exact program IDs and records the implemented evidence scope. It is deliberately not an execution allowlist: every entry has `executionApproved: false`.

The manifest must not be treated as proof that an instruction is safe merely because its program ID is known.

## Inventory

| Program | Pinned identity | Implemented evidence | Execution approval |
|---|---|---|---|
| Solana System Program | Canonical System Program ID | Partial transfer instruction decoder | Not approved |
| Jupiter Aggregator V6 | Pinned V6 program ID | Five legacy V6 route instruction layouts; pinned IDL commit | Not approved |
| Classic SPL Token Program | Canonical classic Token Program ID | Classic token/mint account layout validation | Not approved |
| Associated Token Account Program | Canonical ATA Program ID | ATA derivation only | Not approved |
| Address Lookup Table Program | Canonical ALT Program ID | On-chain ALT account evidence only | Not approved |

## Jupiter schema provenance

- Repository: `jup-ag/jupiter-cpi`
- File: `idl.json`
- Pinned commit: `12bc5f67b94a2c3edc74d6e721a19442124a0bad`
- Program ID: `JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4`

This is a pinned historical V6 schema snapshot, not a guarantee of compatibility with every Jupiter Swap V2 router or future deployment.

## Required gates before any entry can be approved

1. Independently verify the deployed program identity and pinned source/schema provenance.
2. Decode the full compiled instruction and exact account metas, signer/writable privileges, and account-index resolution.
3. Bind the router metadata to the actual program ID and decoded instruction; metadata alone is not trusted proof.
4. Validate source/destination token accounts, mint, owner, amount, token program, ATA derivation, and relevant token extensions.
5. Bind ALT and CPI evidence to the same transaction message and exact account/program set.
6. Add positive and negative regression tests for every approved instruction variant.
7. Obtain explicit independent review before changing any `executionApproved` value.

## Fail-closed behavior

Unknown programs, unknown instruction discriminators, unsupported router families, missing evidence, mismatched account bindings, and incomplete provenance remain rejected. The transaction guard must continue to reject Jupiter swaps until the complete approval gates above are implemented and tested.

No Worker, KV, Secret, Namespace, Durable Object, or Live State changes are permitted by this review. No signing, submission, deployment, or PR merge is authorized.
