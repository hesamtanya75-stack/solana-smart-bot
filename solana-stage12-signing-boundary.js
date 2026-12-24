"use strict";

const manifest = require("./program-manifest.js");

/*
 * Stage 12 pre-sign boundary policy.
 *
 * Confirmed transaction CPI traces and loaded ALT addresses are post-execution
 * evidence. They cannot authorize signing of the unsigned transaction from
 * which that execution would originate. This module deliberately never grants
 * signing approval; it records the phase mismatch and current manifest gate.
 */
function evaluatePreSignBoundary(input = {}) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("invalid boundary input");
    const { transactionGuardResult, preSignEvidence, manifestSnapshot } = input;
    const snapshot = manifestSnapshot || manifest.getProgramManifest();
    if (!snapshot || snapshot.status !== "APPROVED" ||
        snapshot.executionApprovalGranted !== true || !Array.isArray(snapshot.entries) ||
        snapshot.entries.length === 0) {
      return {
        ok: false,
        reason: "Execution Approval BLOCKED: Program Manifest is not independently approved",
        phase: "pre-sign",
        executionApproval: "BLOCKED"
      };
    }
    if (!transactionGuardResult || transactionGuardResult.ok !== true) {
      return {
        ok: false,
        reason: "Execution Approval BLOCKED: unsigned transaction guard has not approved the exact transaction",
        phase: "pre-sign",
        executionApproval: "BLOCKED"
      };
    }
    if (!preSignEvidence || preSignEvidence.phase !== "pre-sign" ||
        preSignEvidence.signature !== undefined || preSignEvidence.confirmation !== undefined ||
        preSignEvidence.cpiTrace !== undefined || preSignEvidence.loadedAddresses !== undefined) {
      return {
        ok: false,
        reason: "Execution Approval BLOCKED: confirmed CPI/ALT execution evidence cannot authorize a pre-sign decision",
        phase: "pre-sign",
        executionApproval: "BLOCKED"
      };
    }
    const unapproved = snapshot.entries.filter(entry => entry.executionApproved !== true);
    if (unapproved.length > 0) {
      return {
        ok: false,
        reason: "Execution Approval BLOCKED: one or more program identities remain unapproved",
        phase: "pre-sign",
        unapprovedPrograms: unapproved.map(entry => entry.programId),
        executionApproval: "BLOCKED"
      };
    }
    return {
      ok: false,
      reason: "Execution Approval BLOCKED: this release has no signing authorization capability",
      phase: "pre-sign",
      executionApproval: "BLOCKED"
    };
  } catch {
    return {
      ok: false,
      reason: "Execution Approval BLOCKED: signing-boundary policy evaluation failed",
      phase: "pre-sign",
      executionApproval: "BLOCKED"
    };
  }
}

module.exports = { evaluatePreSignBoundary };
