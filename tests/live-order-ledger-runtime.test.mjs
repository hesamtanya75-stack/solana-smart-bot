import test from "node:test";
import assert from "node:assert/strict";
import { Miniflare } from "miniflare";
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
