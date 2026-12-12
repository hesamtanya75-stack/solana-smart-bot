import test from "node:test";
import assert from "node:assert/strict";
import { WRAPPED_SOL_MINT } from "../live-sell-order-spec.js";
import {
  createLiveSellLifecycleRecord,
  validateLiveSellLifecycle,
  advanceLiveSellLifecycle,
  observeExternalLiveSellSubmission,
  reconcileObservedLiveSell
} from "../live-sell-lifecycle.js";

const nowMs = 1_800_000_000_000;
const owner = "11111111111111111111111111111111";
const tokenMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const signature = "1".repeat(64);
const inputAccount = "SysvarRent111111111111111111111111111111111";
const outputAccount = "SysvarC1ock11111111111111111111111111111111";

const spec = {
  side: "sell",
  owner,
  tokenMint,
  tokenDecimals: 6,
  tokenAmountAtomic: "1250000",
  outputMint: WRAPPED_SOL_MINT,
  minimumOutputLamports: "9000000",
  maxFeeLamports: "50000",
  estimatedFeeLamports: "12000",
  idempotencyKey: "sell-order-key-123456789",
  quote: {
    provider: "jupiter-swap-v2",
    evidenceClass: "provider-response-unverified",
    inputMint: tokenMint,
    outputMint: WRAPPED_SOL_MINT,
    inputAmountAtomic: "1250000",
    outputAmountLamports: "9500000",
    fetchedAt: nowMs - 1000
  }
};

function preparedRecord() {
  const created = createLiveSellLifecycleRecord(spec, nowMs);
  assert.equal(created.ok, true);
  const validated = advanceLiveSellLifecycle(created.record, "validated");
  assert.equal(validated.ok, true);
  return validated.record;
}

function response(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
}

function finalizedFetch({ debit = "1250000", credit = "9500000", feeLamports = 5000, chainError = null, status = "finalized" } = {}) {
  return async (_url, options) => {
    const request = JSON.parse(options.body);
    if (request.method === "getSignatureStatuses") {
      return response({
        jsonrpc: "2.0",
        id: "signature-reconcile",
        result: { value: [{
          slot: 123,
          confirmationStatus: status,
          err: chainError
        }] }
      });
    }
    assert.equal(request.method, "getTransaction");
    return response({
      jsonrpc: "2.0",
      id: "finalized-swap-settlement",
      result: {
        slot: 123,
        transaction: {
          signatures: [signature],
          message: {
            accountKeys: [
              { pubkey: owner, signer: true },
              inputAccount,
              outputAccount
            ]
          }
        },
        meta: {
          err: null,
          fee: feeLamports,
          preTokenBalances: [
            { accountIndex: 1, mint: tokenMint, owner, uiTokenAmount: { amount: "1250000", decimals: 6 } },
            { accountIndex: 2, mint: WRAPPED_SOL_MINT, owner, uiTokenAmount: { amount: "0", decimals: 9 } }
          ],
          postTokenBalances: [
            { accountIndex: 1, mint: tokenMint, owner, uiTokenAmount: { amount: String(BigInt("1250000") - BigInt(debit)), decimals: 6 } },
            { accountIndex: 2, mint: WRAPPED_SOL_MINT, owner, uiTokenAmount: { amount: credit, decimals: 9 } }
          ]
        }
      }
    });
  };
}

test("creates a sell-specific record with immutable token-to-wrapped-SOL binding", () => {
  const created = createLiveSellLifecycleRecord(spec, nowMs);
  assert.equal(created.ok, true);
  assert.equal(created.record.status, "created");
  assert.equal(created.record.settlementBinding.inputMint, tokenMint);
  assert.equal(created.record.settlementBinding.outputMint, WRAPPED_SOL_MINT);
  assert.equal(created.execution, "not-authorized");
  assert.equal(created.authorization, false);
});

test("rejects invalid sell intent and cannot skip directly to reconciliation", () => {
  assert.equal(createLiveSellLifecycleRecord({ ...spec, outputMint: tokenMint }, nowMs).ok, false);
  const record = preparedRecord();
  assert.equal(advanceLiveSellLifecycle(record, "confirmed", {}).ok, false);
  assert.equal(advanceLiveSellLifecycle(record, "reconciliation_required", {}).ok, false);
});

test("records only an externally observed signature; it never submits", () => {
  const observed = observeExternalLiveSellSubmission(preparedRecord(), {
    signature,
    observedAt: nowMs
  });
  assert.equal(observed.ok, true);
  assert.equal(observed.record.status, "reconciliation_required");
  assert.equal(observed.record.signature, signature);
  assert.equal(observed.submissionPerformed, false);
  assert.equal(observed.execution, "not-authorized");
});

test("pending signature remains non-terminal and leaves the record unchanged", async () => {
  const observed = observeExternalLiveSellSubmission(preparedRecord(), { signature, observedAt: nowMs });
  const result = await reconcileObservedLiveSell(observed.record, {
    rpcUrl: "https://rpc.example.com",
    fetchImpl: finalizedFetch({ status: "confirmed" }),
    now: () => nowMs
  });
  assert.equal(result.ok, true);
  assert.equal(result.outcome, "pending");
  assert.equal(result.record.status, "reconciliation_required");
});

test("finalized chain failure is recorded only after read-only signature reconciliation", async () => {
  const observed = observeExternalLiveSellSubmission(preparedRecord(), { signature, observedAt: nowMs });
  const result = await reconcileObservedLiveSell(observed.record, {
    rpcUrl: "https://rpc.example.com",
    fetchImpl: finalizedFetch({ chainError: { InstructionError: [0, "Custom"] } }),
    now: () => nowMs
  });
  assert.equal(result.ok, true);
  assert.equal(result.outcome, "failed");
  assert.equal(result.record.status, "failed");
  assert.equal(result.record.reconciliationResult, "failed");
  assert.equal(result.execution, "not-authorized");
});

test("confirmed sell requires exact finalized debit and minimum wrapped-SOL credit proof", async () => {
  const observed = observeExternalLiveSellSubmission(preparedRecord(), { signature, observedAt: nowMs });
  const result = await reconcileObservedLiveSell(observed.record, {
    rpcUrl: "https://rpc.example.com",
    fetchImpl: finalizedFetch(),
    now: () => nowMs
  });
  assert.equal(result.ok, true);
  assert.equal(result.outcome, "confirmed");
  assert.equal(result.record.status, "confirmed");
  assert.equal(result.record.settlementProof.inputDebitAtomic, "1250000");
  assert.equal(result.record.settlementProof.outputCreditAtomic, "9500000");
  assert.equal(result.record.settlementProof.providerCompletenessVerified, false);
  assert.equal(result.record.settlementProof.swapInstructionVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("mismatched finalized debit or insufficient proceeds never confirms", async () => {
  const observed = observeExternalLiveSellSubmission(preparedRecord(), { signature, observedAt: nowMs });
  const result = await reconcileObservedLiveSell(observed.record, {
    rpcUrl: "https://rpc.example.com",
    fetchImpl: finalizedFetch({ debit: "1249999", credit: "9500000" }),
    now: () => nowMs
  });
  assert.equal(result.ok, false);
  assert.equal(result.outcome, "unverified");
  assert.equal(result.record.status, "reconciliation_required");
});


test("actual finalized transaction fee above the sell ceiling cannot confirm", async () => {
  const observed = observeExternalLiveSellSubmission(preparedRecord(), { signature, observedAt: nowMs });
  const result = await reconcileObservedLiveSell(observed.record, {
    rpcUrl: "https://rpc.example.com",
    fetchImpl: finalizedFetch({ feeLamports: 50001 }),
    now: () => nowMs
  });
  assert.equal(result.ok, false);
  assert.equal(result.record.status, "reconciliation_required");
  assert.equal(result.execution, "not-authorized");
});

test("RPC errors fail closed without changing lifecycle state", async () => {
  const observed = observeExternalLiveSellSubmission(preparedRecord(), { signature, observedAt: nowMs });
  const result = await reconcileObservedLiveSell(observed.record, {
    rpcUrl: "https://rpc.example.com",
    fetchImpl: async () => { throw new Error("offline"); },
    now: () => nowMs
  });
  assert.equal(result.ok, false);
  assert.equal(result.record, undefined);
  assert.equal(result.execution, "not-authorized");
});


test("external submission observation contains hostile option accessors", () => {
  const hostileOptions = new Proxy({}, {
    get() { throw new Error("hostile observation getter"); }
  });
  assert.doesNotThrow(() => {
    const result = observeExternalLiveSellSubmission(preparedRecord(), hostileOptions);
    assert.equal(result.ok, false);
    assert.equal(result.execution, "not-authorized");
    assert.match(result.reason, /failed closed/i);
  });
});


test("sell lifecycle validation contains state accessors that change after base validation", () => {
  let statusReads = 0;
  const hostileRecord = new Proxy(preparedRecord(), {
    get(target, property, receiver) {
      if (property === "status" && ++statusReads > 3) {
        throw new Error("hostile lifecycle status getter");
      }
      return Reflect.get(target, property, receiver);
    }
  });
  assert.doesNotThrow(() => {
    const result = validateLiveSellLifecycle(hostileRecord);
    assert.equal(result.ok, false);
    assert.equal(result.execution, "not-authorized");
    assert.match(result.reason, /failed closed/i);
  });
});


test("sell reconciliation contains hostile option accessors", async () => {
  const observed = observeExternalLiveSellSubmission(preparedRecord(), {
    signature,
    observedAt: nowMs
  });
  const hostileOptions = new Proxy({}, {
    get() { throw new Error("hostile reconciliation option getter"); }
  });
  await assert.doesNotReject(async () => {
    const result = await reconcileObservedLiveSell(observed.record, hostileOptions);
    assert.equal(result.ok, false);
    assert.equal(result.execution, "not-authorized");
    assert.match(result.reason, /failed closed/i);
  });
});
