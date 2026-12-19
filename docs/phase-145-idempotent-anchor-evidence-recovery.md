# Phase 145 — Idempotent Recovery of Original Anchor Evidence

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133
- Branch: `security/settlement-proof-ledger-enforcement`
- Scope: code-level adapter contract and local contract tests only.
- Status: **RECOVERY AND DURABLE EVIDENCE-BINDING CONTRACTS IMPLEMENTED; NO REAL PROVIDER ADAPTER QUALIFIED**.
- Gate 2: **BLOCKED**. Gate 3: **BLOCKED**. Execution: `not-authorized`.

## 1. Problem addressed

The monotonic-anchor coordinator previously resolved an already committed operation using only its authority receipt. It could not recover the original transparency entry, inclusion proof, and two witness checkpoint references. Returning `pending` was safer than appending a second event or creating replacement checkpoints, but it left a committed operation without an idempotent evidence-recovery path.

## 2. Required authority adapter method

The authority adapter may implement:

```js
resolveOperationEvidence({
  scope,
  operationId,
  requestDigest,
  sequence,
  receipt
})
```

It must return the exact original, durably stored references for that authority commitment:

```js
{
  entryReference,
  inclusionProofReference,
  checkpointReferences: [
    {
      witnessId,
      administrativeDomain,
      verifierKeyId,
      checkpointReference,
      checkpointDigest
    },
    {
      witnessId,
      administrativeDomain,
      verifierKeyId,
      checkpointReference,
      checkpointDigest
    }
  ]
}
```

The returned references must identify the original evidence; the adapter must not synthesize replacements, select a newer checkpoint, or return evidence for another scope, operation, sequence, or request digest. The two witness records must correspond to the two independently pinned witness adapter identities and commit to the same checkpoint body.

An authority adapter that does not implement this method remains compatible for first-time advances, but committed retries remain `pending`. Missing, malformed, mismatched, or unavailable recovery evidence fails closed.

## 3. Required durable evidence-binding operation

The authority adapter must also implement:

```js
recordOperationEvidence({
  scope,
  operationId,
  requestDigest,
  sequence,
  receipt,
  entryReference,
  inclusionProofReference,
  checkpointReferences
})
```

After the transparency inclusion proof and both witness checkpoints verify, the coordinator calls this method before reporting success. The adapter must atomically and durably bind the exact references to the already committed operation. The operation must be immutable and idempotent: the same operation and identical references may be acknowledged again, while a different reference set must be rejected. The method must return an exact `recorded` acknowledgement bound to the same operation ID, request digest, and sequence.

If the acknowledgement is missing, malformed, mismatched, or ambiguous, the coordinator returns `pending`; it never reports a witnessed success. On retry, `resolveOperationEvidence` must return the original references. A local fake adapter test verifies only the coordinator contract, not that a real authority store provides atomicity, durability, or rollback resistance.

## 4. Coordinator recovery behavior

For an already committed operation, the coordinator now:

1. resolves the operation by immutable scope, operation ID, and request digest;
2. obtains the original evidence references from `resolveOperationEvidence`;
3. re-verifies the authority receipt;
4. re-verifies the original transparency inclusion proof against the recomputed canonical event digest;
5. verifies each original witness checkpoint against its pinned witness identity and the same event digest;
6. returns the original evidence references only if every verification succeeds.

The committed-retry path never calls `compareAndCommit`, transparency `append`, or witness `verifyAndRetain`. It does not mint a second event or replacement checkpoint.

## 5. Contract tests

The local test suite covers:
- successful committed retry using original evidence references;
- durable evidence-reference binding is required before a first-time advance can report success;
- missing or malformed durable-binding acknowledgements leave the committed operation pending;
- no second authority commit, transparency append, or witness retention;
- no recovery method / unavailable original evidence;
- failed transparency inclusion verification;
- witness identity mismatch;
- failed original witness signature verification;
- existing authority, malformed response, proxy/accessor, and fail-closed cases.

These tests use local fake adapters. They establish coordinator behavior only; they do not prove provider durability, independent operation, rollback resistance, endpoint authentication, real signature verification, or independent checkpoint custody.

## 6. Remaining blockers

No real authority adapter implementing durable `resolveOperationEvidence` is selected or qualified. No independently operated transparency log or two independently operated witness services are integrated. Actual-store concurrency, ambiguous-commit, restore/rollback, failover, and checkpoint-custody tests remain absent.

Accordingly:
- Gate 2 and Gate 3 remain **BLOCKED**.
- No trust flags are promoted.
- Execution remains `not-authorized`.
- This phase is not production or Mainnet readiness evidence.

## 7. Safety boundary

- PR #133 remains Open / Draft / Unmerged.
- No Preview or Production deployment.
- No Mainnet trading, signing, or transaction submission.
- No funded Devnet lifecycle.
- No Cloudflare namespace, KV, Durable Object, secret, or live-state changes.
- No Deno inspection or deployment.
- No state/data migration.
- No Paper Trading or Dashboard changes.

Only exact-head CI for the resulting commit may validate the repository tests. A passing mock-adapter test is not independent-provider acceptance.
