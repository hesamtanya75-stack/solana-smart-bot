/**
 * Offline, fail-closed validation of an explicitly supplied AMM CPI account
 * slice against the pinned layout manifest.
 *
 * This does NOT discover Jupiter CPI boundaries, derive PDAs, prove account
 * ownership/data, or authorize signing/submission. Callers must supply an
 * already independently established role-to-account mapping.
 */
import { isValidSolanaPublicKey } from "./solana-wallet-reconciliation.js";
import layouts from "./amm-idl-layouts.json" with { type: "json" };

function verifyAmmCpiAccountLayoutInternal({ protocol, instruction, programId, accounts } = {}) {
  const definition = layouts.protocols?.[protocol]?.instructions?.[instruction];
  const expectedProgramId = layouts.protocols?.[protocol]?.programId;
  if (!definition || typeof expectedProgramId !== "string" ||
      programId !== expectedProgramId || !Array.isArray(accounts) ||
      accounts.length !== definition.accounts.length) {
    return Object.freeze({ ok: false, reason: "AMM CPI program, instruction, or account count is not verified" });
  }

  for (let index = 0; index < definition.accounts.length; index++) {
    const [role, writable, signer, optional] = definition.accounts[index];
    const actual = accounts[index];
    if (!actual || typeof actual !== "object" || Array.isArray(actual) ||
        actual.role !== role || typeof actual.present !== "boolean" ||
        typeof actual.isWritable !== "boolean" || typeof actual.isSigner !== "boolean") {
      return Object.freeze({ ok: false, reason: "AMM CPI account role or privilege metadata is malformed" });
    }

    if (!actual.present) {
      if (!optional || actual.pubkey !== null || actual.isWritable || actual.isSigner) {
        return Object.freeze({ ok: false, reason: "AMM CPI optional account absence is not represented safely" });
      }
      continue;
    }

    if (!isValidSolanaPublicKey(actual.pubkey) ||
        actual.isWritable !== writable || actual.isSigner !== signer) {
      return Object.freeze({ ok: false, reason: "AMM CPI account key or privilege does not match the pinned layout" });
    }
  }

  return Object.freeze({
    ok: true,
    mode: "pinned-amm-cpi-account-layout-check",
    execution: "not-authorized",
    evidenceClass: "caller-supplied-account-role-map",
    protocol,
    instruction,
    accountCount: accounts.length,
    onchainReconciliation: "not-performed"
  });
}


/**
 * Public hostile-input boundary. Caller-controlled proxies and accessors must
 * produce a deterministic rejection rather than escape as exceptions.
 */
export function verifyAmmCpiAccountLayout(input = {}) {
  try {
    return verifyAmmCpiAccountLayoutInternal(input);
  } catch {
    return Object.freeze({
      ok: false,
      reason: "Malformed or hostile AMM CPI layout evidence"
    });
  }
}
