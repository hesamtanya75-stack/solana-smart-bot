import test from "node:test";
import assert from "node:assert/strict";
import { LiveTradeCoordinator } from "../live-trade-coordinator.mjs";

class MemoryStorage {
  constructor() { this.values = new Map(); this.tail = Promise.resolve(); }
  async get(key) { return this.values.get(key); }
  async put(key, value) { this.values.set(key, structuredClone(value)); }
  async transaction(fn) {
    const previous = this.tail;
    let release;
    this.tail = new Promise(resolve => { release = resolve; });
    await previous;
    try {
      const txn = {
        get: async key => {
          const value = this.values.get(key);
          return value === undefined ? undefined : structuredClone(value);
        },
        put: async (key, value) => { this.values.set(key, structuredClone(value)); }
      };
      return await fn(txn);
    } finally { release(); }
  }
}
function trustedEvidence(overrides = {}) {
  const fetchedAt = Date.now();
  return {
    quote: { provider: "Coinbase", pair: "SOL/USD", price: 200, fetchedAt, quoteId: "test-quote-" + fetchedAt },
    costs: {
      computeUnitPriceMicroLamports: "10000",
      computeUnitLimit: 200000,
      maxPriorityFeeLamports: 2000,
      baseFeeLamports: 5000,
      tipLamports: 0,
      rentLamports: 0,
      otherOutflowLamports: 0
    },
    risk: { provider: "test-fixture", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", fetchedAt,
      checks: {
        mintAuthoritySafe: true, freezeAuthoritySafe: true, token2022ExtensionsSafe: true,
        holderConcentrationSafe: true, sellRouteAvailable: true, marketLiquiditySafe: true,
        marketVolumeSafe: true, rugCheckSafe: true
      }, sellRoute: { semanticInstructionVerification: true, routeVerification: "semantically-verified" }, passed: true },
    passed: true,
    nativeCostReconciliationComplete: true,
    allInCostsVerified: true,
    ...overrides
  };
}
function finalizedSettlementFixture(args, overrides = {}) {
  const costs = trustedEvidence().costs;
  const totalFeeLamports = costs.maxPriorityFeeLamports + costs.baseFeeLamports +
    costs.tipLamports + costs.rentLamports + costs.otherOutflowLamports;
  return {
    verified: true, seededNativeAddressVerifications: [], seededNativeAddressVerificationCount: 0, seededNativeAddressVerificationsComplete: true, seededNativeAddressVerificationFailed: false, seededNativeAddressVerificationAllMatched: null, signature: args.signature, inputMint: args.inputMint,
    inputAmount: args.inputAmount, outputMint: args.outputMint,
    outputAmount: args.outputAmount, owner: args.expectedOwner,
    confirmationStatus: "finalized", cpiVerification: true,
    semanticInstructionVerification: true, routeVerification: "semantically-verified",
    costs: { ...costs, totalFeeLamports,
      totalLamports: Number(args.inputAmount) + totalFeeLamports },
    nativeCostReconciliationComplete: true, allInCostsVerified: true,
    ...overrides
  };
}
function makeCoordinator(evidenceProvider = async () => trustedEvidence(), settlementVerifier = async args => finalizedSettlementFixture(args)) {
  const storage = new MemoryStorage();
  const coordinator = new LiveTradeCoordinator({ storage }, {
    COORDINATOR_INTERNAL_TOKEN: "test-only-internal-token-32-characters",
    COORDINATOR_OPERATOR_TOKEN: "test-only-operator-token-32-characters",
    LIVE_MAX_PRIORITY_FEE_LAMPORTS: "3000",
    FETCH_TRUSTED_LIVE_EVIDENCE: evidenceProvider,
    VERIFY_FINALIZED_SETTLEMENT: settlementVerifier
  });
  return { coordinator, storage };
}
function validReservation(overrides = {}) {
  return {
    idempotencyKey: "order-key-0001",
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    destination: "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy",
    slippageBps: 50,
    quoteId: "coinbase-quote-0001",
    amountLamports: 10_000_000,
    solUsd: 200,
    quoteTimestamp: Date.now(),
    riskPassed: true,
    ...overrides
  };
}
async function post(coordinator, path, body, operatorToken = "test-only-operator-token-32-characters") {
  const headers = { "Content-Type": "application/json", Authorization: "Bearer test-only-internal-token-32-characters" };
  if (operatorToken) headers["X-Operator-Token"] = operatorToken;
  const requestBody = path === "/kill-switch" && body && !Object.hasOwn(body, "reason")
    ? { ...body, reason: "automated test operator action" }
    : body;
  const response = await coordinator.fetch(new Request("https://coordinator" + path, {
    method: "POST", headers, body: JSON.stringify(requestBody)
  }));
  return { status: response.status, body: await response.json() };
}

test("coordinator rejects oversized authenticated request bodies before JSON parsing", async () => {
  const { coordinator } = makeCoordinator();
  const response = await coordinator.fetch(new Request("https://coordinator/kill-switch", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer test-only-internal-token-32-characters"
    },
    body: JSON.stringify({ enabled: false, padding: "x".repeat(16385) })
  }));
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: "Request body too large" });
});

test("coordinator rejects malformed UTF-8 request bodies without changing state", async () => {
  const { coordinator } = makeCoordinator();
  const bytes = new TextEncoder().encode(JSON.stringify({ enabled: false, padding: "x" }));
  const marker = bytes.indexOf(120); // ASCII "x" inside the JSON string.
  assert.notEqual(marker, -1);
  bytes[marker] = 0xff;
  const response = await coordinator.fetch(new Request("https://coordinator/kill-switch", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer test-only-internal-token-32-characters",
      "X-Operator-Token": "test-only-operator-token-32-characters"
    },
    body: bytes
  }));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "Invalid JSON body" });
  assert.equal((await coordinator.status()).killSwitch, true);
});

test("status endpoint returns a fail-closed conflict for impossible ledger dates", async () => {
  const { coordinator, storage } = makeCoordinator();
  await storage.put("coordinator_state", {
    killSwitch: true,
    reservations: {
      "bad-date-key-0001": {
        idempotencyKey: "bad-date-key-0001",
        intentFingerprint: "immutable-intent",
        amountCents: 100,
        day: "2026-02-30",
        status: "closed"
      }
    },
    killSwitchAudit: []
  });
  const response = await coordinator.fetch(new Request("https://coordinator/status", {
    headers: { Authorization: "Bearer test-only-internal-token-32-characters" }
  }));
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /reservation ledger contains an invalid record/);
});

test("full reservation history blocks new evidence requests but preserves ledger", async () => {
  let evidenceCalls = 0;
  const { coordinator, storage } = makeCoordinator(async () => {
    evidenceCalls += 1;
    return trustedEvidence();
  });
  await post(coordinator, "/kill-switch", { enabled: false });
  const day = new Date().toISOString().slice(0, 10);
  const reservations = {};
  for (let index = 0; index < 1000; index += 1) {
    const key = "history-key-" + String(index).padStart(4, "0");
    reservations[key] = {
      idempotencyKey: key,
      intentFingerprint: "immutable-intent-" + index,
      amountCents: 100,
      day,
      status: "closed"
    };
  }
  await storage.put("coordinator_state", {
    killSwitch: false,
    reservations,
    killSwitchAudit: [{ timestamp: new Date().toISOString(), action: "deactivated", previousKillSwitch: true, killSwitch: false }]
  });

  const result = await post(coordinator, "/reserve", validReservation());
  assert.equal(result.status, 409);
  assert.match(result.body.error, /history capacity reached/);
  assert.equal(evidenceCalls, 0);
  assert.equal(Object.keys((await storage.get("coordinator_state")).reservations).length, 1000);
});

test("malformed reservation ledger fails closed before requesting live evidence", async () => {
  let evidenceCalls = 0;
  const { coordinator, storage } = makeCoordinator(async () => {
    evidenceCalls += 1;
    return trustedEvidence();
  });
  await post(coordinator, "/kill-switch", { enabled: false });
  await storage.put("coordinator_state", {
    killSwitch: false,
    reservations: {
      "corrupt-key-0001": {
        idempotencyKey: "corrupt-key-0001",
        intentFingerprint: "immutable-intent",
        amountCents: "not-a-number",
        day: new Date().toISOString().slice(0, 10),
        status: "pending"
      }
    },
    killSwitchAudit: [{ timestamp: new Date().toISOString(), action: "deactivated", previousKillSwitch: true, killSwitch: false }]
  });

  const result = await post(coordinator, "/reserve", validReservation());
  assert.equal(result.status, 409);
  assert.match(result.body.error, /reservation ledger contains an invalid record/);
  assert.equal(evidenceCalls, 0);
});

test("kill switch starts active and blocks reservations", async () => {
  const { coordinator } = makeCoordinator();
  const result = await post(coordinator, "/reserve", validReservation());
  assert.equal(result.status, 409);
  assert.match(result.body.error, /kill switch/);
});

test("reservation enforces $3 trade cap and fresh SOL/USD quote", async () => {
  const { coordinator } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  const tooLarge = await post(coordinator, "/reserve", validReservation({
    amountLamports: 15_000_001
  }));
  assert.equal(tooLarge.status, 409);
  const staleCoordinator = makeCoordinator(async () => trustedEvidence({
    quote: { provider: "test-fixture", price: 200, fetchedAt: Date.now() - 31_000 }
  })).coordinator;
  await post(staleCoordinator, "/kill-switch", { enabled: false });
  const stale = await post(staleCoordinator, "/reserve", validReservation({
    idempotencyKey: "order-key-stale"
  }));
  assert.equal(stale.status, 409);
});

test("reservation requires trusted all-in fee evidence and validates priority-fee arithmetic", async () => {
  const missing = makeCoordinator(async () => trustedEvidence({ costs: undefined })).coordinator;
  await post(missing, "/kill-switch", { enabled: false });
  const blocked = await post(missing, "/reserve", validReservation());
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /all-in transaction cost evidence is missing/);

  const mismatch = makeCoordinator(async () => trustedEvidence({
    costs: { ...trustedEvidence().costs, maxPriorityFeeLamports: 1 }
  })).coordinator;
  await post(mismatch, "/kill-switch", { enabled: false });
  const invalid = await post(mismatch, "/reserve", validReservation());
  assert.equal(invalid.status, 409);
  assert.match(invalid.body.error, /Priority fee does not match/);
});

test("reservation accepts V1 absolute priority-fee evidence without CU-price reinterpretation", async () => {
  const { coordinator } = makeCoordinator(async () => trustedEvidence({
    costs: {
      ...trustedEvidence().costs,
      computeUnitPriceMicroLamports: null,
      maxPriorityFeeLamports: 2500,
      priorityFeeSource: "v1-message-config"
    }
  }));
  await post(coordinator, "/kill-switch", { enabled: false });
  const result = await post(coordinator, "/reserve", validReservation({
    idempotencyKey: "order-key-v1-absolute-fee"
  }));
  assert.equal(result.status, 200);
  assert.equal(result.body.reservation.allInCosts.priorityFeeSource, "v1-message-config");
  assert.equal(result.body.reservation.allInCosts.computeUnitPriceMicroLamports, null);
  assert.equal(result.body.reservation.allInCosts.maxPriorityFeeLamports, 2500);
});

test("reservation rejects accessor-backed optional priority-fee source without executing it", async () => {
  const costs = { ...trustedEvidence().costs };
  let getterCalls = 0;
  Object.defineProperty(costs, "priorityFeeSource", {
    enumerable: true,
    get() {
      getterCalls++;
      return "v1-message-config";
    }
  });
  const { coordinator } = makeCoordinator(async () => trustedEvidence({ costs }));
  await post(coordinator, "/kill-switch", { enabled: false });
  const result = await post(coordinator, "/reserve", validReservation({
    idempotencyKey: "order-key-accessor-priority-source"
  }));
  assert.equal(result.status, 409);
  assert.match(result.body.error, /only enumerable own data fields/);
  assert.equal(getterCalls, 0);
});

test("reservation fails closed when the reviewed priority-fee ceiling is absent or exceeded", async () => {
  const storage = new MemoryStorage();
  const evidenceProvider = async () => trustedEvidence();
  const missingCap = new LiveTradeCoordinator({ storage }, {
    COORDINATOR_INTERNAL_TOKEN: "test-only-internal-token-32-characters",
    COORDINATOR_OPERATOR_TOKEN: "test-only-operator-token-32-characters",
    FETCH_TRUSTED_LIVE_EVIDENCE: evidenceProvider
  });
  await post(missingCap, "/kill-switch", { enabled: false });
  const missing = await post(missingCap, "/reserve", validReservation());
  assert.equal(missing.status, 409);
  assert.match(missing.body.error, /Reviewed maximum priority fee is not configured/);

  const { coordinator } = makeCoordinator(async () => trustedEvidence({
    costs: { ...trustedEvidence().costs, computeUnitPriceMicroLamports: "15005", maxPriorityFeeLamports: 3001 }
  }));
  await post(coordinator, "/kill-switch", { enabled: false });
  const exceeded = await post(coordinator, "/reserve", validReservation());
  assert.equal(exceeded.status, 409);
  assert.match(exceeded.body.error, /Priority fee exceeds the reviewed maximum/);
});

test("reservation rejects non-canonical and overflowing compute-unit price evidence", async () => {
  for (const price of ["010000", "18446744073709551616", 10000]) {
    const { coordinator } = makeCoordinator(async () => trustedEvidence({
      costs: { ...trustedEvidence().costs, computeUnitPriceMicroLamports: price }
    }));
    await post(coordinator, "/kill-switch", { enabled: false });
    const result = await post(coordinator, "/reserve", validReservation({
      idempotencyKey: "order-key-price-" + String(typeof price === "number" ? "number" : price.slice(0, 6))
    }));
    assert.equal(result.status, 409);
    assert.match(result.body.error, /compute budget evidence is invalid/);
  }
});

test("reservation stores the complete all-in lamport cost breakdown", async () => {
  const { coordinator } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  const result = await post(coordinator, "/reserve", validReservation());
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.reservation.allInCosts, {
    priorityFeeSource: "compute-unit-price",
    computeUnitPriceMicroLamports: "10000",
    computeUnitLimit: 200000,
    maxPriorityFeeLamports: 2000,
    baseFeeLamports: 5000,
    tipLamports: 0,
    rentLamports: 0,
    otherOutflowLamports: 0,
    totalFeeLamports: 7000,
    totalLamports: 10_007_000
  });
});

test("reservation requires both native-cost reconciliation attestations even when a cost breakdown is present", async () => {
  const cases = [
    evidence => { evidence.nativeCostReconciliationComplete = false; },
    evidence => { evidence.allInCostsVerified = false; },
    evidence => { delete evidence.nativeCostReconciliationComplete; },
    evidence => { delete evidence.allInCostsVerified; }
  ];
  for (let index = 0; index < cases.length; index++) {
    const evidence = trustedEvidence();
    cases[index](evidence);
    const { coordinator } = makeCoordinator(async () => evidence);
    await post(coordinator, "/kill-switch", { enabled: false });
    const result = await post(coordinator, "/reserve", validReservation({
      idempotencyKey: "order-key-cost-attestation-" + String(index).padStart(2, "0")
    }));
    assert.equal(result.status, 409);
    assert.match(result.body.error, /native cost reconciliation attestations are incomplete/i);
    assert.equal((await coordinator.status()).openPositions, 0);
  }
});

test("reservation rejects accessor-backed native-cost attestations without executing them", async () => {
  const evidence = trustedEvidence();
  let getterCalls = 0;
  Object.defineProperty(evidence, "allInCostsVerified", {
    enumerable: true,
    configurable: true,
    get() {
      getterCalls++;
      return true;
    }
  });
  const { coordinator } = makeCoordinator(async () => evidence);
  await post(coordinator, "/kill-switch", { enabled: false });
  const result = await post(coordinator, "/reserve", validReservation({
    idempotencyKey: "order-key-cost-attestation-getter"
  }));
  assert.equal(result.status, 409);
  assert.match(result.body.error, /native cost reconciliation attestations are incomplete/i);
  assert.equal(getterCalls, 0);
  assert.equal((await coordinator.status()).openPositions, 0);
});
test("coordinator rejects risk evidence that became stale during upstream collection", async () => {
  const originalNow = Date.now;
  let clock = 1_000_000;
  Date.now = () => clock;
  try {
    const { coordinator } = makeCoordinator(async () => {
      const evidence = trustedEvidence();
      // Simulate slow holder pagination / upstream risk probes after evidence
      // collection began. Its original timestamp must not be refreshed.
      clock += 31_000;
      return evidence;
    });
    await post(coordinator, "/kill-switch", { enabled: false });
    const result = await post(coordinator, "/reserve", validReservation({
      idempotencyKey: "order-key-slow-evidence"
    }));
    assert.equal(result.status, 409);
    assert.match(result.body.error, /Trusted token risk evidence is stale/);
  } finally {
    Date.now = originalNow;
  }
});

test("reservation rechecks quote and risk freshness after waiting for the commit transaction", async () => {
  const originalNow = Date.now;
  let clock = 1_000_000;
  Date.now = () => clock;
  try {
    const { coordinator, storage } = makeCoordinator(async () => trustedEvidence());
    await post(coordinator, "/kill-switch", { enabled: false });

    const originalWithState = coordinator.withState.bind(coordinator);
    let transactionCount = 0;
    coordinator.withState = async operation => {
      transactionCount += 1;
      // reserve() performs two short state checks before its final commit
      // transaction. Simulate a queued transaction crossing the 30s TTL.
      if (transactionCount === 3) clock += 31_000;
      return originalWithState(operation);
    };

    const result = await post(coordinator, "/reserve", validReservation({
      idempotencyKey: "order-key-commit-stale"
    }));
    assert.equal(result.status, 409);
    assert.match(result.body.error, /became stale before reservation commit/);
    assert.deepEqual(Object.keys((await storage.get("coordinator_state")).reservations), []);
  } finally {
    Date.now = originalNow;
  }
});

test("daily spend cap is enforced atomically and pending reservations remain counted", async () => {
  const { coordinator } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  const first = await post(coordinator, "/reserve", validReservation({
    idempotencyKey: "order-key-0001", amountLamports: 12_400_000, solUsd: 200
  }));
  const second = await post(coordinator, "/reserve", validReservation({
    idempotencyKey: "order-key-0002", amountLamports: 12_500_000, solUsd: 200
  }));
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const third = await post(coordinator, "/reserve", validReservation({
    idempotencyKey: "order-key-0003", amountLamports: 1_000_000, solUsd: 200
  }));
  assert.equal(third.status, 409);
  assert.match(third.body.error, /Daily USD spend limit/);
});

test("idempotency retries bypass quote expiry but never the emergency stop", async () => {
  const { coordinator } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  const first = await post(coordinator, "/reserve", validReservation());
  assert.equal(first.status, 200);

  // A duplicate retry does not need a fresh quote while reservations remain enabled.
  const retry = await post(coordinator, "/reserve", validReservation({
    quoteTimestamp: Date.now() - 60_000
  }));
  assert.equal(retry.status, 200);
  assert.equal(retry.body.duplicate, true);
  assert.equal(retry.body.reservation.idempotencyKey, "order-key-0001");

  // But the emergency stop must take precedence over the idempotent fast path.
  await post(coordinator, "/kill-switch", { enabled: true });
  const stoppedRetry = await post(coordinator, "/reserve", validReservation({
    quoteTimestamp: Date.now() - 60_000
  }));
  assert.equal(stoppedRetry.status, 409);
  assert.match(stoppedRetry.body.error, /emergency kill switch is active/i);
});

test("idempotency key rejects any changed immutable order intent", async () => {
  const { coordinator } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  const first = await post(coordinator, "/reserve", validReservation({ solUsd: 1 }));
  assert.equal(first.status, 200);
  const changed = await post(coordinator, "/reserve", validReservation({
    amountLamports: 10_000_001, solUsd: 1
  }));
  assert.equal(changed.status, 409);
  assert.match(changed.body.error, /Idempotency key/);
});

test("ambiguous pending reservations cannot be failed or release capacity", async () => {
  const { coordinator } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());
  const rejected = await post(coordinator, "/fail", {
    idempotencyKey: "order-key-0001"
  });
  assert.equal(rejected.status, 409);
  const status = await coordinator.status();
  assert.equal(status.openPositions, 1);
  assert.equal(status.dailySpendUsdCents, 201);
});

test("fail and close transitions remain blocked without independent proof; confirmation requires finalized settlement", async () => {
  const { coordinator } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());

  for (const [path, extra] of [
    ["/fail", {
      definitelyNotSubmitted: true,
      resolutionReason: "RPC confirmed no transaction was submitted"
    }],
    ["/close", {}]
  ]) {
    const result = await post(coordinator, path, {
      idempotencyKey: "order-key-0001",
      ...extra
    });
    assert.equal(result.status, 409);
    assert.match(result.body.error, /Independent failure and close proofs are not implemented/);
  }

  const status = await coordinator.status();
  assert.equal(status.openPositions, 1);
  assert.equal(status.dailySpendUsdCents, 201);
});

test("confirmed positions cannot be closed or release daily spend without independent exit proof", async () => {
  const verifier = async args => finalizedSettlementFixture(args);
  const { coordinator } = makeCoordinator(undefined, verifier);
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());
  const confirmed = await post(coordinator, "/confirm", {
    idempotencyKey: "order-key-0001",
    signature: "6".repeat(64),
    outputAmount: "987654"
  });
  assert.equal(confirmed.status, 200);

  const forgedClose = await post(coordinator, "/close", {
    idempotencyKey: "order-key-0001",
    signature: "7".repeat(64),
    outputAmount: "123456",
    exitProof: { verified: true, confirmationStatus: "finalized", cpiVerification: true, semanticInstructionVerification: true, routeVerification: "semantically-verified" }
  });
  assert.equal(forgedClose.status, 409);
  assert.match(forgedClose.body.error, /Independent failure and close proofs are not implemented/);
  const status = await coordinator.status();
  assert.equal(status.openPositions, 1);
  assert.equal(status.dailySpendUsdCents, 201);
});

test("confirmation stores only independently verified finalized settlement evidence", async () => {
  let verifiedArgs;
  const verifier = async args => {
    verifiedArgs = args;
    return finalizedSettlementFixture(args);
  };
  const { coordinator } = makeCoordinator(undefined, verifier);
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());
  const result = await post(coordinator, "/confirm", {
    idempotencyKey: "order-key-0001",
    signature: "5".repeat(64),
    outputAmount: "987654"
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.reservation.status, "confirmed");
  assert.equal(result.body.reservation.settlementProof.verified, true);
  assert.equal(verifiedArgs.inputMint, "So11111111111111111111111111111111111111112");
  assert.equal(verifiedArgs.inputAmount, "10000000");
  assert.equal(verifiedArgs.outputAmount, "987654");
  assert.equal((await coordinator.status()).openPositions, 1);
});

test("confirmed reservation rejects replay with a different finalized signature", async () => {
  let verificationCalls = 0;
  const verifier = async args => {
    verificationCalls += 1;
    return finalizedSettlementFixture(args);
  };
  const { coordinator } = makeCoordinator(undefined, verifier);
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());
  const first = await post(coordinator, "/confirm", {
    idempotencyKey: "order-key-0001",
    signature: "AKAh9LUoWFG2sxAMotzmLNpKwPTCiG6Q4YTwAinZMnkvYKPAKVPwYSfoQDp8XLKWzpbCNx66XB1BrcD1ZUPqU39",
    outputAmount: "987654"
  });
  assert.equal(first.status, 200);
  const replay = await post(coordinator, "/confirm", {
    idempotencyKey: "order-key-0001",
    signature: "BUguQsv2ZuHus54HAFzjdJHzZBkygAjKhEeYwSG19tUfUyvvz3worsdQCdAXDNjakJHioSiyxhFiDJrm8XpSXRA",
    outputAmount: "987654"
  });
  assert.equal(replay.status, 409);
  assert.match(replay.body.error, /cannot be replayed with different settlement details/);
  assert.equal(verificationCalls, 1);
  const status = await coordinator.status();
  assert.equal(status.openPositions, 1);
  assert.equal(status.dailySpendUsdCents, 201);
});

test("concurrent identical confirmations are idempotent after finalized settlement verification", async () => {
  let releaseVerifications;
  let signalVerification;
  const bothVerificationsStarted = new Promise(resolve => { signalVerification = resolve; });
  const verificationGate = new Promise(resolve => { releaseVerifications = resolve; });
  let verificationCalls = 0;
  const verifier = async args => {
    verificationCalls += 1;
    if (verificationCalls === 2) {
      signalVerification();
      await verificationGate;
    } else {
      await bothVerificationsStarted;
    }
    return finalizedSettlementFixture(args);
  };
  const { coordinator } = makeCoordinator(undefined, verifier);
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());

  const confirmationBody = {
    idempotencyKey: "order-key-0001",
    signature: "8".repeat(64),
    outputAmount: "987654"
  };
  const first = post(coordinator, "/confirm", confirmationBody);
  const second = post(coordinator, "/confirm", confirmationBody);
  await bothVerificationsStarted;
  releaseVerifications();

  const results = await Promise.all([first, second]);
  assert.equal(verificationCalls, 2);
  assert.equal(results.filter(result => result.status === 200).length, 2);
  assert.equal(results.filter(result => result.body.duplicate === false).length, 1);
  assert.equal(results.filter(result => result.body.duplicate === true).length, 1);
  assert.equal(results.every(result => result.body.reservation.status === "confirmed"), true);
  assert.equal((await coordinator.status()).openPositions, 1);
});

test("concurrent confirmations with different signatures cannot both settle one reservation", async () => {
  let releaseVerifications;
  let signalVerifications;
  const bothVerificationsStarted = new Promise(resolve => { signalVerifications = resolve; });
  const verificationGate = new Promise(resolve => { releaseVerifications = resolve; });
  let verificationCalls = 0;
  const verifier = async args => {
    verificationCalls += 1;
    if (verificationCalls === 2) signalVerifications();
    await verificationGate;
    return finalizedSettlementFixture(args);
  };
  const { coordinator, storage } = makeCoordinator(undefined, verifier);
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());

  const first = post(coordinator, "/confirm", {
    idempotencyKey: "order-key-0001",
    signature: "9".repeat(64),
    outputAmount: "987654"
  });
  const competing = post(coordinator, "/confirm", {
    idempotencyKey: "order-key-0001",
    signature: "A".repeat(64),
    outputAmount: "987654"
  });
  await bothVerificationsStarted;
  releaseVerifications();

  const results = await Promise.all([first, competing]);
  assert.equal(verificationCalls, 2);
  assert.equal(results.filter(result => result.status === 200).length, 1);
  assert.equal(results.filter(result => result.status === 409).length, 1);
  const committed = results.find(result => result.status === 200);
  const rejected = results.find(result => result.status === 409);
  assert.equal(committed.body.duplicate, false);
  assert.match(rejected.body.error, /cannot be replayed with different settlement details/);
  const state = await storage.get("coordinator_state");
  const reservation = state.reservations["order-key-0001"];
  assert.equal(reservation.status, "confirmed");
  assert.ok(["9".repeat(64), "A".repeat(64)].includes(reservation.settlementProof.signature));
  assert.equal(reservation.settlementProof.outputAmount, "987654");
  assert.equal((await coordinator.status()).openPositions, 1);
});

test("mismatched settlement proof cannot confirm a reservation", async () => {
  const verifier = async args => ({
    verified: true, seededNativeAddressVerifications: [], seededNativeAddressVerificationCount: 0, seededNativeAddressVerificationsComplete: true, seededNativeAddressVerificationFailed: false, seededNativeAddressVerificationAllMatched: null, signature: args.signature, inputMint: args.inputMint,
    inputAmount: args.inputAmount, outputMint: args.outputMint,
    outputAmount: "1", owner: args.expectedOwner, confirmationStatus: "finalized", cpiVerification: true, semanticInstructionVerification: true, routeVerification: "semantically-verified"
  });
  const { coordinator } = makeCoordinator(undefined, verifier);
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());
  const result = await post(coordinator, "/confirm", {
    idempotencyKey: "order-key-0001", signature: "5".repeat(64), outputAmount: "987654"
  });
  assert.equal(result.status, 409);
  assert.match(result.body.error, /proof is incomplete or mismatched/);
  assert.equal((await coordinator.status()).openPositions, 1);
});

test("browser-supplied risk flag is ignored; server evidence controls approval", async () => {
  const { coordinator } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  const result = await post(coordinator, "/reserve", validReservation({ riskPassed: false, solUsd: 0.01 }));
  assert.equal(result.status, 200);
  assert.equal(result.body.reservation.solUsd, 200);
  assert.equal(result.body.reservation.quoteProvider, "Coinbase");
});

test("server-side risk evidence failure blocks reservation even if browser claims approval", async () => {
  const { coordinator } = makeCoordinator(async () => trustedEvidence({
    passed: false, risk: { provider: "test-fixture", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", fetchedAt: Date.now(), checks: {}, passed: false }
  }));
  await post(coordinator, "/kill-switch", { enabled: false });
  const result = await post(coordinator, "/reserve", validReservation({ riskPassed: true }));
  assert.equal(result.status, 409);
  assert.match(result.body.error, /risk checks/);
});

test("coordinator blocks reservation when Jupiter instruction semantics are unverified", async () => {
  const evidence = trustedEvidence();
  evidence.passed = false;
  evidence.risk.passed = false;
  evidence.risk.checks.sellRouteAvailable = false;
  const { coordinator } = makeCoordinator(async () => evidence);
  await post(coordinator, "/kill-switch", { enabled: false });
  const result = await post(coordinator, "/reserve", validReservation());
  assert.equal(result.status, 409);
  assert.match(result.body.error, /risk checks/);
});

test("coordinator rejects a positive sell-route flag without semantic instruction verification", async () => {
  const evidence = trustedEvidence();
  evidence.risk.sellRoute = {
    semanticInstructionVerification: false,
    routeVerification: "unsigned-transaction-structure-only"
  };
  const { coordinator } = makeCoordinator(async () => evidence);
  await post(coordinator, "/kill-switch", { enabled: false });
  const result = await post(coordinator, "/reserve", validReservation());
  assert.equal(result.status, 409);
  assert.match(result.body.error, /instruction semantics and lookup tables are not verified/);
});

test("ten open reservations block an eleventh", async () => {
  const { coordinator } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  for (let i = 0; i < 10; i++) {
    const result = await post(coordinator, "/reserve", validReservation({
      idempotencyKey: "position-key-" + String(i).padStart(4, "0"),
      amountLamports: 1_000_000,
      solUsd: 200
    }));
    assert.equal(result.status, 200);
  }
  const blocked = await post(coordinator, "/reserve", validReservation({
    idempotencyKey: "position-key-0010",
    amountLamports: 1_000_000,
    solUsd: 200
  }));
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /Maximum open positions/);
});

test("concurrent reservations cannot exceed the $5 daily cap", async () => {
  const { coordinator } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  const requests = [0, 1, 2].map(i => post(coordinator, "/reserve", validReservation({
    idempotencyKey: "parallel-key-" + String(i).padStart(4, "0"),
    amountLamports: 12_400_000,
    solUsd: 200
  })));
  const results = await Promise.all(requests);
  assert.equal(results.filter(result => result.status === 200).length, 2);
  assert.equal(results.filter(result => result.status === 409).length, 1);
});

test("emergency stop blocks new reservations immediately", async () => {
  const { coordinator } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/kill-switch", { enabled: true });
  const result = await post(coordinator, "/reserve", validReservation());
  assert.equal(result.status, 409);
});

test("kill-switch changes require a bounded printable operator reason", async () => {
  const { coordinator } = makeCoordinator();
  const headers = {
    Authorization: "Bearer test-only-internal-token-32-characters",
    "X-Operator-Token": "test-only-operator-token-32-characters",
    "Content-Type": "application/json"
  };
  const send = async body => {
    const response = await coordinator.fetch(new Request("https://coordinator/kill-switch", {
      method: "POST", headers, body: JSON.stringify(body)
    }));
    return { status: response.status, body: await response.json() };
  };

  const missing = await send({ enabled: false });
  assert.equal(missing.status, 400);
  assert.match(missing.body.error, /operator reason/i);
  for (const reason of ["", "   ", "line\nbreak", "x".repeat(201)]) {
    const rejected = await send({ enabled: false, reason });
    assert.equal(rejected.status, 400, JSON.stringify(reason));
  }
  assert.equal((await coordinator.status()).killSwitch, true);

  const accepted = await send({ enabled: false, reason: "Reviewed emergency recovery" });
  assert.equal(accepted.status, 200);
  const audit = await coordinator.killSwitchAudit();
  assert.equal(audit.events[0].reason, "Reviewed emergency recovery");
});

test("kill switch requires a separate operator credential and records an audit trail", async () => {
  const { coordinator } = makeCoordinator();

  const missingOperator = await post(coordinator, "/kill-switch", { enabled: false }, null);
  assert.equal(missingOperator.status, 401);
  assert.match(missingOperator.body.error, /operator/i);

  const reusedInternal = await post(coordinator, "/kill-switch", { enabled: false },
    "test-only-internal-token-32-characters");
  assert.equal(reusedInternal.status, 401);
  assert.equal((await coordinator.status()).killSwitch, true);

  const disabled = await post(coordinator, "/kill-switch", { enabled: false });
  assert.equal(disabled.status, 200);
  const enabled = await post(coordinator, "/kill-switch", { enabled: true });
  assert.equal(enabled.status, 200);

  const unauthorizedAudit = await coordinator.fetch(new Request("https://coordinator/audit", {
    headers: { Authorization: "Bearer test-only-internal-token-32-characters" }
  }));
  assert.equal(unauthorizedAudit.status, 401);

  const audit = await coordinator.fetch(new Request("https://coordinator/audit", {
    headers: {
      Authorization: "Bearer test-only-internal-token-32-characters",
      "X-Operator-Token": "test-only-operator-token-32-characters"
    }
  }));
  assert.equal(audit.status, 200);
  const body = await audit.json();
  assert.deepEqual(body.events.map(event => event.action), ["deactivated", "activated"]);
  assert.equal(body.events[0].reason, "automated test operator action");
  assert.equal(body.events[1].reason, "automated test operator action");
  assert.equal(body.events[1].previousKillSwitch, false);
  assert.equal(body.events[1].killSwitch, true);
});


test("coordinator refuses to reuse its internal bearer token as the operator credential", async () => {
  const sharedToken = "shared-test-credential-that-is-long-enough";
  const coordinator = new LiveTradeCoordinator(
    { storage: new MemoryStorage() },
    {
      COORDINATOR_INTERNAL_TOKEN: sharedToken,
      COORDINATOR_OPERATOR_TOKEN: sharedToken
    }
  );

  const deactivate = await coordinator.fetch(new Request("https://coordinator/kill-switch", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + sharedToken,
      "X-Operator-Token": sharedToken,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ enabled: false })
  }));
  assert.equal(deactivate.status, 401);

  const audit = await coordinator.fetch(new Request("https://coordinator/audit", {
    headers: {
      Authorization: "Bearer " + sharedToken,
      "X-Operator-Token": sharedToken
    }
  }));
  assert.equal(audit.status, 401);
  assert.equal((await coordinator.status()).killSwitch, true);
});

test("coordinator enforces bounded internal and operator token lengths", async () => {
  const { coordinator } = makeCoordinator();
  const longToken = "x".repeat(257);
  const internalTooLong = await coordinator.fetch(new Request("https://coordinator/status", {
    headers: { Authorization: "Bearer " + longToken }
  }));
  assert.equal(internalTooLong.status, 401);

  const operatorTooLong = await coordinator.fetch(new Request("https://coordinator/audit", {
    headers: {
      Authorization: "Bearer test-only-internal-token-32-characters",
      "X-Operator-Token": longToken
    }
  }));
  assert.equal(operatorTooLong.status, 401);

  const shortOperator = await coordinator.fetch(new Request("https://coordinator/audit", {
    headers: {
      Authorization: "Bearer test-only-internal-token-32-characters",
      "X-Operator-Token": "short"
    }
  }));
  assert.equal(shortOperator.status, 401);
});

test("coordinator rejects oversized configured internal and operator secrets", async () => {
  const oversizedInternal = new LiveTradeCoordinator({ storage: new MemoryStorage() }, {
    COORDINATOR_INTERNAL_TOKEN: "i".repeat(257),
    COORDINATOR_OPERATOR_TOKEN: "test-only-operator-token-32-characters"
  });
  const internalResponse = await oversizedInternal.fetch(new Request("https://coordinator/status", {
    headers: { Authorization: "Bearer " + "i".repeat(257) }
  }));
  assert.equal(internalResponse.status, 401);

  const oversizedOperator = new LiveTradeCoordinator({ storage: new MemoryStorage() }, {
    COORDINATOR_INTERNAL_TOKEN: "test-only-internal-token-32-characters",
    COORDINATOR_OPERATOR_TOKEN: "o".repeat(257)
  });
  const operatorResponse = await oversizedOperator.fetch(new Request("https://coordinator/audit", {
    headers: {
      Authorization: "Bearer test-only-internal-token-32-characters",
      "X-Operator-Token": "o".repeat(257)
    }
  }));
  assert.equal(operatorResponse.status, 401);
});

test("coordinator rejects requests without the internal bearer credential", async () => {
  const { coordinator } = makeCoordinator();
  const response = await coordinator.fetch(new Request("https://coordinator/status"));
  assert.equal(response.status, 401);
  assert.match((await response.json()).error, /Unauthorized/);
});



test("coordinator requires a well-formed Bearer authorization header", async () => {
  const { coordinator } = makeCoordinator();
  for (const authorization of [
    "test-only-internal-token-32-characters",
    "Bearer test-only-internal-token-32-characters extra",
    "Basic test-only-internal-token-32-characters",
    "Bearer"
  ]) {
    const response = await coordinator.fetch(new Request("https://coordinator/status", {
      headers: { Authorization: authorization }
    }));
    assert.equal(response.status, 401, authorization);
  }
});

test("audit API rejects extra persisted event fields and does not serialize them", async () => {
  const { coordinator, storage } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  const state = await storage.get("coordinator_state");
  state.killSwitchAudit[0].operatorToken = "sensitive-test-value";
  await storage.put("coordinator_state", state);

  const response = await coordinator.fetch(new Request("https://coordinator/audit", {
    headers: {
      Authorization: "Bearer test-only-internal-token-32-characters",
      "X-Operator-Token": "test-only-operator-token-32-characters"
    }
  }));
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.deepEqual(body, { error: "Coordinator audit is invalid; operator review required" });
  assert.equal(JSON.stringify(body).includes("sensitive-test-value"), false);
});

test("status API exposes only aggregate operational fields, never persisted secrets", async () => {
  const { coordinator, storage } = makeCoordinator();
  await storage.put("coordinator_state", {
    killSwitch: true,
    reservations: {},
    killSwitchAudit: [],
    operatorToken: "sensitive-test-value",
    internalToken: "another-sensitive-value"
  });
  const response = await coordinator.fetch(new Request("https://coordinator/status", {
    headers: { Authorization: "Bearer test-only-internal-token-32-characters" }
  }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), ["dailySpendUsdCents", "killSwitch", "limits", "openPositions"].sort());
  assert.equal(JSON.stringify(body).includes("sensitive-test-value"), false);
  assert.equal(JSON.stringify(body).includes("another-sensitive-value"), false);
});

test("idempotency binds mint, destination, slippage and quote identity", async () => {
  const { coordinator } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  const first = await post(coordinator, "/reserve", validReservation());
  assert.equal(first.status, 200);
  const changed = await post(coordinator, "/reserve", validReservation({
    destination: "11111111111111111111111111111111"
  }));
  assert.equal(changed.status, 400);
  assert.match(changed.body.error, /immutable order intent/);
});


test("reservation history is bounded without discarding idempotency records", async () => {
  const { coordinator } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  const original = validReservation();
  const first = await post(coordinator, "/reserve", original);
  assert.equal(first.status, 200);

  await coordinator.withState(state => {
    for (let i = 1; i < 1000; i++) {
      state.reservations["capacity-key-" + String(i).padStart(4, "0")] = {
        idempotencyKey: "capacity-key-" + String(i).padStart(4, "0"),
        intentFingerprint: "historical-" + i,
        amountCents: 0,
        day: new Date().toISOString().slice(0, 10),
        status: "failed"
      };
    }
  });

  await post(coordinator, "/kill-switch", { enabled: true });
  const duplicate = await post(coordinator, "/reserve", original);
  assert.equal(duplicate.status, 409);
  assert.match(duplicate.body.error, /emergency kill switch is active/i);

  // Re-enable reservations only to exercise the capacity guard.
  await post(coordinator, "/kill-switch", { enabled: false });
  const blocked = await post(coordinator, "/reserve", validReservation({
    idempotencyKey: "capacity-new-order"
  }));
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /history capacity reached/);
  const status = await coordinator.status();
  assert.equal(status.limits.maxReservations, 1000);
});


test("concurrent retries with the same idempotency key create exactly one reservation", async () => {
  const { coordinator, storage } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });

  const requests = [0, 1].map(() => post(coordinator, "/reserve", validReservation()));
  const results = await Promise.all(requests);
  assert.equal(results.filter(result => result.status === 200).length, 2);
  assert.equal(results.filter(result => result.body.duplicate === false).length, 1);
  assert.equal(results.filter(result => result.body.duplicate === true).length, 1);

  const state = await storage.get("coordinator_state");
  assert.equal(Object.keys(state.reservations).filter(key => key === "order-key-0001").length, 1);
  assert.equal(Object.keys(state.reservations).length, 1);
});

test("kill switch blocks an in-flight duplicate after another request reserves the same key", async () => {
  let releaseFirstEvidence;
  let signalFirstEvidence;
  const firstEvidenceStarted = new Promise(resolve => { signalFirstEvidence = resolve; });
  const firstEvidenceGate = new Promise(resolve => { releaseFirstEvidence = resolve; });
  let evidenceCalls = 0;
  const { coordinator } = makeCoordinator(async () => {
    evidenceCalls += 1;
    if (evidenceCalls === 1) {
      signalFirstEvidence();
      await firstEvidenceGate;
    }
    return trustedEvidence();
  });

  await post(coordinator, "/kill-switch", { enabled: false });
  const inFlight = post(coordinator, "/reserve", validReservation());
  await firstEvidenceStarted;

  // A second request with the same intent wins the reservation while the
  // first request is still fetching evidence.
  const winner = await post(coordinator, "/reserve", validReservation());
  assert.equal(winner.status, 200);
  assert.equal(winner.body.duplicate, false);

  await post(coordinator, "/kill-switch", { enabled: true });
  releaseFirstEvidence();
  const stopped = await inFlight;
  assert.equal(stopped.status, 409);
  assert.match(stopped.body.error, /emergency kill switch is active/i);
});

test("kill switch activated during evidence retrieval blocks the in-flight reservation", async () => {
  let signalStarted;
  let releaseEvidence;
  const started = new Promise(resolve => { signalStarted = resolve; });
  const evidenceGate = new Promise(resolve => { releaseEvidence = resolve; });
  const { coordinator } = makeCoordinator(async () => {
    signalStarted();
    await evidenceGate;
    return trustedEvidence();
  });
  await post(coordinator, "/kill-switch", { enabled: false });

  const pendingReservation = post(coordinator, "/reserve", validReservation());
  await started;
  const stopped = await post(coordinator, "/kill-switch", { enabled: true });
  assert.equal(stopped.status, 200);
  releaseEvidence();

  const result = await pendingReservation;
  assert.equal(result.status, 409);
  assert.match(result.body.error, /kill switch/);
  const status = await coordinator.status();
  assert.equal(status.openPositions, 0);
  assert.equal(status.dailySpendUsdCents, 0);
});


test("active emergency stop blocks new reservations but permits finalized settlement reconciliation", async () => {
  const { coordinator } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());
  await post(coordinator, "/kill-switch", { enabled: true });

  const confirmation = await post(coordinator, "/confirm", {
    idempotencyKey: "order-key-0001",
    signature: "6".repeat(64),
    outputAmount: "987654"
  });
  assert.equal(confirmation.status, 200);
  assert.equal(confirmation.body.reservation.status, "confirmed");
  assert.equal((await coordinator.status()).killSwitch, true);

  const blocked = await post(coordinator, "/reserve", validReservation({
    idempotencyKey: "order-key-after-stop"
  }));
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /emergency kill switch is active/i);
});

test("kill switch activated during settlement verification does not strand a submitted pending reservation", async () => {
  let coordinator;
  const verifier = async args => {
    await post(coordinator, "/kill-switch", { enabled: true });
    return finalizedSettlementFixture(args);
  };
  ({ coordinator } = makeCoordinator(undefined, verifier));
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());

  const result = await post(coordinator, "/confirm", {
    idempotencyKey: "order-key-0001",
    signature: "7".repeat(64),
    outputAmount: "987654"
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.reservation.status, "confirmed");
  assert.equal((await coordinator.status()).killSwitch, true);
});

test("coordinator reservation ledger survives object recreation and preserves idempotent retries", async () => {
  const { coordinator, storage } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  const first = await post(coordinator, "/reserve", validReservation());
  assert.equal(first.status, 200);
  assert.equal(first.body.duplicate, false);

  // Simulate a Durable Object instance being reconstructed over the same
  // persisted storage. This is a unit-level persistence check, not a substitute
  // for a Cloudflare runtime restart/redeployment test.
  const restarted = new LiveTradeCoordinator({ storage }, {
    COORDINATOR_INTERNAL_TOKEN: "test-only-internal-token-32-characters",
    COORDINATOR_OPERATOR_TOKEN: "test-only-operator-token-32-characters",
    LIVE_MAX_PRIORITY_FEE_LAMPORTS: "3000",
    FETCH_TRUSTED_LIVE_EVIDENCE: async () => trustedEvidence(),
    VERIFY_FINALIZED_SETTLEMENT: async args => ({
      verified: true, seededNativeAddressVerifications: [], seededNativeAddressVerificationCount: 0, seededNativeAddressVerificationsComplete: true, seededNativeAddressVerificationFailed: false, seededNativeAddressVerificationAllMatched: null, signature: args.signature, inputMint: args.inputMint,
      inputAmount: args.inputAmount, outputMint: args.outputMint,
      outputAmount: args.outputAmount, owner: args.expectedOwner,
      confirmationStatus: "finalized", cpiVerification: true, semanticInstructionVerification: true, routeVerification: "semantically-verified"
    })
  });

  const recovered = await restarted.status();
  assert.equal(recovered.killSwitch, false);
  assert.equal(recovered.dailySpendUsdCents, first.body.reservation.amountCents);
  assert.equal(recovered.openPositions, 1);

  const retry = await post(restarted, "/reserve", validReservation());
  assert.equal(retry.status, 200);
  assert.equal(retry.body.duplicate, true);
  assert.equal((await restarted.status()).openPositions, 1);
});

test("coordinator rejects inconsistent or over-cap all-in fee evidence", async () => {
  const scenarios = [
    {
      name: "priority fee does not match compute budget",
      costs: { ...trustedEvidence().costs, maxPriorityFeeLamports: 1999 },
      expected: /Priority fee does not match the verified compute budget/
    },
    {
      name: "priority fee exceeds configured cap",
      costs: {
        ...trustedEvidence().costs,
        computeUnitPriceMicroLamports: "20000",
        maxPriorityFeeLamports: 4000
      },
      expected: /Priority fee exceeds the reviewed maximum/
    }
  ];

  for (const scenario of scenarios) {
    const { coordinator } = makeCoordinator(async () => trustedEvidence({ costs: scenario.costs }));
    await post(coordinator, "/kill-switch", { enabled: false });
    const result = await post(coordinator, "/reserve", validReservation());
    assert.equal(result.status, 409, scenario.name);
    assert.match(result.body.error, scenario.expected, scenario.name);
    const status = await coordinator.status();
    assert.equal(status.openPositions, 0, scenario.name);
    assert.equal(status.dailySpendUsdCents, 0, scenario.name);
  }
});

test("coordinator fails closed when trusted evidence lacks semantic verification or all-in costs", async () => {
  const cases = [
    {
      name: "semantic route verification",
      evidence: () => trustedEvidence({
        risk: {
          ...trustedEvidence().risk,
          sellRoute: {
            semanticInstructionVerification: false,
            routeVerification: "quote-only-no-transaction"
          }
        }
      }),
      expected: /Jupiter instruction semantics and lookup tables are not verified/
    },
    {
      name: "all-in transaction cost evidence",
      evidence: () => {
        const evidence = trustedEvidence();
        delete evidence.costs;
        return evidence;
      },
      expected: /Trusted all-in transaction cost evidence is missing/
    }
  ];

  for (const scenario of cases) {
    const { coordinator } = makeCoordinator(async () => scenario.evidence());
    await post(coordinator, "/kill-switch", { enabled: false });
    const result = await post(coordinator, "/reserve", validReservation());
    assert.equal(result.status, 409, scenario.name);
    assert.match(result.body.error, scenario.expected, scenario.name);
    const status = await coordinator.status();
    assert.equal(status.openPositions, 0, scenario.name);
    assert.equal(status.dailySpendUsdCents, 0, scenario.name);
  }
});

test("confirmation fails closed when finalized settlement lacks semantic CPI verification", async () => {
  const verifier = async args => ({
    verified: true, seededNativeAddressVerifications: [], seededNativeAddressVerificationCount: 0, seededNativeAddressVerificationsComplete: true, seededNativeAddressVerificationFailed: false, seededNativeAddressVerificationAllMatched: null, signature: args.signature, inputMint: args.inputMint,
    inputAmount: args.inputAmount, outputMint: args.outputMint,
    outputAmount: args.outputAmount, owner: args.expectedOwner,
    confirmationStatus: "finalized",
    cpiVerification: false,
    semanticInstructionVerification: false,
    routeVerification: "unsigned-transaction-structure-only"
  });
  const { coordinator } = makeCoordinator(undefined, verifier);
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());
  const result = await post(coordinator, "/confirm", {
    idempotencyKey: "order-key-0001",
    signature: "4".repeat(64),
    outputAmount: "987654"
  });
  assert.equal(result.status, 409);
  assert.match(result.body.error, /lacks semantic CPI verification/);
  const status = await coordinator.status();
  assert.equal(status.openPositions, 1);
  assert.equal(status.dailySpendUsdCents, 201);
});

test("confirmation independently enforces every semantic CPI attestation field", async () => {
  const invalidProofs = [
    { name: "CPI verification", override: { cpiVerification: false }, signature: "4".repeat(64) },
    { name: "semantic instruction verification", override: { semanticInstructionVerification: false }, signature: "5".repeat(64) },
    { name: "route verification label", override: { routeVerification: "unsigned-transaction-structure-only" }, signature: "6".repeat(64) }
  ];
  for (const scenario of invalidProofs) {
    const verifier = async args => ({
      verified: true, seededNativeAddressVerifications: [], seededNativeAddressVerificationCount: 0, seededNativeAddressVerificationsComplete: true, seededNativeAddressVerificationFailed: false, seededNativeAddressVerificationAllMatched: null, signature: args.signature, inputMint: args.inputMint,
      inputAmount: args.inputAmount, outputMint: args.outputMint,
      outputAmount: args.outputAmount, owner: args.expectedOwner,
      confirmationStatus: "finalized",
      cpiVerification: true,
      semanticInstructionVerification: true,
      routeVerification: "semantically-verified",
      ...scenario.override
    });
    const { coordinator } = makeCoordinator(undefined, verifier);
    await post(coordinator, "/kill-switch", { enabled: false });
    await post(coordinator, "/reserve", validReservation());
    const result = await post(coordinator, "/confirm", {
      idempotencyKey: "order-key-0001",
      signature: scenario.signature,
      outputAmount: "987654"
    });
    assert.equal(result.status, 409, scenario.name);
    assert.match(result.body.error, /lacks semantic CPI verification/, scenario.name);
    const status = await coordinator.status();
    assert.equal(status.openPositions, 1, scenario.name);
    assert.equal(status.dailySpendUsdCents, 201, scenario.name);
  }
});

test("confirmation independently requires both native-cost reconciliation attestations", async () => {
  const invalidAttestations = [
    {
      name: "native cost reconciliation",
      nativeCostReconciliationComplete: false,
      allInCostsVerified: true,
      signature: "A".repeat(64)
    },
    {
      name: "all-in cost verification",
      nativeCostReconciliationComplete: true,
      allInCostsVerified: false,
      signature: "B".repeat(64)
    }
  ];

  for (const scenario of invalidAttestations) {
    const verifier = async args => {
      const costs = trustedEvidence().costs;
      const totalFeeLamports = costs.maxPriorityFeeLamports + costs.baseFeeLamports +
        costs.tipLamports + costs.rentLamports + costs.otherOutflowLamports;
      return {
        verified: true, seededNativeAddressVerifications: [], seededNativeAddressVerificationCount: 0, seededNativeAddressVerificationsComplete: true, seededNativeAddressVerificationFailed: false, seededNativeAddressVerificationAllMatched: null, signature: args.signature, inputMint: args.inputMint,
        inputAmount: args.inputAmount, outputMint: args.outputMint,
        outputAmount: args.outputAmount, owner: args.expectedOwner,
        confirmationStatus: "finalized", cpiVerification: true,
        semanticInstructionVerification: true, routeVerification: "semantically-verified",
        costs: { ...costs, totalFeeLamports, totalLamports: Number(args.inputAmount) + totalFeeLamports },
        nativeCostReconciliationComplete: scenario.nativeCostReconciliationComplete,
        allInCostsVerified: scenario.allInCostsVerified
      };
    };
    const { coordinator } = makeCoordinator(undefined, verifier);
    await post(coordinator, "/kill-switch", { enabled: false });
    await post(coordinator, "/reserve", validReservation());
    const result = await post(coordinator, "/confirm", {
      idempotencyKey: "order-key-0001",
      signature: scenario.signature,
      outputAmount: "987654"
    });
    assert.equal(result.status, 409, scenario.name);
    assert.match(result.body.error, /matching independently verified all-in cost evidence/, scenario.name);
    const status = await coordinator.status();
    assert.equal(status.openPositions, 1, scenario.name);
    assert.equal(status.dailySpendUsdCents, 201, scenario.name);
  }
});

test("confirmation fails closed when finalized settlement has no independently verified all-in costs", async () => {
  const verifier = async args => ({
    verified: true, seededNativeAddressVerifications: [], seededNativeAddressVerificationCount: 0, seededNativeAddressVerificationsComplete: true, seededNativeAddressVerificationFailed: false, seededNativeAddressVerificationAllMatched: null, signature: args.signature, inputMint: args.inputMint,
    inputAmount: args.inputAmount, outputMint: args.outputMint,
    outputAmount: args.outputAmount, owner: args.expectedOwner,
    confirmationStatus: "finalized", cpiVerification: true, semanticInstructionVerification: true, routeVerification: "semantically-verified", costs: null
  });
  const { coordinator } = makeCoordinator(undefined, verifier);
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());

  const result = await post(coordinator, "/confirm", {
    idempotencyKey: "order-key-0001",
    signature: "9".repeat(64),
    outputAmount: "987654"
  });
  assert.equal(result.status, 409);
  assert.match(result.body.error, /matching independently verified all-in cost evidence/);
  const status = await coordinator.status();
  assert.equal(status.openPositions, 1);
  assert.equal(status.dailySpendUsdCents, 201);
});

test("confirmation rejects finalized all-in cost evidence that differs from the reserved cost breakdown", async () => {
  const verifier = async args => {
    const costs = trustedEvidence().costs;
    const totalFeeLamports = costs.maxPriorityFeeLamports + costs.baseFeeLamports +
      costs.tipLamports + costs.rentLamports + costs.otherOutflowLamports;
    return {
      verified: true, seededNativeAddressVerifications: [], seededNativeAddressVerificationCount: 0, seededNativeAddressVerificationsComplete: true, seededNativeAddressVerificationFailed: false, seededNativeAddressVerificationAllMatched: null, signature: args.signature, inputMint: args.inputMint,
      inputAmount: args.inputAmount, outputMint: args.outputMint,
      outputAmount: args.outputAmount, owner: args.expectedOwner,
      confirmationStatus: "finalized", cpiVerification: true, semanticInstructionVerification: true, routeVerification: "semantically-verified",
      costs: { ...costs, baseFeeLamports: costs.baseFeeLamports + 1,
        totalFeeLamports: totalFeeLamports + 1,
        totalLamports: Number(args.inputAmount) + totalFeeLamports + 1 },
      nativeCostReconciliationComplete: true, allInCostsVerified: true
    };
  };
  const { coordinator } = makeCoordinator(undefined, verifier);
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());

  const result = await post(coordinator, "/confirm", {
    idempotencyKey: "order-key-0001",
    signature: "8".repeat(64),
    outputAmount: "987654"
  });
  assert.equal(result.status, 409);
  assert.match(result.body.error, /matching independently verified all-in cost evidence/);
  const status = await coordinator.status();
  assert.equal(status.openPositions, 1);
  assert.equal(status.dailySpendUsdCents, 201);
});



test("confirmed reservation rejects same-signature replay with a different output amount", async () => {
  let verificationCalls = 0;
  const verifier = async args => {
    verificationCalls += 1;
    return finalizedSettlementFixture(args);
  };
  const { coordinator } = makeCoordinator(undefined, verifier);
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());
  const signature = "9".repeat(64);
  const first = await post(coordinator, "/confirm", {
    idempotencyKey: "order-key-0001", signature, outputAmount: "987654"
  });
  assert.equal(first.status, 200);
  const replay = await post(coordinator, "/confirm", {
    idempotencyKey: "order-key-0001", signature, outputAmount: "987655"
  });
  assert.equal(replay.status, 409);
  assert.match(replay.body.error, /different settlement details/);
  assert.equal(verificationCalls, 1);
  assert.equal(replay.body.reservation, undefined);
  assert.equal((await coordinator.status()).openPositions, 1);
});

test("confirmation fails closed when a seeded native address derivation mismatches", async () => {
  const verifier = async args => finalizedSettlementFixture(args, {
    seededNativeAddressVerifications: [{
      verified: false,
      sourcePubkey: "11111111111111111111111111111111",
      derivedSourcePubkey: "Vote111111111111111111111111111111111111111"
    }],
    seededNativeAddressVerificationCount: 1,
    seededNativeAddressVerificationAllMatched: false,
    seededNativeAddressVerificationFailed: true
  });
  const { coordinator } = makeCoordinator(undefined, verifier);
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());

  const result = await post(coordinator, "/confirm", {
    idempotencyKey: "order-key-0001",
    signature: "C".repeat(64),
    outputAmount: "987654"
  });
  assert.equal(result.status, 409);
  assert.match(result.body.error, /settlement proof is incomplete or mismatched/i);
  const status = await coordinator.status();
  assert.equal(status.openPositions, 1);
  assert.equal(status.dailySpendUsdCents, 201);
});

test("confirmation rejects every contradictory seeded address verification summary", async () => {
  const scenarios = [
    {
      name: "explicit failure flag",
      overrides: {
        seededNativeAddressVerificationFailed: true,
        seededNativeAddressVerificationAllMatched: null,
        seededNativeAddressVerifications: []
      }
    },
    {
      name: "false aggregate match despite matching item",
      overrides: {
        seededNativeAddressVerificationFailed: false,
        seededNativeAddressVerificationAllMatched: false,
        seededNativeAddressVerifications: [{ verified: true }]
      }
    },
    {
      name: "malformed verification collection",
      overrides: {
        seededNativeAddressVerificationFailed: false,
        seededNativeAddressVerificationAllMatched: null,
        seededNativeAddressVerifications: {}
      }
    },
    {
      name: "unverified collection item",
      overrides: {
        seededNativeAddressVerificationFailed: false,
        seededNativeAddressVerificationAllMatched: null,
        seededNativeAddressVerifications: [{ verified: false }]
      }
    }
  ];

  for (const scenario of scenarios) {
    const verifier = async args => finalizedSettlementFixture(args, scenario.overrides);
    const { coordinator } = makeCoordinator(undefined, verifier);
    await post(coordinator, "/kill-switch", { enabled: false });
    await post(coordinator, "/reserve", validReservation());
    const result = await post(coordinator, "/confirm", {
      idempotencyKey: "order-key-0001",
      signature: "D".repeat(64),
      outputAmount: "987654"
    });
    assert.equal(result.status, 409, scenario.name);
    assert.match(result.body.error, /settlement proof is incomplete or mismatched/i, scenario.name);
    const status = await coordinator.status();
    assert.equal(status.openPositions, 1, scenario.name);
    assert.equal(status.dailySpendUsdCents, 201, scenario.name);
  }
});

test("rejects prototype-sensitive idempotency keys without changing coordinator state", async () => {
  for (const idempotencyKey of [
    "__proto__", "constructor", "toString", "hasOwnProperty",
    "__lookupGetter__", "__lookupSetter__"
  ]) {
    const { coordinator } = makeCoordinator();
    await post(coordinator, "/kill-switch", { enabled: false });
    const result = await post(coordinator, "/reserve", validReservation({ idempotencyKey }));
    assert.equal(result.status, 400, idempotencyKey);
    assert.match(result.body.error, /non-reserved idempotency key/i);
    const status = await coordinator.status();
    assert.equal(status.openPositions, 0);
    assert.equal(status.dailySpendUsdCents, 0);
  }
});

test("rejects accessor-backed reservation ledger records without invoking getters", async () => {
  const { coordinator, storage } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  const state = {
    killSwitch: false,
    reservations: {},
    killSwitchAudit: [{ timestamp: new Date().toISOString(), action: "deactivated", previousKillSwitch: true, killSwitch: false }]
  };
  let getterCalled = false;
  const record = {};
  Object.defineProperty(record, "idempotencyKey", {
    enumerable: true,
    get() {
      getterCalled = true;
      throw new Error("unexpected ledger getter execution");
    }
  });
  state.reservations["order-key-0001"] = record;
  storage.values.set("coordinator_state", state);
  storage.transaction = async callback => callback({
    get: async () => state,
    put: async () => {}
  });
  await assert.rejects(() => coordinator.status(), /reservation ledger contains an invalid record/);
  assert.equal(getterCalled, false);
});

test("fails closed on malformed kill-switch audit history instead of silently resetting it", async () => {
  const { coordinator, storage } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  const state = storage.values.get("coordinator_state");
  state.killSwitchAudit = new Array(1);
  storage.values.set("coordinator_state", state);

  const activation = await coordinator.setKillSwitch({ enabled: true, reason: "emergency integrity recovery" });
  assert.deepEqual(activation, { ok: true, killSwitch: true, auditRecorded: false });
  await assert.rejects(
    () => coordinator.killSwitchAudit(),
    /Coordinator state is invalid|kill-switch audit is invalid/
  );
  assert.equal(storage.values.get("coordinator_state").killSwitch, true);
  assert.equal(storage.values.get("coordinator_state").killSwitchAudit.length, 1);
});

test("empty corrupted audit history cannot be used to disable the kill switch after emergency recovery", async () => {
  const { coordinator, storage } = makeCoordinator();
  storage.values.set("coordinator_state", {
    killSwitch: false,
    reservations: {},
    killSwitchAudit: []
  });

  const rejectEmptyHistory = await post(coordinator, "/kill-switch", { enabled: false });
  assert.equal(rejectEmptyHistory.status, 409);
  assert.match(rejectEmptyHistory.body.error, /audit is invalid/i);

  // Emergency activation is always available, but it must persist an integrity
  // latch when the audit history cannot be trusted.
  const activate = await post(coordinator, "/kill-switch", { enabled: true });
  assert.equal(activate.status, 200);
  assert.equal(activate.body.killSwitch, true);
  assert.equal(activate.body.auditRecorded, false);

  const recovered = await storage.get("coordinator_state");
  assert.equal(recovered.killSwitch, true);
  assert.equal(recovered.killSwitchAuditIntegrityBlocked, true);
  assert.deepEqual(recovered.killSwitchAudit, []);

  // A subsequent request must not mistake the empty history for a fresh,
  // valid initial state and turn the emergency stop off.
  const rejectAfterRecovery = await post(coordinator, "/kill-switch", { enabled: false });
  assert.equal(rejectAfterRecovery.status, 409);
  assert.match(rejectAfterRecovery.body.error, /audit is invalid/i);
  assert.equal((await storage.get("coordinator_state")).killSwitch, true);
});

test("kill-switch deactivation rejects a broken audit chain or a head that disagrees with persisted state", async () => {
  for (const corruption of ["broken-link", "head-state-mismatch"]) {
    const { coordinator, storage } = makeCoordinator();
    await post(coordinator, "/kill-switch", { enabled: false });
    await post(coordinator, "/kill-switch", { enabled: true });

    const state = await storage.get("coordinator_state");
    assert.equal(state.killSwitchAudit.length, 2);
    if (corruption === "broken-link") {
      // The event is individually well-formed, but no longer continues the prior event.
      state.killSwitchAudit[1].previousKillSwitch = true;
    } else {
      // The audit head is individually valid but does not describe the stored switch state.
      state.killSwitch = false;
    }
    await storage.put("coordinator_state", state);

    const deactivate = await post(coordinator, "/kill-switch", { enabled: false });
    assert.equal(deactivate.status, 409, corruption);
    assert.match(deactivate.body.error, /audit is invalid/i, corruption);

    // Emergency activation must remain available even when audit integrity is lost.
    const activate = await post(coordinator, "/kill-switch", { enabled: true });
    assert.equal(activate.status, 200, corruption);
    assert.equal(activate.body.killSwitch, true, corruption);
    assert.equal(activate.body.auditRecorded, false, corruption);

    const persisted = await storage.get("coordinator_state");
    assert.equal(persisted.killSwitch, true, corruption);
    assert.equal(persisted.killSwitchAudit.length, 2, corruption);
  }
});

test("confirmation validates transaction signature and output amount before invoking settlement verifier", async () => {
  let verificationCalls = 0;
  const { coordinator } = makeCoordinator(undefined, async args => {
    verificationCalls += 1;
    return finalizedSettlementFixture(args);
  });
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());

  for (const [signature, outputAmount] of [
    ["!".repeat(64), "987654"],
    ["4".repeat(63), "987654"],
    ["4".repeat(64), "0"],
    ["4".repeat(64), "01"],
    ["4".repeat(64), "18446744073709551616"]
  ]) {
    const result = await post(coordinator, "/confirm", {
      idempotencyKey: "order-key-0001", signature, outputAmount
    });
    assert.equal(result.status, 400);
    assert.match(result.body.error, /valid base58 transaction signature|positive u64 decimal output amount/);
  }
  assert.equal(verificationCalls, 0);
  assert.equal((await coordinator.status()).openPositions, 1);
});

test("confirmation rejects a reservation whose immutable intent or costs change during proof verification", async () => {
  let storage;
  const { coordinator, storage: coordinatorStorage } = makeCoordinator(undefined, async args => {
    const state = storage.values.get("coordinator_state");
    state.reservations["order-key-0001"].allInCosts.baseFeeLamports += 1;
    storage.values.set("coordinator_state", state);
    return finalizedSettlementFixture(args);
  });
  storage = coordinatorStorage;
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());

  const result = await post(coordinator, "/confirm", {
    idempotencyKey: "order-key-0001",
    signature: "4".repeat(64),
    outputAmount: "987654"
  });
  assert.equal(result.status, 409);
  assert.match(result.body.error, /Reservation intent or reserved costs changed/);
  const status = await coordinator.status();
  assert.equal(status.openPositions, 1);
  assert.equal(status.dailySpendUsdCents, 201);
});

test("confirmation rejects inconsistent seeded-address proof summaries and sparse evidence arrays", async () => {
  const invalidProofs = [
    {
      name: "missing completeness attestation",
      overrides: { seededNativeAddressVerificationsComplete: false }
    },
    {
      name: "incorrect item count",
      overrides: { seededNativeAddressVerificationCount: 1 }
    },
    {
      name: "contradictory empty-array aggregate",
      overrides: { seededNativeAddressVerificationAllMatched: true }
    },
    {
      name: "sparse verification array",
      overrides: { seededNativeAddressVerifications: new Array(1), seededNativeAddressVerificationCount: 1,
        seededNativeAddressVerificationAllMatched: true }
    },
    {
      name: "unverified array item",
      overrides: { seededNativeAddressVerifications: [{ verified: false }], seededNativeAddressVerificationCount: 1,
        seededNativeAddressVerificationAllMatched: true }
    }
  ];

  for (const scenario of invalidProofs) {
    const verifier = async args => finalizedSettlementFixture(args, scenario.overrides);
    const { coordinator } = makeCoordinator(undefined, verifier);
    await post(coordinator, "/kill-switch", { enabled: false });
    await post(coordinator, "/reserve", validReservation());
    const result = await post(coordinator, "/confirm", {
      idempotencyKey: "order-key-0001",
      signature: "4".repeat(64),
      outputAmount: "987654"
    });
    assert.equal(result.status, 409, scenario.name);
    assert.match(result.body.error, /settlement proof is incomplete or mismatched/i, scenario.name);
    assert.equal((await coordinator.status()).openPositions, 1, scenario.name);
  }
});

test("corrupt reservation ledger blocks kill-switch deactivation but still permits activation", async () => {
  const { coordinator, storage } = makeCoordinator();
  await post(coordinator, "/kill-switch", { enabled: false });
  const state = storage.values.get("coordinator_state");
  state.reservations = [];
  storage.values.set("coordinator_state", state);

  const deactivate = await post(coordinator, "/kill-switch", { enabled: false });
  assert.equal(deactivate.status, 409);
  assert.match(deactivate.body.error, /reservation ledger is invalid/);

  const activate = await post(coordinator, "/kill-switch", { enabled: true });
  assert.equal(activate.status, 200);
  assert.equal(activate.body.killSwitch, true);
});

test("confirmation rejects accessor-backed finalized proof without invoking proof getters", async () => {
  let getterCalled = false;
  const { coordinator } = makeCoordinator(undefined, async args => {
    const proof = finalizedSettlementFixture(args);
    Object.defineProperty(proof, "verified", {
      enumerable: true,
      get() {
        getterCalled = true;
        throw new Error("unexpected settlement proof getter");
      }
    });
    return proof;
  });
  await post(coordinator, "/kill-switch", { enabled: false });
  await post(coordinator, "/reserve", validReservation());

  const result = await post(coordinator, "/confirm", {
    idempotencyKey: "order-key-0001",
    signature: "4".repeat(64),
    outputAmount: "987654"
  });
  assert.equal(result.status, 409);
  assert.match(result.body.error, /not a plain data record/);
  assert.equal(getterCalled, false);
  assert.equal((await coordinator.status()).openPositions, 1);
});


test("reservation rejects accessor-backed and decorated all-in cost evidence without executing getters", async () => {
  let getterCalls = 0;
  const accessorCosts = trustedEvidence().costs;
  Object.defineProperty(accessorCosts, "maxPriorityFeeLamports", {
    enumerable: true,
    configurable: true,
    get() {
      getterCalls++;
      return 2000;
    }
  });
  const accessorCoordinator = makeCoordinator(async () =>
    trustedEvidence({ costs: accessorCosts })
  ).coordinator;
  await post(accessorCoordinator, "/kill-switch", { enabled: false });
  const accessorResult = await post(accessorCoordinator, "/reserve", validReservation());
  assert.equal(accessorResult.status, 409);
  assert.match(accessorResult.body.error, /only enumerable own data fields/);
  assert.equal(getterCalls, 0);

  const decoratedCosts = {
    ...trustedEvidence().costs,
    source: "unreviewed-provider"
  };
  const decoratedCoordinator = makeCoordinator(async () =>
    trustedEvidence({ costs: decoratedCosts })
  ).coordinator;
  await post(decoratedCoordinator, "/kill-switch", { enabled: false });
  const decoratedResult = await post(decoratedCoordinator, "/reserve", validReservation());
  assert.equal(decoratedResult.status, 409);
  assert.match(decoratedResult.body.error, /missing or unexpected fields/);
  assert.equal((await decoratedCoordinator.status()).openPositions, 0);
});
