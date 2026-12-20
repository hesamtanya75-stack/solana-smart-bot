import test from "node:test";
import assert from "node:assert/strict";
import { simulateUnsignedTransaction } from "../solana-unsigned-transaction-simulator.js";

const transactionBase64 = Buffer.from([1, 2, 3, 4]).toString("base64");
const rpcUrl = "https://rpc.example.com";

function rpcResponse(value, overrides = {}) {
  return new Response(JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    result: {
      context: { slot: 123 },
      value: {
        err: null,
        logs: ["Program log: simulation only"],
        unitsConsumed: 1200,
        innerInstructions: null,
        ...value
      }
    },
    ...overrides
  }), { headers: { "content-type": "application/json" } });
}

test("simulates unsigned transaction with sigVerify disabled, requests CPI trace, and never authorizes execution", async () => {
  let request;
  const result = await simulateUnsignedTransaction({
    rpcUrl,
    transactionBase64,
    fetchImpl: async (url, options) => {
      request = { url, ...options, body: JSON.parse(options.body) };
      return rpcResponse({});
    }
  });

  assert.equal(result.ok, true);
  assert.equal(result.mode, "unsigned-simulation-only");
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.simulationPassed, true);
  assert.equal(result.slot, 123);
  assert.equal(result.cpiTraceAvailable, false);
  assert.equal(result.innerInstructions, null);
  assert.equal(result.cpiSemanticVerification, false);
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
  assert.equal(new URL(request.url).origin, rpcUrl);
  assert.equal(request.body.method, "simulateTransaction");
  assert.equal(request.body.params[0], transactionBase64);
  assert.equal(request.body.params[1].encoding, "base64");
  assert.equal(request.body.params[1].sigVerify, false);
  assert.equal(request.body.params[1].replaceRecentBlockhash, false);
  assert.equal(request.body.params[1].innerInstructions, true);
  assert.equal(request.method, "POST");
  assert.equal(request.redirect, "error");
  assert.equal(request.cache, "no-store");
});

test("returns bounded CPI trace as untrusted instruction indexes without claiming semantic verification", async () => {
  const trace = [{
    index: 0,
    instructions: [{
      programIdIndex: 2,
      accounts: [0, 1, 3],
      data: "3Bxs",
      stackHeight: 2
    }]
  }];
  const result = await simulateUnsignedTransaction({
    rpcUrl,
    transactionBase64,
    fetchImpl: async () => rpcResponse({ innerInstructions: trace })
  });

  assert.equal(result.ok, true);
  assert.equal(result.cpiTraceAvailable, true);
  assert.deepEqual(result.innerInstructions, trace);
  assert.equal(result.cpiSemanticVerification, false);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
  assert.equal(Object.isFrozen(result.innerInstructions), true);
  assert.equal(Object.isFrozen(result.innerInstructions[0].instructions[0].accounts), true);
});

test("rejects malformed, duplicate, unordered, and oversized CPI trace records", async () => {
  const invalidTraces = [
    [{ index: 0, instructions: [{ programIdIndex: 0, accounts: [0], data: "0" }] }],
    [{ index: 0, instructions: [{ programIdIndex: 256, accounts: [], data: "" }] }],
    [{ index: 0, instructions: [{ programIdIndex: 0, accounts: [256], data: "" }] }],
    [{ index: 0, instructions: [{ programIdIndex: 0, accounts: [], data: "", stackHeight: 65 }] }],
    [{ index: 1, instructions: [] }, { index: 0, instructions: [] }],
    [{ index: 0, instructions: [] }, { index: 0, instructions: [] }],
    [{ index: 0, instructions: Array.from({ length: 257 }, () => ({
      programIdIndex: 0, accounts: [], data: ""
    })) }]
  ];

  for (const trace of invalidTraces) {
    const result = await simulateUnsignedTransaction({
      rpcUrl,
      transactionBase64,
      fetchImpl: async () => rpcResponse({ innerInstructions: trace })
    });
    assert.equal(result.ok, false);
    assert.equal(result.execution, "not-authorized");
    assert.equal(result.signed, false);
    assert.equal(result.submitted, false);
  }
});

test("fails closed when RPC omits the requested innerInstructions field", async () => {
  const result = await simulateUnsignedTransaction({
    rpcUrl,
    transactionBase64,
    fetchImpl: async () => rpcResponse({ innerInstructions: undefined })
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /CPI trace/);
});

test("rejects malformed transaction bytes and unsafe RPC URLs before transport", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; };
  for (const input of [
    { transactionBase64: "not-base64" },
    { rpcUrl: "http://rpc.example.com" },
    { rpcUrl: "https://user:pass@rpc.example.com" },
    { rpcUrl: "https://rpc.example.com:8443" }
  ]) {
    const result = await simulateUnsignedTransaction({
      rpcUrl,
      transactionBase64,
      fetchImpl,
      ...input
    });
    assert.equal(result.ok, false);
    assert.equal(result.execution, "not-authorized");
  }
  assert.equal(called, false);
});

test("requires an explicitly injected transport and does not fall back to network", async () => {
  const result = await simulateUnsignedTransaction({ rpcUrl, transactionBase64 });
  assert.equal(result.ok, false);
  assert.match(result.reason, /injected RPC transport/);
});

test("fails closed on transport errors, HTTP failures, and malformed JSON-RPC IDs", async () => {
  const network = await simulateUnsignedTransaction({
    rpcUrl, transactionBase64,
    fetchImpl: async () => { throw new Error("secret transport detail"); }
  });
  assert.equal(network.ok, false);
  assert.match(network.reason, /failed or timed out/);
  assert.doesNotMatch(network.reason, /secret transport detail/);

  const http = await simulateUnsignedTransaction({
    rpcUrl, transactionBase64,
    fetchImpl: async () => new Response("unavailable", { status: 503 })
  });
  assert.equal(http.ok, false);
  assert.match(http.reason, /unsuccessful HTTP/);

  const badId = await simulateUnsignedTransaction({
    rpcUrl, transactionBase64,
    fetchImpl: async () => rpcResponse({}, { id: 2 })
  });
  assert.equal(badId.ok, false);
  assert.match(badId.reason, /envelope or result is invalid/);
});

test("reports simulation execution errors without treating them as success", async () => {
  const result = await simulateUnsignedTransaction({
    rpcUrl, transactionBase64,
    fetchImpl: async () => rpcResponse({ err: { InstructionError: [0, "Custom"] } })
  });
  assert.equal(result.ok, false);
  assert.equal(result.simulationPassed, false);
  assert.deepEqual(result.simulationError, { InstructionError: [0, "Custom"] });
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});

test("rejects malformed logs and compute metadata", async () => {
  const badLogs = await simulateUnsignedTransaction({
    rpcUrl, transactionBase64,
    fetchImpl: async () => rpcResponse({ logs: ["x".repeat(2049)] })
  });
  assert.equal(badLogs.ok, false);

  const badUnits = await simulateUnsignedTransaction({
    rpcUrl, transactionBase64,
    fetchImpl: async () => rpcResponse({ unitsConsumed: -1 })
  });
  assert.equal(badUnits.ok, false);
});

test("cancels oversized streamed RPC responses", async () => {
  let cancelled = false;
  const result = await simulateUnsignedTransaction({
    rpcUrl,
    transactionBase64,
    maxResponseBytes: 256,
    fetchImpl: async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(512).fill(0x20));
        controller.enqueue(new Uint8Array(512).fill(0x20));
      },
      cancel() { cancelled = true; }
    }), { headers: { "content-type": "application/json" } })
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /byte bound/);
  assert.equal(cancelled, true);
});

test("rejects non-JSON response content types", async () => {
  const result = await simulateUnsignedTransaction({
    rpcUrl, transactionBase64,
    fetchImpl: async () => new Response("{}", { headers: { "content-type": "text/plain" } })
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /content type/);
});


test("aborts a stalled RPC request at the configured deadline", async () => {
  let aborted = false;
  const result = await simulateUnsignedTransaction({
    rpcUrl,
    transactionBase64,
    timeoutMs: 100,
    fetchImpl: async (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        aborted = true;
        reject(new Error("aborted"));
      }, { once: true });
    })
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /failed or timed out/);
  assert.equal(aborted, true);
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});

test("aborts a stalled RPC response body at the configured deadline", async () => {
  let aborted = false;
  const result = await simulateUnsignedTransaction({
    rpcUrl,
    transactionBase64,
    timeoutMs: 100,
    fetchImpl: async (_url, options) => {
      const stream = new ReadableStream({
        start(controller) {
          options.signal.addEventListener("abort", () => {
            aborted = true;
            controller.error(new Error("aborted"));
          }, { once: true });
        }
      });
      return new Response(stream, {
        headers: { "content-type": "application/json" }
      });
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /malformed or unreadable/);
  assert.equal(aborted, true);
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});
