"use strict";

/*
 * Isolated swap amount policy.
 * This module evaluates read-only account evidence only. It does not sign,
 * submit, fetch RPC data, or mutate Worker state.
 */
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

function fail(reason) { return { ok: false, reason: String(reason || "amount evidence rejected") }; }
function amount(value, label) {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new Error(label + " must be a canonical unsigned decimal string");
  }
  const parsed = BigInt(value);
  if (parsed > 0xffffffffffffffffn) throw new Error(label + " exceeds u64");
  return parsed;
}
function validateEvidence(evidence, label) {
  if (!evidence || typeof evidence !== "object" || evidence.ok !== true) {
    throw new Error(label + " account evidence is missing or rejected");
  }
  if (evidence.source !== "solana-json-rpc" || evidence.commitment !== "confirmed") {
    throw new Error(label + " evidence source or commitment is not trusted");
  }
  if (!Number.isSafeInteger(evidence.slot) || evidence.slot <= 0) {
    throw new Error(label + " evidence slot is invalid");
  }
  if (evidence.tokenProgramId !== TOKEN_PROGRAM_ID) {
    throw new Error(label + " token program is not the supported classic SPL Token Program");
  }
  if (typeof evidence.wallet !== "string" || typeof evidence.mint !== "string" ||
      typeof evidence.derivedAta !== "string") {
    throw new Error(label + " wallet, mint, or ATA identity is missing");
  }
  return amount(evidence.amount, label + " token balance");
}

function validatePreSignInputAmount({ evidence, wallet, mint, inAmount } = {}) {
  try {
    const balance = validateEvidence(evidence, "pre-sign");
    if (evidence.wallet !== wallet || evidence.mint !== mint) {
      throw new Error("pre-sign evidence wallet or mint does not match the swap");
    }
    const required = amount(inAmount, "Jupiter inAmount");
    if (balance < required) throw new Error("source token balance is below Jupiter inAmount");
    return {
      ok: true,
      reason: "confirmed on-chain source balance covers Jupiter inAmount",
      availableAmount: balance.toString(),
      requiredAmount: required.toString(),
      slot: evidence.slot,
      wallet,
      mint,
      ata: evidence.derivedAta
    };
  } catch (error) {
    return fail(error?.message || "pre-sign amount evidence rejected");
  }
}

function validatePostSwapOutputAmount(input = {}) {
  try {
    const { before, after, minOutAmount } = input && typeof input === "object" ? input : {};
    const beforeBalance = validateEvidence(before, "pre-swap");
    const afterBalance = validateEvidence(after, "post-swap");
    if (before.wallet !== after.wallet || before.mint !== after.mint ||
        before.derivedAta !== after.derivedAta) {
      throw new Error("pre/post evidence wallet, mint, or ATA identity changed");
    }
    if (after.slot <= before.slot) throw new Error("post-swap evidence slot must be newer than pre-swap evidence");
    if (afterBalance < beforeBalance) throw new Error("post-swap token balance decreased unexpectedly");
    const received = afterBalance - beforeBalance;
    const minimum = amount(minOutAmount, "Jupiter minOutAmount");
    if (received < minimum) throw new Error("observed token balance increase is below Jupiter minOutAmount");
    return {
      ok: true,
      reason: "confirmed on-chain token balance increase meets Jupiter minOutAmount",
      receivedAmount: received.toString(),
      minimumAmount: minimum.toString(),
      beforeSlot: before.slot,
      afterSlot: after.slot,
      wallet: after.wallet,
      mint: after.mint,
      ata: after.derivedAta
    };
  } catch (error) {
    return fail(error?.message || "post-swap amount evidence rejected");
  }
}

module.exports = { validatePreSignInputAmount, validatePostSwapOutputAmount };
