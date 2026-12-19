import test from "node:test";
import assert from "node:assert/strict";
import {
  reconcileFinalizedSignature,
  reconcileFinalizedSignatureWithIndependentProviders
} from "../solana-signature-reconciler.js";

const signature = "S".repeat(64);
const rpcUrl = "https://rpc.example.invalid";
const ok = body => new Response(JSON.stringify(body), {
  status: 200, headers: { "Content-Type": "application/json" }
});
const result = value => ({ jsonrpc: "2.0", id: "signature-reconcile", result: { value: [value] } });
const transactionResult = (slot, err = null, txSignature = signature) => ({
  jsonrpc: "2.0", id: "signature-transaction-reconcile",
  result: { slot, transaction: { signatures: [txSignature] }, meta: { err } }
});
const responseSequence = (...bodies) => {
  let index = 0;
  return async () => ok(bodies[index++]);
};

test("requires matching finalized transaction metadata before reporting success", async () => {
  const requests = [];
  const out = await reconcileFinalizedSignature({
    signature, rpcUrl, now: () => 12345,
    fetchImpl: async (url, options) => {
      requests.push({ url, options, body: JSON.parse(options.body) });
      return ok(requests.length === 1
        ? result({ slot: 77, confirmations: null, err: null, confirmationStatus: "finalized" })
        : transactionResult(77));
    }
  });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, rpcUrl);
  assert.equal(requests[0].options.redirect, "error");
  assert.equal(requests[0].options.cache, "no-store");
  assert.equal(requests[1].options.redirect, "error");
  assert.equal(requests[1].options.cache, "no-store");
  assert.equal(requests[0].body.method, "getSignatureStatuses");
  assert.deepEqual(requests[0].body.params, [[signature], { searchTransactionHistory: true }]);
  assert.equal(requests[1].body.method, "getTransaction");
  assert.deepEqual(requests[1].body.params, [signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 }]);
  assert.equal(out.outcome, "confirmed");
  assert.equal(out.slot, 77);
  assert.equal(out.observedAt, 12345);
  assert.equal(out.transactionMetaVerified, true);
  assert.equal(out.chainError, null);
});

test("unseen and non-final signatures remain pending", async () => {
  const unseen = await reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => ok(result(null))
  });
  assert.equal(unseen.outcome, "pending");
  const confirmed = await reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => ok(result({
      slot: 10, confirmations: 2, err: null, confirmationStatus: "confirmed"
    }))
  });
  assert.equal(confirmed.outcome, "pending");
});

test("finalized on-chain error is a failed outcome, not a transport error", async () => {
  const out = await reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: responseSequence(
      result({ slot: 11, confirmations: null, err: { InstructionError: [0, "Custom"] }, confirmationStatus: "finalized" }),
      transactionResult(11, { InstructionError: [0, "Custom"] })
    )
  });
  assert.equal(out.outcome, "failed");
  assert.deepEqual(out.chainError, { InstructionError: [0, "Custom"] });
});

test("missing or malformed transaction error evidence is rejected, never classified as failed", async () => {
  const malformedStatuses = [
    { slot: 12, confirmationStatus: "finalized" },
    { slot: 12, confirmationStatus: "finalized", err: undefined },
    { slot: 12, confirmationStatus: "finalized", err: true },
    { slot: 12, confirmationStatus: "finalized", err: [] },
    { slot: 12, confirmationStatus: "finalized", err: "" }
  ];
  for (const status of malformedStatuses) {
    await assert.rejects(reconcileFinalizedSignature({
      signature, rpcUrl, fetchImpl: async () => ok(result(status))
    }), /status is malformed/);
  }
});

test("finalized string transaction errors are reported as failed", async () => {
  const out = await reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: responseSequence(
      result({ slot: 13, confirmations: null, err: "AccountInUse", confirmationStatus: "finalized" }),
      transactionResult(13, "AccountInUse")
    )
  });
  assert.equal(out.outcome, "failed");
  assert.equal(out.chainError, "AccountInUse");
});

test("fails closed when finalized transaction metadata is absent or inconsistent", async () => {
  const status = result({ slot: 21, confirmations: null, err: null, confirmationStatus: "finalized" });
  const wrongStatusId = { ...status, id: "unexpected" };
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => ok(wrongStatusId)
  }), /response shape/);
  for (const tx of [
    { jsonrpc: "2.0", id: "signature-transaction-reconcile", result: null },
    transactionResult(22),
    transactionResult(21, null, "T".repeat(64)),
    { jsonrpc: "2.0", id: "signature-transaction-reconcile", result: {
      slot: 21, transaction: { signatures: [signature] }, meta: {}
    } },
    transactionResult(21, { InstructionError: [0, "Custom"] }),
    { ...transactionResult(21), id: "unexpected" },
    transactionResult(21, false),
    transactionResult(21, [])
  ]) {
    await assert.rejects(reconcileFinalizedSignature({
      signature, rpcUrl, fetchImpl: responseSequence(status, tx)
    }), /transaction evidence|metadata disagree/);
  }
});

test("fails closed on invalid signature, RPC errors, malformed data and HTTP failure", async () => {
  await assert.rejects(reconcileFinalizedSignature({
    signature: "bad", rpcUrl, fetchImpl: async () => ok(result(null))
  }), /signature/);
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => ok({ error: { message: "private endpoint detail" } })
  }), /response shape/);
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => ({ ok: false, status: 503 })
  }), /HTTP 503/);
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => ok(result({ slot: 0, confirmationStatus: "finalized", err: null }))
  }), /malformed/);
});

test("does not leak thrown transport details", async () => {
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => { throw new Error("secret provider trace"); }
  }), error => {
    assert.doesNotMatch(error.message, /secret provider trace/);
    return true;
  });
});

test("rejects malformed, oversized, and mismatched declared RPC response lengths", async () => {
  const cases = [
    new Response("{}", { headers: { "Content-Length": "invalid" } }),
    new Response("{}", { headers: { "Content-Length": "65537" } }),
    new Response("{}", { headers: { "Content-Length": "3" } })
  ];
  for (const response of cases) {
    await assert.rejects(reconcileFinalizedSignature({
      signature, rpcUrl, fetchImpl: async () => response
    }), /response length|exceeds size limit/);
  }
});

test("cancels an oversized actual RPC response before JSON parsing", async () => {
  const oversized = new Response(" ".repeat(65537));
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => oversized
  }), /response exceeds size limit/);
});

test("bounds the finalized transaction response as well as the status response", async () => {
  const status = ok(result({
    slot: 88, confirmations: null, err: null, confirmationStatus: "finalized"
  }));
  const oversizedTransaction = new Response("x".repeat(65537));
  let calls = 0;
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl,
    fetchImpl: async () => (++calls === 1 ? status : oversizedTransaction)
  }), /response exceeds size limit/);
  assert.equal(calls, 2);
});


test("independent RPC providers must agree on finalized slot and transaction metadata", async () => {
  const status = result({
    slot: 77, confirmations: null, err: null, confirmationStatus: "finalized"
  });
  const firstTx = transactionResult(77);
  const secondTx = {
    ...transactionResult(77),
    result: {
      ...transactionResult(77).result,
      meta: { err: null, fee: 6000 }
    }
  };
  const out = await reconcileFinalizedSignatureWithIndependentProviders({
    signature,
    rpcUrl: "https://rpc-a.example.com",
    corroboratingRpcUrl: "https://rpc-b.example.net",
    fetchImpl: async (url, options) => {
      if (JSON.parse(options.body).method === "getSignatureStatuses") return ok(status);
      return ok(url.includes("rpc-a.example.com") ? firstTx : firstTx);
    }
  });
  assert.equal(out.outcome, "confirmed");
  assert.equal(out.rpcProvidersVerified, 2);
  assert.equal(out.corroboratingProviderVerified, true);

  await assert.rejects(reconcileFinalizedSignatureWithIndependentProviders({
    signature,
    rpcUrl: "https://rpc-a.example.com",
    corroboratingRpcUrl: "https://rpc-b.example.net",
    fetchImpl: async (url, options) => {
      if (JSON.parse(options.body).method === "getSignatureStatuses") return ok(status);
      return ok(url.includes("rpc-a.example.com") ? firstTx : secondTx);
    }
  }), /providers disagree/);
});

test("independent RPC corroboration rejects same-host and insecure endpoints", async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return ok(result(null)); };
  for (const corroboratingRpcUrl of [
    "https://rpc-a.example.com/other-path",
    "https://rpc-a.example.com./v1",
    "http://rpc-b.example.net"
  ]) {
    await assert.rejects(reconcileFinalizedSignatureWithIndependentProviders({
      signature,
      rpcUrl: "https://rpc-a.example.com",
      corroboratingRpcUrl,
      fetchImpl
    }), /independent HTTPS RPC providers/);
  }
  assert.equal(calls, 0);
});
