import test from "node:test";
import assert from "node:assert/strict";
import { LiveOrderLedgerObject } from "../live-order-ledger-object.js";
import { prepareLiveOrderEvidence } from "../live-order-evidence-service.js";
import { sealLedgerEntry } from "../live-order-ledger-integrity.js";

const secret = "durable-object-reservation-secret-minimum-32";

const walletOwner = "11111111111111111111111111111111";
const walletSessionBinding = "c".repeat(64);
async function seedWalletProof(storage, owner = walletOwner, sessionBinding = walletSessionBinding) {
  const now = Date.now();
  const proof = {
    owner, sessionBinding,
    challengeId: "123e4567-e89b-42d3-a456-426614174000",
    verifiedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 10 * 60 * 1000).toISOString(),
    evidenceClass: "ed25519-wallet-ownership-challenge",
    transactionAuthorization: false
  };
  const sealed = await sealLedgerEntry(proof, secret);
  await storage.transaction(txn => txn.put("wallet-ownership-proof:v1:" + owner, sealed));
  return { owner, sessionBinding };
}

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
  const object = new LiveOrderLedgerObject({ storage: mockStorage() }, {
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
  const object = new LiveOrderLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  const body = { binding, attestation: await attested() };
  const responses = await Promise.all([object.fetch(request(body)), object.fetch(request(body))]);
  const results = await Promise.all(responses.map(r => r.json()));
  assert.deepEqual(results.map(x => x.reservation.duplicate).sort(), [false, true]);
  assert.equal(results[0].reservation.version, 1);
  assert.equal(results[1].reservation.version, 1);
});

test("Durable Object rejects malformed payloads and missing secret", async () => {
  const object = new LiveOrderLedgerObject({ storage: mockStorage() }, {});
  assert.equal((await object.fetch(request({ binding, attestation: await attested() }))).status, 503);
  const configured = new LiveOrderLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  assert.equal((await configured.fetch(request([]))).status, 400);
  assert.equal((await configured.fetch(request({}, { "Content-Type": "text/plain" }))).status, 415);
});


test("Durable Object validates reconciliation payload and fails closed without configured RPC", async () => {
  const object = new LiveOrderLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  const malformed = await object.fetch(new Request(
    "https://do.internal/reconcile",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }
  ));
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: "Invalid reconciliation payload" });

  const valid = await object.fetch(new Request(
    "https://do.internal/reconcile",
    {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderId: "reconcile-order-1234", expectedVersion: 1 })
    }
  ));
  assert.equal(valid.status, 503);
  assert.match((await valid.json()).reason, /not configured/i);
});


test("Durable Object rejects malformed, oversized, or mismatched reservation Content-Length before parsing", async () => {
  const object = new LiveOrderLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  const payload = JSON.stringify({ binding, attestation: await attested() });
  const make = headers => new Request("https://do.internal/reserve-evidence", {
    method: "POST", headers, body: payload
  });

  const malformed = await object.fetch(make({
    "Content-Type": "application/json", "Content-Length": "not-a-number"
  }));
  assert.equal(malformed.status, 413);

  const oversized = await object.fetch(make({
    "Content-Type": "application/json", "Content-Length": "8193"
  }));
  assert.equal(oversized.status, 413);

  const mismatch = await object.fetch(make({
    "Content-Type": "application/json", "Content-Length": "1"
  }));
  assert.equal(mismatch.status, 400);
  assert.deepEqual(await mismatch.json(), {
    error: "Content-Length does not match request body"
  });

  const wrongType = await object.fetch(make({
    "Content-Type": "text/plain"
  }));
  assert.equal(wrongType.status, 415);
});


test("Durable Object exposes no signing, execution, sell, or submission endpoints", async () => {
  const object = new LiveOrderLedgerObject({ storage: mockStorage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  for (const route of ["/sign", "/execute", "/sell", "/submit", "/build-transaction"]) {
    const response = await object.fetch(new Request(
      "https://do.internal" + route,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }
    ));
    assert.equal(response.status, 404, route + " must remain unavailable");
    assert.deepEqual(await response.json(), { error: "Not found" });
  }
  for (const route of ["/reconcile", "/reserve-evidence"]) {
    const response = await object.fetch(new Request("https://do.internal" + route));
    assert.equal(response.status, 404, "GET " + route + " must remain unavailable");
  }
});


test("Durable Object atomically reserves trusted daily budget and open positions", async () => {
  const storage = mockStorage();
  const walletBinding = await seedWalletProof(storage);
  const object = new LiveOrderLedgerObject({ storage }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret,
    LIVE_ORDER_MAX_ORDER_LAMPORTS: "200000000",
    LIVE_ORDER_MAX_DAILY_LAMPORTS: "300000000",
    LIVE_ORDER_MAX_FEE_LAMPORTS: "2000000",
    LIVE_ORDER_MAX_OPEN_POSITIONS: "2"
  });
  const reserve = reservationId => object.fetch(new Request(
    "https://ledger.internal/reserve-budget",
    {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reservationId, amountLamports: "100000000", feeLamports: "1000000", ...walletBinding })
    }
  ));
  const responses = await Promise.all([
    reserve("do-budget-reservation-0001"),
    reserve("do-budget-reservation-0002"),
    reserve("do-budget-reservation-0003")
  ]);
  const results = await Promise.all(responses.map(response => response.json()));
  assert.equal(responses.filter(response => response.status === 200).length, 2);
  assert.equal(responses.filter(response => response.status === 400).length, 1);
  assert.equal(results.filter(result => result.ok).length, 2);
});

test("Durable Object budget route rejects unconfigured trusted limits and unexpected fields", async () => {
  const storage = mockStorage();
  const walletBinding = await seedWalletProof(storage);
  const object = new LiveOrderLedgerObject({ storage }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  const make = body => new Request("https://ledger.internal/reserve-budget", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  const unconfigured = await object.fetch(make({
    reservationId: "do-budget-unconfigured-0001",
    amountLamports: "100000000", feeLamports: "1", ...walletBinding
  }));
  assert.equal(unconfigured.status, 503);
  assert.match((await unconfigured.json()).error, /budget policy is not fully configured/i);

  const unexpected = await object.fetch(make({
    reservationId: "do-budget-unexpected-0001",
    amountLamports: "100000000", feeLamports: "1", ...walletBinding, maxDailyLamports: "999999999"
  }));
  assert.equal(unexpected.status, 400);
});

test("Durable Object can release a reserved budget idempotently", async () => {
  const storage = mockStorage();
  const walletBinding = await seedWalletProof(storage);
  const object = new LiveOrderLedgerObject({ storage }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret,
    LIVE_ORDER_MAX_ORDER_LAMPORTS: "200000000",
    LIVE_ORDER_MAX_DAILY_LAMPORTS: "300000000",
    LIVE_ORDER_MAX_FEE_LAMPORTS: "2000000",
    LIVE_ORDER_MAX_OPEN_POSITIONS: "2"
  });
  const call = (path, body) => object.fetch(new Request("https://ledger.internal" + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  }));
  const reservationId = "do-budget-release-000001";
  const reserved = await call("/reserve-budget", {
    reservationId, amountLamports: "100000000", feeLamports: "1000000", ...walletBinding
  });
  assert.equal(reserved.status, 200);
  assert.equal((await call("/release-budget", { reservationId, ...walletBinding })).status, 200);
  const duplicate = await call("/release-budget", { reservationId, ...walletBinding });
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json()).budget.duplicate, true);
});
