import { authenticateHistoricalTokenAccountCaptureManifest } from "./historical-token-account-capture-manifest.mjs";
import { validateHistoricalTokenAccountStateEvidence } from "./historical-token-account-state-evidence.mjs";

function hasExactDataKeys(value, expected) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype &&
       Object.getPrototypeOf(value) !== null)) return false;
  const keys = Reflect.ownKeys(value);
  return keys.length === expected.length &&
    keys.every(key => typeof key === "string" && expected.includes(key)) &&
    keys.every(key => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor && "value" in descriptor && descriptor.enumerable;
    });
}

function hasOnlyDataKeys(value, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Reflect.ownKeys(value);
  return (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null) &&
    keys.every(key => typeof key === "string" && allowed.includes(key)) &&
    keys.every(key => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor && "value" in descriptor && descriptor.enumerable;
    });
}

function reject(reason, manifestAuthentication = null, structuralValidation = null) {
  return Object.freeze({
    schema: "solana-authenticated-historical-token-account-state-evidence/v1",
    status: "rejected",
    operatorAttestationAuthenticated: manifestAuthentication?.manifestAuthenticated === true,
    rootedSlotContinuityVerified: manifestAuthentication?.rootedSlotContinuityVerified === true,
    structuralValidation: false,
    verified: false,
    reason,
    ...(manifestAuthentication ? { manifestAuthentication } : {}),
    ...(structuralValidation ? { structuralValidation } : {})
  });
}

/**
 * Composes signed capture-manifest authentication with the existing
 * historical token-account structural validator.
 *
 * This function binds both artifacts to the same transaction (signature,
 * slot, transaction index, blockhash), stream, and rooted tip. It deliberately
 * does not claim validator-event completeness, account-state provenance,
 * ledger verification, or global historical-state verification.
 */
export function validateAuthenticatedHistoricalTokenAccountStateEvidence(
  evidence,
  manifest,
  trust,
  expected = {}
) {
  const authentication = authenticateHistoricalTokenAccountCaptureManifest(manifest, trust);
  if (authentication.manifestAuthenticated !== true ||
      authentication.rootedSlotContinuityVerified !== true ||
      authentication.verified !== false) {
    return reject(
      authentication.reason || "capture-manifest-authentication-failed",
      authentication
    );
  }

  const payload = manifest.payload;
  if (!hasOnlyDataKeys(expected, ["signature", "slot", "transactionIndex"]) ||
      !hasExactDataKeys(evidence, ["schema", "transaction", "capture", "accounts"])) {
    return reject("invalid-evidence-or-expected-binding-envelope", authentication);
  }
  const tx = evidence.transaction;
  const capture = evidence.capture;
  if (!hasExactDataKeys(tx, ["signature", "slot", "transactionIndex", "blockhash"]) ||
      !hasExactDataKeys(capture, ["providerId", "streamId", "startupSnapshotComplete",
        "accountUpdatesComplete", "transactionNotificationsComplete",
        "rootedSlot", "rootedBlockhash", "gaps"])) {
    return reject("invalid-evidence-or-expected-binding-envelope", authentication);
  }
  const rootedTip = payload.rootedChain[payload.rootedChain.length - 1];

  if (!tx || !capture ||
      tx.signature !== payload.transaction.signature ||
      tx.slot !== payload.transaction.slot ||
      tx.transactionIndex !== payload.transaction.transactionIndex ||
      tx.blockhash !== payload.transaction.blockhash) {
    return reject("evidence-transaction-does-not-match-authenticated-manifest", authentication);
  }

  if (capture.streamId !== authentication.streamId ||
      capture.rootedSlot !== rootedTip.slot ||
      capture.rootedBlockhash !== rootedTip.blockhash) {
    return reject("evidence-capture-stream-or-rooted-tip-mismatch", authentication);
  }

  if ((expected.signature !== undefined && expected.signature !== tx.signature) ||
      (expected.slot !== undefined && expected.slot !== tx.slot) ||
      (expected.transactionIndex !== undefined &&
        expected.transactionIndex !== tx.transactionIndex)) {
    return reject("caller-expected-transaction-binding-mismatch", authentication);
  }

  const structural = validateHistoricalTokenAccountStateEvidence(evidence, {
    signature: payload.transaction.signature,
    slot: payload.transaction.slot,
    transactionIndex: payload.transaction.transactionIndex
  });
  if (structural.structuralValidation !== true) {
    return reject("historical-token-account-structural-validation-failed",
      authentication, structural);
  }

  return Object.freeze({
    schema: "solana-authenticated-historical-token-account-state-evidence/v1",
    status: "authenticated-operator-attestation-with-structural-evidence",
    operatorAttestationAuthenticated: true,
    rootedSlotContinuityVerified: true,
    structuralValidation: true,
    verified: false,
    streamId: authentication.streamId,
    operatorPublicKey: authentication.operatorPublicKey,
    transactionSignature: payload.transaction.signature,
    transactionSlot: payload.transaction.slot,
    transactionIndex: payload.transaction.transactionIndex,
    transactionBlockhash: payload.transaction.blockhash,
    rootedSlot: rootedTip.slot,
    rootedBlockhash: rootedTip.blockhash,
    accountCount: structural.accountCount,
    manifestSha256: authentication.manifestSha256,
    limitations: Object.freeze([
      ...authentication.limitations,
      "capture-manifest-authentication-does-not-prove-provider-event-completeness",
      "account-state-digests-prove-integrity-not-capture-provenance",
      "transaction-write-version-ordering-remains-operator-attested",
      "historical-token-account-state-is-not-independently-verified"
    ])
  });
}
