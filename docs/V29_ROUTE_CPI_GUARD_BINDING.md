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
