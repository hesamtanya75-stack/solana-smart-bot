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
finalized account balance delta. For fee-payer cost accounting, a refund reduces
the payer's rent cost only when the paired deposit was funded by that payer and
the verified close destination returns the lamports to that same payer. A refund
sent to another account is reconciled as a movement but is not credited against
the fee payer's cost. This correction does not set `rentLifecycleVerified` in
production or change any live-trading gate.

Reference: https://solana.com/developers/docs/tokens/basics/close-account


## Exact-head follow-up — 2026-12-02

Reviewed against PR #109 head `55427cdec342a9da3faf61f29833a6b63f440efc`.

- Exact-head GitHub Actions: Node tests PASS; JavaScript syntax PASS; Worker validation/build PASS; Devnet read-only PASS. Funded Devnet lifecycle is SKIPPED and is not a passing test. The separate Deno Deploy billing failure is not one of these checks.
- The pure reconciler remains unit-tested but is not connected to finalized settlement. The provider still publishes `principalEvidence: null`, `classifiedMovements: null`, and `coverage: null`; no all-in cost is verified.
- The Alchemy holder pages reconcile arithmetically to supply but have no common finalized context slot. `holderCensusSnapshotVerified` and holder-concentration safety remain false.
- The CPI registry remains empty. ProgramData hashes and Jupiter build-envelope fields are observations, not independent program approval or semantic route verification.

### Holder-census investigation boundary

A single `getProgramAccounts` response with `withContext: true`, a mint memcmp filter, and a bounded `dataSlice` is a candidate way to avoid mixing independently paginated holder pages. It is not yet an accepted implementation:

- The response is unpaginated and can exceed provider or Worker response-size limits.
- The mint account and token supply still need independently validated state at the same exact context slot; `minContextSlot` alone is only a lower bound, not an exact-slot pin.
- Every token-account layout, token program owner, duplicate account, and aggregate amount must be validated. Token-2022 extensions require explicit support rather than assumptions.
- Any missing, oversized, malformed, unsupported, or slot-mismatched result must keep the snapshot gate closed. Do not fall back to treating DAS pages as a coherent snapshot.

### Next engineering sequence

1. Prototype the one-response census adapter behind a pure parser and deterministic fixtures. Keep it disabled as a trust source until exact-slot mint/supply validation and response-size handling are proven.
2. Build Native Cost evidence adapters one instruction family at a time. Each adapter must bind exact account indexes, roles, and finalized balance deltas; unknown instruction families remain blockers.
3. Keep CPI registry approval separate from schema validation. Require independently reviewed deployed binary identity, version-specific instruction semantics, pool/account ownership, and runtime value-flow proof before any registry entry can authorize a route.

No source trust gate is promoted by this documentation update. No Worker live route, signing, submission, Mainnet trading, deployment, Cloudflare resource, secret, or live-state change is authorized.

## PR #109 source review — 2026-12-02 (supersedes older holder-census notes)

Reviewed against branch head `613b4f36382a023a92d8f5be34764a48f25d3030`.

### Finalized holder census

- Legacy SPL Token holder concentration is now sourced from one `getProgramAccounts` response at `finalized`, with a mint memcmp filter and `withContext`.
- The parser requires the census, mint-account, and `getTokenSupply` context slots to be exactly equal; it also reconciles mint-account supply/decimals and every returned token-account amount to the same supply.
- The accepted account layout is deliberately limited to the legacy 165-byte SPL Token account. The single response is bounded to 4,096 accounts and malformed, duplicate, unsupported, incomplete, or over-limit results fail closed.
- Token-2022 remains diagnostic-only and does not pass holder-concentration safety. The holder result is usable only for concentration evidence; `productionTrustEnabled` remains false.
- This supersedes the earlier note that all holder pages lacked a shared finalized slot for the legacy SPL Token path. Token-2022 remains unsupported.

### Native Cost Evidence integration status

- `native-cost-reconciler.mjs` remains a pure, independently tested reconciler. The finalized settlement provider exports a frozen `solana-native-cost-evidence/v1` handoff containing transaction identity, resolved account keys, finalized native balance deltas, and recognized instruction observations.
- The provider deliberately leaves historical account ownership/authority, WSOL principal, classified lamport movements, and coverage attestations null. The pure reconciler is not yet wired to produce verified all-in costs from this provider.
- `nativeCostReconciliationComplete` and `allInCostsVerified` remain false. The exposed fee observations do not imply that rent, tips, WSOL funding/unwrap, or all other outflows have been classified.

### CPI/Jupiter semantic status

- The Jupiter V2 `/build` path validates a bounded raw-instruction envelope; it is not route approval.
- Finalized settlement checks the Jupiter V6 exact-in payload and CPI invocation ancestry, including ordered outer-instruction groups and stack-height parent relationships.
- Upgradeable Program/ProgramData observations verify loader state, PDA binding, deployment slot, and observed binary hash, but do not compare that hash to an independently reviewed release allowlist.
- `APPROVED_CPI_PROGRAM_REGISTRY` remains empty. Program approval, pool/vault ownership, effective CPI privileges, complete route value-flow semantics, `cpiVerification`, and `semanticInstructionVerification` remain false. Sell-route availability and coordinator reservations remain blocked.

No signing, submission, Mainnet activation, deployment, Cloudflare resource, secret, binding, or live-state change is authorized by this work.


## V1 absolute priority-fee schema support — 2026-12-02

- Added an explicit `v1-message-config` fee source to the pure native-cost reconciler and coordinator cost contract.
- Legacy/v0 fees continue to use `ceil(microLamportsPerCU × requestedCULimit / 1,000,000)`.
- V1 uses the absolute `priorityFee` lamport total from the signed message config. The V1 schema requires an explicit `null` CU-price field and never multiplies or rounds the absolute fee.
- The V1 compute-unit limit remains separately bounded and required. Transaction fee equality and the configured priority-fee ceiling remain enforced.
- This is schema/arithmetic compatibility only. It does not authenticate message config, classify native movements, establish semantic CPI, or set coverage attestations. Production all-in cost and semantic gates remain closed until independent evidence supplies and verifies every required field.
- Added positive and negative regressions for V1 direct-lamport accounting and coordinator reservation validation. Exact-head CI is required before tests are described as passing.

## Exact-head follow-up — PR #109 — 2026-12-02

Reviewed against branch head `13d359426ef691d0095ebec95127fb895699d944`.

- The finalized legacy SPL Token holder-census RPC regression suite now explicitly covers a single `getProgramAccounts` census response, exact finalized context-slot equality for the mint and supply reads, and rejection of missing/malformed RPC context. These are deterministic mocked-RPC tests, not proof of an authenticated production provider.
- Exact-head Node test workflow `46798859608`: PASS, 654 tests passed, 0 failed. The three finalized-holder-census RPC tests passed (subtests 75–77).
- Exact-head frontend syntax workflow `46798859638`: PASS.
- Exact-head Cloudflare Worker build-only workflow `46798859686`: PASS; no deployment step was run.
- Exact-head Devnet validation workflow `46798859675`: read-only job PASS; funded lifecycle job SKIPPED because explicit opt-in was absent.
- The combined commit status separately reports the Deno Deploy context `deploy/hesamtanya75-stack/solana-smart-bot-17` as failure. This is not one of the four passing GitHub Actions workflows and must not be represented as a passing deployment.
- The PR remains Open and Draft. No merge, production deployment, Mainnet signing/submission, Cloudflare resource or secret mutation, or live-state migration occurred.

### Remaining trust and integration blockers

- Holder census: the tested adapter is an RPC observation and explicitly retains `productionTrustEnabled: false`. Token-2022 extensions remain unsupported for concentration approval.
- Native costs: the settlement evidence still lacks independently established historical ownership/authority, WSOL principal/funding classification, complete classified movements, and coverage. The pure reconciler is not yet producing verified all-in costs from the settlement provider; `nativeCostReconciliationComplete` and `allInCostsVerified` remain false.
- CPI/Jupiter: the approved CPI registry remains empty. Observed ProgramData hashes are not independently reviewed release approvals; pool/vault ownership, effective privileges, and complete semantic value-flow verification remain unproven. Sell-route availability and coordinator reservations must remain blocked.

The passing tests validate only the exact source snapshot above. This documentation-only follow-up requires fresh CI for its resulting commit SHA before any exact-head validation claim is carried forward.


## Historical SPL token observation composition — 2026-12-02

- Added a bounded classic SPL Token Account decoder for the canonical 165-byte
  account layout. It validates the account-data SHA-256, token-program owner,
  initialized/frozen state, COption tags, mint, token authority, amount,
  delegate, native reserve, delegated amount, and close authority.
- Added an observation composer that first validates the signed capture
  manifest against verifier-owned trust inputs and binds the exact transaction,
  stream, and rooted chain. It then decodes every account pre-state, ordered
  write, and post-state in the evidence bundle; one unsupported or malformed
  account state rejects the entire observation result.
- The output explicitly remains
  `signed-operator-attestation-with-decoded-token-account-observations`,
  `verified: false`, and `historicalAccountStateVerified: false`. Decoded
  token-owner/authority fields are observations only; this does not establish
  validator event completeness, independent ledger provenance, instruction
  semantics, or economic account roles.
- Token-2022 is deliberately rejected by this decoder until its extension
  layouts and withheld-fee lifecycle receive separate explicit support.
- This work is not connected to `trusted-live-evidence.mjs` or
  `native-cost-reconciler.mjs`. Production
  `accountOwnershipVerified`, `wrappedSolLifecycleVerified`,
  `rentLifecycleVerified`, `nativeCostReconciliationComplete`, and
  `allInCostsVerified` remain false. No signing, submission, Mainnet,
  deployment, Cloudflare, secret, binding, or live-state behavior changes.


## Rent lifecycle observation adapter — 2026-12-02

- Added a pure adapter that joins recognized System `CreateAccount`,
  Associated Token Account create, and SPL Token/Token-2022 `CloseAccount`
  observations to the complete ordered finalized native-balance-delta inventory.
- The adapter requires every transaction account key and balance row to match
  by exact account index, pubkey, pre/post lamports, and arithmetic. It rejects
  duplicate keys, missing/reordered rows, malformed CPI ancestry, unsupported
  token program IDs, and funding values outside u64.
- It correlates an ATA creation with a nested System `CreateAccount` CPI only
  when outer instruction index, associated account, and parent program match.
  It also links a close observation to the created account by exact pubkey and
  preserves the close-selected refund destination, which may differ from the
  original funder.
- Funding residuals and destination balance deltas are observation-only. They
  are not rent-exemption proof or attribution of one instruction's lamports:
  other instructions can affect the same account in the same transaction.
  Every emitted `rentDepositVerified`, `rentExemptionVerified`,
  `rentDebitVerified`, and `rentRefundVerified` flag remains false;
  `rentLifecycleVerified` remains false.
- The adapter is not wired into the finalized settlement provider or the
  reconciler. No production cost coverage or live-trading gate is promoted.


## WSOL lifecycle observation adapter — 2026-12-02

- Added `wsol-lifecycle-observation.mjs` as a pure observation-only adapter.
  It joins classic SPL Token native-mint account pre/post decoded observations
  with the exact finalized transaction native-balance inventory, recognized
  `SyncNative`, token-transfer, native-transfer, and `CloseAccount` rows.
- The adapter requires a complete account-key/balance inventory with exact
  positional binding and arithmetic. Historical account snapshots must be
  decoded classic SPL Token observations with stable mint, token owner, and
  token program. Token-2022 account layouts are rejected because this decoder
  does not decode Token-2022 extensions.
- It reports native-reserve backing residuals, historical-vs-RPC lamport
  consistency, WSOL amount deltas, related instruction observation counts, and
  close refund destinations. These are correlation candidates only: the
  adapter cannot attribute same-transaction lamport movements to one
  instruction, prove SyncNative execution order from slot snapshots, or prove
  complete source/destination principal flow.
- All `wrappedSolLifecycleVerified` flags remain false. The adapter is not
  connected to the settlement provider or native-cost reconciler, and does not
  alter live-trading gates or production evidence.

- The adapter also requires the historical observation's transaction signature
  and slot to equal separately supplied expected values; it rejects missing or
  mismatched transaction context. Instruction counts are program-scoped so a
  Token-2022 instruction cannot be counted as a classic SPL Token WSOL event.

- The WSOL adapter binds the historical snapshot envelope to an exact
  `transactionSignature` and `transactionSlot`, each matched against
  separately supplied expected values. Instruction observation counts are
  scoped to the account's classic SPL Token program so Token-2022 rows are not
  misattributed to a classic SPL WSOL account.

- Each historical WSOL account observation must also resolve to an exact key in
  the transaction's complete account-key inventory. The adapter publishes that
  resolved account index and whether the corresponding finalized native
  balance row is present; an account outside the transaction key set is
  rejected rather than treated as an inferred WSOL participant.

- The WSOL candidate now explicitly emits `transactionAccountIndex`,
  `transactionAccountKeyBound`, and `finalizedNativeBalanceRowPresent`.
  Regression coverage checks the exact index, key binding, finalized balance
  row presence, and the account's exact signed native lamport delta. These
  fields are positional/correlation evidence only; they do not authenticate
  historical account ownership or establish WSOL principal attribution.



## CPI route value-flow and exact-head CI follow-up — 2026-12-02

- Reviewed the finalized SPL `Transfer` / `TransferChecked` observation path.
  Source and destination are taken from the instruction's documented account
  positions, then bound to exact transaction account indexes and the RPC
  pre/post token-balance rows. The comparison requires distinct source and
  destination accounts, one unambiguous pre/post row per account, stable mint,
  token program, decimals, and owner across snapshots, and exact opposite
  signed deltas matching the decoded transfer amount.
  A regression also asserts that the reported source/destination public keys
  are identical to the exact keys exposed by the decoded instruction's source
  and destination account-role observations.
- If either token account is reused by another observed transfer in the same
  transaction, the per-instruction attribution is explicitly marked ambiguous
  and `matchesInstructionAmount` is forced false. These comparisons remain
  observations, not proof of authority, DEX identity, CPI authorization, or
  complete route value flow. `routeValueFlowVerified`,
  `semanticInstructionVerification`, and `cpiVerification` remain false.
- The exact-head CI failure on `49e0df97a653cd288273ac0a2df6593b2a420f5c`
  exposed two independent regressions: the WSOL candidate omitted its already
  resolved transaction account index/key-binding and finalized-balance-row
  fields; the authenticated historical SPL observation rejection envelope
  omitted explicit false authentication/continuity/structure flags when the
  capture signer was unpinned.
- Fixed the WSOL observation output and strengthened its regression to assert
  index `1`, exact key binding, finalized native balance row presence, and
  the exact `2000000` lamport delta. The WSOL adapter remains observational.
- Fixed the authenticated historical observation rejection envelope to retain
  explicit false attestation, rooted-continuity, and structural flags; added
  regression assertions. This does not authenticate an unpinned signer.
- Changes are committed on this PR branch. Exact-head CI must be checked again
  against the resulting head before any tests or evidence are marked passed.
- No CPI program was approved; no production evidence provider, settlement
  gate, signing path, submission path, or live-trading capability was enabled.


### Cross-decoder CPI transfer-account reuse hardening — 2026-12-03

- The prior shared-account ambiguity check counted only standard SPL
  `Transfer` and `TransferChecked` observations that carried ordinary
  pre/post token-balance rows. A recognized Token-2022
  `TransferCheckedWithFee` could therefore reuse one of those token accounts
  without contributing to the reuse count, even though its movement also
  affects the transaction-wide balance delta.
- Added `collectObservedTokenTransferAccountUseCounts()` to count distinct
  source/destination token-account keys across both ordinary SPL transfer
  observations and Token-2022 transfer-fee observations. Reused endpoints now
  force the ordinary per-instruction amount comparison into the ambiguous,
  non-matching state.
- Added regression coverage where a Token-2022 fee transfer reuses the source
  endpoint of an ordinary SPL transfer. This is a cross-decoder ambiguity
  guard only; it does not verify transfer-fee charging, withheld-fee credit,
  CPI authority, route semantics, or DEX identity.
- Exact-head CI for the resulting commit is required before this change is
  considered validated. All route/CPI semantic and all-in native-cost gates
  remain false.


### Token-2022 transfer-fee balance-flow observation — 2026-12-03

- Recognized `TransferCheckedWithFee` CPI instructions now carry the resolved
  source and destination token-account indices into transaction pre/post token
  balance metadata, bound to the decoded mint and decimals.
- The observer compares source delta to `-amount` and destination delta to
  `amount - declaredTransferFee`. A mismatch or incomplete/duplicate balance
  rows remains unavailable/non-matching.
- Regression tests cover exact source debit, destination net credit after the declared fee, mismatch rejection, and collector propagation. This is only a transaction-wide consistency observation. It does not prove
  the Token-2022 withheld-fee extension field was credited, cleared, or
  harvested; does not prove CPI authority; and cannot attribute a delta
  exclusively to one instruction when endpoints are reused.
- Cross-decoder endpoint reuse is counted across ordinary SPL transfers and
  Token-2022 fee transfers. Route semantics and verified value flow remain
  explicitly false pending a transaction-level causal accounting model.
- CI for the exact branch head must pass before this work is considered
  validated.


- Shared-endpoint ambiguity is applied symmetrically to ordinary SPL transfers
  and Token-2022 fee-transfer observations. If either endpoint is reused by
  another recognized transfer instruction, neither instruction's transaction-
  wide balance delta is attributed to that individual transfer.


- Token-2022 fee-transfer balance observations now additionally bind both
  endpoint pubkeys and transaction account indices to the decoded instruction
  roles, require the decoded mint to match every balance row, and require the
  Token-2022 program ID (not merely any supported token program). Regression
  cases reject mismatched endpoint keys, indices, and classic SPL program rows.


### SyncNative same-account balance observation — 2026-12-03

- SyncNative observations now retain the exact transaction account index and
  bind the WSOL mint/9-decimal pre/post token-balance rows for that account.
- A comparison reports whether that token amount delta equals the same account's
  finalized native lamport delta. This is only a consistency observation; it
  does not prove the rent-exempt reserve, account ownership, principal source,
  or that the lamports were exclusively deposited for the swap.
- Regression tests cover matching and mismatching deltas, missing native rows,
  and exact account-index/token-balance binding. WSOL principal-flow and
  wrapped-SOL funding/unwrapping gates remain false.


### SyncNative account-index cross-check hardening — 2026-12-03

- The token amount and native lamport observations must now identify the same
  resolved transaction account index as well as the same public key. A matching
  pubkey paired with a different account index is rejected as a match.
- Native balance inventory validation also rejects duplicate account indices
  and inconsistent pre/post/delta tuples when those balances are supplied.
- Regression coverage includes a mismatched native account index and duplicate
  native account index. All SyncNative results remain observation-only;
  rent reserve and WSOL principal attribution remain unverified.


## Signed native-balance delta bounds — 2026-12-03

The native-cost reconciler now bounds each signed per-account lamport delta to at most 21 characters (optional minus sign plus a u64 magnitude) before converting it to `BigInt`, then enforces the u64 magnitude range. This closes an avoidable unbounded-integer parsing path in an otherwise bounded account inventory. Regression tests cover a 10,000-digit negative value and a positive value one above the u64 maximum. The change does not supply any missing semantic coverage attestations and does not promote production cost evidence or live-trading readiness.


## Native reconciliation record-string bounds — 2026-12-03

Plain-record snapshots in the native-cost reconciler now reject any individual string field longer than 512 characters before the value is used for accounting. This specifically bounds caller-controlled movement evidence IDs and rent lifecycle IDs, which previously had no local length ceiling. Tests cover oversized movement and rent identifiers. The bound is a parser/resource safeguard only; it does not authenticate the evidence source or satisfy any of the twelve semantic coverage attestations.


### Mint-account RPC payload bound — 2026-12-03

- Mint-account RPC data is now size-checked before base64 decoding. The currently supported safe mint layout is exactly the 82-byte base layout; encoded payloads larger than its maximum base64 length are returned as unsupported with mint/freeze/Token-2022 safety flags false.
- This prevents oversized or malformed provider-controlled account data from being decoded and walked without a bound. Unsupported Token-2022 extension layouts remain fail-closed; this does not add extension semantics or historical transaction-slot identity.
- Regression coverage supplies a 10,000-character invalid base64 payload and confirms the risk result remains unsafe without attempting to decode it.


## Continued native-cost and CPI trust-boundary review — 2026-12-04

Reviewed the pure reconciler, production finalized-evidence provider, CPI registry validator, and finalized Program/ProgramData observation helper at the current PR #109 development head.

### Native-cost handoff

- The pure `reconcileNativeCosts()` routine remains a deterministic accounting primitive: it requires every resolved transaction account and finalized native delta, reconciles base + priority fee, pairs a single WSOL principal flow with a single native funding leg, accounts for rent deposits/refunds, tips, other outflows, internal transfers and unrelated inflows, and requires all coverage attestations before returning usable costs.
- The production `fetchTrustedLiveEvidence()` provider still explicitly publishes `accountOwnershipEvidence: null`, `accountAuthorityEvidence: null`, `principalEvidence: null`, `classifiedMovements: null`, and `coverage: null` in the `solana-native-cost-evidence/v1` handoff. It does not invoke the pure reconciler to synthesize missing evidence.
- Therefore production `nativeCostReconciliationComplete` and `allInCostsVerified` remain false. Do not wire in latest-state account reads, UI token balances, provider labels, or inferred rent/tip categories as substitutes for transaction-slot ownership and instruction semantics.

### CPI and deployed-program identity

- `APPROVED_CPI_PROGRAM_REGISTRY` remains an empty frozen list. The registry validator is an evidence-shape/consistency checker only and always returns `approved: false`, `cpiVerification: false`, and `semanticInstructionVerification: false`, including for evidence-complete entries.
- The finalized Program/ProgramData reader validates loader ownership/state, derived ProgramData PDA, matching finalized RPC context, deployment slot, and upgrade-authority policy, then hashes the observed deployed payload. It explicitly leaves `binaryIdentityVerified: false`, `approved: false`, and `historicalProgramIdentityBound: false`; it is not a reviewed release allowlist or historical binary proof.
- No independently reviewed DEX binary hash, pool/vault ownership proof, effective CPI privilege proof, or complete route value-flow semantic decoder was established in this pass. No registry entry should be added from observed IDs or Jupiter route labels.

### Validation and disposition

- Current PR #109 head: `c11a77f7e22039547dc539d1c430ce3ff9b8bf7a`.
- Exact-head GitHub Actions workflow-runs query currently returns zero runs. The only combined commit status is the separate Deno Deploy organization-billing failure; it is not a Node test, Worker build, or Devnet validation result. No runtime test pass is claimed for this head.
- No new defect was established in the reviewed pure reconciler or CPI evidence-shape validators, so no speculative production integration was added.
- Keep the production cost and semantic CPI gates closed. PR remains Open and Draft; no merge, deployment, signing, submission, Mainnet activation, Cloudflare resource/secret/binding change, or live-state mutation.

## Exact-head continuation audit — 2026-12-04 (PR #109 head `64bc1fa277e1a67c37539203570497465cc98f6a`)

This checkpoint records a source-level review after the historical Geyser
account-write correlation and strict schema-version pinning changes. It does
not claim that GitHub Actions ran for this exact head; the exact-head PR
workflow-runs query returned zero runs, and the combined commit status showed
only the separate failed Deno Deploy billing context.

### Historical state and Geyser boundary

- The composite verifier recomputes the retained normalized event-range digest,
authenticates the operator-signed manifest against verifier-supplied trust
anchors, validates the transaction/account evidence binding, and invokes the
one-to-one account-write/event correlator.
- The correlator pins the historical account-evidence schema and normalized
Geyser event schema, validates the target signature/slot/transaction index,
and compares each tracked account write's write version, owner, lamports,
executable flag, rent epoch, canonical base64 bytes, and SHA-256 digest.
- The join is scoped to tracked token-account pubkeys. Unrelated account updates
in the same target transaction are not treated as missing tracked-token writes;
conflicting transaction tuples still reject.
- These are local consistency and signed-operator-attestation checks only.
They do not authenticate provider delivery, prove complete event capture,
corroborate the canonical rooted ledger, or independently source the pre-state.
The composite result therefore continues to report
`providerEventCompletenessVerified: false`,
`historicalAccountStateVerified: false`, and `verified: false`.
- The evidence path remains an isolated verifier primitive; no production
provider, durable event store, Worker route, settlement path, or trading gate
consumes it as verified historical ownership evidence.

### Native-cost and CPI disposition

- `native-cost-reconciler.mjs` remains a pure reconciler with deterministic
regression coverage. The production finalized-settlement provider still does
not supply independently verified historical account ownership/authority,
WSOL principal/funding, complete classified movements, or the full coverage
attestation set. It must not synthesize those inputs from observed balance
deltas or caller-supplied claims.
- Consequently `nativeCostReconciliationComplete` and
`allInCostsVerified` remain false in production settlement evidence.
- The CPI registry remains empty. Program/ProgramData observations and deployed
binary SHA-256 values are not independently reviewed release approvals;
pool/vault ownership, effective privileges, complete route value-flow
semantics, and version-specific CPI semantics remain unverified.
- Consequently `cpiVerification` and `semanticInstructionVerification` remain
false, `sellRouteAvailable` remains false, and coordinator reservations remain
blocked.

### Exact-head CI and safety

- PR #109 head and branch ref were independently re-read and match the exact
SHA recorded in this heading. PR state remains Open and Draft, unmerged.
- No GitHub Actions workflow run was returned for this exact SHA. The separate
Deno Deploy billing failure is not a Node test, Worker build, or Devnet
read-only validation result. No test pass is claimed for this head.
- The next validation claim must be based only on workflow runs/checks whose
head SHA equals the then-current branch head.
- No merge, production deployment, Mainnet trading/signing/submission,
Cloudflare resource or secret mutation, binding change, or live-state mutation
was performed or authorized.


## Exact-head continuation checkpoint — 2026-12-04 (PR #109, `fc8ea87710d0758e529864b77c7311918169d01a`)

This checkpoint records a read-only source audit of the finalized Jupiter
settlement verifier, native-cost reconciler, generic and Raydium CPMM
pool/vault snapshot helpers, Program/ProgramData observer, and historical
capture trust/composition path.

### Finalized settlement and native-cost boundary

- `verifyFinalizedJupiterSettlement()` checks finalized signature status,
  exact transaction-slot agreement, bot fee-payer/signature binding, resolved
  account-key layout, safe native balances, and exact owner-scoped input/output
  token balance deltas.
- The inner-instruction trace inventories nested Jupiter descendants and
  recognized instruction observations, but explicitly reports
  `cpiVerification: false` and
  `semanticInstructionVerification: false`. Structural trace presence,
  instruction decoders, and observed program IDs are not a reviewed route
  semantic proof.
- The settlement handoff deliberately leaves historical account ownership and
  authority, WSOL principal evidence, classified native movements, and
  coverage attestations unavailable. It returns
  `nativeCostReconciliationComplete: false` and
  `allInCostsVerified: false`.
- `reconcileNativeCosts()` is a pure accounting primitive. It checks indexed
  account-key/balance coverage, a single matched WSOL principal and funding
  flow, fee arithmetic, movement-to-balance reconciliation, rent pairing,
  and all twelve coverage attestations. Its successful unit fixtures do not
  constitute production evidence; the production provider does not supply the
  verified inputs needed to invoke it safely.

### Pool, vault, and deployed-program identity

- The generic finalized pool/vault snapshot obtains a single finalized
  `getMultipleAccounts` response and validates account envelope/owner/data
  shapes. It does not decode pool state, prove vault mint/authority matching,
  authenticate RPC provenance, or approve a program.
- The Raydium CPMM snapshot helper performs deeper structural checks: it
  decodes PoolState, derives and compares relevant PDAs, checks a shared
  context slot, decodes vault/mint/observation accounts, and checks vault mint
  and authority fields. Its result still explicitly marks independently
  verified finality/provider provenance, mint/LP/observation contents,
  Token-2022 extension semantics, CPI verification, semantic verification,
  and approval as false.
- The Program/ProgramData observer validates upgradeable-loader account state,
  derived ProgramData PDA, deployment slot and upgrade-authority policy, and
  hashes the complete post-metadata ProgramData payload. That payload digest
  is not a reviewed deployed-ELF identity or reproducible-build proof; the
  observer explicitly returns `binaryIdentityVerified: false`,
  `historicalProgramIdentityBound: false`, `approved: false`, and both CPI
  and semantic verification false.
- No approved DEX registry entry, independently reviewed deployed binary
  identity, effective CPI privilege proof, or complete route-step-to-invocation
  value-flow proof was established. The registry must remain empty.

### Historical capture trust boundary

- Worker trust-anchor configuration is read from server-side environment
  bindings, but a configured anchor set remains `verified: false`.
- The manifest/composite path authenticates a pinned operator signature,
  recomputes retained event-range digests, binds the target transaction, and
  correlates retained account-write events. These are operator-attestation and
  local structural-consistency checks; they do not independently prove
  canonical root-anchor provenance, provider delivery completeness, or
  historical ledger/account-state completeness.
- Composite evidence therefore continues to report
  `providerEventCompletenessVerified: false`,
  `historicalAccountStateVerified: false`, and `verified: false`. It remains
  isolated from production settlement and trading authorization.

### Exact-head CI and disposition

- The PR #109 branch head was read as
  `fc8ea87710d0758e529864b77c7311918169d01a`; PR state was Open, Draft, and
  unmerged.
- Four GitHub Actions runs were returned for that exact head and pull-request
  event: Cloudflare Worker build validation (run `47263937252`), Node tests
  (`47263937408`), frontend validation (`47263937692`), and Devnet signed
  lifecycle validation (`47263937466`). All four concluded success and each
  run's head SHA matched the reviewed commit.
- The Devnet run's `devnet-read-only` job passed. Its
  `funded-devnet-lifecycle` job was skipped; no funded lifecycle pass is
  claimed. The Worker job performed a build without deployment.
- This checkpoint is documentation only. It does not clear any production
  cost/CPI gate. No code-path integration, merge, deployment, signing,
  submission, Mainnet activation, Cloudflare resource/binding/secret change,
  or live-state mutation was performed.
- Next implementation work requires independently trusted historical
  account-state/provider evidence, a reviewed DEX binary and variant mapping,
  pool/vault ownership plus effective CPI privilege proof, and a complete
  instruction/value-flow decoder before the production evidence handoffs can
  be populated. Until then, coordinator reservation and settlement gates must
  remain closed.


## Exact-head continuation checkpoint — 2026-12-04 (PR #109, `de18b3b7dce1a9e773540951af44ae5824a8ccb2`)

This checkpoint records a read-only continuation audit of the native-cost reconciler, production evidence handoff, CPI registry, Raydium CPMM transfer observer, and live execution boundary.

### Native-cost evidence disposition

- The pure `reconcileNativeCosts()` routine still performs bounded descriptor snapshots, indexed finalized native-balance reconciliation, fee arithmetic, exact WSOL principal/funding correlation, rent deposit/refund pairing, and complete movement accounting. It only returns usable all-in costs when all twelve independent coverage attestations are present.
- The production `fetchTrustedLiveEvidence()` handoff still does not provide the verified account ownership/authority, WSOL principal, classified movement inventory, or coverage attestations needed to invoke that reconciler safely. The coordinator now requires both explicit cost-completion attestations and a descriptor-backed cost payload before reservation; synthetic unit fixtures do not change the production evidence status.
- No production all-in cost result is claimed. Reservation must remain blocked until the production provider can construct and independently verify the complete evidence inputs.

### CPI, Raydium, and execution disposition

- `APPROVED_CPI_PROGRAM_REGISTRY` remains an empty frozen list. Registry evidence validation is a shape/consistency check only and never approves a program or enables CPI/semantic verification.
- Raydium CPMM transfer observation correlates the expected direct input/output TransferChecked children and distinguishes gross output from net minimum-output proof. It still explicitly leaves net-output verification, effective CPI privileges, authority, CPI verification, and approval false.
- The Jupiter build/order path remains unsigned structural evidence only. `executeLiveOrder()` deliberately throws because live execution is not implemented; no signer or transaction submission path is enabled.
- No safe production integration can be completed by substituting provider labels, observed program IDs, current-state account reads, or caller-provided coverage booleans for the missing independent evidence. The correct disposition is to preserve the fail-closed gates rather than invent a DEX approval or attest semantic verification.

### Exact-head validation and safety

- PR #109 head was verified as `de18b3b7dce1a9e773540951af44ae5824a8ccb2`; PR remains Open, Draft, and unmerged.
- Exact-head GitHub Actions runs: Node tests `47344453314`, Cloudflare Worker build `47344453775`, frontend validation `47344453294`, and Devnet signed lifecycle validation `47344453262` all concluded success for this SHA. The Node and read-only Devnet jobs each reported 778 tests, 778 passed, 0 failed. The funded Devnet lifecycle was skipped because explicit workflow_dispatch opt-in was not supplied; no funded lifecycle pass is claimed.
- The separate `deploy/hesamtanya75-stack/solana-smart-bot-17` Deno Deploy status remains failed and is not one of the four GitHub Actions workflow results.
- This checkpoint documents the audit only. No PR merge, production deployment, Mainnet trading/signing/submission, Cloudflare resource/binding/secret mutation, or live-state mutation was performed.


## Exact-head verification checkpoint — 2026-12-04 (PR #109 head `c6bc18097a6803e1b38e5203cf2ddb8b56de15a2`)

- GitHub Actions for this exact head completed successfully: Node tests, JavaScript syntax validation, Cloudflare Worker build validation, and the Devnet read-only preflight.
- The Devnet read-only job completed both unit/real Durable Objects runtime tests and cluster-identity/read-only-RPC checks. The funded Devnet lifecycle job was skipped because explicit opt-in was not provided; it is not counted as a test pass.
- Re-read the production settlement hand-off and its regression assertions at this head. The provider still publishes `accountOwnershipEvidence`, `accountAuthorityEvidence`, `principalEvidence`, `classifiedMovements`, and `coverage` as null. It does not expose coordinator-usable `costs`; `nativeCostReconciliationComplete` and `allInCostsVerified` remain false.
- The pure reconciler remains isolated from production settlement. It can calculate costs only from a complete caller-supplied movement inventory and all required independent coverage attestations. No production adapter can safely supply those attestations until transaction-slot ownership/authority, complete instruction semantics, WSOL lifecycle, rent lifecycle, tips, and residual outflows are independently established.
- No code change was made to weaken or bypass these evidence requirements. The next implementation milestone remains an independently sourced historical account-state and instruction-semantic evidence adapter, initially tested in isolation and not connected to live execution.
- PR #109 remains Open and Draft. No merge, production deployment, signing, submission, Mainnet activation, Cloudflare resource/secret/binding mutation, or live-state mutation was performed.
