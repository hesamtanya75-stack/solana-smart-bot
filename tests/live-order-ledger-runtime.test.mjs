const testSignature = (digit = "2") => "1".repeat(63) + digit;
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import { transitionOrder } from "../live-order-lifecycle.js";
import { prepareLiveOrderEvidence } from "../live-order-evidence-service.js";
import { sealLedgerEntry } from "../live-order-ledger-integrity.js";

const secret = "miniflare-runtime-test-secret-at-least-32-characters";
const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, "..");
const workerPath = path.join(testDir, "fixtures", "live-order-ledger-runtime-worker.mjs");
const mainModule = path.relative(repoRoot, workerPath).split(path.sep).join("/");
const binding = {
  idempotencyKey: "miniflare-runtime-reservation-0001",
  inputMint: "So11111111111111111111111111111111111111112",
  outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  amountAtomic: "10000000"
};

function collectRuntimeModules(directory = repoRoot, modules = {}) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if ([".git", ".wrangler", "node_modules", ".github"].includes(entry.name)) continue;
      collectRuntimeModules(path.join(directory, entry.name), modules);
      continue;
    }
    if (!entry.isFile() || !/\.(?:js|mjs)$/.test(entry.name)) continue;
    const absolutePath = path.join(directory, entry.name);
    const moduleName = path.relative(repoRoot, absolutePath).split(path.sep).join("/");
    modules[moduleName] = {
      type: "esm",
      contents: fs.readFileSync(absolutePath, "utf8")
    };
  }
  return modules;
}

function createRuntime(name, vars = {}, outboundService, resourcePersistencePath) {
  const env = {
    LIVE_ORDER_LEDGER: {
      type: "durable-object",
      worker: name,
      exportName: "TestableLiveOrderLedgerObject"
    },
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: {
      type: "text",
      value: vars.LIVE_ORDER_EVIDENCE_HMAC_SECRET ?? secret
    }
  };
  if (vars.SOLANA_RPC_URL) {
    env.SOLANA_RPC_URL = { type: "text", value: vars.SOLANA_RPC_URL };
  }
  if (vars.LIVE_ORDER_RUNTIME_TEST_RECONCILER) {
    env.LIVE_ORDER_RUNTIME_TEST_RECONCILER = {
      type: "text",
      value: vars.LIVE_ORDER_RUNTIME_TEST_RECONCILER
    };
  }
  for (const key of [
    "LIVE_ORDER_MAX_ORDER_LAMPORTS",
    "LIVE_ORDER_MAX_DAILY_LAMPORTS",
    "LIVE_ORDER_MAX_FEE_LAMPORTS",
    "LIVE_ORDER_MAX_OPEN_POSITIONS"
  ]) {
    if (vars[key] !== undefined) env[key] = { type: "text", value: String(vars[key]) };
  }
  const config = {
    name,
    compatibilityDate: "2026-08-06",
    manifest: {
      mainModule,
      modulesRoot: repoRoot,
      modules: Object.fromEntries(
        Object.entries(collectRuntimeModules()).map(([key, value]) => [
          key,
          { type: "esm", contents: value.contents }
        ])
      )
    },
    env,
    exports: {
      TestableLiveOrderLedgerObject: {
        type: "durable-object",
        storage: "sqlite"
      }
    }
  };
  const worker = { config };
  if (outboundService) {
    worker.dev = {
      outboundService: {
        type: "fetcher",
        handler: outboundService
      }
    };
  }
  return new Miniflare({ workers: [worker], ...(resourcePersistencePath ? { resourcePersistencePath } : {}) });
}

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

const coordinatorOwner = "11111111111111111111111111111111";
const coordinatorSessionBinding = "b".repeat(64);
const coordinatorSettlementBinding = {
  owner: coordinatorOwner,
  inputMint: "So11111111111111111111111111111111111111112",
  outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  inputAmountAtomic: "100000000",
  minimumOutputAtomic: "500000",
  maxFeeLamports: "2000000"
};

async function seedRuntimeWalletProof(stub) {
  const now = Date.now();
  const proof = {
    owner: coordinatorOwner,
    sessionBinding: coordinatorSessionBinding,
    challengeId: "123e4567-e89b-42d3-a456-426614174000",
    verifiedAt: new Date(now - 1000).toISOString(),
    expiresAt: new Date(now + 9 * 60 * 1000).toISOString(),
    evidenceClass: "ed25519-wallet-ownership-challenge",
    transactionAuthorization: false
  };
  const response = await send(stub, "/__test/seed-wallet-proof", {
    owner: coordinatorOwner, proof
  });
  assert.equal(response.status, 200);
}

function coordinatedReservationPayload(orderId, now = Date.now()) {
  const record = {
    orderId,
    status: "created",
    createdAt: now,
    evidenceDigest: "a".repeat(64),
    evidencePreparedAt: now - 1000,
    evidenceExpiresAt: now + 12000,
    settlementBinding: { ...coordinatorSettlementBinding }
  };
  return {
    record,
    budget: {
      reservationId: orderId,
      amountLamports: coordinatorSettlementBinding.inputAmountAtomic,
      feeLamports: coordinatorSettlementBinding.maxFeeLamports,
      owner: coordinatorOwner,
      sessionBinding: coordinatorSessionBinding
    }
  };
}

const coordinatedPolicy = {
  LIVE_ORDER_MAX_ORDER_LAMPORTS: "200000000",
  LIVE_ORDER_MAX_DAILY_LAMPORTS: "500000000",
  LIVE_ORDER_MAX_FEE_LAMPORTS: "2000000",
  LIVE_ORDER_MAX_OPEN_POSITIONS: "3"
};


test("Miniflare SQLite atomically reserves coordinated wrapped-SOL order and budget with idempotent concurrency", async t => {
  const mf = createRuntime("live-order-coordinated-reservation", coordinatedPolicy);
  t.after(async () => mf.dispose());
  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("coordinated-order-budget"));
  await seedRuntimeWalletProof(stub);
  const payload = coordinatedReservationPayload("miniflare-coordinated-order-0001");

  const responses = await Promise.all([
    send(stub, "/reserve-coordinated-order", payload),
    send(stub, "/reserve-coordinated-order", payload)
  ]);
  const results = await Promise.all(responses.map(response => response.json()));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 200]);
  assert.deepEqual(results.map(result => result.reservation.duplicate).sort(), [false, true]);
  assert.ok(results.every(result => result.execution === "not-authorized"));

  const storedResponse = await stub.fetch(
    "https://ledger-runtime.internal/__test/order-budget-read?orderId=" +
      encodeURIComponent(payload.record.orderId)
  );
  const stored = await storedResponse.json();
  assert.equal(stored.order.record.status, "created");
  assert.equal(stored.order.record.evidenceDigest, "a".repeat(64));
  assert.equal(stored.reservation.status, "reserved");
  assert.equal(stored.budgetState.reservedLamports, "102000000");
  assert.equal(stored.budgetState.reservedPositions, 1);
});

test("Miniflare SQLite rolls back budget writes when the coordinated order idempotency check conflicts", async t => {
  const mf = createRuntime("live-order-coordinated-rollback", coordinatedPolicy);
  t.after(async () => mf.dispose());
  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("coordinated-order-budget-rollback"));
  await seedRuntimeWalletProof(stub);
  const payload = coordinatedReservationPayload("miniflare-coordinated-rollback-0001");
  const existing = {
    ...payload.record,
    evidenceDigest: "b".repeat(64)
  };
  const seeded = await send(stub, "/__test/seed", {
    orderId: existing.orderId,
    entry: { requestHash: "d".repeat(64), record: existing, version: 1 }
  });
  assert.equal(seeded.status, 200);

  const response = await send(stub, "/reserve-coordinated-order", payload);
  assert.equal(response.status, 409);
  const storedResponse = await stub.fetch(
    "https://ledger-runtime.internal/__test/order-budget-read?orderId=" +
      encodeURIComponent(payload.record.orderId)
  );
  const stored = await storedResponse.json();
  assert.equal(stored.order.record.evidenceDigest, "b".repeat(64));
  assert.equal(stored.reservation, null);
  assert.equal(stored.budgetState, null);
});

test("Miniflare SQLite coordinated reservation rejects a fee below the configured conservative ceiling", async t => {
  const mf = createRuntime("live-order-coordinated-fee-ceiling", coordinatedPolicy);
  t.after(async () => mf.dispose());
  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("coordinated-order-fee-ceiling"));
  await seedRuntimeWalletProof(stub);
  const payload = coordinatedReservationPayload("miniflare-coordinated-fee-ceiling-0001");
  payload.record.settlementBinding.maxFeeLamports = "1000000";
  payload.budget.feeLamports = "1000000";

  const response = await send(stub, "/reserve-coordinated-order", payload);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /fee policy is invalid/i);

  const storedResponse = await stub.fetch(
    "https://ledger-runtime.internal/__test/order-budget-read?orderId=" +
      encodeURIComponent(payload.record.orderId)
  );
  const stored = await storedResponse.json();
  assert.equal(stored.order, null);
  assert.equal(stored.reservation, null);
  assert.equal(stored.budgetState, null);
});

test("Miniflare SQLite coordinated reservation rejects caller-supplied request fingerprints", async t => {
  const mf = createRuntime("live-order-coordinated-request-hash", coordinatedPolicy);
  t.after(async () => mf.dispose());
  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("coordinated-order-request-hash"));
  await seedRuntimeWalletProof(stub);
  const payload = coordinatedReservationPayload("miniflare-coordinated-request-hash-0001");
  payload.requestHash = "c".repeat(64);

  const response = await send(stub, "/reserve-coordinated-order", payload);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /invalid coordinated reservation payload/i);

  const storedResponse = await stub.fetch(
    "https://ledger-runtime.internal/__test/order-budget-read?orderId=" +
      encodeURIComponent(payload.record.orderId)
  );
  const stored = await storedResponse.json();
  assert.equal(stored.order, null);
  assert.equal(stored.reservation, null);
  assert.equal(stored.budgetState, null);
});

test("Miniflare SQLite coordinated reservation fails closed without policy or wallet proof", async t => {
  const mf = createRuntime("live-order-coordinated-policy-required", {});
  t.after(async () => mf.dispose());
  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("coordinated-order-budget-policy"));
  const payload = coordinatedReservationPayload("miniflare-coordinated-policy-0001");
  const noPolicy = await send(stub, "/reserve-coordinated-order", payload);
  assert.equal(noPolicy.status, 503);

  const configured = createRuntime("live-order-coordinated-proof-required", coordinatedPolicy);
  t.after(async () => configured.dispose());
  const configuredNamespace = await configured.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const configuredStub = configuredNamespace.get(configuredNamespace.idFromName("coordinated-order-proof"));
  const noProof = await send(configuredStub, "/reserve-coordinated-order", payload);
  assert.equal(noProof.status, 400);
  assert.match((await noProof.json()).reason, /wallet ownership proof/i);
});

test("Miniflare SQLite Durable Object serializes concurrent evidence reservations", async t => {
  const mf = createRuntime("live-order-ledger-runtime-tests", {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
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

const signatureUniquenessBinding = {
  owner: "11111111111111111111111111111111",
  inputMint: "So11111111111111111111111111111111111111112",
  outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  inputAmountAtomic: "1000",
  minimumOutputAtomic: "2000",
  maxFeeLamports: "10000"
};

test("Miniflare SQLite atomically permits only one of two orders to claim a shared signature", async t => {
  const mf = createRuntime("live-order-ledger-signature-uniqueness", {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  t.after(async () => mf.dispose());
  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("global-signature-race"));
  const signature = testSignature("Z");
  const responses = await Promise.all([
    send(stub, "/__test/submit", {
      orderId: "miniflare-global-signature-order-001",
      signature,
      settlementBinding: signatureUniquenessBinding
    }),
    send(stub, "/__test/submit", {
      orderId: "miniflare-global-signature-order-002",
      signature,
      settlementBinding: signatureUniquenessBinding
    })
  ]);
  const results = await Promise.all(responses.map(response => response.json()));
  assert.equal(responses.filter(response => response.status === 200).length, 1, JSON.stringify(results));
  assert.equal(responses.filter(response => response.status === 409).length, 1, JSON.stringify(results));
  const claimResponse = await stub.fetch(
    "https://ledger-runtime.internal/__test/read-signature?signature=" + encodeURIComponent(signature)
  );
  const claim = await claimResponse.json();
  assert.ok(claim);
  assert.ok([
    "miniflare-global-signature-order-001",
    "miniflare-global-signature-order-002"
  ].includes(claim.orderId));
});

test("Miniflare SQLite rejects a signature already present on a legacy unindexed order", async t => {
  const mf = createRuntime("live-order-ledger-legacy-signature", {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  t.after(async () => mf.dispose());
  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("legacy-global-signature"));
  const legacyOrderId = "miniflare-legacy-signature-order-001";
  const newOrderId = "miniflare-legacy-signature-order-002";
  const signature = testSignature("c");
  const created = {
    orderId: legacyOrderId,
    status: "created",
    createdAt: Date.now()
  };
  const validated = transitionOrder(created, "validated");
  assert.equal(validated.ok, true);
  const submitted = transitionOrder(validated.record, "submitted", {
    signature,
    settlementBinding: signatureUniquenessBinding
  });
  assert.equal(submitted.ok, true);
  const seeded = await send(stub, "/__test/seed-legacy", {
    orderId: legacyOrderId,
    entry: {
      requestHash: "e".repeat(64),
      record: submitted.record,
      version: 3
    }
  });
  assert.equal(seeded.status, 200);

  const duplicate = await send(stub, "/__test/submit", {
    orderId: newOrderId,
    signature,
    settlementBinding: signatureUniquenessBinding
  });
  assert.equal(duplicate.status, 409);
  assert.match((await duplicate.json()).reason, /already present/i);
});

test("Miniflare SQLite global signature claim survives runtime restart", async t => {
  const persistencePath = fs.mkdtempSync(path.join(os.tmpdir(), "live-order-signature-restart-"));
  const runtimeName = "live-order-signature-restart";
  const signature = testSignature("a");
  let first;
  let restarted;
  t.after(async () => {
    if (first) await first.dispose();
    if (restarted) await restarted.dispose();
    fs.rmSync(persistencePath, { recursive: true, force: true });
  });
  try {
    first = createRuntime(runtimeName, {}, undefined, persistencePath);
    const firstNamespace = await first.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const firstStub = firstNamespace.get(firstNamespace.idFromName("persistent-global-signature"));
    const submitted = await send(firstStub, "/__test/submit", {
      orderId: "miniflare-persist-signature-order-001",
      signature,
      settlementBinding: signatureUniquenessBinding
    });
    assert.equal(submitted.status, 200);
    await first.dispose();
    first = undefined;

    restarted = createRuntime(runtimeName, {}, undefined, persistencePath);
    const restartedNamespace = await restarted.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const restartedStub = restartedNamespace.get(restartedNamespace.idFromName("persistent-global-signature"));
    const duplicate = await send(restartedStub, "/__test/submit", {
      orderId: "miniflare-persist-signature-order-002",
      signature,
      settlementBinding: signatureUniquenessBinding
    });
    assert.equal(duplicate.status, 409);
    assert.match((await duplicate.json()).reason, /already reserved/i);
    const claimResponse = await restartedStub.fetch(
      "https://ledger-runtime.internal/__test/read-signature?signature=" + encodeURIComponent(signature)
    );
    const claim = await claimResponse.json();
    assert.equal(claim.orderId, "miniflare-persist-signature-order-001");
  } finally {
    if (first) {
      await first.dispose();
      first = undefined;
    }
  }
});

test("Miniflare SQLite rejects a tampered global signature claim without reassigning it", async t => {
  const mf = createRuntime("live-order-ledger-signature-tamper", {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  t.after(async () => mf.dispose());
  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("tampered-global-signature"));
  const signature = testSignature("b");
  const first = await send(stub, "/__test/submit", {
    orderId: "miniflare-tamper-signature-order-001",
    signature,
    settlementBinding: signatureUniquenessBinding
  });
  assert.equal(first.status, 200);
  const tampered = await send(stub, "/__test/tamper-signature", {
    signature,
    orderId: "miniflare-tamper-signature-order-002"
  });
  assert.equal(tampered.status, 200);
  const second = await send(stub, "/__test/submit", {
    orderId: "miniflare-tamper-signature-order-002",
    signature,
    settlementBinding: signatureUniquenessBinding
  });
  assert.equal(second.status, 409);
  assert.match((await second.json()).reason, /invalid/i);
});

test("rejects forged evidence before creating a durable reservation", async t => {
  const mf = createRuntime("live-order-ledger-runtime-forged-evidence", {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  t.after(async () => mf.dispose());

  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("forged-evidence-reservation"));
  const attestation = await createAttestation(binding);
  const forged = {
    ...attestation,
    payload: {
      ...attestation.payload,
      risk: { ...attestation.payload.risk, riskSource: "caller-supplied-risk" }
    }
  };

  const response = await send(stub, "/reserve-evidence", { binding, attestation: forged });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).ok, false);

  const stored = await stub.fetch(
    `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(binding.idempotencyKey)}`
  );
  assert.equal(await stored.json(), null);
});

test("Miniflare SQLite Durable Object fails closed when RPC reconciliation is not configured", async t => {
  const mf = createRuntime("live-order-ledger-runtime-no-rpc", {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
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
  const mf = createRuntime("live-order-ledger-runtime-reconciliation-race", {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret,
    LIVE_ORDER_RUNTIME_TEST_RECONCILER: "1"
  });
  t.after(async () => mf.dispose());

  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const id = namespace.idFromName("miniflare-runtime-reconciliation-race");
  const stub = namespace.get(id);
  const orderId = "miniflare-runtime-reconcile-race-0001";
  const signature = "z".repeat(87);
  const settlementBinding = {
    owner: "11111111111111111111111111111111",
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmountAtomic: "1000",
    minimumOutputAtomic: "2000",
  maxFeeLamports: "10000"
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

  const seeded = await send(stub, "/__test/seed", {
    orderId,
    entry: {
      requestHash: "a".repeat(64),
      record: uncertain.record,
      version: 4
    }
  });
  assert.equal(seeded.status, 200);

  const payload = { orderId, expectedVersion: 4 };
  const responses = await Promise.all([
    send(stub, "/reconcile", payload),
    send(stub, "/reconcile", payload)
  ]);
  const results = await Promise.all(responses.map(response => response.json()));

  const statsResponse = await stub.fetch("https://ledger-runtime.internal/__test/stats");
  const stats = await statsResponse.json();
  assert.equal(
    responses.filter(response => response.status === 200).length,
    1,
    JSON.stringify({ results, stats })
  );
  assert.equal(
    responses.filter(response => [400, 409, 429].includes(response.status)).length,
    1,
    JSON.stringify({ results, stats })
  );
  assert.equal(results.filter(result => result.ok === true).length, 1);
  assert.equal(stats.reconciliationCalls, 1);

  const storedResponse = await stub.fetch(
    `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
  );
  const stored = await storedResponse.json();
  assert.equal(stored.record.status, "failed");
  assert.equal(stored.record.reconciliationResult, "failed");
  assert.equal(stored.version, 5);
});


test("Miniflare SQLite Durable Object atomically reserves concurrent pending reconciliations once", async t => {
  const mf = createRuntime("live-order-ledger-runtime-pending-race", {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret,
    LIVE_ORDER_RUNTIME_TEST_RECONCILER: "pending"
  });
  t.after(async () => mf.dispose());

  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("miniflare-runtime-pending-race"));
  const orderId = "miniflare-runtime-pending-race-0001";
  const signature = testSignature("S");
  const settlementBinding = {
    owner: "11111111111111111111111111111111",
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmountAtomic: "1000",
    minimumOutputAtomic: "2000",
  maxFeeLamports: "10000"
  };
  const created = { orderId, status: "created", createdAt: Date.now() };
  const validated = transitionOrder(created, "validated");
  assert.equal(validated.ok, true);
  const submitted = transitionOrder(validated.record, "submitted", {
    signature,
    settlementBinding
  });
  assert.equal(submitted.ok, true);
  const uncertain = transitionOrder(submitted.record, "reconciliation_required");
  assert.equal(uncertain.ok, true);

  const seeded = await send(stub, "/__test/seed", {
    orderId,
    entry: {
      requestHash: "b".repeat(64),
      record: uncertain.record,
      version: 4
    }
  });
  assert.equal(seeded.status, 200);

  const responses = await Promise.all([
    send(stub, "/reconcile", { orderId, expectedVersion: 4 }),
    send(stub, "/reconcile", { orderId, expectedVersion: 4 })
  ]);
  const results = await Promise.all(responses.map(response => response.json()));
  assert.equal(responses.filter(response => response.status === 200).length, 1, JSON.stringify(results));
  assert.equal(responses.filter(response => response.status === 429).length, 1, JSON.stringify(results));
  assert.equal(results.filter(result => result.ok === true && result.reconciliation?.pending === true).length, 1);

  const statsResponse = await stub.fetch("https://ledger-runtime.internal/__test/stats");
  assert.equal((await statsResponse.json()).reconciliationCalls, 1);

  const storedResponse = await stub.fetch(
    `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
  );
  const stored = await storedResponse.json();
  assert.equal(stored.record.status, "reconciliation_required");
  assert.equal(stored.version, 4);
  assert.equal(stored.reconciliationAttemptCount, 1);
  assert.ok(Number.isSafeInteger(stored.lastReconciliationAttemptAt));
});


test("Miniflare SQLite Durable Object preserves pending reconciliation reservation across runtime restart", async t => {
  const persistencePath = fs.mkdtempSync(path.join(os.tmpdir(), "live-order-ledger-pending-restart-"));
  const runtimeName = "live-order-ledger-pending-restart";
  const orderId = "miniflare-pending-restart-0001";
  const signature = testSignature("U");
  const settlementBinding = {
    owner: "11111111111111111111111111111111",
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmountAtomic: "1000",
    minimumOutputAtomic: "2000",
  maxFeeLamports: "10000"
  };
  const created = { orderId, status: "created", createdAt: Date.now() };
  const validated = transitionOrder(created, "validated");
  assert.equal(validated.ok, true);
  const submitted = transitionOrder(validated.record, "submitted", { signature, settlementBinding });
  assert.equal(submitted.ok, true);
  const uncertain = transitionOrder(submitted.record, "reconciliation_required");
  assert.equal(uncertain.ok, true);

  let first;
  let restarted;
  t.after(async () => {
    if (first) await first.dispose();
    if (restarted) await restarted.dispose();
    fs.rmSync(persistencePath, { recursive: true, force: true });
  });

  try {
    first = createRuntime(runtimeName, { LIVE_ORDER_RUNTIME_TEST_RECONCILER: "pending" }, undefined, persistencePath);
    const namespace = await first.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const stub = namespace.get(namespace.idFromName("pending-restart-order"));
    const seeded = await send(stub, "/__test/seed", {
      orderId,
      entry: { requestHash: "c".repeat(64), record: uncertain.record, version: 4 }
    });
    assert.equal(seeded.status, 200);

    const initial = await send(stub, "/reconcile", { orderId, expectedVersion: 4 });
    assert.equal(initial.status, 200);
    const initialBody = await initial.json();
    assert.equal(initialBody.reconciliation.pending, true);
    const reservedResponse = await stub.fetch(
      `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
    );
    const reserved = await reservedResponse.json();
    assert.equal(reserved.reconciliationAttemptCount, 1);
    assert.ok(Number.isSafeInteger(reserved.lastReconciliationAttemptAt));

    await first.dispose();
    first = undefined;

    restarted = createRuntime(runtimeName, { LIVE_ORDER_RUNTIME_TEST_RECONCILER: "pending" }, undefined, persistencePath);
    const restartedNamespace = await restarted.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const restartedStub = restartedNamespace.get(restartedNamespace.idFromName("pending-restart-order"));
    const retried = await send(restartedStub, "/reconcile", { orderId, expectedVersion: 4 });
    assert.equal(retried.status, 429);
    assert.equal((await retried.json()).rateLimited, true);

    const statsResponse = await restartedStub.fetch("https://ledger-runtime.internal/__test/stats");
    assert.equal((await statsResponse.json()).reconciliationCalls, 0);
    const persistedResponse = await restartedStub.fetch(
      `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
    );
    const persisted = await persistedResponse.json();
    assert.equal(persisted.record.status, "reconciliation_required");
    assert.equal(persisted.version, 4);
    assert.equal(persisted.reconciliationAttemptCount, 1);
  } finally {
    if (first) {
      await first.dispose();
      first = undefined;
    }
  }
});

test("Miniflare SQLite Durable Object restores confirmed settlement proof after runtime restart", async t => {
  const persistencePath = fs.mkdtempSync(path.join(os.tmpdir(), "live-order-ledger-persistence-"));
  const runtimeName = "live-order-ledger-persistence-restart";
  const orderId = "miniflare-persist-settlement-0001";
  const signature = "z".repeat(87);
  const settlementBinding = {
    owner: "11111111111111111111111111111111",
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmountAtomic: "1000",
    minimumOutputAtomic: "2000",
  maxFeeLamports: "10000"
  };
  const confirmed = {
    orderId,
    status: "confirmed",
    createdAt: 1_800_000_000_000,
    signature,
    finalizedAt: 1_800_000_000_100,
    reconciledAt: 1_800_000_000_100,
    reconciliationResult: "confirmed",
    settlementBinding,
    settlementProof: {
      ok: true,
      mode: "finalized-swap-settlement-verification",
      evidenceClass: "provider-parsed-finalized-transaction-delta",
      attribution: "transaction metadata balance deltas; provider completeness is not cryptographically proven",
      execution: "not-authorized",
      signature,
      owner: settlementBinding.owner,
      slot: 99,
      inputMint: settlementBinding.inputMint,
      inputDebitAtomic: "1000",
      outputMint: settlementBinding.outputMint,
      outputCreditAtomic: "2500",
      feeLamports: 5000
    }
  };
  let first;
  let restarted;
  t.after(async () => {
    if (first) await first.dispose();
    if (restarted) await restarted.dispose();
    fs.rmSync(persistencePath, { recursive: true, force: true });
  });
  try {
    first = createRuntime(runtimeName, { LIVE_ORDER_RUNTIME_TEST_RECONCILER: "1" }, undefined, persistencePath);
    const namespace = await first.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const stub = namespace.get(namespace.idFromName("persistent-settlement-order"));
    const seeded = await send(stub, "/__test/seed", {
      orderId,
      entry: { requestHash: "a".repeat(64), record: confirmed, version: 5 }
    });
    assert.equal(seeded.status, 200);
    const beforeRestart = await stub.fetch(
      `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
    );
    assert.equal((await beforeRestart.json()).record.settlementProof.outputCreditAtomic, "2500");
    await first.dispose();
    first = undefined;

    restarted = createRuntime(runtimeName, { LIVE_ORDER_RUNTIME_TEST_RECONCILER: "1" }, undefined, persistencePath);
    const restoredNamespace = await restarted.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const restoredStub = restoredNamespace.get(restoredNamespace.idFromName("persistent-settlement-order"));
    const afterRestart = await restoredStub.fetch(
      `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
    );
    assert.equal(afterRestart.status, 200);
    const restored = await afterRestart.json();
    assert.equal(restored.record.status, "confirmed");
    assert.equal(restored.record.settlementProof.signature, signature);
    assert.equal(restored.record.settlementProof.slot, 99);
    assert.equal(restored.record.settlementProof.outputCreditAtomic, "2500");
    assert.equal(restored.version, 5);
  } finally {
    if (first) {
      await first.dispose();
      first = undefined;
    }
  }
});

test("Miniflare SQLite Durable Object leaves uncertain orders unchanged on RPC timeout", async t => {
  const mf = createRuntime("live-order-ledger-runtime-rpc-failure", {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret,
    LIVE_ORDER_RUNTIME_TEST_RECONCILER: "fail"
  });
  t.after(async () => mf.dispose());

  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const id = namespace.idFromName("miniflare-runtime-rpc-failure");
  const stub = namespace.get(id);
  const orderId = "miniflare-runtime-rpc-failure-0001";
  const signature = "z".repeat(87);
  const settlementBinding = {
    owner: "11111111111111111111111111111111",
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmountAtomic: "1000",
    minimumOutputAtomic: "2000",
  maxFeeLamports: "10000"
  };
  const created = { orderId, status: "created", createdAt: Date.now() };
  const validated = transitionOrder(created, "validated");
  assert.equal(validated.ok, true);
  const submitted = transitionOrder(validated.record, "submitted", {
    signature, settlementBinding
  });
  assert.equal(submitted.ok, true);
  const uncertain = transitionOrder(submitted.record, "reconciliation_required");
  assert.equal(uncertain.ok, true);

  const seeded = await send(stub, "/__test/seed", {
    orderId,
    entry: {
      requestHash: "b".repeat(64),
      record: uncertain.record,
      version: 4
    }
  });
  assert.equal(seeded.status, 200);

  const response = await send(stub, "/reconcile", {
    orderId,
    expectedVersion: 4
  });
  const body = await response.json();
  assert.equal(response.status, 400);
  assert.match(body.reason, /reconciliation failed/i);

  const storedResponse = await stub.fetch(
    `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
  );
  const stored = await storedResponse.json();
  assert.equal(stored.record.status, "reconciliation_required");
  assert.equal(stored.version, 4);
});


test("Miniflare SQLite Durable Object fails closed on corrupted persisted ledger records", async t => {
  const mf = createRuntime("live-order-ledger-runtime-corrupted-storage", {
    LIVE_ORDER_RUNTIME_TEST_RECONCILER: "1"
  });
  t.after(async () => mf.dispose());

  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const orderId = "miniflare-corrupted-storage-0001";
  const stub = namespace.get(namespace.idFromName("corrupted-persisted-order"));
  const corruptedEntry = {
    requestHash: "c".repeat(64),
    record: {
      orderId,
      status: "created",
      createdAt: Date.now(),
      untrustedNestedOverride: { status: "confirmed" }
    },
    version: 1
  };
  const seeded = await send(stub, "/__test/seed", { orderId, entry: corruptedEntry });
  assert.equal(seeded.status, 200);

  const response = await send(stub, "/reconcile", { orderId, expectedVersion: 1 });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /failed closed/i);

  const storedResponse = await stub.fetch(
    `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
  );
  const stored = await storedResponse.json();
  assert.deepEqual(stored, { ...corruptedEntry, integrity: stored.integrity });
  assert.equal(stored.integrity.version, 1);
  assert.match(stored.integrity.mac, /^[a-f0-9]{64}$/);

  const statsResponse = await stub.fetch("https://ledger-runtime.internal/__test/stats");
  assert.equal((await statsResponse.json()).reconciliationCalls, 0);
});

test("Miniflare SQLite Durable Object atomically recovers after a settlement transaction abort", async t => {
  const mf = createRuntime("live-order-ledger-runtime-atomic-recovery", {
    LIVE_ORDER_RUNTIME_TEST_RECONCILER: "atomic-fail-once"
  });
  t.after(async () => mf.dispose());

  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const orderId = "miniflare-atomic-recovery-0001";
  const signature = "z".repeat(87);
  const settlementBinding = {
    owner: "11111111111111111111111111111111",
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmountAtomic: "1000",
    minimumOutputAtomic: "2000",
  maxFeeLamports: "10000"
  };
  const created = { orderId, status: "created", createdAt: Date.now() };
  const validated = transitionOrder(created, "validated");
  assert.equal(validated.ok, true);
  const submitted = transitionOrder(validated.record, "submitted", {
    signature,
    settlementBinding
  });
  assert.equal(submitted.ok, true);
  const uncertain = transitionOrder(submitted.record, "reconciliation_required");
  assert.equal(uncertain.ok, true);

  const stub = namespace.get(namespace.idFromName("atomic-recovery-order"));
  const seeded = await send(stub, "/__test/seed", {
    orderId,
    entry: {
      requestHash: "d".repeat(64),
      record: uncertain.record,
      version: 4
    }
  });
  assert.equal(seeded.status, 200);

  const payload = { orderId, expectedVersion: 4 };
  const aborted = await send(stub, "/reconcile", payload);
  assert.equal(aborted.status, 503);
  assert.match((await aborted.json()).error, /failed closed/i);

  const afterAbortResponse = await stub.fetch(
    `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
  );
  const afterAbort = await afterAbortResponse.json();
  assert.equal(afterAbort.record.status, "reconciliation_required");
  assert.equal(afterAbort.record.reconciliationResult, undefined);
  assert.equal(afterAbort.record.settlementProof, undefined);
  assert.equal(afterAbort.version, 4);

  const recovered = await send(stub, "/reconcile", payload);
  assert.equal(recovered.status, 200);
  const recoveredBody = await recovered.json();
  assert.equal(recoveredBody.reconciliation.record.status, "failed");
  assert.equal(recoveredBody.reconciliation.version, 5);

  const finalResponse = await stub.fetch(
    `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
  );
  const finalEntry = await finalResponse.json();
  assert.equal(finalEntry.record.status, "failed");
  assert.equal(finalEntry.record.reconciliationResult, "failed");
  assert.equal(finalEntry.version, 5);

  const statsResponse = await stub.fetch("https://ledger-runtime.internal/__test/stats");
  assert.equal((await statsResponse.json()).reconciliationCalls, 2);
});


test("Miniflare SQLite Durable Object rejects corrupted ledger records after runtime restart", async t => {
  const persistencePath = fs.mkdtempSync(path.join(os.tmpdir(), "live-order-ledger-corrupt-restart-"));
  const runtimeName = "live-order-ledger-corrupt-restart";
  const orderId = "miniflare-corrupt-restart-0001";
  let first;
  let restarted;
  t.after(async () => {
    if (first) await first.dispose();
    if (restarted) await restarted.dispose();
    fs.rmSync(persistencePath, { recursive: true, force: true });
  });

  try {
    first = createRuntime(runtimeName, { LIVE_ORDER_RUNTIME_TEST_RECONCILER: "1" }, undefined, persistencePath);
    const namespace = await first.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const stub = namespace.get(namespace.idFromName("corrupted-restart-order"));
    const corruptedEntry = {
      requestHash: "e".repeat(64),
      record: {
        orderId,
        status: "created",
        createdAt: Date.now(),
        forgedSettlement: { status: "confirmed", execution: "authorized" }
      },
      version: 1
    };
    const seeded = await send(stub, "/__test/seed", { orderId, entry: corruptedEntry });
    assert.equal(seeded.status, 200);
    await first.dispose();
    first = undefined;

    restarted = createRuntime(runtimeName, { LIVE_ORDER_RUNTIME_TEST_RECONCILER: "1" }, undefined, persistencePath);
    const restoredNamespace = await restarted.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const restoredStub = restoredNamespace.get(restoredNamespace.idFromName("corrupted-restart-order"));
    const response = await send(restoredStub, "/reconcile", { orderId, expectedVersion: 1 });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /failed closed/i);

    const storedResponse = await restoredStub.fetch(
      `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
    );
    const restoredEntry = await storedResponse.json();
    assert.deepEqual(restoredEntry, { ...corruptedEntry, integrity: restoredEntry.integrity });
    assert.equal(restoredEntry.integrity.version, 1);
    assert.match(restoredEntry.integrity.mac, /^[a-f0-9]{64}$/);
    const statsResponse = await restoredStub.fetch("https://ledger-runtime.internal/__test/stats");
    assert.equal((await statsResponse.json()).reconciliationCalls, 0);
  } finally {
    if (first) {
      await first.dispose();
      first = undefined;
    }
  }
});

test("Miniflare SQLite Durable Object recovers an aborted atomic settlement commit after runtime restart", async t => {
  const persistencePath = fs.mkdtempSync(path.join(os.tmpdir(), "live-order-ledger-atomic-restart-"));
  const runtimeName = "live-order-ledger-atomic-restart";
  const orderId = "miniflare-atomic-restart-0001";
  const signature = "z".repeat(87);
  const settlementBinding = {
    owner: "11111111111111111111111111111111",
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmountAtomic: "1000",
    minimumOutputAtomic: "2000",
  maxFeeLamports: "10000"
  };
  const created = { orderId, status: "created", createdAt: Date.now() };
  const validated = transitionOrder(created, "validated");
  assert.equal(validated.ok, true);
  const submitted = transitionOrder(validated.record, "submitted", { signature, settlementBinding });
  assert.equal(submitted.ok, true);
  const uncertain = transitionOrder(submitted.record, "reconciliation_required");
  assert.equal(uncertain.ok, true);

  let first;
  let restarted;
  t.after(async () => {
    if (first) await first.dispose();
    if (restarted) await restarted.dispose();
    fs.rmSync(persistencePath, { recursive: true, force: true });
  });

  try {
    first = createRuntime(runtimeName, { LIVE_ORDER_RUNTIME_TEST_RECONCILER: "atomic-fail-once" }, undefined, persistencePath);
    const namespace = await first.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const stub = namespace.get(namespace.idFromName("atomic-restart-order"));
    const seeded = await send(stub, "/__test/seed", {
      orderId,
      entry: { requestHash: "f".repeat(64), record: uncertain.record, version: 4 }
    });
    assert.equal(seeded.status, 200);

    const aborted = await send(stub, "/reconcile", { orderId, expectedVersion: 4 });
    assert.equal(aborted.status, 503);
    assert.match((await aborted.json()).error, /failed closed/i);
    const afterAbortResponse = await stub.fetch(
      `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
    );
    const afterAbort = await afterAbortResponse.json();
    assert.equal(afterAbort.record.status, "reconciliation_required");
    assert.equal(afterAbort.record.reconciliationResult, undefined);
    assert.equal(afterAbort.record.settlementProof, undefined);
    assert.equal(afterAbort.version, 4);

    await first.dispose();
    first = undefined;

    restarted = createRuntime(runtimeName, { LIVE_ORDER_RUNTIME_TEST_RECONCILER: "atomic-recovery" }, undefined, persistencePath);
    const restartedNamespace = await restarted.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const restartedStub = restartedNamespace.get(restartedNamespace.idFromName("atomic-restart-order"));
    const recovered = await send(restartedStub, "/reconcile", { orderId, expectedVersion: 4 });
    assert.equal(recovered.status, 200);
    const recoveredBody = await recovered.json();
    assert.equal(recoveredBody.reconciliation.record.status, "failed");
    assert.equal(recoveredBody.reconciliation.version, 5);

    const finalResponse = await restartedStub.fetch(
      `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
    );
    const finalEntry = await finalResponse.json();
    assert.equal(finalEntry.record.status, "failed");
    assert.equal(finalEntry.record.reconciliationResult, "failed");
    assert.equal(finalEntry.version, 5);
    const statsResponse = await restartedStub.fetch("https://ledger-runtime.internal/__test/stats");
    assert.equal((await statsResponse.json()).reconciliationCalls, 1);
  } finally {
    if (first) {
      await first.dispose();
      first = undefined;
    }
  }
});


test("Miniflare SQLite Durable Object rejects tampered confirmed settlement proof after restart", async t => {
  const persistencePath = fs.mkdtempSync(path.join(os.tmpdir(), "live-order-ledger-proof-tamper-"));
  const runtimeName = "live-order-ledger-proof-tamper";
  const orderId = "miniflare-proof-tamper-0001";
  const signature = "z".repeat(87);
  const settlementBinding = {
    owner: "11111111111111111111111111111111",
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmountAtomic: "1000",
    minimumOutputAtomic: "2000",
  maxFeeLamports: "10000"
  };
  const confirmed = {
    orderId,
    status: "confirmed",
    createdAt: 1_800_000_000_000,
    signature,
    finalizedAt: 1_800_000_000_100,
    reconciledAt: 1_800_000_000_100,
    reconciliationResult: "confirmed",
    settlementBinding,
    settlementProof: {
      ok: true,
      mode: "finalized-swap-settlement-verification",
      evidenceClass: "provider-parsed-finalized-transaction-delta",
      attribution: "transaction metadata balance deltas; provider completeness is not cryptographically proven",
      execution: "not-authorized",
      signature,
      owner: settlementBinding.owner,
      slot: 99,
      inputMint: settlementBinding.inputMint,
      inputDebitAtomic: "1000",
      outputMint: settlementBinding.outputMint,
      outputCreditAtomic: "2500",
      feeLamports: 5000
    }
  };
  const authenticatedOriginal = await sealLedgerEntry({
    requestHash: "9".repeat(64),
    record: confirmed,
    version: 5
  }, secret);
  const tampered = {
    requestHash: "9".repeat(64),
    record: {
      ...confirmed,
      settlementProof: { ...confirmed.settlementProof, outputCreditAtomic: "1999" }
    },
    version: 5,
    integrity: authenticatedOriginal.integrity
  };
  let first;
  let restarted;
  t.after(async () => {
    if (first) await first.dispose();
    if (restarted) await restarted.dispose();
    fs.rmSync(persistencePath, { recursive: true, force: true });
  });

  try {
    first = createRuntime(runtimeName, { LIVE_ORDER_RUNTIME_TEST_RECONCILER: "1" }, undefined, persistencePath);
    const namespace = await first.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const stub = namespace.get(namespace.idFromName("tampered-confirmed-proof"));
    const seeded = await send(stub, "/__test/seed", { orderId, entry: tampered });
    assert.equal(seeded.status, 200);
    await first.dispose();
    first = undefined;

    restarted = createRuntime(runtimeName, { LIVE_ORDER_RUNTIME_TEST_RECONCILER: "1" }, undefined, persistencePath);
    const restoredNamespace = await restarted.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const restoredStub = restoredNamespace.get(restoredNamespace.idFromName("tampered-confirmed-proof"));
    const response = await send(restoredStub, "/reconcile", { orderId, expectedVersion: 5 });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /failed closed/i);

    const storedResponse = await restoredStub.fetch(
      `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
    );
    assert.deepEqual(await storedResponse.json(), tampered);
    const statsResponse = await restoredStub.fetch("https://ledger-runtime.internal/__test/stats");
    assert.equal((await statsResponse.json()).reconciliationCalls, 0);
  } finally {
    if (first) {
      await first.dispose();
      first = undefined;
    }
  }
});


test("Miniflare SQLite Durable Object preserves a reserved reconciliation attempt across RPC failure and runtime restart", async t => {
  const persistencePath = fs.mkdtempSync(path.join(os.tmpdir(), "live-order-ledger-rpc-restart-"));
  const runtimeName = "live-order-ledger-rpc-restart";
  const orderId = "miniflare-rpc-restart-0001";
  const signature = "z".repeat(87);
  const settlementBinding = {
    owner: "11111111111111111111111111111111",
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmountAtomic: "1000",
    minimumOutputAtomic: "2000",
  maxFeeLamports: "10000"
  };
  const created = { orderId, status: "created", createdAt: Date.now() };
  const validated = transitionOrder(created, "validated");
  assert.equal(validated.ok, true);
  const submitted = transitionOrder(validated.record, "submitted", {
    signature,
    settlementBinding
  });
  assert.equal(submitted.ok, true);
  const uncertain = transitionOrder(submitted.record, "reconciliation_required");
  assert.equal(uncertain.ok, true);

  let first;
  let restarted;
  t.after(async () => {
    if (first) await first.dispose();
    if (restarted) await restarted.dispose();
    fs.rmSync(persistencePath, { recursive: true, force: true });
  });

  try {
    first = createRuntime(runtimeName, {
      LIVE_ORDER_RUNTIME_TEST_RECONCILER: "fail"
    }, undefined, persistencePath);
    const namespace = await first.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const stub = namespace.get(namespace.idFromName("rpc-failure-restart-order"));
    const seeded = await send(stub, "/__test/seed", {
      orderId,
      entry: {
        requestHash: "9".repeat(64),
        record: uncertain.record,
        version: 4
      }
    });
    assert.equal(seeded.status, 200);

    const failed = await send(stub, "/reconcile", { orderId, expectedVersion: 4 });
    assert.equal(failed.status, 400);
    assert.match((await failed.json()).reason, /reconciliation failed/i);

    const afterFailureResponse = await stub.fetch(
      `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
    );
    const afterFailure = await afterFailureResponse.json();
    assert.equal(afterFailure.record.status, "reconciliation_required");
    assert.equal(afterFailure.version, 4);
    assert.ok(Number.isSafeInteger(afterFailure.lastReconciliationAttemptAt));
    const reservedAt = afterFailure.lastReconciliationAttemptAt;

    await first.dispose();
    first = undefined;

    restarted = createRuntime(runtimeName, {
      LIVE_ORDER_RUNTIME_TEST_RECONCILER: "atomic-recovery"
    }, undefined, persistencePath);
    const restoredNamespace = await restarted.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const restoredStub = restoredNamespace.get(restoredNamespace.idFromName("rpc-failure-restart-order"));
    const restoredResponse = await restoredStub.fetch(
      `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
    );
    const restored = await restoredResponse.json();
    assert.equal(restored.record.status, "reconciliation_required");
    assert.equal(restored.version, 4);
    assert.equal(restored.lastReconciliationAttemptAt, reservedAt);

    const recovered = await send(restoredStub, "/reconcile", { orderId, expectedVersion: 4 });
    assert.equal(recovered.status, 200);
    const recoveredBody = await recovered.json();
    assert.equal(recoveredBody.reconciliation.record.status, "failed");
    assert.equal(recoveredBody.reconciliation.version, 5);

    const finalResponse = await restoredStub.fetch(
      `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
    );
    const finalEntry = await finalResponse.json();
    assert.equal(finalEntry.record.status, "failed");
    assert.equal(finalEntry.record.reconciliationResult, "failed");
    assert.equal(finalEntry.version, 5);
    assert.ok(Number.isSafeInteger(finalEntry.lastReconciliationAttemptAt));
    assert.ok(finalEntry.lastReconciliationAttemptAt > reservedAt);
  } finally {
    if (first) {
      await first.dispose();
      first = undefined;
    }
  }
});


test("Miniflare SQLite Durable Object preserves pending reconciliation cooldown across runtime restart", async t => {
  const persistencePath = fs.mkdtempSync(path.join(os.tmpdir(), "live-order-ledger-pending-restart-"));
  const runtimeName = "live-order-ledger-pending-restart";
  const orderId = "miniflare-pending-restart-0001";
  const signature = testSignature("S");
  const settlementBinding = {
    owner: "11111111111111111111111111111111",
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmountAtomic: "1000",
    minimumOutputAtomic: "2000",
  maxFeeLamports: "10000"
  };
  const created = { orderId, status: "created", createdAt: Date.now() };
  const validated = transitionOrder(created, "validated");
  assert.equal(validated.ok, true);
  const submitted = transitionOrder(validated.record, "submitted", {
    signature,
    settlementBinding
  });
  assert.equal(submitted.ok, true);
  const uncertain = transitionOrder(submitted.record, "reconciliation_required");
  assert.equal(uncertain.ok, true);

  let first;
  let restarted;
  t.after(async () => {
    if (first) await first.dispose();
    if (restarted) await restarted.dispose();
    fs.rmSync(persistencePath, { recursive: true, force: true });
  });

  try {
    first = createRuntime(runtimeName, {
      LIVE_ORDER_RUNTIME_TEST_RECONCILER: "pending"
    }, undefined, persistencePath);
    const namespace = await first.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const stub = namespace.get(namespace.idFromName("pending-restart-order"));
    const seeded = await send(stub, "/__test/seed", {
      orderId,
      entry: {
        requestHash: "8".repeat(64),
        record: uncertain.record,
        version: 4
      }
    });
    assert.equal(seeded.status, 200);

    const pending = await send(stub, "/reconcile", { orderId, expectedVersion: 4 });
    assert.equal(pending.status, 200);
    const pendingBody = await pending.json();
    assert.equal(pendingBody.reconciliation.pending, true);
    assert.equal(pendingBody.reconciliation.version, 4);

    const beforeRestartResponse = await stub.fetch(
      `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
    );
    const beforeRestart = await beforeRestartResponse.json();
    assert.equal(beforeRestart.record.status, "reconciliation_required");
    assert.equal(beforeRestart.version, 4);
    assert.ok(Number.isSafeInteger(beforeRestart.lastReconciliationAttemptAt));
    assert.equal(beforeRestart.reconciliationAttemptCount, 1);
    const reservedAt = beforeRestart.lastReconciliationAttemptAt;

    await first.dispose();
    first = undefined;

    restarted = createRuntime(runtimeName, {
      LIVE_ORDER_RUNTIME_TEST_RECONCILER: "pending"
    }, undefined, persistencePath);
    const restoredNamespace = await restarted.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const restoredStub = restoredNamespace.get(restoredNamespace.idFromName("pending-restart-order"));

    const throttled = await send(restoredStub, "/reconcile", { orderId, expectedVersion: 4 });
    assert.equal(throttled.status, 429);
    assert.match((await throttled.json()).reason, /rate limited/i);

    const afterRestartResponse = await restoredStub.fetch(
      `https://ledger-runtime.internal/__test/read?orderId=${encodeURIComponent(orderId)}`
    );
    const afterRestart = await afterRestartResponse.json();
    assert.equal(afterRestart.record.status, "reconciliation_required");
    assert.equal(afterRestart.version, 4);
    assert.equal(afterRestart.lastReconciliationAttemptAt, reservedAt);
  } finally {
    if (first) {
      await first.dispose();
      first = undefined;
    }
  }
});


test("Miniflare SQLite atomically reserves an order and budget once under concurrent duplicate requests", async t => {
  const mf = createRuntime("live-order-budget-coordinator-runtime", {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  t.after(async () => mf.dispose());

  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("sqlite-order-budget-coordinator"));
  const orderId = "miniflare-order-budget-coordinator-0001";
  await seedRuntimeWalletProof(stub);
  const payload = {
    record: {
      orderId, status: "created", createdAt: Date.now(),
      settlementBinding: coordinatorSettlementBinding
    },
    requestHash: "c".repeat(64),
    budget: {
      reservationId: orderId,
      amountLamports: "100000000",
      feeLamports: "1000000",
      maxOrderLamports: "200000000",
      maxDailyLamports: "500000000",
      maxOpenPositions: 2,
      owner: coordinatorOwner,
      sessionBinding: coordinatorSessionBinding
    }
  };

  const responses = await Promise.all([
    send(stub, "/__test/order-budget-reserve", payload),
    send(stub, "/__test/order-budget-reserve", payload)
  ]);
  const results = await Promise.all(responses.map(response => response.json()));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 200]);
  assert.deepEqual(results.map(result => result.duplicate).sort(), [false, true]);
  assert.ok(results.every(result => result.execution === "not-authorized"));

  const storedResponse = await stub.fetch(
    "https://ledger-runtime.internal/__test/order-budget-read?orderId=" + encodeURIComponent(orderId)
  );
  const stored = await storedResponse.json();
  assert.ok(stored.order);
  assert.ok(stored.reservation);
  assert.ok(stored.budgetState);
});

test("Miniflare SQLite rolls back the budget reservation when order creation fails", async t => {
  const mf = createRuntime("live-order-budget-coordinator-rollback", {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: secret
  });
  t.after(async () => mf.dispose());

  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("sqlite-order-budget-coordinator-rollback"));
  const orderId = "miniflare-order-budget-rollback-0001";
  await seedRuntimeWalletProof(stub);
  const response = await send(stub, "/__test/order-budget-reserve", {
    record: {
      orderId, status: "submitted", createdAt: Date.now(),
      settlementBinding: coordinatorSettlementBinding
    },
    requestHash: "d".repeat(64),
    budget: {
      reservationId: orderId,
      amountLamports: "100000000",
      feeLamports: "1000000",
      maxOrderLamports: "200000000",
      maxDailyLamports: "500000000",
      maxOpenPositions: 2,
      owner: coordinatorOwner,
      sessionBinding: coordinatorSessionBinding
    }
  });
  assert.equal(response.status, 503);

  const storedResponse = await stub.fetch(
    "https://ledger-runtime.internal/__test/order-budget-read?orderId=" + encodeURIComponent(orderId)
  );
  const stored = await storedResponse.json();
  assert.equal(stored.order, null);
  assert.equal(stored.reservation, null);
  assert.equal(stored.budgetState, null);
});


test("Miniflare SQLite atomically releases the budget with a failed order and preserves both after restart", async t => {
  const persistencePath = fs.mkdtempSync(path.join(os.tmpdir(), "live-order-budget-terminal-"));
  const runtimeName = "live-order-budget-terminal-atomic";
  const orderId = "miniflare-budget-terminal-failed-001";
  const signature = testSignature("R");
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const owner = "11111111111111111111111111111111";
  const sessionBinding = "a".repeat(64);
  const settlementBinding = {
    owner,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmountAtomic: "1000",
    minimumOutputAtomic: "2000",
    maxFeeLamports: "10000"
  };
  const record = {
    orderId,
    status: "reconciliation_required",
    createdAt: now,
    signature,
    settlementBinding
  };
  let first;
  let restarted;
  t.after(async () => {
    if (first) await first.dispose();
    if (restarted) await restarted.dispose();
    fs.rmSync(persistencePath, { recursive: true, force: true });
  });

  try {
    first = createRuntime(runtimeName, {
      LIVE_ORDER_RUNTIME_TEST_RECONCILER: "atomic-budget-fail"
    }, undefined, persistencePath);
    const namespace = await first.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const stub = namespace.get(namespace.idFromName("atomic-budget-failed-order"));
    const seededOrder = await send(stub, "/__test/seed", {
      orderId,
      entry: { requestHash: "b".repeat(64), record, version: 4 }
    });
    assert.equal(seededOrder.status, 200);
    const seededBudget = await send(stub, "/__test/seed-budget", {
      orderId,
      reservation: {
        id: orderId, day, amountLamports: "100000000", feeLamports: "5000",
        totalLamports: "100005000", owner, sessionBinding,
        expiresAt: now + 60_000, status: "reserved"
      },
      state: {
        day, committedLamports: "0", reservedLamports: "100005000",
        openPositions: 0, reservedPositions: 1, version: 1
      }
    });
    assert.equal(seededBudget.status, 200);

    const response = await send(stub, "/reconcile", { orderId, expectedVersion: 4 });
    assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
    const result = await response.json();
    assert.equal(result.reconciliation.record.status, "failed");
    assert.equal(result.reconciliation.record.reconciliationResult, "failed");

    const beforeRestartResponse = await stub.fetch(
      "https://ledger-runtime.internal/__test/order-budget-read?orderId=" + encodeURIComponent(orderId)
    );
    const beforeRestart = await beforeRestartResponse.json();
    assert.equal(beforeRestart.order.record.status, "failed");
    assert.equal(beforeRestart.order.version, 5);
    assert.equal(beforeRestart.reservation.status, "released");
    assert.equal(beforeRestart.budgetState.reservedLamports, "0");
    assert.equal(beforeRestart.budgetState.reservedPositions, 0);
    assert.equal(beforeRestart.budgetState.openPositions, 0);

    await first.dispose();
    first = undefined;
    restarted = createRuntime(runtimeName, {
      LIVE_ORDER_RUNTIME_TEST_RECONCILER: "atomic-budget-fail"
    }, undefined, persistencePath);
    const restoredNamespace = await restarted.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const restoredStub = restoredNamespace.get(restoredNamespace.idFromName("atomic-budget-failed-order"));
    const afterRestartResponse = await restoredStub.fetch(
      "https://ledger-runtime.internal/__test/order-budget-read?orderId=" + encodeURIComponent(orderId)
    );
    const afterRestart = await afterRestartResponse.json();
    assert.equal(afterRestart.order.record.status, "failed");
    assert.equal(afterRestart.reservation.status, "released");
    assert.equal(afterRestart.budgetState.reservedLamports, "0");
    assert.equal(afterRestart.budgetState.reservedPositions, 0);
  } finally {
    if (first) {
      await first.dispose();
      first = undefined;
    }
  }
});

test("Miniflare SQLite refuses terminal order reconciliation when its budget reservation is missing", async t => {
  const mf = createRuntime("live-order-budget-terminal-missing", {
    LIVE_ORDER_RUNTIME_TEST_RECONCILER: "atomic-budget-fail"
  });
  t.after(async () => mf.dispose());
  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("missing-budget-terminal-order"));
  const orderId = "miniflare-budget-terminal-missing-001";
  const signature = testSignature("Q");
  const settlementBinding = {
    owner: "11111111111111111111111111111111",
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmountAtomic: "1000",
    minimumOutputAtomic: "2000",
    maxFeeLamports: "10000"
  };
  const record = {
    orderId, status: "reconciliation_required", createdAt: Date.now(),
    signature, settlementBinding
  };
  const seeded = await send(stub, "/__test/seed", {
    orderId, entry: { requestHash: "c".repeat(64), record, version: 4 }
  });
  assert.equal(seeded.status, 200);
  const response = await send(stub, "/reconcile", { orderId, expectedVersion: 4 });
  assert.equal(response.status, 400);
  assert.match((await response.json()).reason, /atomic order\/budget settlement failed.*not found/i);
  const storedResponse = await stub.fetch(
    "https://ledger-runtime.internal/__test/read?orderId=" + encodeURIComponent(orderId)
  );
  const stored = await storedResponse.json();
  assert.equal(stored.record.status, "reconciliation_required");
  assert.equal(stored.version, 4);
});


test("Miniflare SQLite atomically commits finalized settlement and budget, preserving both after restart", async t => {
  const persistencePath = fs.mkdtempSync(path.join(os.tmpdir(), "live-order-budget-confirmed-"));
  const runtimeName = "live-order-budget-confirmed-atomic";
  const orderId = "miniflare-budget-terminal-confirmed-001";
  const signature = testSignature("2");
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const owner = "11111111111111111111111111111111";
  const sessionBinding = "c".repeat(64);
  const settlementBinding = {
    owner,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmountAtomic: "1000",
    minimumOutputAtomic: "2000",
    maxFeeLamports: "10000"
  };
  const record = {
    orderId, status: "reconciliation_required", createdAt: now,
    signature, settlementBinding
  };
  let first;
  let restarted;
  t.after(async () => {
    if (first) await first.dispose();
    if (restarted) await restarted.dispose();
    fs.rmSync(persistencePath, { recursive: true, force: true });
  });

  try {
    first = createRuntime(runtimeName, {
      LIVE_ORDER_RUNTIME_TEST_RECONCILER: "atomic-budget-confirmed"
    }, undefined, persistencePath);
    const namespace = await first.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const stub = namespace.get(namespace.idFromName("atomic-budget-confirmed-order"));
    const seededOrder = await send(stub, "/__test/seed", {
      orderId, entry: { requestHash: "d".repeat(64), record, version: 4 }
    });
    assert.equal(seededOrder.status, 200);
    const seededBudget = await send(stub, "/__test/seed-budget", {
      orderId,
      reservation: {
        id: orderId, day, amountLamports: "100000000", feeLamports: "5000",
        totalLamports: "100005000", owner, sessionBinding,
        expiresAt: now + 60_000, status: "reserved"
      },
      state: {
        day, committedLamports: "0", reservedLamports: "100005000",
        openPositions: 0, reservedPositions: 1, version: 1
      }
    });
    assert.equal(seededBudget.status, 200);

    const response = await send(stub, "/reconcile", { orderId, expectedVersion: 4 });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.reconciliation.record.status, "confirmed");
    assert.equal(result.reconciliation.record.settlementProof.feeLamports, 5000);

    const beforeRestartResponse = await stub.fetch(
      "https://ledger-runtime.internal/__test/order-budget-read?orderId=" + encodeURIComponent(orderId)
    );
    const beforeRestart = await beforeRestartResponse.json();
    assert.equal(beforeRestart.order.record.status, "confirmed");
    assert.equal(beforeRestart.order.version, 5);
    assert.equal(beforeRestart.reservation.status, "committed");
    assert.equal(beforeRestart.budgetState.reservedLamports, "0");
    assert.equal(beforeRestart.budgetState.committedLamports, "100005000");
    assert.equal(beforeRestart.budgetState.reservedPositions, 0);
    assert.equal(beforeRestart.budgetState.openPositions, 1);

    await first.dispose();
    first = undefined;
    restarted = createRuntime(runtimeName, {
      LIVE_ORDER_RUNTIME_TEST_RECONCILER: "atomic-budget-confirmed"
    }, undefined, persistencePath);
    const restoredNamespace = await restarted.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const restoredStub = restoredNamespace.get(restoredNamespace.idFromName("atomic-budget-confirmed-order"));
    const afterRestartResponse = await restoredStub.fetch(
      "https://ledger-runtime.internal/__test/order-budget-read?orderId=" + encodeURIComponent(orderId)
    );
    const afterRestart = await afterRestartResponse.json();
    assert.equal(afterRestart.order.record.status, "confirmed");
    assert.equal(afterRestart.reservation.status, "committed");
    assert.equal(afterRestart.budgetState.committedLamports, "100005000");
    assert.equal(afterRestart.budgetState.openPositions, 1);
  } finally {
    if (first) {
      await first.dispose();
      first = undefined;
    }
  }
});


test("Miniflare SQLite rolls back both budget and order when the terminal order write aborts", async t => {
  const mf = createRuntime("live-order-budget-terminal-rollback", {
    LIVE_ORDER_RUNTIME_TEST_RECONCILER: "atomic-budget-abort-order-write"
  });
  t.after(async () => mf.dispose());
  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("atomic-budget-terminal-rollback"));
  const orderId = "miniflare-budget-terminal-rollback-001";
  const signature = testSignature("T");
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const owner = "11111111111111111111111111111111";
  const sessionBinding = "e".repeat(64);
  const settlementBinding = {
    owner,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmountAtomic: "1000",
    minimumOutputAtomic: "2000",
    maxFeeLamports: "10000"
  };
  const record = {
    orderId, status: "reconciliation_required", createdAt: now,
    signature, settlementBinding
  };
  const seededOrder = await send(stub, "/__test/seed", {
    orderId, entry: { requestHash: "e".repeat(64), record, version: 4 }
  });
  assert.equal(seededOrder.status, 200);
  const seededBudget = await send(stub, "/__test/seed-budget", {
    orderId,
    reservation: {
      id: orderId, day, amountLamports: "100000000", feeLamports: "5000",
      totalLamports: "100005000", owner, sessionBinding,
      expiresAt: now + 60_000, status: "reserved"
    },
    state: {
      day, committedLamports: "0", reservedLamports: "100005000",
      openPositions: 0, reservedPositions: 1, version: 1
    }
  });
  assert.equal(seededBudget.status, 200);

  const response = await send(stub, "/reconcile", { orderId, expectedVersion: 4 });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /failed closed/i);

  const storedResponse = await stub.fetch(
    "https://ledger-runtime.internal/__test/order-budget-read?orderId=" + encodeURIComponent(orderId)
  );
  const stored = await storedResponse.json();
  assert.equal(stored.order.record.status, "reconciliation_required");
  assert.equal(stored.order.version, 4);
  assert.equal(stored.reservation.status, "reserved");
  assert.equal(stored.budgetState.reservedLamports, "100005000");
  assert.equal(stored.budgetState.reservedPositions, 1);
  assert.equal(stored.budgetState.committedLamports, "0");
});

test("Miniflare SQLite recovers only expired unsubmitted reservations atomically across concurrent requests and restart", async t => {
  const persistencePath = fs.mkdtempSync(path.join(os.tmpdir(), "live-order-budget-expiry-restart-"));
  const runtimeName = "live-order-budget-expiry-restart";
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const oldId = "miniflare-budget-expiry-old-0001";
  const newId = "miniflare-budget-expiry-new-0002";
  let first;
  let restarted;
  t.after(async () => {
    if (first) await first.dispose();
    if (restarted) await restarted.dispose();
    fs.rmSync(persistencePath, { recursive: true, force: true });
  });
  try {
    first = createRuntime(runtimeName, {}, undefined, persistencePath);
    const namespace = await first.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const stub = namespace.get(namespace.idFromName("budget-expiry-selective-recovery"));
    for (const orderId of [oldId, newId]) {
      const seeded = await send(stub, "/__test/seed", {
        orderId, entry: { requestHash: "a".repeat(64), version: 1, record: {
          orderId, status: "created", createdAt: now, settlementBinding: coordinatorSettlementBinding
        } }
      });
      assert.equal(seeded.status, 200);
    }
    const state = { day, committedLamports: "0", reservedLamports: "202000000", openPositions: 0, reservedPositions: 2, version: 1 };
    const oldReservation = { id: oldId, day, amountLamports: "100000000", feeLamports: "1000000", totalLamports: "101000000", owner: coordinatorOwner, sessionBinding: coordinatorSessionBinding, expiresAt: now - 1, status: "reserved" };
    const newReservation = { ...oldReservation, id: newId, expiresAt: now + 60_000 };
    assert.equal((await send(stub, "/__test/seed-budget", { orderId: oldId, reservation: oldReservation, state })).status, 200);
    assert.equal((await send(stub, "/__test/seed-budget", { orderId: newId, reservation: newReservation, state })).status, 200);

    const responses = await Promise.all([
      send(stub, "/__test/order-budget-recover", {}),
      send(stub, "/__test/order-budget-recover", {})
    ]);
    const results = await Promise.all(responses.map(response => response.json()));
    assert.ok(responses.every(response => response.status === 200), JSON.stringify(results));
    assert.equal(results.reduce((sum, result) => sum + result.expired, 0), 1);

    const oldState = await (await stub.fetch("https://ledger-runtime.internal/__test/order-budget-read?orderId=" + encodeURIComponent(oldId))).json();
    const newState = await (await stub.fetch("https://ledger-runtime.internal/__test/order-budget-read?orderId=" + encodeURIComponent(newId))).json();
    assert.equal(oldState.order.record.status, "rejected");
    assert.equal(oldState.reservation.status, "expired");
    assert.equal(newState.order.record.status, "created");
    assert.equal(newState.reservation.status, "reserved");
    assert.equal(oldState.budgetState.reservedLamports, "101000000");
    assert.equal(oldState.budgetState.reservedPositions, 1);

    await first.dispose();
    first = undefined;
    restarted = createRuntime(runtimeName, {}, undefined, persistencePath);
    const restoredNamespace = await restarted.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
    const restoredStub = restoredNamespace.get(restoredNamespace.idFromName("budget-expiry-selective-recovery"));
    const restored = await (await restoredStub.fetch("https://ledger-runtime.internal/__test/order-budget-read?orderId=" + encodeURIComponent(oldId))).json();
    assert.equal(restored.order.record.status, "rejected");
    assert.equal(restored.reservation.status, "expired");
    assert.equal(restored.budgetState.reservedPositions, 1);
    assert.equal(restored.budgetState.reservedLamports, "101000000");
  } finally {
    if (first) { await first.dispose(); first = undefined; }
  }
});

test("Miniflare SQLite skips submitted expired orders while recovering unrelated unsubmitted reservations", async t => {
  const mf = createRuntime("live-order-budget-expiry-skip", {});
  t.after(async () => mf.dispose());
  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("budget-expiry-skip"));
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const firstId = "a-miniflare-expired-created-0001";
  const secondId = "z-miniflare-expired-submitted-0002";
  const signature = testSignature("T");
  const created = await send(stub, "/__test/seed", {
    orderId: firstId, entry: { requestHash: "b".repeat(64), version: 1, record: {
      orderId: firstId, status: "created", createdAt: now, settlementBinding: coordinatorSettlementBinding
    } }
  });
  assert.equal(created.status, 200);
  const submitted = await send(stub, "/__test/seed", {
    orderId: secondId, entry: { requestHash: "c".repeat(64), version: 3, record: {
      orderId: secondId, status: "submitted", createdAt: now, signature, settlementBinding: coordinatorSettlementBinding
    } }
  });
  assert.equal(submitted.status, 200);
  const state = { day, committedLamports: "0", reservedLamports: "202000000", openPositions: 0, reservedPositions: 2, version: 1 };
  for (const orderId of [firstId, secondId]) {
    const reservation = { id: orderId, day, amountLamports: "100000000", feeLamports: "1000000", totalLamports: "101000000", owner: coordinatorOwner, sessionBinding: coordinatorSessionBinding, expiresAt: now - 1, status: "reserved" };
    assert.equal((await send(stub, "/__test/seed-budget", { orderId, reservation, state })).status, 200);
  }
  const response = await send(stub, "/__test/order-budget-recover", {});
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.expired, 1);
  assert.equal(result.skipped, 1);
  const firstAfter = await (await stub.fetch("https://ledger-runtime.internal/__test/order-budget-read?orderId=" + encodeURIComponent(firstId))).json();
  const secondAfter = await (await stub.fetch("https://ledger-runtime.internal/__test/order-budget-read?orderId=" + encodeURIComponent(secondId))).json();
  assert.equal(firstAfter.order.record.status, "rejected");
  assert.equal(firstAfter.reservation.status, "expired");
  assert.equal(secondAfter.order.record.status, "submitted");
  assert.equal(secondAfter.reservation.status, "reserved");
  assert.equal(firstAfter.budgetState.reservedLamports, "101000000");
  assert.equal(firstAfter.budgetState.reservedPositions, 1);
});

test("Miniflare SQLite rolls back budget release when the atomic order cancellation write fails", async t => {
  const mf = createRuntime("live-order-budget-expiry-rollback", {});
  t.after(async () => mf.dispose());
  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("budget-expiry-rollback"));
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const orderId = "miniflare-expiry-rollback-created-0001";
  const seededOrder = await send(stub, "/__test/seed", {
    orderId, entry: { requestHash: "e".repeat(64), version: 1, record: {
      orderId, status: "created", createdAt: now, settlementBinding: coordinatorSettlementBinding
    } }
  });
  assert.equal(seededOrder.status, 200);
  const reservation = { id: orderId, day, amountLamports: "100000000", feeLamports: "1000000", totalLamports: "101000000", owner: coordinatorOwner, sessionBinding: coordinatorSessionBinding, expiresAt: now - 1, status: "reserved" };
  const state = { day, committedLamports: "0", reservedLamports: "101000000", openPositions: 0, reservedPositions: 1, version: 1 };
  assert.equal((await send(stub, "/__test/seed-budget", { orderId, reservation, state })).status, 200);
  const response = await send(stub, "/__test/order-budget-recover-abort", {});
  assert.equal(response.status, 409);
  const stored = await (await stub.fetch("https://ledger-runtime.internal/__test/order-budget-read?orderId=" + encodeURIComponent(orderId))).json();
  assert.equal(stored.order.record.status, "created");
  assert.equal(stored.reservation.status, "reserved");
  assert.equal(stored.budgetState.reservedLamports, "101000000");
  assert.equal(stored.budgetState.reservedPositions, 1);
});
test("Miniflare SQLite rolls back earlier expiry releases when a later reservation fails authentication", async t => {
  const mf = createRuntime("live-order-budget-expiry-corrupt-rollback", {});
  t.after(async () => mf.dispose());
  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("budget-expiry-corrupt-rollback"));
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const firstId = "a-miniflare-expired-valid-0001";
  const secondId = "z-miniflare-expired-tampered-0002";
  for (const orderId of [firstId, secondId]) {
    const seeded = await send(stub, "/__test/seed", {
      orderId, entry: { requestHash: "f".repeat(64), version: 1, record: {
        orderId, status: "created", createdAt: now, settlementBinding: coordinatorSettlementBinding
      } }
    });
    assert.equal(seeded.status, 200);
    const reservation = { id: orderId, day, amountLamports: "100000000", feeLamports: "1000000", totalLamports: "101000000", owner: coordinatorOwner, sessionBinding: coordinatorSessionBinding, expiresAt: now - 1, status: "reserved" };
    const state = { day, committedLamports: "0", reservedLamports: "202000000", openPositions: 0, reservedPositions: 2, version: 1 };
    assert.equal((await send(stub, "/__test/seed-budget", { orderId, reservation, state })).status, 200);
  }
  assert.equal((await send(stub, "/__test/corrupt-budget-reservation", { orderId: secondId })).status, 200);
  const response = await send(stub, "/__test/order-budget-recover", {});
  assert.equal(response.status, 409);
  const firstAfter = await (await stub.fetch("https://ledger-runtime.internal/__test/order-budget-read?orderId=" + encodeURIComponent(firstId))).json();
  const secondAfter = await (await stub.fetch("https://ledger-runtime.internal/__test/order-budget-read?orderId=" + encodeURIComponent(secondId))).json();
  assert.equal(firstAfter.order.record.status, "created");
  assert.equal(firstAfter.reservation.status, "reserved");
  assert.equal(secondAfter.order.record.status, "created");
  assert.equal(secondAfter.reservation.status, "reserved");
  assert.equal(firstAfter.budgetState.reservedLamports, "202000000");
  assert.equal(firstAfter.budgetState.reservedPositions, 2);
});
test("Miniflare SQLite cancellation atomically rejects a created order and releases its reservation", async t => {
  const mf = createRuntime("live-order-budget-cancel-runtime", {});
  t.after(async () => mf.dispose());
  const namespace = await mf.getDurableObjectNamespace("LIVE_ORDER_LEDGER");
  const stub = namespace.get(namespace.idFromName("budget-cancel-runtime"));
  const orderId = "miniflare-budget-cancel-order-0001";
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const seededOrder = await send(stub, "/__test/seed", {
    orderId, entry: { requestHash: "d".repeat(64), version: 1, record: {
      orderId, status: "created", createdAt: now, settlementBinding: coordinatorSettlementBinding
    } }
  });
  assert.equal(seededOrder.status, 200);
  const reservation = { id: orderId, day, amountLamports: "100000000", feeLamports: "1000000", totalLamports: "101000000", owner: coordinatorOwner, sessionBinding: coordinatorSessionBinding, expiresAt: now + 60_000, status: "reserved" };
  const state = { day, committedLamports: "0", reservedLamports: "101000000", openPositions: 0, reservedPositions: 1, version: 1 };
  assert.equal((await send(stub, "/__test/seed-budget", { orderId, reservation, state })).status, 200);
  const response = await send(stub, "/__test/order-budget-cancel", { orderId, expectedVersion: 1 });
  assert.equal(response.status, 200);
  const stored = await (await stub.fetch("https://ledger-runtime.internal/__test/order-budget-read?orderId=" + encodeURIComponent(orderId))).json();
  assert.equal(stored.order.record.status, "rejected");
  assert.equal(stored.reservation.status, "released");
  assert.equal(stored.budgetState.reservedLamports, "0");
  assert.equal(stored.budgetState.reservedPositions, 0);
});
