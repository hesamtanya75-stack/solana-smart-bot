# Phase 136 — Ledger integrity and settlement-proof audit

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133
- Branch: `security/settlement-proof-ledger-enforcement`
- Base: `security/finalized-swap-balance-delta-proof`
- Audit baseline: `c11ad2850a6ddbb1de5e00b8c2225933fa4df37f`
- Regression-test commit: `dceade4ea4f4c2a035ac3087220db41105260444`
- Scope: static source audit and isolated unit-test additions. No live services or persistence resources were accessed.

## 1. Ledger integrity findings

The ledger authenticates persisted entries with HMAC-SHA-256 over a canonical representation of every field except the integrity envelope. The integrity key must be at least 32 bytes and WebCrypto must be available; missing or invalid configuration rejects writes and reads rather than silently disabling integrity.

The stored-entry validator additionally enforces:
- an allowlist of top-level persisted fields;
- a SHA-256 request fingerprint and positive safe-integer ledger version;
- bounded reconciliation timestamp and attempt-counter shapes;
- an order ID bound to the storage key;
- lifecycle record validation, including immutable settlement binding and confirmed-proof requirements;
- valid HMAC authentication before any stored entry is trusted.

Global transaction-signature reservations are separately HMAC-authenticated and bound to both the signature and order ID. Submission checks the existing reservation and performs a bounded ledger scan before creating a new claim. An incomplete, malformed, or over-limit scan rejects the operation.

## 2. Settlement-proof findings

The terminal confirmation path is restricted to server-side reconciliation. A caller cannot directly transition an order to `confirmed` or `failed`.

For `confirmed`, the ledger requires:
- a stored settlement binding for owner, input/output mints, exact input amount, minimum output amount, and maximum fee;
- a finalized signature-status result and a finalized `getTransaction` response for the same slot;
- the stored transaction signature as the transaction's primary signature;
- the expected wallet represented as a transaction signer;
- matching owner/mint token-balance deltas, exact input debit, minimum output credit, and fee within the configured cap;
- a final atomic ledger transaction that rechecks the expected version, status, signature reservation, and proof before committing the terminal record.

Malformed evidence, RPC errors, slot mismatches, storage corruption, and version conflicts do not advance the order to a confirmed state.

## 3. Negative and regression coverage

Added test `ledger HMAC rejects tampered reconciliation cooldown metadata before another RPC call` in `tests/live-order-ledger.test.mjs`.

The test first records a pending reconciliation attempt, then tampers with the persisted retry timestamp and attempt counter while keeping their shapes schema-valid. The next reconciliation must reject the entry before invoking the reconciler again, and the order remains `reconciliation_required`.

Existing tests also cover HMAC tampering and wrong secrets, missing integrity configuration, immutable settlement binding, signature-claim tampering and uniqueness, caller-forged terminal transitions, missing or mismatched transaction deltas, slot/signature mismatch, corrupted persisted records, restart recovery, atomic transaction aborts, and tampered confirmed proofs.

### Phase 137 continuation — submission atomicity

Added regression test `signature reservation and submitted ledger entry roll back atomically when the second write fails` in `tests/live-order-ledger.test.mjs`.

The test injects a failure on the order-record write after the global signature claim has been staged in the same storage transaction. It asserts the transaction leaves neither the signature reservation nor a partially submitted order behind; the order remains `validated` at the original version. This exercises the adapter transaction contract with an isolated serialized test double, not a production Durable Object runtime.

Latest test commit: `d92936a4b32b1306343f74bf1b66500c3da5eb3f`.

### Phase 138 continuation — signature-claim integrity on idempotent retry

Added regression test `idempotent submission retry fails closed when its global signature reservation is missing or tampered` in `tests/live-order-ledger.test.mjs`.

The test covers both deletion of the global signature reservation and a schema-valid owner substitution. In both cases, an otherwise matching same-order/same-signature retry is rejected; the already-submitted order remains unchanged at its existing version. This protects the idempotent retry path from treating the order record alone as sufficient proof that its global uniqueness claim is still valid.

Test commit: `6cdb27e6611fd66026d53e5f6f335e22af1e9519`.

### Phase 139 — bounded global signature-scan completeness

Added regression test `signature reservation fails closed when the bounded global ledger scan reaches its limit` in `tests/live-order-ledger.test.mjs`.

The test places the candidate order plus 999 additional ledger-prefixed rows in the storage mock, reaching the implementation's 1,000-row bound. Submission is rejected before claiming the signature; the order remains `validated` at its original version and no global signature claim is written. This verifies that a bounded/incomplete scan is never treated as proof of global signature uniqueness.

Test commit: `37df0c7d47bfe2e622a818b87dc38fe7ea0eb2f2`. This is unit-test-double coverage, not independent proof of a production monotonic store or deployed Durable Object behavior.

### Phase 140 — authenticated snapshot replay limitation (monotonicity gap)

Added a focused test, `documents that a previously authenticated ledger snapshot can be replayed without a monotonic anchor`, in `tests/live-order-ledger.test.mjs`.

The test saves a valid HMAC-authenticated version-1 entry, advances the order to version 2, then simulates restoring the older authenticated snapshot. The ledger accepts the old snapshot as valid and returns version 1 / `created`. This is expected from HMAC-only storage: integrity authentication proves that content was authenticated, not that it is the newest state.

**Security disposition:** this is an explicit demonstration of the freshness/rollback gap, not a claim that ordinary Durable Object storage can be externally rolled back by an untrusted caller. Closing the gap requires an independently durable monotonic anchor or equivalent store contract, with crash/restart and rollback tests against the actual implementation. The existing vendor-neutral contract and serialized fake-storage tests do not satisfy that requirement. Gate 2 and Gate 3 therefore remain BLOCKED; execution remains `not-authorized`.

Test commit: `3ca16ba560433bf817c106bab7861fb860c93262`. No production code, runtime binding, or live state was changed.

### Phase 141 — independent monotonic-store acceptance contract

Created `docs/phase-141-monotonic-store-acceptance-contract.md` defining the minimum semantics and evidence required before an anti-rollback store can be considered: an independent rollback domain, freshness-checked reads, atomic compare-and-commit, coupled order/signature-claim atomicity, tombstone/high-water retention, fail-closed anchor loss, and actual-store crash/restart/adversarial tests.

The document is a design and acceptance contract only. No store adapter or runtime implementation was added; Phase 140's rollback gap remains open. Contract commit: `a25503539021fa027c5f2155e8f2f1b94ea6b8cc`.

## 4. Disposition and remaining trust boundary

No concrete fail-open transition was identified in the audited ledger-integrity and settlement-proof path. This is a static code-review finding, not proof of deployed-system correctness; the new regression test still requires exact-head CI.

The settlement record is provider-parsed transaction metadata. It does not cryptographically prove RPC-provider completeness, prove swap-program/CPI execution, or independently attest account ownership. These limitations remain explicitly represented in the proof fields; they must not be promoted to stronger trust claims.

The repository still has no independent anti-rollback monotonic-store implementation. Phase 135 remains a future adapter acceptance contract, not an implementation or real-store test. Gate 2 and Gate 3 remain **BLOCKED** pending independent evidence. Execution remains `not-authorized`.

## 5. Exact-head validation status

- The test commit `dceade4ea4f4c2a035ac3087220db41105260444` was pushed to the PR head.
- At audit time, no GitHub Actions pull-request workflow run had yet appeared for that exact SHA. Earlier-head results are not counted for this change.
- The preceding `c11ad2850a6ddbb1de5e00b8c2225933fa4df37f` run had Live Order Reconciliation Tests, Live Order Policy Tests, Worker state initialization tests, and Agave Historical Replay Evidence Tests successful; the Live Order Execution Simulation workflow was still in progress.
- The funded Devnet lifecycle and explicit-confirmation jobs in the manual workflow were skipped. No funded lifecycle ran.
- The external Deno status is a separate failed status check; no Deno inspection or deployment was performed.

## 6. Safety

- Keep PR #133 Open / Draft / Unmerged.
- No Preview or Production deployment.
- No Mainnet trading, signing, or transaction submission.
- No funded Devnet lifecycle.
- No Cloudflare namespace, KV, Durable Object, secret, or live-state changes.
- No Deno inspection or deployment.
- No state/data migration.
- No Paper Trading or Dashboard changes.
- No trust-flag promotion.
