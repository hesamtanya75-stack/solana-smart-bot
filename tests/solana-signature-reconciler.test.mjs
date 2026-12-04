import test from "node:test";
import assert from "node:assert/strict";
import { reconcileFinalizedSignature } from "../solana-signature-reconciler.js";

const signature = "S".repeat(64);
const rpcUrl = "https://rpc.example.invalid";
const ok = body => new Response(JSON.stringify(body), {
  status: 200, headers: { "content-type": "application/json" }
});
const result = value => ({
  jsonrpc: "2.0", id: "signature-reconcile",
  result: { context: { slot: 100 }, value: [value] }
});

test("requests signature status with history and reports finalized success only", async () => {
  let request;
  const out = await reconcileFinalizedSignature({
    signature, rpcUrl, now: () => 12345,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return ok(result({ slot: 77, confirmations: null, err: null, confirmationStatus: "finalized" }));
    }
  });
  assert.equal(request.url, rpcUrl);
  const body = JSON.parse(request.options.body);
  assert.equal(body.method, "getSignatureStatuses");
  assert.deepEqual(body.params, [[signature], { searchTransactionHistory: true }]);
  assert.equal(out.outcome, "confirmed");
  assert.equal(out.slot, 77);
  assert.equal(out.contextSlot, 100);
  assert.equal(out.observedAt, 12345);
  assert.equal(out.chainError, null);
});

test("unseen and non-final signatures remain pending", async () => {
  const unseen = await reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => ok(result(null))
  });
  assert.equal(unseen.outcome, "pending");
  assert.equal(unseen.contextSlot, 100);
  const confirmed = await reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => ok(result({
      slot: 10, confirmations: 2, err: null, confirmationStatus: "confirmed"
    }))
  });
  assert.equal(confirmed.outcome, "pending");
});

test("finalized on-chain error is a failed outcome, not a transport error", async () => {
  const out = await reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => ok(result({
      slot: 11, confirmations: null, err: { InstructionError: [0, "Custom"] },
      confirmationStatus: "finalized"
    }))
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
    signature, rpcUrl, fetchImpl: async () => ok(result({
      slot: 13, confirmations: null, err: "AccountInUse", confirmationStatus: "finalized"
    }))
  });
  assert.equal(out.outcome, "failed");
  assert.equal(out.chainError, "AccountInUse");
});

test("fails closed on invalid signature, RPC errors, malformed data and HTTP failure", async () => {
  await assert.rejects(reconcileFinalizedSignature({
    signature: "bad", rpcUrl, fetchImpl: async () => ok(result(null))
  }), /signature/);
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => ok({ jsonrpc: "2.0", id: "signature-reconcile", error: { message: "private endpoint detail" } })
  }), /response shape/);
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => new Response("{}", { status: 503 })
  }), /HTTP 503/);
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => new Response("{")
  }), /invalid JSON/);
});

test("binds the JSON-RPC version, request ID, and response context", async () => {
  const wrongVersion = result({ slot: 77, err: null, confirmationStatus: "finalized" });
  wrongVersion.jsonrpc = "1.0";
  const wrongId = result({ slot: 77, err: null, confirmationStatus: "finalized" });
  wrongId.id = "another-request";
  const missingContext = result({ slot: 77, err: null, confirmationStatus: "finalized" });
  delete missingContext.result.context;
  const missingSlot = result({ slot: 77, err: null, confirmationStatus: "finalized" });
  delete missingSlot.result.context.slot;
  const statusAheadOfContext = result({ slot: 101, err: null, confirmationStatus: "finalized" });
  for (const body of [wrongVersion, wrongId, missingContext, missingSlot, statusAheadOfContext]) {
    await assert.rejects(reconcileFinalizedSignature({
      signature, rpcUrl, fetchImpl: async () => ok(body)
    }), /response shape|status is malformed/);
  }
});

test("rejects unsafe RPC URLs", async () => {
  for (const url of [
    "http://rpc.example.invalid",
    "https://user:pass@rpc.example.invalid",
    "https://rpc.example.invalid/#fragment",
    "not-a-url"
  ]) {
    await assert.rejects(reconcileFinalizedSignature({
      signature, rpcUrl: url, fetchImpl: async () => ok(result(null))
    }), /RPC URL|HTTPS/);
  }
});

test("bounds RPC response bodies before JSON parsing", async () => {
  const oversized = new Response("x".repeat(64 * 1024 + 1), {
    status: 200, headers: { "content-type": "application/json" }
  });
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => oversized
  }), /response exceeds size limit/);
  const declaredOversized = new Response("{}", {
    status: 200,
    headers: { "content-type": "application/json", "content-length": String(64 * 1024 + 1) }
  });
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => declaredOversized
  }), /response exceeds size limit/);
});

test("does not leak thrown transport details", async () => {
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => { throw new Error("secret provider trace"); }
  }), error => {
    assert.doesNotMatch(error.message, /secret provider trace/);
    return true;
  });
});
