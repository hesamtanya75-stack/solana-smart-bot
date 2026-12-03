import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createFinalizedArchiveRpcClient } from "../geyser-finalized-archive-rpc.mjs";

const ENDPOINT = "https://archive.devnet.example/rpc";
const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const SIG_A = "1".repeat(64);
const SIG_B = "1".repeat(63) + "2";

function readableBody(chunks, onCancel = () => {}) {
  let index = 0;
  return {
    getReader() {
      return {
        async read() {
          if (index >= chunks.length) return { done: true, value: undefined };
          return { done: false, value: chunks[index++] };
        },
        async cancel(reason) { onCancel(reason); },
        releaseLock() {}
      };
    }
  };
}

function response(payload, ok = true) {
  return {
    ok,
    body: readableBody([new TextEncoder().encode(JSON.stringify(payload))])
  };
}

function rawResponse(raw, chunks) {
  const encoder = new TextEncoder();
  return {
    ok: true,
    body: readableBody(chunks ?? [encoder.encode(raw)])
  };
}

function fakeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, options, body });
    return handler(body, calls.length);
  };
  return { fetchImpl, calls };
}

test("does not make a network request during construction and requires cluster pinning before block reads", async () => {
  const fake = fakeFetch(body => response({ jsonrpc: "2.0", id: body.id, result: GENESIS }));
  const client = createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT, allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a", expectedGenesisHash: GENESIS, fetchImpl: fake.fetchImpl
  });
  assert.equal(fake.calls.length, 0);
  assert.equal(client.status.verified, false);
  await assert.rejects(client.getFinalizedBlock(500), /identity must be verified/);
  assert.equal(fake.calls.length, 0);
  const identity = await client.verifyClusterIdentity();
  assert.equal(identity.matched, true);
  assert.equal(identity.verified, false);
  assert.equal(fake.calls[0].body.method, "getGenesisHash");
});

test("fetches only finalized full transaction block data and returns first signature per transaction", async () => {
  const fake = fakeFetch(body => {
    if (body.method === "getGenesisHash") {
      return response({ jsonrpc: "2.0", id: body.id, result: GENESIS });
    }
    if (body.method === "getFirstAvailableBlock") {
      return response({ jsonrpc: "2.0", id: body.id, result: 1 });
    }
    return response({ jsonrpc: "2.0", id: body.id, result: {
      parentSlot: 499,
      blockhash: "11111111111111111111111111111111",
      previousBlockhash: "11111111111111111111111111111112",
      transactions: [
        { transaction: { signatures: [SIG_A] } },
        { transaction: { signatures: [SIG_B] } }
      ]
    } });
  });
  const client = createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT, allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a", expectedGenesisHash: GENESIS, fetchImpl: fake.fetchImpl
  });
  await client.verifyClusterIdentity();
  const block = await client.getFinalizedBlock(500);
  assert.deepEqual(block.transactions, [SIG_A, SIG_B]);
  assert.equal(block.parentSlot, 499);
  assert.equal(block.firstAvailableBlock, 1);
  assert.equal(block.commitment, "finalized");
  assert.equal(block.verified, false);
  assert.equal(fake.calls[1].body.method, "getFirstAvailableBlock");
  const request = fake.calls[2].body;
  assert.equal(request.method, "getBlock");
  assert.deepEqual(request.params, [500, {
    commitment: "finalized",
    encoding: "json",
    transactionDetails: "full",
    rewards: false,
    maxSupportedTransactionVersion: 1
  }]);
  assert.equal(fake.calls[1].options.method, "POST");
  assert.equal(fake.calls[1].options.redirect, "error");
  assert.ok(fake.calls[1].options.signal instanceof AbortSignal);
  assert.equal(fake.calls[1].options.signal.aborted, false);
});

test("rejects HTTP, embedded credentials, Helius endpoints, and hosts outside the allowlist", () => {
  const base = {
    allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a",
    expectedGenesisHash: GENESIS,
    fetchImpl: async () => response({})
  };
  assert.throws(() => createFinalizedArchiveRpcClient({ ...base, endpoint: "http://archive.devnet.example" }), /HTTPS/);
  assert.throws(() => createFinalizedArchiveRpcClient({ ...base, endpoint: "https://user:pass@archive.devnet.example/rpc" }), /credential-free/);
  assert.throws(() => createFinalizedArchiveRpcClient({
    ...base, endpoint: "https://archive.devnet.example/rpc?api-key=secret"
  }), /credential-free/);
  assert.throws(() => createFinalizedArchiveRpcClient({
    ...base, endpoint: "https://laserstream-devnet-ewr.helius-rpc.com"
  }), /not a Helius endpoint/);
  assert.throws(() => createFinalizedArchiveRpcClient({
    ...base, endpoint: "https://other.example/rpc"
  }), /not in the explicit allowlist/);
  for (const endpoint of [
    "https://127.0.0.1/rpc",
    "https://localhost/rpc",
    "https://node.local/rpc",
    "https://service.internal/rpc",
    "https://router.home.arpa/rpc",
    "https://testbox.test/rpc"
  ]) {
    assert.throws(() => createFinalizedArchiveRpcClient({
      ...base, endpoint, allowedHostnames: [new URL(endpoint).hostname]
    }), /publicly named/);
  }
});

test("rejects an archive genesis hash that differs from the pinned cluster", async () => {
  const fake = fakeFetch(body => response({ jsonrpc: "2.0", id: body.id, result: "wrong-genesis" }));
  const client = createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT, allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a", expectedGenesisHash: GENESIS, fetchImpl: fake.fetchImpl
  });
  await assert.rejects(client.verifyClusterIdentity(), /does not match/);
  assert.equal(client.status.genesisMatchesExpected, false);
});

test("rejects mismatched JSON-RPC ids, RPC errors, and malformed JSON", async () => {
  const mismatch = createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT, allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a", expectedGenesisHash: GENESIS,
    fetchImpl: async () => response({ jsonrpc: "2.0", id: 99, result: GENESIS })
  });
  await assert.rejects(mismatch.verifyClusterIdentity(), /invalid JSON-RPC envelope/);

  const rpcError = createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT, allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a", expectedGenesisHash: GENESIS,
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      return response({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "unavailable" } });
    }
  });
  await assert.rejects(rpcError.verifyClusterIdentity(), /archive RPC error -32000/);

  const malformed = createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT, allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a", expectedGenesisHash: GENESIS,
    fetchImpl: async () => rawResponse("not-json")
  });
  await assert.rejects(malformed.verifyClusterIdentity(), /malformed JSON/);
});

test("rejects oversized streaming responses and cancels the reader before buffering the full body", async () => {
  let cancelled = false;
  const encoder = new TextEncoder();
  // Replace the injected response body with a reader that records cancellation
  // after the second chunk crosses the configured byte ceiling.
  const cancelAware = createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT, allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a", expectedGenesisHash: GENESIS, maxResponseBytes: 1024,
    fetchImpl: async () => ({
      ok: true,
      body: readableBody([
        encoder.encode("x".repeat(600)),
        encoder.encode("y".repeat(425)),
        encoder.encode("z".repeat(100))
      ], () => { cancelled = true; })
    })
  });
  await assert.rejects(cancelAware.verifyClusterIdentity(), /size limit/);
  assert.equal(cancelled, true);

  const failed = createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT, allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a", expectedGenesisHash: GENESIS,
    fetchImpl: async () => ({ ok: false, body: readableBody([]) })
  });
  await assert.rejects(failed.verifyClusterIdentity(), /HTTP request failed/);
});

test("rejects responses without a readable streaming body", async () => {
  const client = createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT, allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a", expectedGenesisHash: GENESIS,
    fetchImpl: async () => ({ ok: true, text: async () => JSON.stringify({}) })
  });
  await assert.rejects(client.verifyClusterIdentity(), /readable streaming body/);
});

test("rejects unavailable, malformed, or inconsistent finalized blocks", async () => {
  const create = result => {
    const fake = fakeFetch(body => response({
      jsonrpc: "2.0", id: body.id,
      result: body.method === "getGenesisHash" ? GENESIS :
        body.method === "getFirstAvailableBlock" ? 1 : result
    }));
    return createFinalizedArchiveRpcClient({
      endpoint: ENDPOINT, allowedHostnames: ["archive.devnet.example"],
      sourceId: "archive-provider-a", expectedGenesisHash: GENESIS, fetchImpl: fake.fetchImpl
    });
  };
  const unavailable = create(null);
  await unavailable.verifyClusterIdentity();
  await assert.rejects(unavailable.getFinalizedBlock(500), /unavailable/);

  const missingSignature = create({
    parentSlot: 499, blockhash: "11111111111111111111111111111111",
    previousBlockhash: "11111111111111111111111111111112", transactions: [{ transaction: { signatures: [] } }]
  });
  await missingSignature.verifyClusterIdentity();
  await assert.rejects(missingSignature.getFinalizedBlock(500), /no signature list/);

  const badParent = create({
    parentSlot: 500, blockhash: "11111111111111111111111111111111",
    previousBlockhash: "11111111111111111111111111111112", transactions: []
  });
  await badParent.verifyClusterIdentity();
  await assert.rejects(badParent.getFinalizedBlock(500), /parent slot/);
});

test("rejects malformed JSON-RPC error objects instead of accepting an unknown error shape", async () => {
  const malformedErrors = [
    "server error",
    [],
    {},
    { code: -32000 },
    { message: "unavailable" },
    { code: 1.5, message: "unavailable" },
    { code: -32000, message: "" },
    { code: -32000, message: "x".repeat(1025) }
  ];
  for (const error of malformedErrors) {
    const client = createFinalizedArchiveRpcClient({
      endpoint: ENDPOINT, allowedHostnames: ["archive.devnet.example"],
      sourceId: "archive-provider-a", expectedGenesisHash: GENESIS,
      fetchImpl: async (_url, options) => {
        const body = JSON.parse(options.body);
        return response({ jsonrpc: "2.0", id: body.id, error });
      }
    });
    await assert.rejects(client.verifyClusterIdentity(), /malformed JSON-RPC error object/);
  }
});

test("rejects malformed archive transaction signatures before returning block evidence", async () => {
  for (const signature of ["not-base58!", "2", "1".repeat(63)]) {
    const fake = fakeFetch(body => response({
      jsonrpc: "2.0", id: body.id,
      result: body.method === "getGenesisHash" ? GENESIS :
        body.method === "getFirstAvailableBlock" ? 1 : {
          parentSlot: 499,
          blockhash: "11111111111111111111111111111111",
          previousBlockhash: "11111111111111111111111111111112",
          transactions: [{ transaction: { signatures: [signature] } }]
        }
    }));
    const client = createFinalizedArchiveRpcClient({
      endpoint: ENDPOINT, allowedHostnames: ["archive.devnet.example"],
      sourceId: "archive-provider-a", expectedGenesisHash: GENESIS, fetchImpl: fake.fetchImpl
    });
    await client.verifyClusterIdentity();
    await assert.rejects(client.getFinalizedBlock(500), /base58|64 bytes/);
  }
});

test("rejects invalid slots and malformed endpoint allowlists", async () => {
  const fake = fakeFetch(body => response({ jsonrpc: "2.0", id: body.id, result: GENESIS }));
  const client = createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT, allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a", expectedGenesisHash: GENESIS, fetchImpl: fake.fetchImpl
  });
  assert.throws(() => createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT, allowedHostnames: [], sourceId: "archive-provider-a",
    expectedGenesisHash: GENESIS, fetchImpl: fake.fetchImpl
  }), /allowlist/);
  await assert.rejects(client.getFinalizedBlock(-1), /slot/);
});


test("refuses a finalized block below the archive retention floor without calling getBlock", async () => {
  const fake = fakeFetch(body => response({
    jsonrpc: "2.0",
    id: body.id,
    result: body.method === "getGenesisHash" ? GENESIS : 501
  }));
  const client = createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT, allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a", expectedGenesisHash: GENESIS, fetchImpl: fake.fetchImpl
  });
  await client.verifyClusterIdentity();
  await assert.rejects(client.getFinalizedBlock(500), /below the archive's first available block/);
  assert.deepEqual(fake.calls.map(call => call.body.method), [
    "getGenesisHash", "getFirstAvailableBlock"
  ]);
});

test("rejects a malformed archive retention floor", async () => {
  const fake = fakeFetch(body => response({
    jsonrpc: "2.0",
    id: body.id,
    result: body.method === "getGenesisHash" ? GENESIS : -1
  }));
  const client = createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT, allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a", expectedGenesisHash: GENESIS, fetchImpl: fake.fetchImpl
  });
  await client.verifyClusterIdentity();
  await assert.rejects(client.getFinalizedBlock(500), /non-negative safe integer/);
});


test("bounds archive RPC request timeouts and rejects unsafe timeout values", async () => {
  const base = {
    endpoint: ENDPOINT,
    allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a",
    expectedGenesisHash: GENESIS,
    fetchImpl: async (_url, options) => {
      assert.ok(options.signal instanceof AbortSignal);
      return response({ jsonrpc: "2.0", id: 1, result: GENESIS });
    }
  };
  for (const requestTimeoutMs of [0, 99, 120_001, 1.5, Number.NaN]) {
    assert.throws(() => createFinalizedArchiveRpcClient({
      ...base, requestTimeoutMs
    }), /requestTimeoutMs/);
  }
  const client = createFinalizedArchiveRpcClient({
    ...base, requestTimeoutMs: 100
  });
  const result = await client.verifyClusterIdentity();
  assert.equal(result.matched, true);
});
test("aborts a stalled archive RPC fetch when the configured request timeout expires", async () => {
  let observedSignal;
  const client = createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT,
    allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a",
    expectedGenesisHash: GENESIS,
    requestTimeoutMs: 100,
    fetchImpl: async (_url, options) => {
      observedSignal = options.signal;
      return await new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
      });
    }
  });
  const outcome = client.verifyClusterIdentity().then(
    () => null,
    error => error
  );
  // AbortSignal.timeout uses an unref'ed timer in Node; keep the test event
  // loop alive long enough for the timeout to fire deterministically.
  await new Promise(resolve => setTimeout(resolve, 150));
  const error = await outcome;
  assert.ok(error instanceof Error);
  assert.match(error.message, /timed out|timeout|aborted due to timeout/i);
  assert.ok(observedSignal instanceof AbortSignal);
  assert.equal(observedSignal.aborted, true);
});

test("archive RPC methods remain callable when detached from the client object", async () => {
  const fake = fakeFetch(body => {
    if (body.method === "getGenesisHash") {
      return response({ jsonrpc: "2.0", id: body.id, result: GENESIS });
    }
    if (body.method === "getFirstAvailableBlock") {
      return response({ jsonrpc: "2.0", id: body.id, result: 1 });
    }
    return response({ jsonrpc: "2.0", id: body.id, result: {
      parentSlot: 499,
      blockhash: "11111111111111111111111111111111",
      previousBlockhash: "11111111111111111111111111111112",
      transactions: [{ transaction: { signatures: [SIG_A] } }]
    } });
  });
  const client = createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT,
    allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a",
    expectedGenesisHash: GENESIS,
    fetchImpl: fake.fetchImpl
  });
  await client.verifyClusterIdentity();
  const { getFirstAvailableBlock, getFinalizedBlock } = client;
  const retention = await getFirstAvailableBlock();
  assert.equal(retention.firstAvailableBlock, 1);
  assert.equal(retention.verified, false);
  const block = await getFinalizedBlock(500);
  assert.equal(block.slot, 500);
  assert.deepEqual(block.transactions, [SIG_A]);
});


test("rejects malformed archive blockhash and previousBlockhash encodings", async () => {
  for (const patch of [
    { blockhash: "not-base58!" },
    { previousBlockhash: "2" }
  ]) {
    const fake = fakeFetch(body => response({
      jsonrpc: "2.0", id: body.id,
      result: body.method === "getGenesisHash" ? GENESIS :
        body.method === "getFirstAvailableBlock" ? 1 : {
          parentSlot: 499,
          blockhash: "11111111111111111111111111111111",
          previousBlockhash: "11111111111111111111111111111112",
          transactions: [{ transaction: { signatures: [SIG_A] } }],
          ...patch
        }
    }));
    const client = createFinalizedArchiveRpcClient({
      endpoint: ENDPOINT, allowedHostnames: ["archive.devnet.example"],
      sourceId: "archive-provider-a", expectedGenesisHash: GENESIS, fetchImpl: fake.fetchImpl
    });
    await client.verifyClusterIdentity();
    await assert.rejects(client.getFinalizedBlock(500), /base58|32 bytes/);
  }
});

test("rejects a malformed expected genesis hash before any network request", () => {
  const fake = fakeFetch(() => { throw new Error("network must not be called"); });
  assert.throws(() => createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT, allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a", expectedGenesisHash: "not-a-genesis-hash",
    fetchImpl: fake.fetchImpl
  }), /base58|32 bytes/);
  assert.equal(fake.calls.length, 0);
});


test("aborts a stalled archive RPC response-body read when the request timeout expires", async () => {
  let observedSignal;
  let cancelled = false;
  const client = createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT,
    allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-a",
    expectedGenesisHash: GENESIS,
    requestTimeoutMs: 100,
    fetchImpl: async (_url, options) => {
      observedSignal = options.signal;
      return {
        ok: true,
        body: {
          getReader() {
            return {
              read() {
                return new Promise((_resolve, reject) => {
                  options.signal.addEventListener("abort", () => {
                    reject(options.signal.reason);
                  }, { once: true });
                });
              },
              async cancel() { cancelled = true; },
              releaseLock() {}
            };
          }
        }
      };
    }
  });
  const outcome = client.verifyClusterIdentity().then(
    () => null,
    error => error
  );
  // Keep the event loop alive for AbortSignal.timeout in Node.
  await new Promise(resolve => setTimeout(resolve, 150));
  const error = await outcome;
  assert.ok(error instanceof Error);
  assert.match(error.message, /timed out|timeout|aborted due to timeout/i);
  assert.ok(observedSignal instanceof AbortSignal);
  assert.equal(observedSignal.aborted, true);
  assert.equal(cancelled, true);
});


test("normalizes trailing-dot hostnames and rejects trailing-dot Helius aliases", () => {
  const base = {
    sourceId: "archive-provider-a",
    expectedGenesisHash: GENESIS,
    fetchImpl: async () => response({})
  };
  assert.doesNotThrow(() => createFinalizedArchiveRpcClient({
    ...base,
    endpoint: "https://archive.devnet.example./rpc",
    allowedHostnames: ["archive.devnet.example."]
  }));
  for (const endpoint of [
    "https://helius-rpc.com./rpc",
    "https://laserstream-devnet-ewr.helius-rpc.com./rpc"
  ]) {
    assert.throws(() => createFinalizedArchiveRpcClient({
      ...base,
      endpoint,
      allowedHostnames: [new URL(endpoint).hostname]
    }), /not a Helius endpoint/);
  }
});


test("uses the pinned HTTPS transport by default when no fetch test seam is supplied", async () => {
  let dnsCalls = 0;
  let requestOptions;
  let requestBody;
  const client = createFinalizedArchiveRpcClient({
    endpoint: ENDPOINT,
    allowedHostnames: ["archive.devnet.example"],
    sourceId: "archive-provider-pinned-transport",
    expectedGenesisHash: GENESIS,
    resolveHost: async (hostname, options) => {
      dnsCalls++;
      assert.equal(hostname, "archive.devnet.example");
      assert.deepEqual(options, { all: true, verbatim: true });
      return [{ address: "8.8.8.8", family: 4 }];
    },
    httpsRequestImpl: (options, onResponse) => {
      requestOptions = options;
      const req = new EventEmitter();
      req.destroy = error => { if (error) req.emit("error", error); };
      req.end = body => {
        requestBody = Buffer.from(body).toString("utf8");
        const socket = new EventEmitter();
        req.emit("socket", socket);
        options.lookup(options.hostname, {}, (error, address, family) => {
          assert.equal(error, null);
          assert.equal(address, "8.8.8.8");
          assert.equal(family, 4);
          socket.emit("secureConnect");
          const response = new EventEmitter();
          response.statusCode = 200;
          response.destroy = () => {};
          response.resume = () => {};
          onResponse(response);
          queueMicrotask(() => {
            response.emit("data", Buffer.from(JSON.stringify({
              jsonrpc: "2.0", id: 1, result: GENESIS
            })));
            response.emit("end");
          });
        });
      };
      return req;
    }
  });

  assert.equal(dnsCalls, 0);
  const result = await client.verifyClusterIdentity();
  assert.equal(result.matched, true);
  assert.equal(dnsCalls, 1);
  assert.equal(JSON.parse(requestBody).method, "getGenesisHash");
  assert.equal(requestOptions.servername, "archive.devnet.example");
  assert.equal(requestOptions.rejectUnauthorized, true);
  assert.equal(typeof requestOptions.checkServerIdentity, "function");
  assert.equal(requestOptions.agent, false);
});
