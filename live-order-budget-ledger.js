/**
 * Atomic, authenticated daily-budget and open-position reservation ledger.
 * Durable Object storage only. This module never signs or submits transactions.
 */
import { sealLedgerEntry, verifyLedgerEntry } from "./live-order-ledger-integrity.js";

const STATE_KEY = "live-budget:state";
const RESERVATION_PREFIX = "live-budget:reservation:";
const ID_PATTERN = /^[A-Za-z0-9._:-]{16,128}$/;
const INTEGER_PATTERN = /^(0|[1-9][0-9]{0,39})$/;
const RESERVATION_TTL_MS = 5 * 60 * 1000;

function validInteger(value, { positive = false } = {}) {
  return typeof value === "string" && INTEGER_PATTERN.test(value) &&
    (!positive || BigInt(value) > 0n);
}
function utcDay(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}
function validStateShape(state) {
  return !!state && typeof state === "object" && !Array.isArray(state) &&
    Object.keys(state).sort().join(",") ===
      "committedLamports,day,openPositions,reservedLamports,reservedPositions,version" &&
    typeof state.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(state.day) &&
    validInteger(state.committedLamports) && validInteger(state.reservedLamports) &&
    Number.isSafeInteger(state.openPositions) && state.openPositions >= 0 &&
    Number.isSafeInteger(state.reservedPositions) && state.reservedPositions >= 0 &&
    Number.isSafeInteger(state.version) && state.version >= 1;
}
function validReservationShape(value, id) {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort().join(",") ===
      "amountLamports,day,expiresAt,feeLamports,id,owner,sessionBinding,status,totalLamports" &&
    value.id === id && ID_PATTERN.test(value.id) &&
    (value.owner === null || (typeof value.owner === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value.owner))) &&
    (value.sessionBinding === null || (typeof value.sessionBinding === "string" && /^[a-f0-9]{64}$/.test(value.sessionBinding))) &&
    ((value.owner === null) === (value.sessionBinding === null)) &&
    /^\d{4}-\d{2}-\d{2}$/.test(value.day) &&
    validInteger(value.amountLamports, { positive: true }) &&
    validInteger(value.feeLamports) && validInteger(value.totalLamports, { positive: true }) &&
    BigInt(value.amountLamports) + BigInt(value.feeLamports) === BigInt(value.totalLamports) &&
    Number.isSafeInteger(value.expiresAt) && value.expiresAt > 0 &&
    ["reserved", "committed", "released", "expired"].includes(value.status);
}
async function readAuthenticated(storage, key, shape, secret) {
  const entry = await storage.get(key);
  if (entry === undefined) return null;
  const { integrity, ...payload } = entry;
  if (!shape(payload) || !(await verifyLedgerEntry(entry, secret))) {
    throw new Error("Stored live-budget ledger record failed integrity validation");
  }
  return payload;
}

export class LiveOrderBudgetLedger {
  constructor(storage, { integritySecret, now = Date.now } = {}) {
    if (!storage || typeof storage.transaction !== "function") {
      throw new TypeError("Transactional Durable Object storage is required");
    }
    if (typeof integritySecret !== "string" ||
        new TextEncoder().encode(integritySecret).byteLength < 32) {
      throw new TypeError("A server-side budget-ledger integrity secret is required");
    }
    if (typeof now !== "function") throw new TypeError("A trusted budget-ledger clock is required");
    this.storage = storage;
    this.secret = integritySecret;
    this.now = now;
  }

  /**
   * Expire stale reservations and return their capacity in this transaction.
   * Corrupt records abort the sweep without partial release.
   */
  async expireReservationsInTransaction(transaction, { limit = 1000 } = {}) {
    if (!transaction || typeof transaction.get !== "function" ||
        typeof transaction.put !== "function" || typeof transaction.list !== "function" ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
      return { ok: false, reason: "A valid caller-owned expiry transaction and bounded limit are required" };
    }
    const now = this.now();
    if (!Number.isSafeInteger(now) || now <= 0) return { ok: false, reason: "Budget ledger clock is invalid" };
    const today = utcDay(now);
    const rows = await transaction.list({ prefix: RESERVATION_PREFIX, limit });
    if (!(rows instanceof Map)) return { ok: false, reason: "Budget reservation index is unavailable" };
    const storedState = await readAuthenticated(transaction, STATE_KEY, validStateShape, this.secret);
    if (!storedState && rows.size > 0) return { ok: false, reason: "Budget state is unavailable for reservation recovery" };
    if (!storedState) return { ok: true, expired: 0, snapshot: null };
    const state = { ...storedState };
    let changed = false;
    if (state.day !== today) {
      state.day = today;
      state.committedLamports = "0";
      state.reservedLamports = "0";
      changed = true;
    }
    let expired = 0;
    for (const [key] of rows) {
      if (typeof key !== "string" || !key.startsWith(RESERVATION_PREFIX)) return { ok: false, reason: "Budget reservation index contains an invalid key" };
      const id = key.slice(RESERVATION_PREFIX.length);
      const reservation = await readAuthenticated(transaction, key, value => validReservationShape(value, id), this.secret);
      if (!reservation || reservation.status !== "reserved" || (reservation.expiresAt > now && reservation.day === today)) continue;
      if (state.reservedPositions < 1) return { ok: false, reason: "Reserved-position counter is inconsistent during expiry recovery" };
      state.reservedPositions -= 1;
      if (reservation.day === state.day) {
        const remaining = BigInt(state.reservedLamports) - BigInt(reservation.totalLamports);
        if (remaining < 0n) return { ok: false, reason: "Reserved budget counter is inconsistent during expiry recovery" };
        state.reservedLamports = remaining.toString();
      }
      await transaction.put(key, await sealLedgerEntry({ ...reservation, status: "expired" }, this.secret));
      expired += 1;
      changed = true;
    }
    if (changed) {
      state.version += 1;
      await transaction.put(STATE_KEY, await sealLedgerEntry(state, this.secret));
    }
    return { ok: true, expired, snapshot: state };
  }

  async expireReservations({ limit = 1000 } = {}) {
    return this.storage.transaction(transaction => this.expireReservationsInTransaction(transaction, { limit }));
  }
  async reserve({
    reservationId, amountLamports, feeLamports = "0",
    maxOrderLamports, maxDailyLamports, maxOpenPositions,
    owner = null, sessionBinding = null
  }, transaction = null) {
    if (typeof reservationId !== "string" || !ID_PATTERN.test(reservationId) ||
        !validInteger(amountLamports, { positive: true }) || !validInteger(feeLamports) ||
        !validInteger(maxOrderLamports, { positive: true }) ||
        !validInteger(maxDailyLamports, { positive: true }) ||
        !Number.isSafeInteger(maxOpenPositions) || maxOpenPositions < 1 ||
        !((owner === null && sessionBinding === null) ||
          (typeof owner === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(owner) &&
           typeof sessionBinding === "string" && /^[a-f0-9]{64}$/.test(sessionBinding)))) {
      return { ok: false, reason: "Budget reservation fields or trusted limits are invalid" };
    }
    const now = this.now();
    if (!Number.isSafeInteger(now) || now <= 0) {
      return { ok: false, reason: "Budget reservation clock is invalid" };
    }
    const amount = BigInt(amountLamports);
    const fee = BigInt(feeLamports);
    const total = amount + fee;
    if (total > BigInt(maxOrderLamports) || total > BigInt(maxDailyLamports)) {
      return { ok: false, reason: "Order amount and fee exceed the trusted budget limit" };
    }
    const day = utcDay(now);
    if (transaction !== null && (!transaction || typeof transaction.get !== "function" ||
        typeof transaction.put !== "function")) {
      return { ok: false, reason: "A valid caller-owned budget transaction is required" };
    }
    const reservationKey = RESERVATION_PREFIX + reservationId;
    const run = async txn => {
      const recovery = await this.expireReservationsInTransaction(txn);
      if (!recovery.ok) return recovery;
      const [storedState, storedReservation] = await Promise.all([
        readAuthenticated(txn, STATE_KEY, validStateShape, this.secret),
        readAuthenticated(txn, reservationKey, value => validReservationShape(value, reservationId), this.secret)
      ]);
      if (owner !== null) {
        const proofEntry = await txn.get("wallet-ownership-proof:v1:" + owner);
        if (!proofEntry || !(await verifyLedgerEntry(proofEntry, this.secret))) {
          return { ok: false, reason: "Verified wallet ownership proof is unavailable" };
        }
        const { integrity: _proofIntegrity, ...proof } = proofEntry;
        const proofKeys = Object.keys(proof).sort().join(",");
        const proofExpiry = Date.parse(proof.expiresAt);
        const proofVerifiedAt = Date.parse(proof.verifiedAt);
        if (proofKeys !== "challengeId,evidenceClass,expiresAt,owner,sessionBinding,transactionAuthorization,verifiedAt" ||
            proof.owner !== owner || proof.sessionBinding !== sessionBinding ||
            proof.evidenceClass !== "ed25519-wallet-ownership-challenge" ||
            proof.transactionAuthorization !== false ||
            typeof proof.challengeId !== "string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(proof.challengeId) ||
            !Number.isFinite(proofExpiry) || !Number.isFinite(proofVerifiedAt) ||
            proofVerifiedAt > now || proofExpiry <= now || proofExpiry <= proofVerifiedAt ||
            proofExpiry - proofVerifiedAt > 10 * 60 * 1000) {
          return { ok: false, reason: "Wallet ownership proof is expired or bound to another session" };
        }
      }
      if (storedReservation) {
        const same = storedReservation.amountLamports === amountLamports &&
          storedReservation.feeLamports === feeLamports &&
          storedReservation.owner === owner && storedReservation.sessionBinding === sessionBinding;
        if (!same) return { ok: false, conflict: true, reason: "Reservation ID reused with different amounts" };
        return {
          ok: true, duplicate: true, status: storedReservation.status,
          reservation: storedReservation, execution: "not-authorized"
        };
      }
      const state = storedState ?? {
        day, committedLamports: "0", reservedLamports: "0",
        openPositions: 0, reservedPositions: 0, version: 1
      };
      if (state.day !== day) {
        state.day = day;
        state.committedLamports = "0";
        state.reservedLamports = "0";
      }
      if (BigInt(state.committedLamports) + BigInt(state.reservedLamports) + total >
          BigInt(maxDailyLamports)) {
        return { ok: false, reason: "Daily SOL budget is exhausted" };
      }
      if (state.openPositions + state.reservedPositions >= maxOpenPositions) {
        return { ok: false, reason: "Maximum open positions reached" };
      }
      const reservation = {
        id: reservationId, day, amountLamports, feeLamports, owner, sessionBinding,
        totalLamports: total.toString(), expiresAt: now + RESERVATION_TTL_MS,
        status: "reserved"
      };
      state.reservedLamports = (BigInt(state.reservedLamports) + total).toString();
      state.reservedPositions += 1;
      state.version += storedState ? 1 : 0;
      await txn.put(STATE_KEY, await sealLedgerEntry(state, this.secret));
      await txn.put(reservationKey, await sealLedgerEntry(reservation, this.secret));
      return { ok: true, duplicate: false, reservation, snapshot: state, execution: "not-authorized" };
    };
    return transaction ? run(transaction) : this.storage.transaction(run);
  }

  async reserveInTransaction(transaction, options) {
    return this.reserve(options, transaction);
  }

  async commit(reservationId) {
    return this.#transition(reservationId, "committed");
  }
  async release(reservationId) {
    return this.#transition(reservationId, "released");
  }
  async releaseForWallet(reservationId, owner, sessionBinding) {
    if (typeof owner !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(owner) ||
        typeof sessionBinding !== "string" || !/^[a-f0-9]{64}$/.test(sessionBinding)) {
      return { ok: false, reason: "Wallet-bound budget release credentials are invalid" };
    }
    return this.#transition(reservationId, "released", { owner, sessionBinding });
  }

  /**
   * Apply a reservation terminal transition inside a caller-owned transaction.
   * The order ledger uses this boundary so its terminal state and budget
   * accounting are committed or rolled back together.
   */
  async transitionInTransaction(transaction, reservationId, target, walletBinding = null) {
    if (!transaction || typeof transaction.get !== "function" ||
        typeof transaction.put !== "function" ||
        !["committed", "released"].includes(target)) {
      return { ok: false, reason: "A valid caller-owned budget transition is required" };
    }
    if (typeof reservationId !== "string" || !ID_PATTERN.test(reservationId)) {
      return { ok: false, reason: "Invalid budget reservation ID" };
    }
    if (walletBinding !== null &&
        (!walletBinding || typeof walletBinding.owner !== "string" ||
         !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(walletBinding.owner) ||
         (walletBinding.sessionBinding !== undefined &&
          (typeof walletBinding.sessionBinding !== "string" || !/^[a-f0-9]{64}$/.test(walletBinding.sessionBinding))) ||
         (walletBinding.maxFeeLamports !== undefined &&
          !validInteger(walletBinding.maxFeeLamports, { positive: true })) ||
         (walletBinding.sessionBinding === undefined && walletBinding.maxFeeLamports === undefined) ||
         (walletBinding.actualFeeLamports !== undefined &&
          (!Number.isSafeInteger(walletBinding.actualFeeLamports) || walletBinding.actualFeeLamports < 0)))) {
      return { ok: false, reason: "Budget wallet or fee binding is invalid" };
    }
    const now = this.now();
    if (!Number.isSafeInteger(now) || now <= 0) {
      return { ok: false, reason: "Budget ledger clock is invalid" };
    }
    const key = RESERVATION_PREFIX + reservationId;
    const reservation = await readAuthenticated(
      transaction, key, value => validReservationShape(value, reservationId), this.secret
    );
    if (!reservation) return { ok: false, reason: "Budget reservation not found" };
    if (walletBinding && reservation.owner !== walletBinding.owner) {
      return { ok: false, reason: "Budget reservation belongs to another wallet" };
    }
    if (walletBinding?.sessionBinding !== undefined &&
        reservation.sessionBinding !== walletBinding.sessionBinding) {
      return { ok: false, reason: "Budget reservation belongs to another wallet session" };
    }
    if (walletBinding?.maxFeeLamports !== undefined &&
        BigInt(reservation.feeLamports) > BigInt(walletBinding.maxFeeLamports)) {
      return { ok: false, reason: "Reserved fee exceeds the order's immutable fee ceiling" };
    }
    if (walletBinding && walletBinding.actualFeeLamports !== undefined &&
        BigInt(walletBinding.actualFeeLamports) > BigInt(reservation.feeLamports)) {
      return { ok: false, reason: "Finalized transaction fee exceeds the reserved fee amount" };
    }
    if (reservation.status === target || (reservation.status === "expired" && target === "released")) {
      return { ok: true, duplicate: true, reservation };
    }
    if (reservation.status === "expired") {
      return { ok: false, conflict: true, reason: "Budget reservation expired and was recovered" };
    }
    if (reservation.status !== "reserved") {
      return { ok: false, conflict: true, reason: "Budget reservation is already terminal" };
    }
    const storedState = await readAuthenticated(transaction, STATE_KEY, validStateShape, this.secret);
    if (!storedState) return { ok: false, reason: "Budget state is unavailable" };
    const state = { ...storedState };
    if (state.reservedPositions < 1) {
      return { ok: false, reason: "Reserved-position counter is inconsistent" };
    }
    if (target === "committed" &&
        (now >= reservation.expiresAt || reservation.day !== utcDay(now))) {
      return { ok: false, reason: "Budget reservation expired; release and reserve again" };
    }
    state.reservedPositions -= 1;
    if (reservation.day === state.day) {
      const remaining = BigInt(state.reservedLamports) - BigInt(reservation.totalLamports);
      if (remaining < 0n) return { ok: false, reason: "Reserved budget counter is inconsistent" };
      state.reservedLamports = remaining.toString();
    }
    if (target === "committed") {
      state.committedLamports = (BigInt(state.committedLamports) +
        BigInt(reservation.totalLamports)).toString();
      state.openPositions += 1;
    }
    state.version += 1;
    const updated = { ...reservation, status: target };
    await transaction.put(STATE_KEY, await sealLedgerEntry(state, this.secret));
    await transaction.put(key, await sealLedgerEntry(updated, this.secret));
    return { ok: true, duplicate: false, reservation: updated, snapshot: state };
  }

  async #transition(reservationId, target, walletBinding = null) {
    return this.storage.transaction(txn =>
      this.transitionInTransaction(txn, reservationId, target, walletBinding)
    );
  }

  async closePosition() {
    return this.storage.transaction(async txn => {
      const storedState = await readAuthenticated(txn, STATE_KEY, validStateShape, this.secret);
      if (!storedState || storedState.openPositions < 1) {
        return { ok: false, reason: "No open position is recorded" };
      }
      const state = { ...storedState, openPositions: storedState.openPositions - 1, version: storedState.version + 1 };
      await txn.put(STATE_KEY, await sealLedgerEntry(state, this.secret));
      return { ok: true, snapshot: state };
    });
  }

  async snapshot() {
    const state = await readAuthenticated(this.storage, STATE_KEY, validStateShape, this.secret);
    if (!state) return null;
    const today = utcDay(this.now());
    return state.day === today ? state : {
      ...state, day: today, committedLamports: "0", reservedLamports: "0"
    };
  }
}
