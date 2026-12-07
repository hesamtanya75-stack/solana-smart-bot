# Phase 89 — Runtime invoke-signed PDA authorization evidence

Status: **runtime authorization capture and structural binding implemented; producer authenticity and end-to-end historical replay remain unverified pending exact-head CI**.

## A — Analyze

The pinned Agave implementation derives PDA signer keys from signer seeds using the current caller program ID before passing those keys to `verify_instruction_accounts`. That verifier permits a child account to be a signer when it is already signed by the caller or when its key appears in the runtime-provided signer set.

A child signer flag by itself cannot distinguish an inherited transaction signer from a PDA signer introduced by `invoke_signed`. The evidence must be recorded at the runtime privilege gate, not inferred from the post-execution trace.

## B — Build

The exact-pinned Agave patch now records a runtime-owned `RuntimeSignerAuthorization` when all of the following hold at the CPI privilege verifier:
- The callee account is a signer.
- The matching caller account is not already a signer.
- The account key is present in the runtime-derived signer set passed to the verifier.

Each record binds:
- The exact child instruction trace index.
- Caller and callee program IDs.
- Canonical transaction account index.
- The public key accepted as a runtime-derived signer.

The SVM trace capture attaches these records to the exact child frame and rejects records whose parent, callee, account key, signer flag, or trace index does not match. The bounded replay sink includes the added authorization records in its memory accounting.

The JavaScript trace validator accepts the optional `signerAuthorizations` frame collection only when every record has the exact schema and matches the parent/callee programs, canonical transaction account key, and child signer observation. When this runtime evidence is present, the analyzer classifies it as `runtime-accepted-invoke-signed-pda-observation`, separately from inherited signer observations and unverified signer escalation candidates.

Agave runtime regressions cover:
- Valid PDA signer: one runtime authorization record is emitted with the expected caller, callee, account key, transaction index, and child trace index.
- Inherited top-level signer: no PDA authorization record is emitted.
- Existing invalid-seed, wrong-program, and privilege-escalation regressions remain in the pinned Agave test suite.

## C — Confirm / limits

This is evidence of the pinned runtime's signer authorization decision, not yet an authenticated proof of a real production runtime trace. It does not expose or independently re-derive the seed byte groups and bump. The record is only trustworthy if the producer binary, patch, capture configuration, replay input, and output are authenticated through an independent trust boundary.

The following remain false until authenticated producer and replay gates are completed:
- `invokeSignedDerivationsVerified: false`
- `signerPrivilegesVerified: false`
- `writablePrivilegesVerified: false`
- `producerAuthenticityVerified: false`
- `historicalReplayVerified: false`
- `execution: not-authorized`

The new Agave test is wired into the Live Order Execution Simulation workflow and must pass on the exact final PR SHA. Do not reuse prior CI results.

## Remaining gates

1. Authenticate the exact Agave source commit, patch digest, build materials, binary digest, and capture runtime independently of the trace submitter.
2. Bind capture to verifier-owned nonce/audience, trusted time, and external durable anti-rollback state.
3. Carry the new frame-level signer authorization records through canonical offline replay serialization and the application evidence envelope without allowing caller-created artifacts to assert them.
4. Add authenticated replay tests that independently reproduce the same signer authorization decisions.
5. Keep privilege verification flags false until these external trust gates are proven.

## Safety

PR #133 remains Open/Draft/unmerged. No signing, transaction submission, Mainnet activation, Production deployment, funded Devnet lifecycle, Cloudflare namespace/KV/Durable Object/secret/state mutation, or live-state migration. Paper Trading and Dashboard remain preserved. Always keep `execution: not-authorized`.
