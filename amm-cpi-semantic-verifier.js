/**
 * Conservative semantic cross-check for a caller-mapped AMM instruction.
 *
 * The expected role-to-public-key map and instruction bytes must come from an
 * independent transaction decoder/context. This function does not discover
 * CPI boundaries, authenticate RPC data, prove account ownership, or authorize
 * signing/submission. Unknown or incomplete context fails closed.
 */
import { isValidSolanaPublicKey } from "./solana-wallet-reconciliation.js";
import layouts from "./amm-idl-layouts.json" with { type: "json" };
import { verifyAmmCpiAccountLayout } from "./amm-cpi-layout-verifier.js";

export function verifyAmmCpiAccountSemantics(input = {}) {
  try {
    const {
      protocol,
      instruction,
      programId,
      instructionData,
      accounts,
      expectedAccounts
    } = input ?? {};

    const definition = layouts.protocols?.[protocol]?.instructions?.[instruction];
    if (!definition || !(instructionData instanceof Uint8Array) ||
        instructionData.byteLength < 8 ||
        !expectedAccounts || typeof expectedAccounts !== "object" || Array.isArray(expectedAccounts)) {
      return Object.freeze({ ok: false, reason: "Independent instruction and account semantics are required" });
    }

    const discriminator = definition.discriminator;
    for (let index = 0; index < discriminator.length; index++) {
      if (instructionData[index] !== discriminator[index]) {
        return Object.freeze({ ok: false, reason: "Instruction discriminator does not match the pinned IDL" });
      }
    }

    const layout = verifyAmmCpiAccountLayout({ protocol, instruction, programId, accounts });
    if (!layout.ok) return layout;

    const roles = definition.accounts.map(([role]) => role);
    const suppliedRoles = Object.keys(expectedAccounts);
    if (suppliedRoles.length !== roles.length ||
        roles.some(role => !Object.prototype.hasOwnProperty.call(expectedAccounts, role)) ||
        suppliedRoles.some(role => !roles.includes(role))) {
      return Object.freeze({ ok: false, reason: "Expected semantic account roles are incomplete or contain unknown roles" });
    }

    for (let index = 0; index < roles.length; index++) {
      const role = roles[index];
      const actual = accounts[index];
      const expected = expectedAccounts[role];
      if (!actual.present) {
        if (expected !== null) {
          return Object.freeze({ ok: false, reason: "Absent optional account does not match the independent semantic map" });
        }
        continue;
      }
      if (!isValidSolanaPublicKey(expected) || actual.pubkey !== expected) {
        return Object.freeze({ ok: false, reason: "Account public key does not match its independently supplied semantic role" });
      }
    }

    return Object.freeze({
      ok: true,
      mode: "pinned-amm-idl-semantic-cross-check",
      execution: "not-authorized",
      evidenceClass: "caller-supplied-instruction-and-role-map",
      protocol,
      instruction,
      accountCount: accounts.length,
      onchainReconciliation: "not-performed"
    });
  } catch {
    return Object.freeze({
      ok: false,
      reason: "Malformed or hostile semantic-verifier input"
    });
  }
}
