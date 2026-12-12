/**
 * Non-authorizing sell lifecycle and read-only reconciliation adapter.
 *
 * This module can record an externally observed signature and inspect finalized
 * chain data. It has no transaction builder, signer, submitter, or storage.
 */
import { validateLiveSellOrderSpec, WRAPPED_SOL_MINT } from "./live-sell-order-spec.js";
import { transitionOrder, validateOrderRecord } from "./live-order-lifecycle.js";
import {
  reconcileFinalizedSwapSettlement,
  verifyFinalizedSwapSettlement
} from "./solana-swap-settlement.js";

export function createLiveSellLifecycleRecord(spec, now = Date.now()) {
  if (!Number.isSafeInteger(now) || now <= 0) {
    return { ok: false, reason: "Sell lifecycle clock is invalid", execution: "not-authorized" };
  }
  const validated = validateLiveSellOrderSpec(spec, now);
  if (!validated.ok) {
    return { ok: false, reason: validated.reason, execution: "not-authorized" };
  }
  const record = {
    orderId: validated.idempotencyKey,
    status: "created",
    createdAt: now,
    settlementBinding: {
      owner: validated.owner,
      inputMint: validated.tokenMint,
      outputMint: WRAPPED_SOL_MINT,
      inputAmountAtomic: validated.tokenAmountAtomic,
      minimumOutputAtomic: validated.minimumOutputLamports,
      maxFeeLamports: validated.maxFeeLamports
    }
  };
  const check = validateLiveSellLifecycleRecord(record);
  return check.ok
    ? { ok: true, record, execution: "not-authorized", authorization: false }
    : { ok: false, reason: check.reason, execution: "not-authorized" };
}

export function validateLiveSellLifecycleRecord(record) {
  try {
    const base = validateOrderRecord(record);
    if (!base.ok) return base;
    const binding = record.settlementBinding;
    if (!binding || binding.outputMint !== WRAPPED_SOL_MINT ||
        binding.inputMint === WRAPPED_SOL_MINT) {
      return { ok: false, reason: "Lifecycle record is not bound to a token-to-wrapped-SOL sell" };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "Sell lifecycle record validation failed closed" };
  }
}

export function validateLiveSellLifecycle(record) {
  try {
    const checked = validateLiveSellLifecycleRecord(record);
    if (!checked.ok) return { ...checked, execution: "not-authorized" };
    if (!["created", "validated", "submitted", "reconciliation_required", "confirmed", "failed", "rejected"].includes(record.status)) {
      return { ok: false, reason: "Unsupported sell lifecycle status", execution: "not-authorized" };
    }
    return { ok: true, execution: "not-authorized", authorization: false };
  } catch {
    return { ok: false, reason: "Sell lifecycle validation failed closed", execution: "not-authorized" };
  }
}

export function advanceLiveSellLifecycle(record, nextStatus, metadata = {}) {
  try {
    const checked = validateLiveSellLifecycle(record);
    if (!checked.ok) return checked;
    const result = transitionOrder(record, nextStatus, metadata);
    if (!result.ok) return { ...result, execution: "not-authorized" };
    const sellCheck = validateLiveSellLifecycleRecord(result.record);
    return sellCheck.ok
      ? { ok: true, record: result.record, execution: "not-authorized", authorization: false }
      : { ok: false, reason: sellCheck.reason, execution: "not-authorized" };
  } catch {
    return { ok: false, reason: "Sell lifecycle transition failed closed", execution: "not-authorized" };
  }
}

/**
 * Record a signature already observed outside this module. This function does
 * not create, sign, broadcast, or resubmit a transaction.
 */
export function observeExternalLiveSellSubmission(record, input = {}) {
  try {
    // Read caller-controlled fields inside the exception boundary.
    const { signature, observedAt } = input ?? {};
    if (!Number.isSafeInteger(observedAt) || observedAt <= 0) {
      return { ok: false, reason: "External submission observation time is invalid", execution: "not-authorized" };
    }
    const submitted = advanceLiveSellLifecycle(record, "submitted", {
      signature,
      settlementBinding: record?.settlementBinding
    });
    if (!submitted.ok) return submitted;
    const uncertain = advanceLiveSellLifecycle(submitted.record, "reconciliation_required");
    if (!uncertain.ok) return uncertain;
    return {
      ok: true,
      record: uncertain.record,
      observedAt,
      observation: "external-signature-observed",
      submissionPerformed: false,
      execution: "not-authorized",
      authorization: false
    };
  } catch {
    return { ok: false, reason: "External sell submission observation failed closed", execution: "not-authorized" };
  }
}

/**
 * Read-only finalized reconciliation. A confirmed result is accepted only
 * after exact owner/mint/input-debit/minimum-output verification.
 */
async function reconcileObservedLiveSellInternal(record, {
  rpcUrl,
  fetchImpl = fetch,
  now = Date.now,
  timeoutMs = 7000
} = {}) {
  const checked = validateLiveSellLifecycle(record);
  if (!checked.ok || record.status !== "reconciliation_required" ||
      typeof record.signature !== "string") {
    return { ok: false, reason: checked.reason || "Only an externally observed uncertain sell can be reconciled", execution: "not-authorized" };
  }
  let observed;
  try {
    observed = await reconcileFinalizedSwapSettlement({
      signature: record.signature, rpcUrl, fetchImpl, now, timeoutMs
    });
  } catch {
    return { ok: false, reason: "Read-only sell reconciliation failed closed", execution: "not-authorized" };
  }
  if (observed.outcome === "pending") {
    return { ok: true, outcome: "pending", record, slot: observed.slot, execution: "not-authorized" };
  }
  const timestamp = observed.observedAt;
  if (observed.outcome === "failed") {
    const failed = advanceLiveSellLifecycle(record, "failed", {
      finalizedAt: timestamp,
      reconciledAt: timestamp,
      reconciliationResult: "failed",
      failureReason: "Finalized transaction reported an on-chain error"
    });
    return failed.ok
      ? { ok: true, outcome: "failed", record: failed.record, execution: "not-authorized" }
      : { ...failed, execution: "not-authorized" };
  }
  const proof = verifyFinalizedSwapSettlement({
    transaction: observed.transaction,
    expected: {
      signature: record.signature,
      owner: record.settlementBinding.owner,
      inputMint: record.settlementBinding.inputMint,
      outputMint: record.settlementBinding.outputMint,
      inputAmountAtomic: record.settlementBinding.inputAmountAtomic,
      minimumOutputAtomic: record.settlementBinding.minimumOutputAtomic
    }
  });
  if (!proof.ok) {
    return { ok: false, reason: proof.reason, outcome: "unverified", record, execution: "not-authorized" };
  }
  const confirmed = advanceLiveSellLifecycle(record, "confirmed", {
    finalizedAt: timestamp,
    reconciledAt: timestamp,
    reconciliationResult: "confirmed",
    settlementProof: proof
  });
  return confirmed.ok
    ? { ok: true, outcome: "confirmed", record: confirmed.record, proof, execution: "not-authorized" }
    : { ok: false, outcome: "unverified", reason: confirmed.reason, record, execution: "not-authorized" };
}


/**
 * Public reconciliation boundary: option objects may be caller-controlled.
 * Read their properties only inside the fail-closed exception boundary.
 */
export async function reconcileObservedLiveSell(record, options = {}) {
  try {
    const { rpcUrl, fetchImpl = fetch, now = Date.now, timeoutMs = 7000 } = options ?? {};
    return await reconcileObservedLiveSellInternal(record, {
      rpcUrl, fetchImpl, now, timeoutMs
    });
  } catch {
    return {
      ok: false,
      reason: "Read-only sell reconciliation failed closed",
      execution: "not-authorized"
    };
  }
}
