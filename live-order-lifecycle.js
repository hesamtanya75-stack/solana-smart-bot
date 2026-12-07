/**
 * Pure live-order lifecycle rules for future durable ledger integration.
 * No storage, signing, RPC submission, or trade execution is performed here.
 */
const TRANSITIONS = Object.freeze({
  created: new Set(["validated", "rejected"]),
  validated: new Set(["submitted", "rejected"]),
  submitted: new Set(["reconciliation_required"]),
  reconciliation_required: new Set(["confirmed", "failed"]),
  confirmed: new Set(),
  failed: new Set(),
  rejected: new Set()
});

const STATES = new Set(Object.keys(TRANSITIONS));
import { isValidSolanaPublicKey } from "./solana-wallet-reconciliation.js";
const PUBLIC_KEY_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIGNATURE_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const ATOMIC_PATTERN = /^[1-9][0-9]{0,39}$/;

function validSettlementBinding(binding) {
  const bindingFields = binding && typeof binding === "object" && !Array.isArray(binding)
    ? Object.keys(binding).sort().join(",") : "";
  if (!binding || typeof binding !== "object" || Array.isArray(binding) ||
      bindingFields !== "inputAmountAtomic,inputMint,maxFeeLamports,minimumOutputAtomic,outputMint,owner" ||
      typeof binding.maxFeeLamports !== "string" || !ATOMIC_PATTERN.test(binding.maxFeeLamports) ||
      !PUBLIC_KEY_PATTERN.test(binding.owner || "") || !isValidSolanaPublicKey(binding.owner) ||
      !PUBLIC_KEY_PATTERN.test(binding.inputMint || "") || !isValidSolanaPublicKey(binding.inputMint) ||
      !PUBLIC_KEY_PATTERN.test(binding.outputMint || "") || !isValidSolanaPublicKey(binding.outputMint) ||
      binding.inputMint === binding.outputMint ||
      typeof binding.inputAmountAtomic !== "string" || !ATOMIC_PATTERN.test(binding.inputAmountAtomic) ||
      typeof binding.minimumOutputAtomic !== "string" || !ATOMIC_PATTERN.test(binding.minimumOutputAtomic)) return false;
  return true;
}

function validSettlementProof(proof, record) {
  const proofFields = [
    "attribution", "evidenceClass", "execution", "feeLamports", "inputDebitAtomic", "inputMint",
    "mode", "ok", "outputCreditAtomic", "outputMint", "owner", "signature", "slot",
    "swapInstructionVerified", "providerCompletenessVerified",
    "accountOwnershipCryptographicallyVerified", "proofScope"
  ];
  return validSettlementBinding(record.settlementBinding) && !!proof && typeof proof === "object" && !Array.isArray(proof) &&
    Object.keys(proof).sort().join(",") === proofFields.sort().join(",") &&
    proof.ok === true &&
    proof.mode === "finalized-swap-settlement-verification" &&
    proof.evidenceClass === "provider-parsed-finalized-transaction-delta" &&
    proof.attribution === "transaction metadata balance deltas; provider completeness is not cryptographically proven" &&
    proof.execution === "not-authorized" &&
    proof.swapInstructionVerified === false &&
    proof.providerCompletenessVerified === false &&
    proof.accountOwnershipCryptographicallyVerified === false &&
    proof.proofScope === "owner-mint balance deltas only; no swap-program execution or CPI-route verification" &&
    proof.signature === record.signature &&
    proof.owner === record.settlementBinding?.owner &&
    proof.inputMint === record.settlementBinding?.inputMint &&
    proof.outputMint === record.settlementBinding?.outputMint &&
    proof.inputDebitAtomic === record.settlementBinding?.inputAmountAtomic &&
    typeof proof.outputCreditAtomic === "string" &&
    ATOMIC_PATTERN.test(proof.outputCreditAtomic) &&
    BigInt(proof.outputCreditAtomic) >= BigInt(record.settlementBinding.minimumOutputAtomic) &&
    Number.isSafeInteger(proof.slot) && proof.slot > 0 &&
    Number.isSafeInteger(proof.feeLamports) && proof.feeLamports >= 0 &&
    BigInt(proof.feeLamports) <= BigInt(record.settlementBinding.maxFeeLamports);
}

function validateOrderRecordInternal(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    return { ok: false, reason: "Order record must be an object" };
  }
  const allowedFields = new Set(["orderId", "status", "createdAt", "signature", "finalizedAt", "failureReason", "reconciledAt", "reconciliationResult", "evidenceDigest", "evidencePreparedAt", "evidenceExpiresAt", "settlementBinding", "settlementProof"]);
  if (Object.keys(record).some(key => !allowedFields.has(key))) {
    return { ok: false, reason: "Order record contains unsupported fields" };
  }
  if (typeof record.orderId !== "string" || !/^[A-Za-z0-9._:-]{16,128}$/.test(record.orderId)) {
    return { ok: false, reason: "Order ID must be a bounded idempotency identifier" };
  }
  if (record.settlementBinding !== undefined && !validSettlementBinding(record.settlementBinding)) {
    return { ok: false, reason: "Settlement binding is malformed" };
  }
  if (record.settlementProof !== undefined &&
      (!["confirmed"].includes(record.status) || !validSettlementProof(record.settlementProof, record))) {
    return { ok: false, reason: "Settlement proof is invalid or not bound to this order" };
  }
  if (record.evidenceDigest !== undefined && !/^[a-f0-9]{64}$/.test(record.evidenceDigest)) {
    return { ok: false, reason: "Evidence digest must be a SHA-256 hex string" };
  }
  for (const field of ["evidencePreparedAt", "evidenceExpiresAt"]) {
    if (record[field] !== undefined && (!Number.isSafeInteger(record[field]) || record[field] <= 0)) {
      return { ok: false, reason: "Evidence timestamps must be positive safe integers" };
    }
  }
  if (record.evidenceExpiresAt !== undefined && record.evidencePreparedAt !== undefined && record.evidenceExpiresAt <= record.evidencePreparedAt) {
    return { ok: false, reason: "Evidence expiry must follow preparation time" };
  }
  if (record.finalizedAt !== undefined &&
      (!Number.isSafeInteger(record.finalizedAt) || record.finalizedAt <= 0)) {
    return { ok: false, reason: "Finalization time must be a positive safe integer" };
  }
  if (record.reconciledAt !== undefined &&
      (!Number.isSafeInteger(record.reconciledAt) || record.reconciledAt <= 0)) {
    return { ok: false, reason: "Reconciliation time must be a positive safe integer" };
  }
  if (record.reconciliationResult !== undefined &&
      !["confirmed", "failed"].includes(record.reconciliationResult)) {
    return { ok: false, reason: "Reconciliation result must be a terminal chain outcome" };
  }
  if (record.failureReason !== undefined &&
      (typeof record.failureReason !== "string" || record.failureReason.length > 500)) {
    return { ok: false, reason: "Failure reason must be a bounded string" };
  }
  if (!STATES.has(record.status)) {
    return { ok: false, reason: "Unknown order status" };
  }
  if (!Number.isSafeInteger(record.createdAt) || record.createdAt <= 0) {
    return { ok: false, reason: "Creation time must be a positive safe integer" };
  }
  if (record.signature !== undefined &&
      (typeof record.signature !== "string" || !SIGNATURE_PATTERN.test(record.signature))) {
    return { ok: false, reason: "Transaction signature has invalid shape" };
  }
  if (record.signature !== undefined &&
      !["submitted", "confirmed", "failed", "reconciliation_required"].includes(record.status)) {
    return { ok: false, reason: "Signature is not valid for this order status" };
  }
  if (["submitted", "confirmed", "failed", "reconciliation_required"].includes(record.status) &&
      typeof record.signature !== "string") {
    return { ok: false, reason: "Submitted or resolved on-chain states require a transaction signature" };
  }
  if (["submitted", "confirmed", "failed", "reconciliation_required"].includes(record.status) &&
      !validSettlementBinding(record.settlementBinding)) {
    return { ok: false, reason: "Submitted or resolved on-chain states require a valid settlement binding" };
  }
  if ((record.reconciledAt !== undefined || record.reconciliationResult !== undefined) &&
      !["confirmed", "failed"].includes(record.status)) {
    return { ok: false, reason: "Reconciliation evidence is only valid for terminal outcomes" };
  }
  if (record.status === "confirmed" &&
      !validSettlementProof(record.settlementProof, record)) {
    return { ok: false, reason: "Confirmed order requires a matching finalized settlement proof" };
  }
  if (["confirmed", "failed"].includes(record.status) &&
      (!Number.isSafeInteger(record.reconciledAt) || record.reconciledAt <= 0 ||
       record.reconciliationResult !== record.status)) {
    return { ok: false, reason: "Terminal order status requires matching reconciliation metadata" };
  }
  if (record.finalizedAt !== undefined && !["confirmed", "failed"].includes(record.status)) {
    return { ok: false, reason: "Finalization time is only valid for terminal outcomes" };
  }
  if (record.failureReason !== undefined && !["failed", "rejected"].includes(record.status)) {
    return { ok: false, reason: "Failure reason is only valid for failed or rejected orders" };
  }
  return { ok: true };
}


/**
 * Public validation boundary: hostile Proxy traps and accessor properties are
 * untrusted input and must never escape as thrown exceptions.
 */
export function validateOrderRecord(record) {
  try {
    return validateOrderRecordInternal(record);
  } catch {
    return { ok: false, reason: "Order record validation failed closed" };
  }
}

function transitionOrderInternal(record, nextStatus, metadata = {}) {
  const valid = validateOrderRecord(record);
  if (!valid.ok) return { ok: false, reason: valid.reason };
  if (!STATES.has(nextStatus) || !TRANSITIONS[record.status].has(nextStatus)) {
    return { ok: false, reason: "Illegal order status transition" };
  }
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return { ok: false, reason: "Transition metadata must be an object" };
  }
  const allowedMetadata = new Set(["signature", "finalizedAt", "failureReason", "reconciledAt", "reconciliationResult", "settlementBinding", "settlementProof"]);
  if (Object.keys(metadata).some(key => !allowedMetadata.has(key))) {
    return { ok: false, reason: "Transition metadata contains immutable or unsupported fields" };
  }
  if (metadata.failureReason !== undefined &&
      (typeof metadata.failureReason !== "string" || metadata.failureReason.length > 500)) {
    return { ok: false, reason: "Failure reason must be a bounded string" };
  }
  if (metadata.settlementBinding !== undefined &&
      (nextStatus !== "submitted" || !validSettlementBinding(metadata.settlementBinding) ||
       (record.settlementBinding !== undefined &&
        (Object.keys(record.settlementBinding).length !== Object.keys(metadata.settlementBinding).length ||
         Object.keys(record.settlementBinding).some(key =>
           record.settlementBinding[key] !== metadata.settlementBinding[key]))))) {
    return { ok: false, reason: "Settlement binding may only be added once and cannot be changed" };
  }
  if (metadata.settlementProof !== undefined &&
      (nextStatus !== "confirmed" || !validSettlementProof(metadata.settlementProof, {
        ...record, ...metadata, status: nextStatus
      }))) {
    return { ok: false, reason: "Settlement proof may only be added for its matching confirmed order" };
  }
  if (metadata.signature !== undefined && nextStatus !== "submitted") {
    return { ok: false, reason: "Transaction signature may only be added at submission" };
  }
  if ((metadata.reconciledAt !== undefined || metadata.reconciliationResult !== undefined) &&
      !["confirmed", "failed"].includes(nextStatus)) {
    return { ok: false, reason: "Reconciliation metadata is only valid for terminal outcomes" };
  }
  if (metadata.finalizedAt !== undefined && !["confirmed", "failed"].includes(nextStatus)) {
    return { ok: false, reason: "Finalization time is only valid for terminal outcomes" };
  }
  if (metadata.failureReason !== undefined && !["failed", "rejected"].includes(nextStatus)) {
    return { ok: false, reason: "Failure reason is only valid for failed or rejected orders" };
  }
  const next = { ...record, ...metadata, status: nextStatus };
  if (nextStatus === "submitted" &&
      (typeof next.signature !== "string" || !SIGNATURE_PATTERN.test(next.signature))) {
    return { ok: false, reason: "Submission requires a valid transaction signature" };
  }
  if (nextStatus === "submitted" && !validSettlementBinding(next.settlementBinding)) {
    return { ok: false, reason: "Submission requires an immutable settlement binding" };
  }
  if (["confirmed", "failed"].includes(nextStatus) &&
      (!Number.isSafeInteger(next.finalizedAt) || next.finalizedAt <= 0 ||
       !Number.isSafeInteger(next.reconciledAt) || next.reconciledAt <= 0 ||
       next.reconciliationResult !== nextStatus)) {
    return { ok: false, reason: "Final terminal status requires a timestamp" };
  }
  const nextValid = validateOrderRecord(next);
  if (!nextValid.ok) return { ok: false, reason: nextValid.reason };
  return { ok: true, record: next };
}


/**
 * Public transition boundary: malformed metadata and hostile Proxy/accessor
 * traps must produce a stable rejection rather than an uncaught exception.
 */
export function transitionOrder(record, nextStatus, metadata = {}) {
  try {
    return transitionOrderInternal(record, nextStatus, metadata);
  } catch {
    return { ok: false, reason: "Order transition failed closed" };
  }
}

export function mayResubmit(record) {
  // Never blindly resend a submitted or uncertain order. Reconcile its signature first.
  return validateOrderRecord(record).ok &&
    ["created", "validated"].includes(record.status);
}