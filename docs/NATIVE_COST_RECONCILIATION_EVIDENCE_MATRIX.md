# Native Cost Reconciliation evidence matrix

## Scope and safety boundary

This matrix records a source-level review of `native-cost-reconciler.mjs`,
`trusted-live-evidence.mjs`, and the historical token-account evidence
composition at branch head `94e7d3343c8648ebbafe81e3a4304f1ef131f757`.

The reconciler is a pure, fail-closed accounting function. The production
settlement provider currently emits finalized transaction observations but
sets `principalEvidence`, `classifiedMovements`, and `coverage` to
`null`. It does not call the reconciler to manufacture trusted costs.
Therefore `nativeCostReconciliationComplete` and `allInCostsVerified`
must remain false.

The historical token-account evidence composition authenticates a signed
operator manifest and checks structural consistency, but deliberately returns
`verified: false`. It is not independent proof of validator event
completeness or historical ledger provenance.

## Coverage requirements

| Required attestation | Existing evidence producer | Current limitation | Safe disposition |
| --- | --- | --- | --- |
| `instructionCoverageComplete` | Finalized outer/inner instruction inventory, CPI trace, top-level program-ID inventory | Recognized decoders are not a proof that every value-moving instruction variant is understood; unknown or incomplete inner evidence is not globally excluded | Keep false until the full outer + CPI inventory is demonstrably complete and every relevant instruction is classified |
| `accountRolesVerified` | Message account keys, instruction account indexes, CPI ancestry | Index and ancestry structure do not establish economic roles (payer, source, destination, vault, tip recipient) | Keep false until roles are derived from trusted instruction semantics and bound to exact accounts |
| `accountOwnershipVerified` | Latest finalized token-account snapshots; authenticated historical token-account evidence composition | Latest snapshots are not transaction-slot history; the authenticated composition remains operator-attested and `verified: false` | Keep false until ownership is independently established at the transaction slot |
| `wrappedSolLifecycleVerified` | SPL Token transfer, SyncNative, CloseAccount, and native-transfer observations | WSOL mint/account authority, exact source/destination lifecycle, funding, unwrap and close semantics are not verified end-to-end | Keep false; do not infer WSOL principal from a token delta alone |
| `rentLifecycleVerified` | System create-account and ATA creation observations; account-balance comparisons; token-close destination observations | Current comparisons are residual observations, not rent-exemption or rent-refund proof; a close instruction may send reclaimed lamports to a destination other than the original rent funder | Keep false until each deposit/refund is paired to a verified account lifecycle, the close-selected destination, and exact lamport deltas |
| `tipClassificationVerified` | Observed System/native transfers and CPI trace | A transfer recipient or amount is not enough to prove that it is a protocol tip | Keep false until recipient identity and instruction context are independently trusted |
| `otherOutflowsClassified` | Native transfer decoders and finalized per-account lamport deltas | Partial decoder coverage cannot prove that every remaining debit has a known economic category | Keep false until all residual debits are accounted for without double-counting |
| `baseFeeRateVerified` | Finalized `meta.fee`, message signatures, precompile signature observations | Fee residual arithmetic can be observed, but the applicable base-fee schedule/rate is not independently verified | Keep false; retain observed fee values without claiming rate compliance |
| `computeBudgetVerified` | Compute Budget instruction decoder and finalized message configuration | Recognized settings and fee arithmetic are not yet a complete semantic attestation for every supported transaction form | Keep false until unique settings, effective limit, price and charged priority fee are all bound to the finalized transaction |
| `semanticCpiVerified` | CPI invocation ancestry, program IDs, Program/ProgramData observations and binary SHA-256 | Trace is structural; observed binary hashes are not compared with an independently reviewed release allowlist | Keep false; do not treat program IDs, labels or observed hashes as approval |
| `routeValueFlowVerified` | Jupiter V2 build-envelope validation, token transfer observations and finalized token balance deltas | Build-envelope validity and structural transfers do not prove DEX identity, CPI authorization or complete economic value flow | Keep false until approved program identity and every route value-flow leg are independently verified |
| `noUnknownInstructions` | Decoder results and top-level program inventory | Decoder coverage is explicitly partial; unrecognized instructions remain possible | Keep false unless every outer and inner instruction has a supported, validated interpretation |

## What is already safe to reuse

- The reconciler validates canonical integer strings, 32-byte Base58 public keys,
  dense account inventories, exact fee arithmetic, WSOL principal/funding
  pairing, unique movement evidence, rent-refund pairing, and per-account
  balance reconciliation.
- The settlement provider preserves finalized per-account native balance
  deltas and exposes recognized native transfers, account creations, token
  closes, Compute Budget observations, and token transfer observations.
- The source distinguishes structural observation from semantic verification.
  The current false/unknown flags are intentional safety boundaries, not
  missing defaults to be filled optimistically.
- The existing regression suite covers arithmetic, malformed keys, duplicate
  movements, unbalanced deltas, incomplete coverage, rent refunds, WSOL
  principal/funding, accessor-backed inputs, and account-index completeness.

## Low-risk work that can proceed independently

1. Keep this matrix synchronized with source changes and exact-head CI evidence.
2. Add deterministic unit tests for any newly implemented evidence adapter
   before wiring it into the production settlement provider.
3. Preserve all unknown or ambiguous instruction cases as blockers.
4. Require CI results for the exact new commit SHA before describing tests as
   passing.

## Work that is not authorized by this evidence

This document does not approve any program, populate the CPI registry, create
historical account-state provenance, wire the coordinator into a live route,
or enable transaction composition, signing, submission, Mainnet trading, or
production deployment. It does not authorize Cloudflare namespace, KV,
Durable Object, secret, or live-state changes.

PR remains Open and Draft. No merge or deployment is part of this work.


## Rent-refund destination correction — 2026-12-02

The pure reconciler now binds a rent refund to the account that was funded and later
closed, while allowing the close instruction's independently verified destination
to differ from the original funding account. This matches SPL Token
`CloseAccount`: the source token account's lamports are transferred to the
destination selected by the close instruction, which is not required to be the
original account creator or rent payer. The movement still must be independently
verified, remain within the paired deposit amount, and reconcile against every
finalized account balance delta. This correction does not set
`rentLifecycleVerified` in production or change any live-trading gate.

Reference: https://solana.com/developers/docs/tokens/basics/close-account
