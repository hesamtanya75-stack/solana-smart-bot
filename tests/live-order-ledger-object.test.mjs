import test from "node:test";
import assert from "node:assert/strict";
import { LiveOrderLedgerObject } from "../live-order-ledger-object.js";
import { prepareLiveOrderEvidence } from "../live-order-evidence-service.js";

// Explicit test-only approval exercises the reconciliation mechanics. The
// production Durable Object constructor approves no RPC pair by default.
function createTestLedgerObject(ctx, env, options = {}) {
  return new LiveOrderLedgerObject(ctx, env, {
    rpcProviderPairPolicy: () => true,
    ...options
  });
}

const secret = "durable-object-reservation-secret-minimum-32";
const binding = {
  idempotencyKey: "do-reservation-test-key-9876",
  inputMint: "So11111111111111111111111111111111111111112",
  outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  amountAtomic: "10000000"
};
function mockStorage() {
  const values = new Map();
  let tail = Promise.resolve();
  return {
    async get(key) { return values.get(key); },
    async transaction(fn) {
      const previous = tail;
      let unlock;
      tail = new Promise(resolve => { unlock = resolve; });
      await previous;
      const writes = new Map();
      try {
        const result = await fn({
          get: async key => writes.has(key) ? writes.get(key) : values.get(key),
          put: async (key, value) => writes.set(key, value)
        });
        for (const [key, value] of writes) values.set(key, value);
        return result;
      } finally { unlock(); }
    }
  };
}
async function attested() {
  const t = Date.now();
  const result = await prepareLiveOrderEvidence({
    binding, secret, now: () => t,
    inspectRisk: async mint => ({ ok: true, mint, rugScore: 100, largestPct: 10, topTenPct: 25 }),
    fetchQuote: async q => ({
      provider: "jupiter-swap-v2", inputMint: q.inputMint, outputMint: q.outputMint,
      inputAmountAtomic: q.amountAtomic, outputAmountAtomic: "800000",
      fetchedAt: t, evidenceClass: "provider-response-unverified"
    })
  });
  return result.attestation;
}
function request(body, headers = { "Content-Type": "application/json" }) {
  return new Request("https://do.internal/reserve-evidence", {
    method: "POST", headers, body: JSON.stringify(body)
  });
}

test("Durable Object verifies and stores evidence reservation", async () => {
  const object = createTestLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  const body = { binding, attestation: await attested() };
  const firstResponse = await object.fetch(request(body));
  const first = await firstResponse.json();
  assert.equal(firstResponse.status, 200);
  assert.equal(first.reservation.status, "created");
  assert.equal(first.reservation.execution, "not-authorized");

  const duplicateResponse = await object.fetch(request(body));
  const duplicate = await duplicateResponse.json();
  assert.equal(duplicateResponse.status, 200);
  assert.equal(duplicate.reservation.duplicate, true);
  assert.equal(duplicate.reservation.version, 1);
});

test("concurrent identical reservations serialize to one record", async () => {
  const object = createTestLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  const body = { binding, attestation: await attested() };
  const responses = await Promise.all([object.fetch(request(body)), object.fetch(request(body))]);
  const results = await Promise.all(responses.map(r => r.json()));
  assert.deepEqual(results.map(x => x.reservation.duplicate).sort(), [false, true]);
  assert.equal(results[0].reservation.version, 1);
  assert.equal(results[1].reservation.version, 1);
});

test("Durable Object bounds request reads and rejects declared-length mismatches", async () => {
  const object = createTestLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  const oversizedDeclared = new Request("https://do.internal/reserve-evidence", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Content-Length": "8193" },
    body: "{}"
  });
  assert.equal((await object.fetch(oversizedDeclared)).status, 413);

  const mismatched = new Request("https://do.internal/reserve-evidence", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Content-Length": "99" },
    body: "{}"
  });
  assert.equal((await object.fetch(mismatched)).status, 400);

  const streamed = new Request("https://do.internal/reserve-evidence", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(8193)); controller.close(); }
    }),
    duplex: "half"
  });
  assert.equal((await object.fetch(streamed)).status, 413);
});

test("Durable Object rejects malformed payloads and missing secret", async () => {
  const object = createTestLedgerObject({ storage: mockStorage() }, {});
  assert.equal((await object.fetch(request({ binding, attestation: await attested() }))).status, 503);
  const configured = createTestLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  assert.equal((await configured.fetch(request([]))).status, 400);
  assert.equal((await configured.fetch(request({}, { "Content-Type": "text/plain" }))).status, 415);
});

test("Durable Object exposes no caller-controlled order transition or reconciliation route", async () => {
  const object = createTestLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  for (const [pathname, method, body] of [
    ["/transition", "POST", { orderId: binding.idempotencyKey, expectedVersion: 1, nextStatus: "submitted", signature: "S".repeat(64) }],
    ["/reconcile", "POST", { orderId: binding.idempotencyKey, expectedVersion: 1 }],
    ["/submit", "POST", { signature: "S".repeat(64) }]
  ]) {
    const response = await object.fetch(new Request("https://do.internal" + pathname, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }));
    assert.equal(response.status, 404, pathname + " must remain unavailable");
    assert.deepEqual(await response.json(), { error: "Not found" });
  }
});


const orderRecord = {
  orderId: "internal-order-lifecycle-123",
  status: "created",
  createdAt: 1_800_000_000_000,
  settlement: {
    owner: "11111111111111111111111111111111",
    inputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    outputMint: "So11111111111111111111111111111111111111112",
    inputAmountAtomic: "1000",
    minOutputAmountAtomic: "750"
  }
};
function internalRequest(path, body) {
  return new Request("https://do.internal" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
}
function rpcOk(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200, headers: { "Content-Type": "application/json" }
  });
}

test("internal Durable Object API creates lifecycle records idempotently", async () => {
  const object = createTestLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  const payload = { record: orderRecord };
  const first = await object.fetch(internalRequest("/create-order", payload));
  const duplicate = await object.fetch(internalRequest("/create-order", payload));
  assert.equal(first.status, 200);
  assert.equal((await first.json()).duplicate, false);
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json()).duplicate, true);
  const conflict = await object.fetch(internalRequest("/create-order", {
    record: { ...orderRecord, createdAt: orderRecord.createdAt + 1 }
  }));
  assert.equal(conflict.status, 409);
});

test("create-order rejects caller-supplied request fingerprints", async () => {
  const object = createTestLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  const response = await object.fetch(internalRequest("/create-order", {
    record: orderRecord,
    requestHash: "a".repeat(64)
  }));
  assert.equal(response.status, 400);
});

test("server-owned fingerprint is stable across reordered JSON object keys", async () => {
  const object = createTestLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  const reordered = {
    settlement: {
      minOutputAmountAtomic: orderRecord.settlement.minOutputAmountAtomic,
      outputMint: orderRecord.settlement.outputMint,
      inputAmountAtomic: orderRecord.settlement.inputAmountAtomic,
      inputMint: orderRecord.settlement.inputMint,
      owner: orderRecord.settlement.owner
    },
    createdAt: orderRecord.createdAt,
    status: orderRecord.status,
    orderId: orderRecord.orderId
  };
  const first = await object.fetch(internalRequest("/create-order", { record: orderRecord }));
  const duplicate = await object.fetch(internalRequest("/create-order", { record: reordered }));
  assert.equal(first.status, 200);
  assert.equal(duplicate.status, 200);
  assert.equal((await first.json()).duplicate, false);
  assert.equal((await duplicate.json()).duplicate, true);
});

test("concurrent identical create-order requests commit exactly one ledger record", async () => {
  const object = createTestLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  const responses = await Promise.all([
    object.fetch(internalRequest("/create-order", { record: orderRecord })),
    object.fetch(internalRequest("/create-order", { record: orderRecord }))
  ]);
  const results = await Promise.all(responses.map(response => response.json()));
  assert.deepEqual(responses.map(response => response.status), [200, 200]);
  assert.deepEqual(results.map(result => result.duplicate).sort(), [false, true]);
  assert.deepEqual(results.map(result => result.version), [1, 1]);
});

test("internal lifecycle API uses versioned transitions and rejects caller terminal outcomes", async () => {
  const object = createTestLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  const create = await object.fetch(internalRequest("/create-order", {
    record: orderRecord
  }));
  assert.equal(create.status, 200);
  const transition = async (expectedVersion, nextStatus, metadata = {}) => object.fetch(
    internalRequest("/transition-order", {
      orderId: orderRecord.orderId, expectedVersion, nextStatus, metadata
    })
  );
  assert.equal((await transition(1, "validated")).status, 200);
  assert.equal((await transition(2, "submitted", { signature: "S".repeat(64) })).status, 200);
  assert.equal((await transition(3, "reconciliation_required")).status, 200);
  const forged = await transition(4, "confirmed", {
    finalizedAt: 1_800_000_000_100,
    reconciledAt: 1_800_000_000_100,
    reconciliationResult: "confirmed"
  });
  assert.equal(forged.status, 400);
  const stale = await transition(2, "reconciliation_required");
  assert.equal(stale.status, 409);
});

test("internal reconcile route finalizes only from finalized signature and transaction metadata", async () => {
  const rpcCalls = [];
  const object = createTestLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret,
    SOLANA_RPC_URL: "https://rpc.example.com",
    ALCHEMY_API_KEY: "test-alchemy-key"
  }, {
    now: () => 1_800_000_000_100,
    fetchImpl: async (url, options) => {
      const payload = JSON.parse(options.body);
      rpcCalls.push(payload);
      if (payload.method === "getSignatureStatuses") {
        return rpcOk({
          jsonrpc: "2.0", id: "signature-reconcile",
          result: { value: [{ slot: 99, err: null, confirmationStatus: "finalized" }] }
        });
      }
      return rpcOk({
        jsonrpc: "2.0", id: "signature-transaction-reconcile",
        result: {
          slot: 99,
          transaction: { signatures: ["S".repeat(64)] },
          meta: {
            err: null,
            preTokenBalances: [
              { accountIndex: 2, owner: orderRecord.settlement.owner, mint: orderRecord.settlement.inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", uiTokenAmount: { amount: "2000", decimals: 6 } },
              { accountIndex: 3, owner: orderRecord.settlement.owner, mint: orderRecord.settlement.outputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", uiTokenAmount: { amount: "100", decimals: 9 } }
            ],
            postTokenBalances: [
              { accountIndex: 2, owner: orderRecord.settlement.owner, mint: orderRecord.settlement.inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", uiTokenAmount: { amount: "1000", decimals: 6 } },
              { accountIndex: 3, owner: orderRecord.settlement.owner, mint: orderRecord.settlement.outputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", uiTokenAmount: { amount: "900", decimals: 9 } }
            ]
          }
        }
      });
    }
  });
  await object.fetch(internalRequest("/create-order", {
    record: orderRecord
  }));
  await object.fetch(internalRequest("/transition-order", {
    orderId: orderRecord.orderId, expectedVersion: 1,
    nextStatus: "validated", metadata: {}
  }));
  await object.fetch(internalRequest("/transition-order", {
    orderId: orderRecord.orderId, expectedVersion: 2,
    nextStatus: "submitted", metadata: { signature: "S".repeat(64) }
  }));
  await object.fetch(internalRequest("/transition-order", {
    orderId: orderRecord.orderId, expectedVersion: 3,
    nextStatus: "reconciliation_required", metadata: {}
  }));
  const requests = await Promise.all([
    object.fetch(internalRequest("/reconcile-order", {
      orderId: orderRecord.orderId, expectedVersion: 4
    })),
    object.fetch(internalRequest("/reconcile-order", {
      orderId: orderRecord.orderId, expectedVersion: 4
    }))
  ]);
  const results = await Promise.all(requests.map(response => response.json()));
  assert.deepEqual(requests.map(response => response.status).sort(), [200, 409]);
  const result = results.find(value => value.ok);
  assert.equal(result.record.status, "confirmed");
  assert.equal(result.record.reconciliationResult, "confirmed");
  assert.equal(result.record.settlementProof.inputSpentAtomic, "1000");
  assert.equal(result.record.settlementProof.outputReceivedAtomic, "800");
  assert.equal(result.record.settlementProof.mode, "read-only-finalized-token-settlement");
  assert.equal(result.record.settlementProof.finalizedSlot, 99);
  assert.equal(result.version, 5);
  assert.equal(rpcCalls.filter(call => call.method === "getSignatureStatuses").length, 4);
  assert.equal(rpcCalls.filter(call => call.method === "getTransaction").length, 4);
  const replay = await object.fetch(internalRequest("/reconcile-order", {
    orderId: orderRecord.orderId, expectedVersion: 4
  }));
  assert.equal(replay.status, 409);
});

test("distinct RPC hostnames do not enable terminal reconciliation without an approved provider-pair policy", async () => {
  const object = new LiveOrderLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret,
    SOLANA_RPC_URL: "https://primary.example.com",
    ALCHEMY_API_KEY: "test-alchemy-key"
  });
  await stageReconciliationOrder(object);
  const response = await object.fetch(internalRequest("/reconcile-order", {
    orderId: orderRecord.orderId, expectedVersion: 4
  }));
  assert.equal(response.status, 503);
  assert.match((await response.json()).reason, /not configured/);
});

test("reconciliation stays fail-closed with only one configured RPC provider", async () => {
  const object = createTestLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret,
    SOLANA_RPC_URL: "https://rpc.example.com"
  });
  await object.fetch(internalRequest("/create-order", {
    record: orderRecord
  }));
  await object.fetch(internalRequest("/transition-order", {
    orderId: orderRecord.orderId, expectedVersion: 1,
    nextStatus: "validated", metadata: {}
  }));
  await object.fetch(internalRequest("/transition-order", {
    orderId: orderRecord.orderId, expectedVersion: 2,
    nextStatus: "submitted", metadata: { signature: "S".repeat(64) }
  }));
  await object.fetch(internalRequest("/transition-order", {
    orderId: orderRecord.orderId, expectedVersion: 3,
    nextStatus: "reconciliation_required", metadata: {}
  }));
  const response = await object.fetch(internalRequest("/reconcile-order", {
    orderId: orderRecord.orderId, expectedVersion: 4
  }));
  assert.equal(response.status, 503);
  assert.match((await response.json()).reason, /not configured/);
});

test("internal lifecycle routes reject extra fields and non-POST requests", async () => {
  const object = createTestLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  const extra = await object.fetch(internalRequest("/create-order", {
    record: orderRecord, execute: true
  }));
  assert.equal(extra.status, 400);
  const get = await object.fetch(new Request("https://do.internal/create-order"));
  assert.equal(get.status, 404);
});


async function stageReconciliationOrder(object) {
  await object.fetch(internalRequest("/create-order", {
    record: orderRecord
  }));
  await object.fetch(internalRequest("/transition-order", {
    orderId: orderRecord.orderId, expectedVersion: 1,
    nextStatus: "validated", metadata: {}
  }));
  await object.fetch(internalRequest("/transition-order", {
    orderId: orderRecord.orderId, expectedVersion: 2,
    nextStatus: "submitted", metadata: { signature: "S".repeat(64) }
  }));
  await object.fetch(internalRequest("/transition-order", {
    orderId: orderRecord.orderId, expectedVersion: 3,
    nextStatus: "reconciliation_required", metadata: {}
  }));
}

test("insufficient finalized output cannot confirm an order and can be retried safely", async () => {
  let underpay = true;
  const object = createTestLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret,
    SOLANA_RPC_URL: "https://rpc.example.com",
    ALCHEMY_API_KEY: "test-alchemy-key"
  }, {
    now: () => 1_800_000_000_200,
    fetchImpl: async (url, options) => {
      const payload = JSON.parse(options.body);
      if (payload.method === "getSignatureStatuses") {
        return rpcOk({
          jsonrpc: "2.0", id: "signature-reconcile",
          result: { value: [{ slot: 101, err: null, confirmationStatus: "finalized" }] }
        });
      }
      const outputAfter = underpay ? "700" : "900";
      return rpcOk({
        jsonrpc: "2.0", id: "signature-transaction-reconcile",
        result: {
          slot: 101,
          transaction: { signatures: ["S".repeat(64)] },
          meta: {
            err: null,
            preTokenBalances: [
              { accountIndex: 2, owner: orderRecord.settlement.owner, mint: orderRecord.settlement.inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", uiTokenAmount: { amount: "2000", decimals: 6 } },
              { accountIndex: 3, owner: orderRecord.settlement.owner, mint: orderRecord.settlement.outputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", uiTokenAmount: { amount: "100", decimals: 9 } }
            ],
            postTokenBalances: [
              { accountIndex: 2, owner: orderRecord.settlement.owner, mint: orderRecord.settlement.inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", uiTokenAmount: { amount: "1000", decimals: 6 } },
              { accountIndex: 3, owner: orderRecord.settlement.owner, mint: orderRecord.settlement.outputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", uiTokenAmount: { amount: outputAfter, decimals: 9 } }
            ]
          }
        }
      });
    }
  });
  await stageReconciliationOrder(object);
  const rejected = await object.fetch(internalRequest("/reconcile-order", {
    orderId: orderRecord.orderId, expectedVersion: 4
  }));
  assert.equal(rejected.status, 400);
  assert.match((await rejected.json()).reason, /do not satisfy/);
  underpay = false;
  const retried = await object.fetch(internalRequest("/reconcile-order", {
    orderId: orderRecord.orderId, expectedVersion: 4
  }));
  assert.equal(retried.status, 200);
  const result = await retried.json();
  assert.equal(result.record.status, "confirmed");
  assert.equal(result.record.settlementProof.outputReceivedAtomic, "800");
});

test("RPC timeout leaves the order non-terminal and does not authorize confirmation", async () => {
  const object = createTestLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret,
    SOLANA_RPC_URL: "https://rpc.example.com",
    ALCHEMY_API_KEY: "test-alchemy-key"
  }, {
    fetchImpl: async () => { throw new Error("simulated network timeout"); }
  });
  await stageReconciliationOrder(object);
  const first = await object.fetch(internalRequest("/reconcile-order", {
    orderId: orderRecord.orderId, expectedVersion: 4
  }));
  assert.equal(first.status, 503);
  assert.match((await first.json()).reason, /reconciliation failed/);
  const retry = await object.fetch(internalRequest("/reconcile-order", {
    orderId: orderRecord.orderId, expectedVersion: 4
  }));
  assert.equal(retry.status, 503);
});


test("RPC failure preserves the exact uncertain ledger state and version for safe recovery", async () => {
  const object = createTestLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret,
    SOLANA_RPC_URL: "https://rpc.example.com",
    ALCHEMY_API_KEY: "test-alchemy-key"
  }, {
    fetchImpl: async () => { throw new Error("simulated provider outage"); }
  });
  await stageReconciliationOrder(object);

  const before = await object.ledger.get(orderRecord.orderId);
  assert.equal(before.version, 4);
  assert.equal(before.record.status, "reconciliation_required");
  assert.equal(before.record.signature, "S".repeat(64));

  const response = await object.fetch(internalRequest("/reconcile-order", {
    orderId: orderRecord.orderId, expectedVersion: 4
  }));
  assert.equal(response.status, 503);

  const after = await object.ledger.get(orderRecord.orderId);
  assert.equal(after.version, before.version);
  assert.equal(after.record.status, "reconciliation_required");
  assert.equal(after.record.signature, before.record.signature);
  assert.equal(after.record.finalizedAt, undefined);
  assert.equal(after.record.reconciledAt, undefined);
  assert.equal(after.record.reconciliationResult, undefined);
  assert.equal(after.record.settlementProof, undefined);
});


test("provider disagreement cannot finalize an uncertain order or advance its version", async () => {
  const object = createTestLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret,
    SOLANA_RPC_URL: "https://rpc-primary.example.com",
    ALCHEMY_API_KEY: "test-alchemy-key"
  }, {
    now: () => 1_800_000_000_300,
    fetchImpl: async (url, options) => {
      const payload = JSON.parse(options.body);
      if (payload.method === "getSignatureStatuses") {
        return rpcOk({
          jsonrpc: "2.0", id: "signature-reconcile",
          result: { value: [{ slot: 102, err: null, confirmationStatus: "finalized" }] }
        });
      }
      const isAlchemy = url.includes("solana-mainnet.g.alchemy.com");
      return rpcOk({
        jsonrpc: "2.0", id: "signature-transaction-reconcile",
        result: {
          slot: 102,
          transaction: { signatures: ["S".repeat(64)] },
          meta: { err: null, fee: isAlchemy ? 6000 : 5000 }
        }
      });
    }
  });
  await stageReconciliationOrder(object);

  const response = await object.fetch(internalRequest("/reconcile-order", {
    orderId: orderRecord.orderId, expectedVersion: 4
  }));
  assert.equal(response.status, 503);
  assert.match((await response.json()).reason, /reconciliation failed/);

  const after = await object.ledger.get(orderRecord.orderId);
  assert.equal(after.version, 4);
  assert.equal(after.record.status, "reconciliation_required");
  assert.equal(after.record.signature, "S".repeat(64));
  assert.equal(after.record.reconciliationResult, undefined);
  assert.equal(after.record.settlementProof, undefined);
});

test("re-instantiated Durable Object adapter resumes versioned order state from persistent storage", async () => {
  const storage = mockStorage();
  const env = {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  };
  const firstInstance = createTestLedgerObject({ storage }, env);

  const created = await firstInstance.fetch(internalRequest("/create-order", {
    record: orderRecord
  }));
  assert.equal(created.status, 200);
  assert.equal((await created.json()).version, 1);

  const validated = await firstInstance.fetch(internalRequest("/transition-order", {
    orderId: orderRecord.orderId,
    expectedVersion: 1,
    nextStatus: "validated",
    metadata: {}
  }));
  assert.equal(validated.status, 200);
  assert.equal((await validated.json()).version, 2);

  // Model object re-instantiation only: the same storage handle represents
  // persisted Durable Object storage. This is not a platform crash test.
  const restartedInstance = createTestLedgerObject({ storage }, env);
  const submitted = await restartedInstance.fetch(internalRequest("/transition-order", {
    orderId: orderRecord.orderId,
    expectedVersion: 2,
    nextStatus: "submitted",
    metadata: { signature: "S".repeat(64) }
  }));
  assert.equal(submitted.status, 200);
  assert.equal((await submitted.json()).version, 3);

  const uncertain = await restartedInstance.fetch(internalRequest("/transition-order", {
    orderId: orderRecord.orderId,
    expectedVersion: 3,
    nextStatus: "reconciliation_required",
    metadata: {}
  }));
  assert.equal(uncertain.status, 200);
  assert.equal((await uncertain.json()).version, 4);

  const stalePreRestartWrite = await firstInstance.fetch(internalRequest("/transition-order", {
    orderId: orderRecord.orderId,
    expectedVersion: 2,
    nextStatus: "reconciliation_required",
    metadata: {}
  }));
  assert.equal(stalePreRestartWrite.status, 409);
});
