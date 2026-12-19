# Phase 65 — transaction account keys, lookup tables, privileges, and Jupiter groups

Status: **bounded transaction-message evidence added; CPI privilege and AMM group verification remain unverified**.

## A — Audit

- The SDK transaction inspector already resolved legacy, v0, and supported v1 message account keys. For v0 messages with address-table lookups, it required an injected read-only resolver and rejected missing or mismatched lookup results.
- The finalized lookup-table adapter validates HTTPS configuration, RPC envelope identity, table-program ownership, non-executable account state, canonical base64, table activity, observed slot, same-slot warm-up, and requested indexes.
- Before this phase, the inspector returned resolved public keys and signer public keys, but did not expose a per-transaction-account privilege record or per-instruction account-meta evidence.
- Jupiter v6 decoding mapped its pinned fixed account prefix and identified possible AMM program IDs in the remaining account tail. It intentionally did not assign AMM account boundaries without a pinned per-AMM layout.
- Provider-parsed inner instructions still do not carry trustworthy per-CPI signer/writable privilege flags. Message-level privileges cannot be substituted for the effective privileges of a CPI invocation.

## B — Build

- Added `accountKeyPrivileges`, derived from the SDK message's `isAccountSigner` and `isAccountWritable` methods after address lookup table resolution.
- Added ordered `accountMetas` to every compiled instruction. Each record preserves instruction-local position, resolved transaction-account index, public key, signer/writable flags, and an explicit message-level-only scope. Duplicate account positions are not collapsed.
- Added Jupiter account groups for authorities, token accounts, mints, programs, fee accounts, ledger accounts, and unclassified fixed accounts.
- Added an explicit remaining-account collection and route-hop program-candidate records. AMM account indexes remain empty and unassigned until a pinned layout can safely establish their boundaries.
- Added regression assertions for signer/writable message privileges, v0 loaded writable account privileges, Jupiter fixed-role groups, and fail-closed privilege flags.
- Bound runtime and historical-replay trace account indexes to the canonical SDK-decoded transaction account-key list; out-of-range indexes and mismatched index-to-key claims now fail closed.
- Bound each selected runtime root frame to the exact compiled outer instruction: program ID, canonical instruction data, and ordered account indexes must match. Duplicate account positions are preserved and compared rather than collapsed; duplicate canonical transaction keys are rejected.
- For nested CPI frames, require every child account index to exist in the caller frame and reject writable privilege escalation. Signer escalation is not naively rejected because `invoke_signed` can legitimately introduce PDA signer privilege; it remains unverified pending producer trust and derivation evidence.

## C — Confirm / limits

- The new tests are committed on the Phase 65 head and must be validated by GitHub Actions on that exact SHA.
- The transaction-key, outer-root, and parent-child checks validate structure against caller-supplied SDK-decoded values and captured caller frames; they do not authenticate the runtime trace producer, prove historical replay, prove provider completeness, prove PDA signer derivations, or establish trusted effective CPI privileges.
- `signerPrivilegesVerified`, `writablePrivilegesVerified`, and `routeCpiVerified` remain false. Jupiter AMM remaining-account groups remain unassigned. Execution remains `not-authorized`.
- No signing, transaction submission, Mainnet activation, Production deployment, merge, Cloudflare/KV/Durable Object/Secrets mutation, or live-state migration is permitted. PR #133 remains Open/Draft.
