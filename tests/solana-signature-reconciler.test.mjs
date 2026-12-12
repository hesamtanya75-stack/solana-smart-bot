import test from "node:test";
import assert from "node:assert/strict";
import { reconcileFinalizedSignature } from "../solana-signature-reconciler.js";

const signature = "z".repeat(87);
const rpcUrl = "https://rpc.example.invalid";
const ok = body => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) });
const result = value => ({ jsonrpc: "2.0", id: "signature-reconcile", result: { value: [value] } });

test("requires Base58 signatures to decode to exactly 64 bytes before RPC access", async () => {
  for (const invalidSignature of ["S".repeat(64), "z".repeat(86), "z".repeat(88)]) {
    let called = false;
    await assert.rejects(reconcileFinalizedSignature({
      signature: invalidSignature, rpcUrl,
      fetchImpl: async () => { called = true; return ok(result(null)); }
    }), /signature/i);
    assert.equal(called, false);
  }
});

test("rejects unsafe RPC endpoints before making a network request", async () => {
  for (const unsafeUrl of [
    "http://rpc.example.com",
    "https://user:pass@rpc.example.com",
    "https://rpc.example.com#fragment",
    "https://rpc.example.com:8443",
    "https://localhost",
    "https://127.0.0.1",
    "https://10.0.0.1",
    "https://service.internal",
    "https://service.internal.",
    "https://localhost.",
    "https://127.0.0.1.",
    "https://service.local"
  ]) {
    let called = false;
    await assert.rejects(reconcileFinalizedSignature({
      signature, rpcUrl: unsafeUrl,
      fetchImpl: async () => { called = true; return ok(result(null)); }
    }), /public HTTPS endpoint/);
    assert.equal(called, false, unsafeUrl);
  }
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
  assert.equal(out.observedAt, 12345);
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
    { slot: 12, confirmationStatus: "finalized", err: {} },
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
    signature, rpcUrl, fetchImpl: async () => ok({ error: { message: "private endpoint detail" } })
  }), /response shape/);
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => ok({
      jsonrpc: "2.0", id: "wrong-request", result: { value: [null] }
    })
  }), /response shape/);
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => ok({
      jsonrpc: "1.0", id: "signature-reconcile", result: { value: [null] }
    })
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


test("streams signature status responses and stops reading beyond the byte limit", async () => {
  const valid = await reconcileFinalizedSignature({
    signature, rpcUrl,
    fetchImpl: async () => new Response(JSON.stringify(result(null)), { status: 200 })
  });
  assert.equal(valid.outcome, "pending");

  let cancelled = false;
  const oversized = new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(65537)); },
    cancel() { cancelled = true; }
  }), { status: 200 });
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl, fetchImpl: async () => oversized
  }), /size limit/);
  assert.equal(cancelled, true);
});

test("rejects oversized and invalid-JSON signature status responses", async () => {
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl,
    fetchImpl: async () => ({
      ok: true, status: 200, headers: { get: () => "65537" }, text: async () => "{}"
    })
  }), /size limit/);
  await assert.rejects(reconcileFinalizedSignature({
    signature, rpcUrl,
    fetchImpl: async () => ({
      ok: true, status: 200, headers: { get: () => null }, text: async () => "{"
    })
  }), /invalid JSON/);
});
