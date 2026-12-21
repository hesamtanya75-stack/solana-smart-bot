# V29 Route Account and CPI Evidence Binding

This note records the isolated V29 Route Account / CPI Evidence integration on `v29-completion-isolated`.

- Stage 11 evidence is accepted only through its opaque verified-object identity.
- Stage 16 route metadata and route-account bindings must both be opaque verified objects.
- Route, route-account, and Stage 11 CPI evidence must share the same confirmed transaction signature and slot.
- Transaction Guard rejects copied or caller-forged evidence objects.
- The evidence-bound guard delegates to the existing transaction decoder and remains fail-closed. The Jupiter swap decoder is not approved by this change.
- Execution Approval remains `BLOCKED`; mainnet trading, signing, and submission remain OFF.
- No production files, `worker.js`, `live-trading.mjs`, Secrets, KV, or Live State are changed.

Verified GitHub Actions on commit `e14010d18be6942ca1a541f055964208a70591d4`:

- Node tests: 176 PASS / 0 FAIL.
- Isolated V29 transaction guard tests: 158 PASS / 0 FAIL.

This is documentation for existing V29 work; it does not create a new Stage or authorize execution.

## Jupiter V6 / Wallet Token Evidence Inspection

The isolated V29 guard now has an inspection-only path that composes opaque evidence from:
- Stage 11 confirmed CPI trace and ALT resolution.
- Stage 16 Jupiter route and pinned legacy route-account bindings.
- Confirmed classic SPL wallet source/destination ATA evidence, including wallet, mint, token-account identity, owner/program, amount, and shared account RPC context slot.
- Exact comparison of the unsigned Jupiter V6 instruction's fee payer, resolved route accounts, decoded route plan, and aggregate input/output amounts against the opaque evidence bundle.

The evidence composer and guard reject caller-forged objects using private WeakSet identity. Inspection never signs or submits and always returns executionApproval BLOCKED, signingAllowed false, and submissionAllowed false.

Explicit remaining blockers:
- AMM pool identity and mint-transfer binding are not yet promoted to verified evidence for every supported AMM; the route binding still reports pool identity as unverified unless independently proven.
- Destination vault authority provenance is unavailable. The vault binding intentionally remains fail-closed; caller-supplied authority is not accepted as proof.
- Token-2022 extensions remain fail-closed.
- Program Manifest approval remains separate and must not be inferred from these tests.

No worker.js, live-trading.mjs, secrets, KV, namespace, Durable Objects, mainnet signing/submission, PR merge, or production deployment changes are part of this work.
