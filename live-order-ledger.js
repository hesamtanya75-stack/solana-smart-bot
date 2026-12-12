/**
 * Durable-object-storage adapter for an isolated live-order ledger.
 * Not bound to the Worker and not used to submit transactions.
 * Caller must supply a stable SHA-256 request fingerprint (hex).
 */
import { transitionOrder, validateOrderRecord } from "./live-order-lifecycle.js";
import { verifyFinalizedSwapSettlement } from "./solana-swap-settlement.js";
import { sealLedgerEntry, verifyLedgerEntry } from "./live-order-ledger-integrity.js";

const PREFIX = "live-order:";
const KEY_PATTERN = /^[A-Za-z0-9._:-]{16,128}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/i;
const SIGNATURE_PREFIX = "live-order-signature:";
const RECONCILIATION_COOLDOWN_MS = 10_000;

function signatureReservationKey(signature) {
  return SIGNATURE_PREFIX + signature;
}

async function validSignatureReservation(entry, signature, secret) {
  return !!entry && typeof entry === "object" && !Array.isArray(entry) &&
    Object.keys(entry).sort().join(",") === "integrity,orderId,signature" &&
    entry.signature === signature &&
    typeof entry.orderId === "string" && KEY_PATTERN.test(entry.orderId) &&
    await verifyLedgerEntry(entry, secret);
}

async function ensureSignatureUnused(txn, signature, secret) {
  // The index is introduced after some ledger records may already exist.
  // Scan the bounded ledger keyspace so an older unindexed signature cannot
  // be claimed by a new order. If the scan cannot prove completeness, fail closed.
  const rows = await txn.list({ prefix: PREFIX });
  if (!rows || typeof rows[Symbol.iterator] !== "function") {
    return { ok: false, reason: "Global transaction signature scan is unavailable" };
  }
  const entries = [...rows];
  if (entries.length >= 1000) {
    return { ok: false, reason: "Global transaction signature scan limit exceeded" };
  }
  for (const [key, entry] of entries) {
    const storedOrderId = typeof key === "string" && key.startsWith(PREFIX)
      ? key.slice(PREFIX.length)
      : "";
    if (!KEY_PATTERN.test(storedOrderId) ||
        !(await validStoredEntry(entry, storedOrderId, secret))) {
      return { ok: false, reason: "Stored ledger record prevents proving global signature uniqueness" };
    }
    if (entry.record.signature === signature) {
      return {
        ok: false,
        conflict: true,
        reason: "Transaction signature is already reserved (already present) on another ledger order"
      };
    }
  }
  return { ok: true };
}

function sameSettlementBinding(left, right) {
  if (!left || !right || typeof left !== "object" || typeof right !== "object" ||
      Array.isArray(left) || Array.isArray(right)) return false;
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => key === rightKeys[index] && left[key] === right[key]);
}
const MAX_RECONCILIATION_COOLDOWN_MS = 300_000;
function validStoredEntryShape(entry, expectedOrderId) {
  const allowedFields = new Set(["requestHash", "record", "version", "lastReconciliationAttemptAt", "reconciliationAttemptCount", "integrity"]);
  return !!entry && typeof entry === "object" && !Array.isArray(entry) &&
    Object.keys(entry).every(key => allowedFields.has(key)) &&
    typeof entry.requestHash === "string" && HASH_PATTERN.test(entry.requestHash) &&
    Number.isSafeInteger(entry.version) && entry.version >= 1 &&
    (entry.lastReconciliationAttemptAt === undefined ||
      (Number.isSafeInteger(entry.lastReconciliationAttemptAt) && entry.lastReconciliationAttemptAt > 0)) &&
    (entry.reconciliationAttemptCount === undefined ||
      (Number.isSafeInteger(entry.reconciliationAttemptCount) && entry.reconciliationAttemptCount >= 1 &&
       entry.lastReconciliationAttemptAt !== undefined)) &&
    typeof entry.record?.orderId === "string" &&
    (expectedOrderId === undefined || entry.record.orderId === expectedOrderId) &&
    validateOrderRecord(entry.record).ok;
}
async function validStoredEntry(entry, expectedOrderId, secret) {
  return validStoredEntryShape(entry, expectedOrderId) && await verifyLedgerEntry(entry, secret);
}

const copyEntry = entry => entry === undefined ? undefined : {
  ...entry,
  record: entry.record ? {
    ...entry.record,
    settlementBinding: entry.record.settlementBinding ? { ...entry.record.settlementBinding } : undefined,
    settlementProof: entry.record.settlementProof ? { ...entry.record.settlementProof } : undefined
  } : entry.record
};

export class LiveOrderLedger {
  constructor(storage, {
    reconcileSignature,
    integritySecret,
    budgetLedger,
    requireBudgetLedger = false,
    now = Date.now,
    reconciliationCooldownMs = RECONCILIATION_COOLDOWN_MS
  } = {}) {
    if (!storage || typeof storage.transaction !== "function") {
      throw new TypeError("Transactional Durable Object storage is required");
    }
    if (reconcileSignature !== undefined && typeof reconcileSignature !== "function") {
      throw new TypeError("A server-side signature reconciler must be a function");
    }
    if (typeof requireBudgetLedger !== "boolean" ||
        (budgetLedger !== undefined &&
         (!budgetLedger || budgetLedger.storage !== storage ||
          typeof budgetLedger.transitionInTransaction !== "function"))) {
      throw new TypeError("Budget ledger configuration must share storage and support caller-owned transactions");
    }
    if (typeof now !== "function" || !Number.isSafeInteger(reconciliationCooldownMs) ||
        reconciliationCooldownMs < 0 || reconciliationCooldownMs > 300_000) {
      throw new TypeError("Reconciliation rate-limit configuration is invalid");
    }
    this.storage = storage;
    this.reconcileSignature = reconcileSignature;
    this.integritySecret = integritySecret;
    this.budgetLedger = budgetLedger;
    this.requireBudgetLedger = requireBudgetLedger;
    this.now = now;
    this.reconciliationCooldownMs = reconciliationCooldownMs;
  }

  async create(record, requestHash, transaction = null) {
    if (!validateOrderRecord(record).ok || record.status !== "created") {
      throw new TypeError("Only a valid created order may enter the ledger");
    }
    if (typeof requestHash !== "string" || !HASH_PATTERN.test(requestHash)) {
      throw new TypeError("A SHA-256 request fingerprint is required");
    }
    if (transaction !== null && (!transaction || typeof transaction.get !== "function" ||
        typeof transaction.put !== "function" || typeof transaction.list !== "function")) {
      return { ok: false, reason: "A valid caller-owned ledger transaction is required" };
    }
    const normalizedHash = requestHash.toLowerCase();
    const run = async txn => {
      const key = PREFIX + record.orderId;
      const existing = await txn.get(key);
      if (existing !== undefined) {
        if (!(await validStoredEntry(existing, record.orderId, this.integritySecret))) {
          return { ok: false, reason: "Stored ledger record is invalid" };
        }
        if (existing.requestHash !== normalizedHash) {
          return { ok: false, conflict: true, reason: "Idempotency key reused with different request" };
        }
        // Evidence reservations are immutable: matching request parameters do not authorize replacing a prior quote/risk snapshot.
        const existingEvidenceDigest = existing.record?.evidenceDigest;
        const incomingEvidenceDigest = record.evidenceDigest;
        if ((existingEvidenceDigest !== undefined || incomingEvidenceDigest !== undefined) &&
            existingEvidenceDigest !== incomingEvidenceDigest) {
          return { ok: false, conflict: true, reason: "Idempotency key reused with different evidence" };
        }
        const oldBinding = existing.record?.settlementBinding;
        const newBinding = record.settlementBinding;
        if ((oldBinding !== undefined || newBinding !== undefined) &&
            (!oldBinding || !newBinding ||
             oldBinding.owner !== newBinding.owner ||
             oldBinding.inputMint !== newBinding.inputMint ||
             oldBinding.outputMint !== newBinding.outputMint ||
             oldBinding.inputAmountAtomic !== newBinding.inputAmountAtomic ||
             oldBinding.minimumOutputAtomic !== newBinding.minimumOutputAtomic ||
             (oldBinding.maxFeeLamports ?? null) !== (newBinding.maxFeeLamports ?? null))) {
          return { ok: false, conflict: true, reason: "Idempotency key reused with different settlement binding" };
        }
        return { ok: true, duplicate: true, record: copyEntry(existing).record, version: existing.version };
      }
      const entry = { requestHash: normalizedHash, record: {
        ...record,
        settlementBinding: record.settlementBinding ? { ...record.settlementBinding } : undefined
      }, version: 1 };
      const authenticated = await sealLedgerEntry(entry, this.integritySecret);
      // HMAC generation is asynchronous and may cross the evidence expiry
      // boundary. Re-check the trusted ledger clock immediately before the
      // transaction stages its durable write.
      if (record.evidenceExpiresAt !== undefined) {
        const persistenceTime = this.now();
        if (!Number.isSafeInteger(persistenceTime) || persistenceTime <= 0 ||
            persistenceTime < record.createdAt || persistenceTime >= record.evidenceExpiresAt) {
          return { ok: false, reason: "Evidence expired or ledger clock changed before durable persistence" };
        }
      }
      await txn.put(key, authenticated);
      return { ok: true, duplicate: false, record: copyEntry(entry).record, version: entry.version };
    };
    return transaction ? run(transaction) : this.storage.transaction(run);
  }

  async createInTransaction(transaction, record, requestHash) {
    return this.create(record, requestHash, transaction);
  }

  async get(orderId) {
    if (typeof orderId !== "string" || !KEY_PATTERN.test(orderId)) return null;
    const entry = await this.storage.get(PREFIX + orderId);
    if (entry === undefined) return null;
    if (!(await validStoredEntry(entry, orderId, this.integritySecret))) {
      throw new Error("Stored ledger record failed integrity validation");
    }
    return copyEntry(entry);
  }

  async transition(orderId, expectedVersion, nextStatus, metadata = {}) {
    // Terminal states must pass through the server-side RPC reconciliation method.
    if (["confirmed", "failed"].includes(nextStatus)) {
      return { ok: false, reason: "Terminal status requires server-side signature reconciliation" };
    }
    if (typeof orderId !== "string" || !KEY_PATTERN.test(orderId) ||
        !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      return { ok: false, reason: "Invalid order ID or expected version" };
    }
    return this.storage.transaction(async txn => {
      const key = PREFIX + orderId;
      const entry = await txn.get(key);
      if (entry === undefined) return { ok: false, reason: "Order not found" };
      if (!(await validStoredEntry(entry, orderId, this.integritySecret))) {
        return { ok: false, reason: "Stored ledger record is invalid" };
      }
      // A repeated submission of the same signature for the same order is a
      // read-only idempotent retry. The authenticated global claim must still exist.
      if (nextStatus === "submitted" && metadata?.signature === entry.record.signature &&
          ["submitted", "reconciliation_required", "confirmed", "failed"].includes(entry.record.status)) {
        if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) ||
            Object.keys(metadata).sort().join(",") !== "settlementBinding,signature" ||
            !sameSettlementBinding(entry.record.settlementBinding, metadata.settlementBinding)) {
          return { ok: false, conflict: true, reason: "Idempotent submission retry changed its settlement binding" };
        }
        const claim = await txn.get(signatureReservationKey(metadata.signature));
        if (!(await validSignatureReservation(claim, metadata.signature, this.integritySecret))) {
          return { ok: false, reason: "Global transaction signature reservation is missing or invalid" };
        }
        if (claim.orderId !== orderId) {
          return { ok: false, conflict: true, reason: "Transaction signature is already reserved by another order" };
        }
        return { ok: true, duplicate: true, record: copyEntry(entry).record, version: entry.version };
      }
      if (entry.version !== expectedVersion) {
        return { ok: false, conflict: true, reason: "Order version conflict", version: entry.version };
      }
      if (entry.record.evidenceDigest && nextStatus !== "rejected") {
        return { ok: false, reason: "Evidence-only reservation cannot advance to an execution lifecycle" };
      }
      const result = transitionOrder(entry.record, nextStatus, metadata);
      if (!result.ok) return result;
      if (nextStatus === "submitted") {
        const signature = result.record.signature;
        const claimKey = signatureReservationKey(signature);
        const existingClaim = await txn.get(claimKey);
        if (existingClaim !== undefined) {
          if (!(await validSignatureReservation(existingClaim, signature, this.integritySecret))) {
            return { ok: false, reason: "Existing global transaction signature reservation is invalid" };
          }
          return {
            ok: false,
            conflict: true,
            reason: existingClaim.orderId === orderId
              ? "Transaction signature reservation conflicts with the current order state"
              : "Transaction signature is already reserved by another order"
          };
        }
        const uniqueness = await ensureSignatureUnused(txn, signature, this.integritySecret);
        if (!uniqueness.ok) return uniqueness;
        const authenticatedClaim = await sealLedgerEntry({ signature, orderId }, this.integritySecret);
        await txn.put(claimKey, authenticatedClaim);
      }
      const updated = { ...entry, record: {
        ...result.record,
        settlementBinding: result.record.settlementBinding ? { ...result.record.settlementBinding } : undefined
      }, version: entry.version + 1 };
      const authenticated = await sealLedgerEntry(updated, this.integritySecret);
      await txn.put(key, authenticated);
      return { ok: true, record: copyEntry(updated).record, version: updated.version };
    });
  }

  /**
   * Reject an unsubmitted order and release its budget in the caller's
   * transaction. Submitted or uncertain orders are never expiry-released.
   */
  async rejectInTransaction(transaction, orderId, expectedVersion, failureReason, budgetTarget = "released", walletBinding = null) {
    if (!transaction || typeof transaction.get !== "function" || typeof transaction.put !== "function" ||
        typeof orderId !== "string" || !KEY_PATTERN.test(orderId) ||
        (expectedVersion !== null && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)) ||
        typeof failureReason !== "string" || failureReason.length < 1 || failureReason.length > 500 ||
        !["released", "expired"].includes(budgetTarget)) {
      return { ok: false, reason: "Invalid atomic order cancellation request" };
    }
    const key = PREFIX + orderId;
    const entry = await transaction.get(key);
    if (entry === undefined) return { ok: false, reason: "Order not found for budget recovery" };
    if (!(await validStoredEntry(entry, orderId, this.integritySecret))) {
      return { ok: false, reason: "Stored order record is invalid" };
    }
    if (expectedVersion !== null && entry.version !== expectedVersion) {
      return { ok: false, conflict: true, reason: "Order version conflict", version: entry.version };
    }
    if (!["created", "validated"].includes(entry.record.status)) {
      return { ok: false, conflict: true, reason: "Submitted or terminal orders cannot be cancelled by reservation expiry" };
    }
    const result = transitionOrder(entry.record, "rejected", { failureReason });
    if (!result.ok) return result;
    if (this.requireBudgetLedger && !this.budgetLedger) {
      return { ok: false, reason: "Atomic order/budget cancellation is unavailable" };
    }
    if (this.budgetLedger) {
      const binding = entry.record.settlementBinding;
      if (!binding || typeof binding.owner !== "string" || typeof binding.maxFeeLamports !== "string" ||
          (walletBinding !== null && (!walletBinding || walletBinding.owner !== binding.owner ||
           (walletBinding.sessionBinding !== undefined && typeof walletBinding.sessionBinding !== "string")))) {
        return { ok: false, reason: "Order has no matching immutable wallet and fee binding for budget release" };
      }
      const budgetResult = await this.budgetLedger.transitionInTransaction(
        transaction, orderId, budgetTarget,
        walletBinding ?? { owner: binding.owner, maxFeeLamports: binding.maxFeeLamports }
      );
      if (!budgetResult.ok) return { ...budgetResult, reason: "Atomic order/budget cancellation failed: " + budgetResult.reason };
    }
    const updated = { ...entry, record: result.record, version: entry.version + 1 };
    await transaction.put(key, await sealLedgerEntry(updated, this.integritySecret));
    return { ok: true, record: copyEntry(updated).record, version: updated.version, budgetStatus: budgetTarget };
  }
  async reconcile(orderId, expectedVersion) {
    if (!this.reconcileSignature) {
      return { ok: false, reason: "Server-side signature reconciler is not configured" };
    }
    if (typeof orderId !== "string" || !KEY_PATTERN.test(orderId) ||
        !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      return { ok: false, reason: "Invalid order ID or expected version" };
    }
    const current = await this.get(orderId);
    if (!current) return { ok: false, reason: "Order not found" };
    if (current.version !== expectedVersion) {
      return { ok: false, conflict: true, reason: "Order version conflict", version: current.version };
    }
    if (current.record.status !== "reconciliation_required" ||
        typeof current.record.signature !== "string") {
      return { ok: false, reason: "Only a submitted uncertain order can be reconciled" };
    }

    if (!current.record.settlementBinding) {
      return { ok: false, reason: "Settlement binding is required before an order can be confirmed" };
    }

    // Atomically reserve one reconciliation attempt per order. The reservation
    // survives RPC errors and pending results, preventing authenticated callers
    // from repeatedly consuming provider quota for an unchanged order version.
    const reservation = await this.storage.transaction(async txn => {
      const key = PREFIX + orderId;
      const entry = await txn.get(key);
      if (entry === undefined || !(await validStoredEntry(entry, orderId, this.integritySecret))) {
        return { ok: false, reason: "Stored ledger record is invalid" };
      }
      if (entry.version !== expectedVersion) {
        return { ok: false, conflict: true, reason: "Order version conflict", version: entry.version };
      }
      if (entry.record.status !== "reconciliation_required" ||
          entry.record.signature !== current.record.signature) {
        return { ok: false, conflict: true, reason: "Order changed before reconciliation" };
      }
      const signatureClaim = await txn.get(signatureReservationKey(current.record.signature));
      if (!(await validSignatureReservation(signatureClaim, current.record.signature, this.integritySecret))) {
        return { ok: false, reason: "Global transaction signature reservation is missing or invalid" };
      }
      if (signatureClaim.orderId !== orderId) {
        return { ok: false, conflict: true, reason: "Transaction signature is reserved by another order" };
      }
      const attemptedAt = this.now();
      if (!Number.isSafeInteger(attemptedAt) || attemptedAt <= 0) {
        return { ok: false, reason: "Reconciliation clock is invalid" };
      }
      const previousAttempt = entry.lastReconciliationAttemptAt;
      const previousAttemptCount = entry.reconciliationAttemptCount ?? (previousAttempt === undefined ? 0 : 1);
      const cooldownMs = Math.min(
        MAX_RECONCILIATION_COOLDOWN_MS,
        this.reconciliationCooldownMs * 2 ** Math.min(Math.max(0, previousAttemptCount - 1), 30)
      );
      if (previousAttempt !== undefined && attemptedAt < previousAttempt) {
        return {
          ok: false,
          rateLimited: true,
          retryAfterMs: cooldownMs,
          reason: "Reconciliation clock moved backwards; retry is blocked"
        };
      }
      const elapsed = previousAttempt === undefined ? cooldownMs : attemptedAt - previousAttempt;
      if (previousAttempt !== undefined && elapsed < cooldownMs) {
        return {
          ok: false,
          rateLimited: true,
          retryAfterMs: Math.max(1, cooldownMs - Math.max(0, elapsed)),
          reason: "Reconciliation is rate limited for this order"
        };
      }
      const reserved = await sealLedgerEntry({
        ...entry,
        lastReconciliationAttemptAt: attemptedAt,
        reconciliationAttemptCount: previousAttemptCount + 1
      }, this.integritySecret);
      await txn.put(key, reserved);
      return { ok: true };
    });
    if (!reservation.ok) return reservation;

    let evidence;
    try {
      evidence = await this.reconcileSignature(current.record.signature, {
        settlementBinding: { ...current.record.settlementBinding }
      });
    } catch {
      return { ok: false, reason: "Server-side signature reconciliation failed" };
    }
    if (!evidence || evidence.signature !== current.record.signature ||
        !["pending", "confirmed", "failed"].includes(evidence.outcome) ||
        !Number.isSafeInteger(evidence.observedAt) || evidence.observedAt <= 0) {
      return { ok: false, reason: "Reconciliation evidence is invalid or mismatched" };
    }
    if (evidence.outcome === "pending") {
      // A slow RPC response may arrive after a later reconciliation attempt has
      // already committed a terminal result. Re-read under a transaction so a
      // stale pending response cannot mask the newer ledger state.
      return this.storage.transaction(async txn => {
        const entry = await txn.get(PREFIX + orderId);
        if (entry === undefined || !(await validStoredEntry(entry, orderId, this.integritySecret))) {
          return { ok: false, reason: "Stored ledger record is invalid" };
        }
        if (entry.version !== expectedVersion) {
          return { ok: false, conflict: true, reason: "Order version conflict", version: entry.version };
        }
        if (entry.record.status !== "reconciliation_required" ||
            entry.record.signature !== current.record.signature) {
          return { ok: false, conflict: true, reason: "Order changed during pending reconciliation" };
        }
        return { ok: true, pending: true, version: entry.version };
      });
    }
    if (evidence.outcome === "failed" &&
        !(typeof evidence.chainError === "string" && evidence.chainError.length > 0) &&
        !(evidence.chainError && typeof evidence.chainError === "object" &&
          !Array.isArray(evidence.chainError) && Object.keys(evidence.chainError).length > 0)) {
      return { ok: false, reason: "Failed reconciliation must include a valid finalized chain error" };
    }
    if (!Number.isSafeInteger(evidence.slot) || evidence.slot < 1) {
      return { ok: false, reason: "Finalized reconciliation must include a valid slot" };
    }

    let settlementProof;
    if (evidence.outcome === "confirmed") {
      if (!evidence.transaction) {
        return { ok: false, reason: "Confirmed order requires finalized transaction settlement evidence" };
      }
      settlementProof = verifyFinalizedSwapSettlement({
        transaction: evidence.transaction,
        expected: {
          ...current.record.settlementBinding,
          signature: current.record.signature
        }
      });
      if (!settlementProof.ok || settlementProof.slot !== evidence.slot) {
        return { ok: false, reason: "Finalized settlement proof does not match the order or reconciled slot" };
      }
    }

    return this.storage.transaction(async txn => {
      const key = PREFIX + orderId;
      const entry = await txn.get(key);
      if (entry === undefined) return { ok: false, reason: "Order not found" };
      if (!(await validStoredEntry(entry, orderId, this.integritySecret))) {
        return { ok: false, reason: "Stored ledger record is invalid" };
      }
      if (entry.version !== expectedVersion) {
        return { ok: false, conflict: true, reason: "Order version conflict", version: entry.version };
      }
      if (entry.record.status !== "reconciliation_required" ||
          entry.record.signature !== evidence.signature) {
        return { ok: false, conflict: true, reason: "Order changed during reconciliation" };
      }
      const signatureClaim = await txn.get(signatureReservationKey(evidence.signature));
      if (!(await validSignatureReservation(signatureClaim, evidence.signature, this.integritySecret))) {
        return { ok: false, reason: "Global transaction signature reservation is missing or invalid" };
      }
      if (signatureClaim.orderId !== orderId) {
        return { ok: false, conflict: true, reason: "Transaction signature is reserved by another order" };
      }
      const terminal = evidence.outcome;
      let failureReason;
      if (terminal === "failed") {
        let serializedChainError;
        try {
          serializedChainError = typeof evidence.chainError === "string"
            ? evidence.chainError
            : JSON.stringify(evidence.chainError);
        } catch {
          serializedChainError = null;
        }
        if (typeof serializedChainError !== "string" || serializedChainError.length === 0) {
          return { ok: false, reason: "Finalized chain failure evidence could not be safely recorded" };
        }
        failureReason = ("Finalized Solana transaction failed: " + serializedChainError).slice(0, 500);
      }
      const result = transitionOrder(entry.record, terminal, {
        finalizedAt: evidence.observedAt,
        reconciledAt: evidence.observedAt,
        reconciliationResult: terminal,
        ...(terminal === "confirmed" ? { settlementProof } : {}),
        ...(terminal === "failed" ? { failureReason } : {})
      });
      if (!result.ok) return result;
      if (this.requireBudgetLedger && !this.budgetLedger) {
        return { ok: false, reason: "Atomic order/budget settlement is unavailable" };
      }
      if (this.budgetLedger) {
        const budgetResult = await this.budgetLedger.transitionInTransaction(
          txn,
          orderId,
          terminal === "confirmed" ? "committed" : "released",
          {
            owner: entry.record.settlementBinding.owner,
            maxFeeLamports: entry.record.settlementBinding.maxFeeLamports,
            ...(terminal === "confirmed"
              ? { actualFeeLamports: settlementProof.feeLamports }
              : {})
          }
        );
        if (!budgetResult.ok) {
          return {
            ...budgetResult,
            reason: "Atomic order/budget settlement failed: " + budgetResult.reason
          };
        }
      }
      const updated = { ...entry, record: result.record, version: entry.version + 1 };
      const authenticated = await sealLedgerEntry(updated, this.integritySecret);
      await txn.put(key, authenticated);
      return { ok: true, pending: false, record: copyEntry(updated).record, version: updated.version };
    });
  }
}
