"use strict";

/*
 * Isolated swap amount policy.
 * This module evaluates read-only account evidence only. It does not sign,
 * submit, fetch RPC data, or mutate Worker state.
 */
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const token2022Policy = require("./token-2022-extension-policy.js");
const accountEvidencePolicy = require("./solana-account-evidence.js");
const TOKEN_2022_PROGRAM_ID = accountEvidencePolicy.TOKEN_2022_PROGRAM_ID;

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
  if (evidence.tokenProgramId === TOKEN_2022_PROGRAM_ID) {
    if (!accountEvidencePolicy.isVerifiedToken2022AtaEvidence(evidence)) {
      throw new Error(label + " Token-2022 evidence lacks opaque RPC provenance");
    }
  } else if (evidence.tokenProgramId !== TOKEN_PROGRAM_ID) {
    throw new Error(label + " token program is not a supported canonical SPL Token program");
  } else if (!accountEvidencePolicy.isVerifiedWalletAtaEvidence(evidence)) {
    throw new Error(label + " classic SPL evidence lacks opaque RPC provenance");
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

// This gate accepts only an identity-tracked output ATA/mint RPC snapshot whose
// epoch was fetched at confirmed commitment and proven not to cross a boundary.
function deriveJupiterRouteV2MinimumOutputCandidate({ quotedOutAmount, slippageBps } = {}) {
  try {
    const quoted = amount(quotedOutAmount, "Jupiter route_v2 quotedOutAmount");
    if (quoted === 0n) throw new Error("Jupiter route_v2 quotedOutAmount must be positive");
    if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps >= 10000) {
      throw new Error("Jupiter route_v2 slippageBps must be an integer from 0 through 9999");
    }
    // Candidate calculation follows Jupiter's documented/audited ceil-div
    // slippage formula. Keep this explicitly unverified for route_v2 until
    // the deployed V2 processor implementation is pinned and inspected.
    const numerator = quoted * BigInt(10000 - slippageBps);
    const denominator = 10000n;
    const minimum = (numerator + denominator - 1n) / denominator;
    if (minimum < 1n || minimum > 0xffffffffffffffffn) {
      throw new Error("Jupiter route_v2 minimum-output candidate is outside u64 bounds");
    }
    return Object.freeze({
      ok: true,
      quotedOutAmount: quoted.toString(),
      slippageBps,
      minimumOutputCandidate: minimum.toString(),
      formula: "ceil(quotedOutAmount * (10000 - slippageBps) / 10000)",
      formulaSource: "Jupiter Aggregator April 2024 Offside Labs audit; route_v2 processor parity not yet verified",
      minimumOutputVerified: false,
      token2022FeeSemanticsVerified: false,
      executionApproval: "BLOCKED",
      signingAllowed: false,
      submissionAllowed: false
    });
  } catch (error) {
    return fail(error?.message || "Jupiter route_v2 minimum-output candidate rejected");
  }
}

function bindJupiterRouteV2Token2022OutputEvidence({ inspection, outputEvidence } = {}) {
  try {
    if (!inspection || inspection.ok !== true ||
        inspection.instruction !== "route_v2" ||
        inspection.routeV2BaseAccountBindingsVerified !== true) {
      throw new Error("successfully inspected Jupiter route_v2 with verified base account roles is required");
    }
    if (inspection.remainingAccountsBound !== true) {
      throw new Error("route_v2 remaining accounts are present but not bound; Token-2022 net-output inspection is rejected");
    }
    if (inspection.destinationTokenProgram !== TOKEN_2022_PROGRAM_ID) {
      throw new Error("route_v2 destination token program is not canonical Token-2022");
    }
    // Do not accept a separate optional destination: the evidence below is
    // for the wallet destination ATA in the fixed route_v2 account profile.
    if (inspection.optionalDestinationTokenAccount != null &&
        inspection.optionalDestinationTokenAccount !== inspection.userDestinationTokenAccount) {
      throw new Error("route_v2 redirects output to a separate destination token account");
    }
    if (!accountEvidencePolicy.isVerifiedToken2022EpochEvidence(outputEvidence)) {
      throw new Error("opaque confirmed Token-2022 ATA/mint evidence with epoch provenance is required");
    }
    if (inspection.feePayer !== outputEvidence.wallet ||
        inspection.destinationMint !== outputEvidence.mint ||
        inspection.userDestinationTokenAccount !== outputEvidence.derivedAta) {
      throw new Error("Token-2022 output RPC evidence does not match route_v2 wallet, destination mint, and user destination ATA");
    }
    if (!outputEvidence.transferFeeConfig || outputEvidence.transferFeeAmount === null) {
      throw new Error("Token-2022 TransferFeeConfig and destination TransferFeeAmount evidence are both required");
    }
    const minimumOutputCandidate = deriveJupiterRouteV2MinimumOutputCandidate({
      quotedOutAmount: inspection.quotedOutAmount,
      slippageBps: inspection.slippageBps
    });
    if (!minimumOutputCandidate.ok) throw new Error(minimumOutputCandidate.reason);
    return Object.freeze({
      ok: true,
      reason: "confirmed Token-2022 output ATA, mint, wallet, transfer-fee extension, and epoch evidence are bound to Jupiter route_v2",
      outputAtaMintEpochEvidenceBound: true,
      outputWallet: outputEvidence.wallet,
      outputMint: outputEvidence.mint,
      outputAta: outputEvidence.derivedAta,
      outputBalanceBefore: outputEvidence.amount,
      outputTransferFeeAmountBefore: outputEvidence.transferFeeAmount,
      outputEvidenceSlot: outputEvidence.slot,
      epochEvidenceSlot: outputEvidence.epochEvidence.absoluteSlot,
      appliedEpochCandidate: outputEvidence.epochEvidence.epoch,
      transferFeeConfigPresent: true,
      quotedOutAmount: minimumOutputCandidate.quotedOutAmount,
      slippageBps: minimumOutputCandidate.slippageBps,
      minimumOutputCandidate: minimumOutputCandidate.minimumOutputCandidate,
      minimumOutputFormula: minimumOutputCandidate.formula,
      minimumOutputFormulaSource: minimumOutputCandidate.formulaSource,
      minimumOutputVerified: false,
      token2022FeeSemanticsVerified: false,
      executionApproval: "BLOCKED",
      signingAllowed: false,
      submissionAllowed: false
    });
  } catch (error) {
    return fail(error?.message || "Jupiter route_v2 Token-2022 output evidence binding rejected");
  }
}

function validateToken2022NetOutputFromEvidence({ grossAmount, outputEvidence, minOutAmount } = {}) {
  try {
    if (!accountEvidencePolicy.isVerifiedToken2022EpochEvidence(outputEvidence)) {
      throw new Error("opaque Token-2022 output ATA/mint evidence with confirmed epoch provenance is required");
    }
    if (!outputEvidence.transferFeeConfig) {
      throw new Error("verified Token-2022 output mint TransferFeeConfig is required");
    }
    const result = validateToken2022NetOutputAmount({
      grossAmount, epoch: outputEvidence.epochEvidence.epoch,
      transferFeeConfig: outputEvidence.transferFeeConfig, minOutAmount
    });
    if (!result.ok) throw new Error(result.reason);
    return Object.freeze({
      ...result, outputWallet: outputEvidence.wallet, outputMint: outputEvidence.mint,
      outputAta: outputEvidence.derivedAta, outputEvidenceSlot: outputEvidence.slot,
      epochEvidenceSlot: outputEvidence.epochEvidence.absoluteSlot
    });
  } catch (error) {
    return fail(error?.message || "Token-2022 output evidence rejected");
  }
}

function validateToken2022NetOutputAmount({ grossAmount, epoch, transferFeeConfig, minOutAmount } = {}) {
  try {
    const minimum = amount(minOutAmount, "Jupiter minOutAmount (net output)");
    const fee = token2022Policy.calculateTransferFee({
      amount: grossAmount,
      epoch,
      config: transferFeeConfig
    });
    if (fee.ok !== true) throw new Error(fee.reason || "Token-2022 transfer fee calculation rejected");
    const net = BigInt(fee.netAmount);
    if (net < minimum) {
      throw new Error("Token-2022 net output after transfer fee is below the supplied minimum net-output threshold");
    }
    return Object.freeze({
      ok: true,
      reason: "verified Token-2022 transfer fee leaves net output at or above Jupiter minOutAmount",
      grossAmount: fee.grossAmount,
      feeAmount: fee.feeAmount,
      netAmount: fee.netAmount,
      minimumNetAmount: minimum.toString(),
      appliedEpoch: fee.appliedEpoch
    });
  } catch (error) {
    return fail(error?.message || "Token-2022 net output amount rejected");
  }
}

module.exports = {
  validatePreSignInputAmount,
  validatePostSwapOutputAmount,
  validateToken2022NetOutputAmount,
  validateToken2022NetOutputFromEvidence,
  deriveJupiterRouteV2MinimumOutputCandidate,
  bindJupiterRouteV2Token2022OutputEvidence
};
