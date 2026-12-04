import { fetchTrustedLiveEvidence, verifyFinalizedJupiterSettlement } from "./trusted-live-evidence.mjs";

const MAX_TRADE_USD_CENTS = 300;
const MAX_DAILY_SPEND_USD_CENTS = 500;
const MAX_OPEN_POSITIONS = 10;
// Preserve idempotency history without allowing unbounded Durable Object state growth.
const MAX_RESERVATIONS = 1000;
const MAX_KILL_SWITCH_AUDIT_EVENTS = 1000;
const MAX_COORDINATOR_TOKEN_LENGTH = 256;
const MAX_QUOTE_AGE_MS = 30_000;
const LAMPORTS_PER_SOL = 1_000_000_000;
const EXPECTED_BOT_WALLET = "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy";
const EXPECTED_TOKEN_CHECKS = [
  "mintAuthoritySafe", "freezeAuthoritySafe", "token2022ExtensionsSafe",
  "holderConcentrationSafe", "sellRouteAvailable", "marketLiquiditySafe",
  "marketVolumeSafe", "rugCheckSafe"
];

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

async function readBoundedJson(request, maxBytes = 16384) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Request body required");
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      const error = new Error("Request body too large");
      error.status = 413;
      throw error;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("JSON object required");
  }
  return value;
}

function emptyState() {
  return { killSwitch: true, reservations: {}, killSwitchAudit: [] };
}

function isUtcDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isPlainDataRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype &&
       Object.getPrototypeOf(value) !== null)) return false;
  return Reflect.ownKeys(value).every(key => {
    if (typeof key !== "string") return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && "value" in descriptor && descriptor.enumerable;
  });
}

function readReservationRecords(state) {
  const ledger = state?.reservations;
  if (!isPlainDataRecord(ledger)) {
    throw new Error("Coordinator reservation ledger is invalid; operator review required");
  }
  const records = [];
  for (const key of Reflect.ownKeys(ledger)) {
    const descriptor = Object.getOwnPropertyDescriptor(ledger, key);
    const item = descriptor.value;
    if (typeof key !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(key) ||
        RESERVED_IDEMPOTENCY_KEYS.has(key) || !isPlainDataRecord(item) ||
        item.idempotencyKey !== key ||
        typeof item.intentFingerprint !== "string" || item.intentFingerprint.length === 0 ||
        !Number.isSafeInteger(item.amountCents) || item.amountCents < 0 ||
        !isUtcDay(item.day) ||
        !["pending", "confirmed", "failed", "closed"].includes(item.status)) {
      throw new Error("Coordinator reservation ledger contains an invalid record; operator review required");
    }
    records.push(item);
  }
  return records;
}


function isValidKillSwitchAudit(value, currentKillSwitch) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length > MAX_KILL_SWITCH_AUDIT_EVENTS ||
      Reflect.ownKeys(value).length !== value.length + 1 ||
      (value.length === 0 && currentKillSwitch !== true)) return false;
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    const event = descriptor?.value;
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor) ||
        !isPlainDataRecord(event) ||
        Reflect.ownKeys(event).length !== (Object.hasOwn(event, "reason") ? 5 : 4) ||
        Reflect.ownKeys(event).some(key =>
          !["timestamp", "action", "previousKillSwitch", "killSwitch", "reason"].includes(key)) ||
        !Object.hasOwn(event, "timestamp") ||
        !Object.hasOwn(event, "action") ||
        !Object.hasOwn(event, "previousKillSwitch") ||
        !Object.hasOwn(event, "killSwitch") ||
        (Object.hasOwn(event, "reason") &&
          (typeof event.reason !== "string" || event.reason.length < 1 ||
           event.reason.length > 200 || event.reason.trim() !== event.reason ||
           /[\u0000-\u001f\u007f]/.test(event.reason))) ||
        typeof event.timestamp !== "string" ||
        !Number.isFinite(Date.parse(event.timestamp)) ||
        !["activated", "deactivated"].includes(event.action) ||
        typeof event.previousKillSwitch !== "boolean" ||
        typeof event.killSwitch !== "boolean" ||
        event.killSwitch !== (event.action === "activated")) return false;
  }
  // Each retained event must continue from the prior event. The first retained
  // event may have an unknown predecessor because old entries are bounded/pruned.
  for (let index = 1; index < value.length; index++) {
    if (value[index].previousKillSwitch !== value[index - 1].killSwitch) return false;
  }
  // The latest persisted event must describe the coordinator's actual state.
  if (value.length > 0 && value[value.length - 1].killSwitch !== currentKillSwitch) return false;
  return true;
}

const RESERVED_IDEMPOTENCY_KEYS = new Set([
  "__proto__", "prototype", "constructor", "toString", "toLocaleString",
  "valueOf", "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable",
  "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__"
]);

function validateIdempotencyKey(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(value) ||
      RESERVED_IDEMPOTENCY_KEYS.has(value)) {
    throw new Error("A valid non-reserved idempotency key is required");
  }
  return value;
}

function validateSettlementRequest(signature, outputAmount) {
  if (typeof signature !== "string" ||
      !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) {
    throw new Error("A valid base58 transaction signature is required");
  }
  if (typeof outputAmount !== "string" ||
      !/^[1-9][0-9]{0,19}$/.test(outputAmount) ||
      BigInt(outputAmount) > 18446744073709551615n) {
    throw new Error("A positive u64 decimal output amount is required");
  }
}

function reservationSettlementBinding(item) {
  const costFields = [
    "computeUnitPriceMicroLamports", "computeUnitLimit",
    "maxPriorityFeeLamports", "baseFeeLamports", "tipLamports",
    "rentLamports", "otherOutflowLamports", "totalFeeLamports", "totalLamports"
  ];
  if (!isPlainDataRecord(item) || !isPlainDataRecord(item.allInCosts) ||
      !Number.isSafeInteger(item.amountLamports) || item.amountLamports <= 0 ||
      !Number.isSafeInteger(item.amountCents) || item.amountCents < 0 ||
      !isUtcDay(item.day) ||
      !isPlainDataRecord(item.tokenRiskChecks) ||
      typeof item.idempotencyKey !== "string" ||
      typeof item.intentFingerprint !== "string" ||
      typeof item.inputMint !== "string" ||
      typeof item.outputMint !== "string" ||
      typeof item.destination !== "string" ||
      costFields.some(field => !Object.hasOwn(item.allInCosts, field))) {
    throw new Error("Reservation settlement binding is invalid; operator review required");
  }
  return JSON.stringify([
    item.idempotencyKey, item.intentFingerprint, item.amountLamports,
    item.inputMint, item.outputMint, item.destination,
    item.amountCents, item.day, item.quoteProvider, item.quoteId,
    item.quoteFetchedAt, item.solUsd, item.tokenRiskProvider,
    item.tokenRiskMint, item.tokenRiskFetchedAt,
    Object.keys(item.tokenRiskChecks).sort().map(key => [key, item.tokenRiskChecks[key]]),
    ...costFields.map(field => item.allInCosts[field]),
    item.allInCosts.priorityFeeSource ?? "compute-unit-price"
  ]);
}

function usdCentsFromLamports(amountLamports, solUsd) {
  if (!Number.isSafeInteger(amountLamports) || amountLamports <= 0) {
    throw new Error("Amount must be a positive safe integer in lamports");
  }
  if (!Number.isFinite(solUsd) || solUsd <= 0) {
    throw new Error("A positive trusted SOL/USD quote is required");
  }
  return Math.ceil((amountLamports / LAMPORTS_PER_SOL) * solUsd * 100);
}

function validateAllInCostEvidence(evidence, amountLamports, configuredPriorityFeeCap) {
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) {
    throw new Error("Trusted native cost reconciliation evidence is missing; reservation blocked");
  }
  const evidencePrototype = Object.getPrototypeOf(evidence);
  if (evidencePrototype !== Object.prototype && evidencePrototype !== null) {
    throw new Error("Trusted native cost reconciliation evidence must be a plain data record");
  }
  // Read the attestation flags and cost payload from one descriptor snapshot.
  // A costs object alone is not proof that the independent reconciler completed.
  const evidenceDescriptors = Object.getOwnPropertyDescriptors(evidence);
  for (const field of ["nativeCostReconciliationComplete", "allInCostsVerified"]) {
    const descriptor = evidenceDescriptors[field];
    if (!descriptor || !Object.hasOwn(descriptor, "value") ||
        descriptor.enumerable !== true || descriptor.value !== true) {
      throw new Error("Trusted native cost reconciliation attestations are incomplete; reservation blocked");
    }
  }
  const costsDescriptor = evidenceDescriptors.costs;
  if (!costsDescriptor || !Object.hasOwn(costsDescriptor, "value") ||
      costsDescriptor.enumerable !== true) {
    throw new Error("Trusted all-in transaction cost evidence is missing or is not an enumerable own data field; reservation blocked");
  }
  const costs = costsDescriptor.value;
  if (!Number.isSafeInteger(configuredPriorityFeeCap) || configuredPriorityFeeCap < 0) {
    throw new Error("Reviewed maximum priority fee is not configured; reservation blocked");
  }
  const fields = [
    "computeUnitPriceMicroLamports", "computeUnitLimit",
    "maxPriorityFeeLamports", "baseFeeLamports", "tipLamports",
    "rentLamports", "otherOutflowLamports"
  ];
  const optionalFields = ["priorityFeeSource"];
  if (!costs || typeof costs !== "object" || Array.isArray(costs)) {
    throw new Error("Trusted all-in transaction cost evidence is missing; reservation blocked");
  }
  const prototype = Object.getPrototypeOf(costs);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error("Trusted all-in transaction cost evidence must be a plain data record");
  }
  // Evidence is consumed at a security boundary. Snapshot own data descriptors
  // once so getters cannot execute or return different values between checks.
  const descriptors = Object.getOwnPropertyDescriptors(costs);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.length < fields.length || keys.length > fields.length + optionalFields.length ||
      keys.some(key => typeof key !== "string" || (!fields.includes(key) && !optionalFields.includes(key))) ||
      fields.some(field => !Object.hasOwn(descriptors, field))) {
    throw new Error("Trusted all-in transaction cost evidence has missing or unexpected fields");
  }
  const snapshot = Object.create(null);
  for (const field of fields) {
    const descriptor = descriptors[field];
    if (!Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error("Trusted all-in transaction cost evidence must contain only enumerable own data fields");
    }
    snapshot[field] = descriptor.value;
  }
  if (Object.hasOwn(descriptors, "priorityFeeSource")) {
    const descriptor = descriptors.priorityFeeSource;
    if (!Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error("Trusted all-in transaction cost evidence must contain only enumerable own data fields");
    }
    if (descriptor.value !== "v1-message-config" && descriptor.value !== "compute-unit-price") {
      throw new Error("Trusted all-in transaction cost evidence has an invalid priority fee source");
    }
  }
  const feeSource = Object.hasOwn(descriptors, "priorityFeeSource")
    ? descriptors.priorityFeeSource.value : "compute-unit-price";
  if (feeSource !== "compute-unit-price" && feeSource !== "v1-message-config") {
    throw new Error("Trusted all-in transaction cost evidence has an invalid priority fee source");
  }
  const priceText = snapshot.computeUnitPriceMicroLamports;
  if (!Number.isSafeInteger(snapshot.computeUnitLimit) || snapshot.computeUnitLimit < 1 ||
      snapshot.computeUnitLimit > 1_400_000 ||
      (feeSource === "compute-unit-price" &&
        (typeof priceText !== "string" ||
         !/^(?:0|[1-9]\d{0,19})$/.test(priceText) ||
         BigInt(priceText) > 18446744073709551615n)) ||
      (feeSource === "v1-message-config" && priceText !== null)) {
    throw new Error("Trusted compute budget evidence is invalid");
  }
  for (const field of ["maxPriorityFeeLamports", "baseFeeLamports", "tipLamports", "rentLamports", "otherOutflowLamports"]) {
    if (!Number.isSafeInteger(snapshot[field]) || snapshot[field] < 0) {
      throw new Error("Trusted all-in transaction cost evidence is invalid");
    }
  }
  if (feeSource === "compute-unit-price") {
    const calculatedPriority = (BigInt(priceText) * BigInt(snapshot.computeUnitLimit) + 999_999n) / 1_000_000n;
    if (calculatedPriority > BigInt(Number.MAX_SAFE_INTEGER) ||
        Number(calculatedPriority) !== snapshot.maxPriorityFeeLamports) {
      throw new Error("Priority fee does not match the verified compute budget");
    }
  }
  if (snapshot.maxPriorityFeeLamports > configuredPriorityFeeCap) {
    throw new Error("Priority fee exceeds the reviewed maximum");
  }
  const fees = BigInt(snapshot.maxPriorityFeeLamports) + BigInt(snapshot.baseFeeLamports) +
    BigInt(snapshot.tipLamports) + BigInt(snapshot.rentLamports) + BigInt(snapshot.otherOutflowLamports);
  const total = BigInt(amountLamports) + fees;
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("All-in transaction cost exceeds safe accounting limits");
  }
  return Object.freeze({
    priorityFeeSource: feeSource,
    computeUnitPriceMicroLamports: priceText,
    computeUnitLimit: snapshot.computeUnitLimit,
    maxPriorityFeeLamports: snapshot.maxPriorityFeeLamports,
    baseFeeLamports: snapshot.baseFeeLamports,
    tipLamports: snapshot.tipLamports,
    rentLamports: snapshot.rentLamports,
    otherOutflowLamports: snapshot.otherOutflowLamports,
    totalFeeLamports: Number(fees),
    totalLamports: Number(total)
  });
}

function currentUtcDay(now) {
  return new Date(now).toISOString().slice(0, 10);
}

function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let mismatch = 0;
  for (let i = 0; i < left.length; i++) mismatch |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return mismatch === 0;
}

function orderIntentFingerprint(body, amountLamports) {
  const base58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const inputMint = String(body?.inputMint || "");
  const outputMint = String(body?.outputMint || "");
  const destination = String(body?.destination || "");
  const slippageBps = Number(body?.slippageBps);
  if (!base58.test(inputMint) || !base58.test(outputMint) || inputMint === outputMint ||
      !base58.test(destination) || destination !== EXPECTED_BOT_WALLET ||
      !Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 100 ||
      inputMint !== "So11111111111111111111111111111111111111112") {
    throw new Error("Complete immutable order intent is required");
  }
  return JSON.stringify({ amountLamports, inputMint, outputMint, destination, slippageBps });
}

/**
 * SQLite-backed Durable Object coordinator.
 *
 * This class is an isolated safety primitive only. The current Worker does not
 * call it, and it does not request quotes, build transactions, sign, or submit.
 * Its namespace must be bound only to trusted server-side Worker code.
 */
export class LiveTradeCoordinator {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    // Injectable only in isolated unit tests; production Worker bindings cannot carry functions.
    this.fetchLiveEvidence = env?.FETCH_TRUSTED_LIVE_EVIDENCE || fetchTrustedLiveEvidence;
    this.verifySettlement = env?.VERIFY_FINALIZED_SETTLEMENT || verifyFinalizedJupiterSettlement;
  }

  authorizeOperator(request) {
    const expected = String(this.env?.COORDINATOR_OPERATOR_TOKEN || "");
    const supplied = request.headers.get("X-Operator-Token") || "";
    const internal = String(this.env?.COORDINATOR_INTERNAL_TOKEN || "");
    return expected.length >= 32 && expected.length <= MAX_COORDINATOR_TOKEN_LENGTH &&
      supplied.length >= 32 && supplied.length <= MAX_COORDINATOR_TOKEN_LENGTH &&
      expected !== internal && constantTimeEqual(supplied, expected);
  }

  async withState(operation) {
    return this.ctx.storage.transaction(async txn => {
      const stored = await txn.get("coordinator_state");
      const state = stored === undefined ? emptyState() : stored;
      if (!isPlainDataRecord(state) ||
          typeof state.killSwitch !== "boolean" ||
          !Object.hasOwn(state, "reservations") ||
          !Object.hasOwn(state, "killSwitchAudit") ||
          !isValidKillSwitchAudit(state.killSwitchAudit, state.killSwitch)) {
        throw new Error("Coordinator state is invalid; operator review required");
      }
      const result = await operation(state);
      await txn.put("coordinator_state", state);
      return result;
    });
  }

  async fetch(request) {
    const expectedToken = String(this.env?.COORDINATOR_INTERNAL_TOKEN || "");
    const authorization = request.headers.get("Authorization") || "";
    const match = /^Bearer ([^\s]+)$/i.exec(authorization);
    const suppliedToken = match ? match[1] : "";
    if (expectedToken.length < 32 || expectedToken.length > MAX_COORDINATOR_TOKEN_LENGTH ||
        suppliedToken.length < 32 || suppliedToken.length > MAX_COORDINATOR_TOKEN_LENGTH ||
        !constantTimeEqual(suppliedToken, expectedToken)) {
      return json({ error: "Unauthorized coordinator request" }, 401);
    }
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/status") {
      try {
        return json(await this.status());
      } catch (error) {
        return json({ error: String(error?.message || error) }, 409);
      }
    }
    if (request.method === "GET" && url.pathname === "/audit") {
      if (!this.authorizeOperator(request)) return json({ error: "Unauthorized operator request" }, 401);
      try {
        return json(await this.killSwitchAudit());
      } catch {
        return json({ error: "Coordinator audit is invalid; operator review required" }, 409);
      }
    }
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

    let body;
    try {
      body = await readBoundedJson(request);
    } catch (error) {
      return json(
        { error: error.status === 413 ? "Request body too large" : "Invalid JSON body" },
        error.status || 400
      );
    }

    try {
      if (url.pathname === "/reserve") return json(await this.reserve(body));
      if (url.pathname === "/confirm") return json(await this.transition(body, "confirmed"));
      if (url.pathname === "/fail") return json(await this.transition(body, "failed"));
      if (url.pathname === "/close") return json(await this.transition(body, "closed"));
      if (url.pathname === "/kill-switch") {
        if (!this.authorizeOperator(request)) return json({ error: "Unauthorized operator request" }, 401);
        return json(await this.setKillSwitch(body));
      }
      return json({ error: "Not found" }, 404);
    } catch (error) {
      const message = String(error?.message || error);
      const status = /limit|disabled|stale|risk|already|state|quote|switch|position|submission|proof|semantic|lookup|history|capacity|ledger|evidence|attestation|compute budget|priority fee|reviewed maximum|replay|confirmed|Idempotency key reused/i.test(message) ? 409 : 400;
      return json({ error: message }, status);
    }
  }

  async reserve(body) {
    const key = validateIdempotencyKey(body?.idempotencyKey);
    const amountLamports = Number(body?.amountLamports);
    if (!Number.isSafeInteger(amountLamports) || amountLamports <= 0) {
      throw new Error("Amount must be a positive safe integer in lamports");
    }
    const intentFingerprint = orderIntentFingerprint(body, amountLamports);

    // Fast idempotent retry path: do not require a still-fresh quote for an
    // order that has already been reserved with exactly the same immutable intent.
    const previous = await this.withState(state => {
      // The emergency stop takes precedence over every retry, including an
      // already-reserved idempotent request. A duplicate response must never
      // be mistaken for permission to continue toward signing or submission.
      if (state.killSwitch !== false) throw new Error("Emergency kill switch is active");
      const records = readReservationRecords(state);
      const existing = Object.hasOwn(state.reservations, key) ? state.reservations[key] : undefined;
      if (!existing) {
        if (records.length >= MAX_RESERVATIONS) {
          throw new Error("Coordinator reservation history capacity reached; operator review required");
        }
        return null;
      }
      if (existing.intentFingerprint !== intentFingerprint) {
        throw new Error("Idempotency key reused with a different order intent");
      }
      return { ok: true, duplicate: true, reservation: existing };
    });
    if (previous) return previous;

    // Recheck the kill switch before making external requests.
    const stopped = await this.withState(state => state.killSwitch !== false);
    if (stopped) throw new Error("Emergency kill switch is active");

    // All price and risk evidence is fetched by trusted server code. Any
    // browser-supplied solUsd, quoteTimestamp, quoteId, or riskPassed is ignored.
    const evidence = await this.fetchLiveEvidence(
      body.outputMint,
      this.env?.FETCH_IMPL || fetch,
      this.env?.ALCHEMY_API_KEY || "",
      this.env?.JUPITER_API_KEY || ""
    );
    const quote = evidence?.quote;
    const risk = evidence?.risk;
    if (evidence?.passed !== true || risk?.passed !== true ||
        risk?.mint !== body.outputMint ||
        typeof risk?.checks !== "object" || risk.checks === null ||
        EXPECTED_TOKEN_CHECKS.some(name => risk.checks[name] !== true) ||
        Object.values(risk.checks).some(value => value !== true)) {
      throw new Error("Trusted token risk checks are missing, mismatched, or failed; reservation blocked");
    }
    // A boolean risk flag alone is insufficient: require an explicit semantic
    // verification attestation before any reservation can pass the coordinator.
    if (risk.sellRoute?.semanticInstructionVerification !== true ||
        risk.sellRoute?.routeVerification !== "semantically-verified") {
      throw new Error("Jupiter instruction semantics and lookup tables are not verified; reservation blocked");
    }
    const riskTimestamp = risk.fetchedAt;
    if (!Number.isFinite(riskTimestamp) || riskTimestamp > Date.now() + 5000 ||
        Date.now() - riskTimestamp > MAX_QUOTE_AGE_MS) {
      throw new Error("Trusted token risk evidence is stale");
    }
    if (quote?.provider !== "Coinbase" || quote?.pair !== "SOL/USD" ||
        typeof quote.quoteId !== "string" || !quote.quoteId) {
      throw new Error("Trusted SOL/USD quote identity is invalid");
    }
    const quoteTimestamp = quote.fetchedAt;
    const now = Date.now();
    if (!Number.isFinite(quoteTimestamp) || quoteTimestamp > now + 5000 ||
        now - quoteTimestamp > MAX_QUOTE_AGE_MS) {
      throw new Error("Trusted SOL/USD quote is stale");
    }
    // Cost evidence must come from trusted server-side route/build analysis.
    // Never accept fee estimates supplied by the browser.
    const priorityFeeCapText = String(this.env?.LIVE_MAX_PRIORITY_FEE_LAMPORTS ?? "");
    if (!/^\d{1,16}$/.test(priorityFeeCapText) ||
        !Number.isSafeInteger(Number(priorityFeeCapText))) {
      throw new Error("Reviewed maximum priority fee is not configured; reservation blocked");
    }
    const allInCosts = validateAllInCostEvidence(
      evidence, amountLamports, Number(priorityFeeCapText)
    );
    const amountCents = usdCentsFromLamports(allInCosts.totalLamports, quote.price);
    if (amountCents > MAX_TRADE_USD_CENTS) throw new Error("Per-trade all-in USD limit exceeded");

    return this.withState(state => {
      // Recheck after network calls to protect against concurrent reservations
      // and a kill-switch activation while external evidence was being fetched.
      // The stop must also precede the duplicate check here: an in-flight
      // request may reach this transaction after another request reserved the
      // same key and the operator activated the stop.
      if (state.killSwitch !== false) throw new Error("Emergency kill switch is active");
      const existing = state.reservations[key];
      if (existing) {
        if (existing.intentFingerprint !== intentFingerprint) {
          throw new Error("Idempotency key reused with a different order intent");
        }
        return { ok: true, duplicate: true, reservation: existing };
      }

      // Evidence can expire while this request waits for the serialized
      // Durable Object transaction. Recheck both timestamps at the commit
      // boundary so queued work cannot reserve against stale market/risk data.
      const committedAt = Date.now();
      if (!Number.isFinite(quoteTimestamp) || quoteTimestamp > committedAt + 5000 ||
          committedAt - quoteTimestamp > MAX_QUOTE_AGE_MS ||
          !Number.isFinite(riskTimestamp) || riskTimestamp > committedAt + 5000 ||
          committedAt - riskTimestamp > MAX_QUOTE_AGE_MS) {
        throw new Error("Trusted quote or token risk evidence became stale before reservation commit");
      }

      const records = readReservationRecords(state);
      if (records.length >= MAX_RESERVATIONS) {
        throw new Error("Coordinator reservation history capacity reached; operator review required");
      }
      const day = currentUtcDay(committedAt);
      const dailySpend = records
        .filter(item => item.day === day && item.status !== "failed")
        .reduce((sum, item) => sum + item.amountCents, 0);
      if (dailySpend + amountCents > MAX_DAILY_SPEND_USD_CENTS) {
        throw new Error("Daily USD spend limit exceeded");
      }
      const openPositions = records.filter(item =>
        item.status === "pending" || item.status === "confirmed"
      ).length;
      if (openPositions >= MAX_OPEN_POSITIONS) throw new Error("Maximum open positions reached");

      const reservation = {
        idempotencyKey: key,
        amountLamports,
        allInCosts,
        inputMint: body.inputMint,
        outputMint: body.outputMint,
        destination: body.destination,
        intentFingerprint,
        quoteProvider: quote.provider,
        quoteId: quote.quoteId,
        quoteFetchedAt: new Date(quoteTimestamp).toISOString(),
        solUsd: quote.price,
        tokenRiskProvider: risk.provider,
        tokenRiskMint: risk.mint,
        tokenRiskFetchedAt: new Date(riskTimestamp).toISOString(),
        tokenRiskChecks: risk.checks,
        amountCents,
        day,
        status: "pending",
        createdAt: new Date(committedAt).toISOString()
      };
      state.reservations[key] = reservation;
      return { ok: true, duplicate: false, reservation };
    });
  }

  async transition(body, targetStatus) {
    // Failure/closure require an independently verifiable non-submission or
    // exit proof, which is not implemented. Confirmation requires finalized
    // on-chain signature and exact owner-scoped input/output token deltas.
    if (targetStatus !== "confirmed") {
      throw new Error("Independent failure and close proofs are not implemented; state transitions are disabled");
    }
    const key = validateIdempotencyKey(body?.idempotencyKey);
    const signature = body?.signature;
    const outputAmount = body?.outputAmount;
    validateSettlementRequest(signature, outputAmount);
    // The emergency stop blocks new reservations, not reconciliation of a
    // transaction that may already have been submitted. Confirmation below
    // still requires independent finalized on-chain settlement proof.
    const reservation = await this.withState(state => {
      readReservationRecords(state);
      const item = Object.hasOwn(state.reservations, key) ? state.reservations[key] : undefined;
      if (!item) throw new Error("Reservation does not exist");
      if (item.status === "confirmed") {
        if (item.settlementProof?.signature !== signature ||
            item.settlementProof?.outputAmount !== outputAmount) {
          throw new Error("Confirmed reservation cannot be replayed with different settlement details");
        }
        return { alreadyConfirmed: true, item };
      }
      if (item.status !== "pending") throw new Error("Only a pending reservation can be confirmed");
      return {
        alreadyConfirmed: false,
        item,
        settlementBinding: reservationSettlementBinding(item)
      };
    });
    if (reservation.alreadyConfirmed) {
      return { ok: true, duplicate: true, reservation: reservation.item };
    }
    const proof = await this.verifySettlement({
      signature,
      inputMint: reservation.item.inputMint,
      outputMint: reservation.item.outputMint,
      inputAmount: String(reservation.item.amountLamports),
      outputAmount,
      expectedOwner: EXPECTED_BOT_WALLET
    }, this.env?.FETCH_IMPL || fetch);
    if (!isPlainDataRecord(proof)) {
      throw new Error("Independent finalized settlement proof is not a plain data record");
    }
    const seededVerifications = proof.seededNativeAddressVerifications;
    const seededArrayValid = Array.isArray(seededVerifications) &&
      Object.getPrototypeOf(seededVerifications) === Array.prototype &&
      Reflect.ownKeys(seededVerifications).length === seededVerifications.length + 1 &&
      Array.from({ length: seededVerifications.length }, (_, index) => {
        const descriptor = Object.getOwnPropertyDescriptor(seededVerifications, String(index));
        return descriptor && descriptor.enumerable && "value" in descriptor &&
          isPlainDataRecord(descriptor.value) && descriptor.value.verified === true;
      }).every(Boolean);
    const seededSummaryValid = seededArrayValid &&
      proof.seededNativeAddressVerificationsComplete === true &&
      proof.seededNativeAddressVerificationCount === seededVerifications.length &&
      proof.seededNativeAddressVerificationFailed === false &&
      proof.seededNativeAddressVerificationAllMatched ===
        (seededVerifications.length > 0 ? true : null);
    if (!seededSummaryValid || proof.verified !== true ||
        proof.signature !== signature ||
        proof.inputMint !== reservation.item.inputMint ||
        proof.inputAmount !== String(reservation.item.amountLamports) ||
        proof.outputMint !== reservation.item.outputMint ||
        proof.outputAmount !== outputAmount ||
        proof.owner !== EXPECTED_BOT_WALLET ||
        proof.confirmationStatus !== "finalized" ||
        proof.cpiVerification !== true ||
        proof.semanticInstructionVerification !== true ||
        proof.routeVerification !== "semantically-verified") {
      throw new Error("Independent finalized settlement proof is incomplete or mismatched, or lacks semantic CPI verification");
    }
    // A token-balance proof alone cannot settle the reserved all-in spend.
    // Require the finalized-transaction verifier to independently attest the
    // same fee/outflow breakdown that was reserved before submission.
    const expectedCosts = reservation.item.allInCosts;
    const settledCosts = proof.costs;
    const costFields = [
      "computeUnitPriceMicroLamports", "computeUnitLimit",
      "maxPriorityFeeLamports", "baseFeeLamports", "tipLamports",
      "rentLamports", "otherOutflowLamports", "totalFeeLamports", "totalLamports"
    ];
    if (proof.nativeCostReconciliationComplete !== true ||
        proof.allInCostsVerified !== true ||
        !expectedCosts || !isPlainDataRecord(settledCosts) ||
        costFields.some(field => !Object.prototype.hasOwnProperty.call(settledCosts, field) ||
          settledCosts[field] !== expectedCosts[field]) ||
        (settledCosts.priorityFeeSource ?? "compute-unit-price") !==
          (expectedCosts.priorityFeeSource ?? "compute-unit-price")) {
      throw new Error("Finalized settlement lacks matching independently verified all-in cost evidence");
    }
    return this.withState(state => {
      readReservationRecords(state);
      const item = Object.hasOwn(state.reservations, key) ? state.reservations[key] : undefined;
      if (!item) throw new Error("Reservation does not exist");
      // Another identical confirmation may finish while this request verifies
      // the same finalized transaction. Treat that exact-signature replay as
      // idempotent; never overwrite a different settlement proof.
      if (item.status === "confirmed") {
        if (item.settlementProof?.signature !== signature ||
            item.settlementProof?.outputAmount !== outputAmount) {
          throw new Error("Confirmed reservation cannot be replayed with different settlement details");
        }
        return { ok: true, duplicate: true, reservation: item };
      }
      if (item.status !== "pending") {
        throw new Error("Reservation state changed while settlement proof was being verified");
      }
      if (reservationSettlementBinding(item) !== reservation.settlementBinding) {
        throw new Error("Reservation intent or reserved costs changed while settlement proof was being verified");
      }
      item.status = "confirmed";
      item.settlementProof = proof;
      item.confirmedAt = new Date().toISOString();
      return { ok: true, duplicate: false, reservation: item };
    });
  }

  async setKillSwitch(body) {
    if (typeof body?.enabled !== "boolean") throw new Error("enabled must be a boolean");
    if (typeof body.reason !== "string" || body.reason.length < 1 ||
        body.reason.length > 200 || body.reason.trim() !== body.reason ||
        /[\u0000-\u001f\u007f]/.test(body.reason)) {
      throw new Error("A concise operator reason (1-200 characters) is required");
    }
    return this.ctx.storage.transaction(async txn => {
      const stored = await txn.get("coordinator_state");
      const state = stored === undefined ? emptyState() : stored;
      if (!isPlainDataRecord(state) ||
          typeof state.killSwitch !== "boolean" ||
          !Object.hasOwn(state, "reservations") ||
          !Object.hasOwn(state, "killSwitchAudit") ||
          (Object.hasOwn(state, "killSwitchAuditIntegrityBlocked") &&
            typeof state.killSwitchAuditIntegrityBlocked !== "boolean")) {
        throw new Error("Coordinator state is invalid; operator review required");
      }

      const auditValid = state.killSwitchAuditIntegrityBlocked !== true &&
        isValidKillSwitchAudit(state.killSwitchAudit, state.killSwitch);
      if (body.enabled === false) {
        if (!auditValid) {
          throw new Error("Coordinator kill-switch audit is invalid; operator review required");
        }
        // Never disable the emergency stop while persisted reservation state is corrupt.
        readReservationRecords(state);
      }

      const previous = state.killSwitch !== false;
      const timestamp = new Date().toISOString();
      state.killSwitch = body.enabled;
      state.killSwitchUpdatedAt = timestamp;

      // Emergency activation must remain available even when audit history is
      // corrupt. Latch the integrity failure so a later request cannot treat
      // an empty history as a fresh, valid initial state and disable the stop.
      if (!auditValid) state.killSwitchAuditIntegrityBlocked = true;
      if (auditValid) {
        state.killSwitchAudit.push({
          timestamp,
          action: body.enabled ? "activated" : "deactivated",
          previousKillSwitch: previous,
          killSwitch: body.enabled,
          reason: body.reason
        });
        if (state.killSwitchAudit.length > MAX_KILL_SWITCH_AUDIT_EVENTS) {
          state.killSwitchAudit.splice(0, state.killSwitchAudit.length - MAX_KILL_SWITCH_AUDIT_EVENTS);
        }
      }

      await txn.put("coordinator_state", state);
      return {
        ok: true,
        killSwitch: state.killSwitch,
        auditRecorded: auditValid
      };
    });
  }

  async killSwitchAudit() {
    return this.withState(state => {
      if (!isValidKillSwitchAudit(state.killSwitchAudit, state.killSwitch)) {
        throw new Error("Coordinator kill-switch audit is invalid; operator review required");
      }
      // Return an explicit allowlist projection; never serialize arbitrary persisted fields.
      return { events: state.killSwitchAudit.map(event => ({
        timestamp: event.timestamp,
        action: event.action,
        previousKillSwitch: event.previousKillSwitch,
        killSwitch: event.killSwitch,
        ...(Object.hasOwn(event, "reason") ? { reason: event.reason } : {})
      })) };
    });
  }

  async status() {
    return this.withState(state => {
      const day = currentUtcDay(Date.now());
      const records = readReservationRecords(state);
      return {
        killSwitch: state.killSwitch !== false,
        dailySpendUsdCents: records
          .filter(item => item.day === day && item.status !== "failed")
          .reduce((sum, item) => sum + item.amountCents, 0),
        openPositions: records.filter(item =>
          item.status === "pending" || item.status === "confirmed"
        ).length,
        limits: {
          maxTradeUsdCents: MAX_TRADE_USD_CENTS,
          maxDailySpendUsdCents: MAX_DAILY_SPEND_USD_CENTS,
          maxOpenPositions: MAX_OPEN_POSITIONS,
          maxReservations: MAX_RESERVATIONS,
          maxQuoteAgeMs: MAX_QUOTE_AGE_MS
        }
      };
    });
  }
}
