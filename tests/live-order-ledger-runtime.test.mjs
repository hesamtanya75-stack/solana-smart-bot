import test from "node:test";
import assert from "node:assert/strict";
import { Miniflare, createFetchMock } from "miniflare";
import { transitionOrder } from "../live-order-lifecycle.js";
import { prepareLiveOrderEvidence } from "../live-order-evidence-service.js";

const secret = "miniflare-runtime-test-secret-at-least-32-characters";
const binding = {
  idempotencyKey: "miniflare-runtime-reservation-0001",
  inputMint: "So11111111111111111111111111111111111111112",
  outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  amountAtomic: "10000000"
};

async function createAttestation(requestBinding) {
  const now = Date.now();
  const result = await prepareLiveOrderEvidence({
    binding: requestBinding,
    secret,
    now: () => now,
    inspectRisk: async mint => ({
      ok: true, mint, rugScore: 100, largestPct: 10, topTenPct: 25
    }),
    fetchQuote: async quote => ({
      provider: "jupiter-swap-v2",
      inputMint: quote.inputMint,
      outputMint: quote.outputMint,
      inputAmountAtomic: quote.amountAtomic,
      outputAmountAtomic: "800000",
      fetchedAt: now,
      evidenceClass: "provider-response-unverified"
    })
  });
  assert.ok(result.attestation);
  return result.attestation;
}

function post(path, body) {
  return [
    `https://ledger-runtime.internal${path}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  ];
}

function send(stub, path, body) {
  const [url, init] = post(path, body);
  return stub.fetch(url, init);
}

test("Miniflare SQLite Durable Object serializes concurrent evidence reservations", async t => {
  const mf = new Miniflare({
    name: "live-order-ledger-runtime-tests",
    scriptPath: new URL("../worker.js", import.meta.url).pathname,
    modules: true,
    modulesRules: [{ type: "ESModule", include: ["**/*.js"], fallthrough: true }],
    compatibilityDate: "2026-08-06",
    durableObjects: {
      LIVE_ORDER_LEDGER: {
        className: "LiveOrderLedgerObject",
        useSQLite: true
      }
    },
    bindings: {
      LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
    },
    // No persistence path: all SQLite state is isolated and discarded on dispose.
    durableObjectsPersist: false
  });
  t.after(async () => mf.dispose());

  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("miniflare-runtime-evidence-ledger"));
  const attestation = await createAttestation(binding);
  const payload = { binding, attestation };

  const responses = await Promise.all([
    send(stub, "/reserve-evidence", payload),
    send(stub, "/reserve-evidence", payload)
  ]);
  const results = await Promise.all(responses.map(response => response.json()));

  assert.deepEqual(
    responses.map(response => response.status).sort(),
    [200, 200]
  );
  assert.deepEqual(
    results.map(result => result.reservation.duplicate).sort(),
    [false, true]
  );
  assert.deepEqual(
    results.map(result => result.reservation.version),
    [1, 1]
  );
  assert.ok(results.every(result => result.reservation.execution === "not-authorized"));

  const conflictingBinding = { ...binding, amountAtomic: "10000001" };
  const conflict = await send(stub, "/reserve-evidence", {
    binding: conflictingBinding,
    attestation: await createAttestation(conflictingBinding)
  });
  assert.equal(conflict.status, 409);
});

test("Miniflare SQLite Durable Object fails closed when RPC reconciliation is not configured", async t => {
  const mf = new Miniflare({
    name: "live-order-ledger-runtime-no-rpc",
    scriptPath: new URL("../worker.js", import.meta.url).pathname,
    modules: true,
    modulesRules: [{ type: "ESModule", include: ["**/*.js"], fallthrough: true }],
    compatibilityDate: "2026-08-06",
    durableObjects: {
      LIVE_ORDER_LEDGER: {
        className: "LiveOrderLedgerObject",
        useSQLite: true
      }
    },
    bindings: {
      LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
    },
    durableObjectsPersist: false
  });
  t.after(async () => mf.dispose());

  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("miniflare-runtime-no-rpc"));
  const response = await send(stub, "/reconcile", {
    orderId: "miniflare-reconcile-order-0001",
    expectedVersion: 1
  });
  const body = await response.json();

  assert.equal(response.status, 503);
  assert.match(body.reason, /not configured/i);
});


test("Miniflare SQLite Durable Object commits concurrent finalized reconciliations at most once", async t => {
  const fetchMock = createFetchMock();
  fetchMock.disableNetConnect();
  const rpcUrl = "https://rpc.ankr.com/solana";
  const finalizedFailure = JSON.stringify({
    jsonrpc: "2.0",
    id: "signature-reconcile",
    result: {
      value: [{
        slot: 99,
        confirmationStatus: "finalized",
        err: { InstructionError: [0, "Custom"] }
      }]
    }
  });
  let rpcCalls = 0;
  for (let i = 0; i < 2; i += 1) {
    fetchMock.get("https://rpc.ankr.com")
      .intercept({ method: "POST", path: "/solana" })
      .reply(() => {
        rpcCalls += 1;
        return { statusCode: 200, data: finalizedFailure };
      });
  }

  const mf = new Miniflare({
    name: "live-order-ledger-runtime-reconciliation-race",
    scriptPath: new URL("../worker.js", import.meta.url).pathname,
    modules: true,
    modulesRules: [{ type: "ESModule", include: ["**/*.js"], fallthrough: true }],
    compatibilityDate: "2026-08-06",
    durableObjects: {
      LIVE_ORDER_LEDGER: {
        className: "LiveOrderLedgerObject",
        useSQLite: true
      }
    },
    bindings: {
      LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret,
      SOLANA_RPC_URL: rpcUrl
    },
    fetchMock,
    durableObjectsPersist: false
  });
  t.after(async () => {
    await mf.dispose();
    await fetchMock.close();
  });

  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const id = namespace.idFromName("miniflare-runtime-reconciliation-race");
  const stub = namespace.get(id);
  const storage = await mf.getDurableObjectStorage(id);
  const orderId = "miniflare-runtime-reconcile-race-0001";
  const signature = "S".repeat(64);
  const settlementBinding = {
    owner: "11111111111111111111111111111111",
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmountAtomic: "1000",
    minimumOutputAtomic: "2000"
  };
  const created = {
    orderId,
    status: "created",
    createdAt: Date.now()
  };
  const validated = transitionOrder(created, "validated");
  assert.equal(validated.ok, true);
  const submitted = transitionOrder(validated.record, "submitted", {
    signature,
    settlementBinding
  });
  assert.equal(submitted.ok, true);
  const uncertain = transitionOrder(submitted.record, "reconciliation_required");
  assert.equal(uncertain.ok, true);

  await storage.put("live-order:" + orderId, {
    requestHash: "a".repeat(64),
    record: uncertain.record,
    version: 4
  });

  const payload = { orderId, expectedVersion: 4 };
  const responses = await Promise.all([
    send(stub, "/reconcile", payload),
    send(stub, "/reconcile", payload)
  ]);
  const results = await Promise.all(responses.map(response => response.json()));

  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  assert.equal(results.filter(result => result.ok === true).length, 1);
  assert.equal(results.filter(result => result.conflict === true).length, 1);
  assert.equal(rpcCalls, 2);

  const stored = await storage.get("live-order:" + orderId);
  assert.equal(stored.record.status, "failed");
  assert.equal(stored.record.reconciliationResult, "failed");
  assert.equal(stored.version, 5);
});
