# Finalized Executable Program Runtime Evidence

## Purpose

`solana-program-runtime-evidence.mjs` collects read-only executable-program account evidence for a bounded list of program IDs observed in a transaction or instruction inventory. It requests program accounts and, for upgradeable programs, their ProgramData accounts using a caller-supplied RPC function and the `finalized` commitment parameter.

This module does not sign, submit, simulate, or authorize transactions.

## Upgradeable loader checks

For each executable program owned by the canonical BPF Upgradeable Loader, the module:

1. Requires the Program account state tag and exact Program account data length.
2. Reads the ProgramData address stored in the Program account.
3. Independently derives the canonical ProgramData PDA using the program ID as the seed and the Upgradeable Loader as the derivation program.
4. Requires the stored ProgramData address to equal the derived PDA and reports the derivation bump.
5. Fetches the ProgramData account, requires the Upgradeable Loader owner and non-executable account state, and validates the ProgramData state tag.
6. Reads the deployment slot and optional upgrade authority, then hashes the deployed byte range with SHA-256.

For legacy non-upgradeable BPF loaders, it hashes the executable account bytes and reports the observed context slot. It does not fabricate a deployment slot or upgrade authority for those records.

## Evidence limits

- The RPC function is caller supplied. A request parameter containing `commitment: "finalized"` and a returned context slot do not independently authenticate the provider or prove that the endpoint honored the commitment.
- `getMultipleAccounts` responses do not echo the requested addresses. The account-to-request association remains dependent on the RPC response ordering and provider.
- The module hashes the deployed bytes but does not reproduce the build from authenticated source, compare against a trusted release hash, or establish DEX semantics.
- An observed upgrade authority is reported as present and unpinned. It is not treated as an approved authority.
- ProgramData PDA derivation proves the address relationship encoded by the loader format; it does not prove account provenance or executable safety.
- DEX program identity, CPI verification, semantic instruction verification, account-privilege verification, token-balance effects, and approval remain false.

## Input and safety behavior

Program ID arrays are snapshotted from own data properties before the first asynchronous RPC call. Sparse arrays, accessor-backed entries, duplicate IDs, unsupported loaders, malformed account states, invalid ProgramData pointers, older ProgramData context slots, and malformed byte encodings fail closed.

No Mainnet signing, transaction submission, funded Devnet lifecycle, deployment, or live-state migration is performed by this evidence reader.
