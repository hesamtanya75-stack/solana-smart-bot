import test from "node:test";
import assert from "node:assert/strict";
import { simulateUnsignedSolanaTransaction } from "../solana-execution-simulator.js";

const rpcUrl = "https://rpc.example.invalid";
const transactionBase64 = "AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB";

function response(body, status = 200, headers = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return new Response(text, {
    status,
    headers: { "content-type": "application/json", ...headers }
  });
}
function successBody(value = { err: null, logs: ["program log"], unitsConsumed: 123 }) {
  return { jsonrpc: "2.0", id: "unsigned-transaction-simulation", result: {
    context: { slot: 42 }, value
  } };
}

test("uses only simulateTransaction with signature verification disabled", async () => {
  let request;
  const result = await simulateUnsignedSolanaTransaction({
    transactionBase64, rpcUrl, now: () => 123456,
    fetchImpl: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return response(successBody());
    }
  });
  assert.equal(request.url, rpcUrl);
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.redirect, "error");
  assert.equal(request.body.method, "simulateTransaction");
  assert.deepEqual(request.body.params[1], {
    encoding: "base64", commitment: "processed",
    sigVerify: false, replaceRecentBlockhash: true
  });
  assert.equal(result.outcome, "simulated");
  assert.equal(result.transactionBytes, 66);
  assert.equal(result.slot, 42);
  assert.equal(result.unitsConsumed, 123);
  assert.equal(result.observedAt, 123456);
  assert.equal(Object.isFrozen(result), true);
});

test("returns a rejected simulation without treating it as success", async () => {
  const result = await simulateUnsignedSolanaTransaction({
    transactionBase64, rpcUrl,
    fetchImpl: async () => response(successBody({ err: { InstructionError: [0, "Custom"] }, logs: [] }))
  });
  assert.equal(result.outcome, "rejected");
  assert.match(result.simulationError, /InstructionError/);
});

test("rejects non-canonical, empty, or oversized transaction payloads", async () => {
  for (const transaction of ["", "AQI", "AQID\n", "!!!!", "A".repeat(1648)]) {
    await assert.rejects(simulateUnsignedSolanaTransaction({
      transactionBase64: transaction, rpcUrl,
      fetchImpl: async () => response(successBody())
    }), /base64|packet limits/i);
  }
});

test("rejects non-canonical multi-byte signature counts and excessive signer counts", async () => {
  const original = Buffer.from(transactionBase64, "base64");
  const nonCanonical = Buffer.concat([Buffer.from([0x81, 0x00]), original.subarray(1)]).toString("base64");
  const excessive = Buffer.concat([Buffer.from([20]), original.subarray(1)]).toString("base64");
  for (const transaction of [nonCanonical, excessive]) {
    await assert.rejects(simulateUnsignedSolanaTransaction({
      transactionBase64: transaction, rpcUrl,
      fetchImpl: async () => response(successBody())
    }), /wire format is malformed/);
  }
});

test("rejects transaction payloads with a non-zero signature slot", async () => {
  const signedTransaction = "AQEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB";
  await assert.rejects(simulateUnsignedSolanaTransaction({
    transactionBase64: signedTransaction, rpcUrl,
    fetchImpl: async () => response(successBody())
  }), /must be unsigned/);
});

test("requires HTTPS RPC without credentials or URL fragment", async () => {
  for (const url of ["http://rpc.example.invalid", "https://user:pass@rpc.example.invalid",
    "https://rpc.example.invalid/#fragment", "not-a-url"]) {
    await assert.rejects(simulateUnsignedSolanaTransaction({
      transactionBase64, rpcUrl: url,
      fetchImpl: async () => response(successBody())
    }), /RPC URL|HTTPS/i);
  }
});

test("fails closed on transport, HTTP, JSON-RPC, and JSON failures", async () => {
  await assert.rejects(simulateUnsignedSolanaTransaction({
    transactionBase64, rpcUrl,
    fetchImpl: async () => { throw new Error("sensitive network details"); }
  }), /request failed or timed out/);
  await assert.rejects(simulateUnsignedSolanaTransaction({
    transactionBase64, rpcUrl, fetchImpl: async () => response({}, 503)
  }), /HTTP 503/);
  await assert.rejects(simulateUnsignedSolanaTransaction({
    transactionBase64, rpcUrl,
    fetchImpl: async () => response("{")
  }), /invalid JSON/);
  await assert.rejects(simulateUnsignedSolanaTransaction({
    transactionBase64, rpcUrl, fetchImpl: async () => response({ error: { code: -32000 } })
  }), /response shape is invalid/);
});

test("bounds RPC response bodies before JSON parsing", async () => {
  const oversizedStream = response("x".repeat(256 * 1024 + 1));
  await assert.rejects(simulateUnsignedSolanaTransaction({
    transactionBase64, rpcUrl,
    fetchImpl: async () => oversizedStream
  }), /response exceeds size limit/);

  const oversizedDeclared = response("{}", 200, {
    "content-length": String(256 * 1024 + 1)
  });
  await assert.rejects(simulateUnsignedSolanaTransaction({
    transactionBase64, rpcUrl,
    fetchImpl: async () => oversizedDeclared
  }), /response exceeds size limit/);
});

test("rejects malformed simulation result instead of assuming success", async () => {
  for (const value of [{ logs: [] }, { err: null, logs: "not-an-array" },
    { err: null, unitsConsumed: -1 }, { err: true }]) {
    await assert.rejects(simulateUnsignedSolanaTransaction({
      transactionBase64, rpcUrl,
      fetchImpl: async () => response(successBody(value))
    }), /malformed/);
  }
});

test("caps log count and line length in the returned result", async () => {
  const result = await simulateUnsignedSolanaTransaction({
    transactionBase64, rpcUrl,
    fetchImpl: async () => response(successBody({
      err: null, logs: Array.from({ length: 100 }, () => "x".repeat(2400))
    }))
  });
  assert.equal(result.logs.length, 100);
  assert.equal(result.logs[0].length, 2048);
});


test("binds simulation responses to the exact JSON-RPC version and request ID", async () => {
  const wrongVersion = successBody();
  wrongVersion.jsonrpc = "1.0";
  const wrongId = successBody();
  wrongId.id = "another-request";
  for (const body of [wrongVersion, wrongId]) {
    await assert.rejects(simulateUnsignedSolanaTransaction({
      transactionBase64, rpcUrl,
      fetchImpl: async () => response(body)
    }), /response shape is invalid/);
  }
});

test("requires a valid simulation context slot before reporting an outcome", async () => {
  const missingContext = successBody();
  delete missingContext.result.context;
  const missingSlot = successBody();
  delete missingSlot.result.context.slot;
  const malformedSlot = successBody();
  malformedSlot.result.context.slot = "42";
  for (const body of [missingContext, missingSlot, malformedSlot]) {
    await assert.rejects(simulateUnsignedSolanaTransaction({
      transactionBase64, rpcUrl,
      fetchImpl: async () => response(body)
    }), /response shape is invalid/);
  }
});
