import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
import { classicEvidence } from "./fixtures/classic-evidence.mjs";
import policy from "../swap-amount-policy.js";
const accountEvidence = require("../solana-account-evidence.js");

const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const wallet = "11111111111111111111111111111111";
const mint = "So11111111111111111111111111111111111111112";
const ata = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

function token2022FeeConfig() {
  const value = new Uint8Array(108);
  const view = new DataView(value.buffer);
  view.setBigUint64(72, 0n, true);
  view.setBigUint64(80, 1000n, true);
  view.setUint16(88, 100, true);
  view.setBigUint64(90, 10n, true);
  view.setBigUint64(98, 1000n, true);
  view.setUint16(106, 300, true);
  const raw = new Uint8Array(166 + 4 + value.length);
  raw[165] = 1;
  raw[166] = 1;
  raw[168] = value.length & 255;
  raw[169] = value.length >>> 8;
  raw.set(value, 170);
  const decoded = require("../token-2022-extension-policy.js").decodeToken2022Account({
    owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    data: raw,
    kind: "mint"
  });
  assert.equal(decoded.ok, true, decoded.reason);
  return decoded.transferFeeConfig;
}


async function token2022EvidenceFixture({ requireEpochEvidence = false, includeTransferFeeAmount = true, accountSlot = 555, epochInfo = { epoch: 10, absoluteSlot: 550, slotIndex: 100, slotsInEpoch: 432000 } } = {}) {
  const tokenProgramId = accountEvidence.TOKEN_2022_PROGRAM_ID;
  const decode58 = value => {
    const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let n = 0n;
    for (const ch of value) n = n * 58n + BigInt(alphabet.indexOf(ch));
    const out = [];
    while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
    for (const ch of value) { if (ch !== "1") break; out.unshift(0); }
    return Uint8Array.from(out);
  };
  const feeConfig = new Uint8Array(108);
  const feeView = new DataView(feeConfig.buffer);
  feeView.setBigUint64(72, 0n, true); feeView.setBigUint64(80, 1000n, true); feeView.setUint16(88, 100, true);
  feeView.setBigUint64(90, 10n, true); feeView.setBigUint64(98, 1000n, true); feeView.setUint16(106, 300, true);
  const mintBytes = new Uint8Array(170 + feeConfig.length);
  mintBytes[45] = 1; mintBytes[165] = 1;
  mintBytes[166] = 1; mintBytes[168] = feeConfig.length & 255; mintBytes[169] = feeConfig.length >>> 8;
  mintBytes.set(feeConfig, 170);
  const tokenBytes = new Uint8Array(includeTransferFeeAmount ? 178 : 166);
  tokenBytes.set(decode58(mint), 0);
  tokenBytes.set(decode58(wallet), 32);
  new DataView(tokenBytes.buffer).setBigUint64(64, 42n, true);
  tokenBytes[108] = 1; tokenBytes[165] = 2;
  if (includeTransferFeeAmount) {
    tokenBytes[166] = 2; tokenBytes[167] = 0; tokenBytes[168] = 8; tokenBytes[169] = 0;
    new DataView(tokenBytes.buffer).setBigUint64(170, 3n, true);
  }
  const info = bytes => ({ owner: tokenProgramId, executable: false, lamports: 1000000,
    data: [Buffer.from(bytes).toString("base64"), "base64"] });
  return accountEvidence.fetchAndVerifyToken2022AtaEvidence({
    wallet, mint, expectedAmount: "42", requireEpochEvidence,
    rpcRequest: async method => method === "getEpochInfo"
      ? { result: epochInfo }
      : method === "getMultipleAccounts"
        ? { result: { context: { slot: accountSlot }, value: [info(tokenBytes), info(mintBytes)] } }
        : (() => { throw new Error("unexpected RPC method"); })()
  });
}

function evidence(amount, slot = 100) {
  return { ok: true, source: "solana-json-rpc", commitment: "confirmed",
    tokenProgramId: TOKEN_PROGRAM_ID, wallet, mint, derivedAta: ata, amount, slot };
}

test("pre-sign accepts confirmed source balance equal to Jupiter inAmount", async () => {
  const result = policy.validatePreSignInputAmount({ evidence: await classicEvidence({ wallet, mint, amount: "500" }), wallet, mint, inAmount: "500" });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.availableAmount, "500");
});
test("pre-sign accepts source balance greater than Jupiter inAmount", async () => {
  const result = policy.validatePreSignInputAmount({ evidence: await classicEvidence({ wallet, mint, amount: "501" }), wallet, mint, inAmount: "500" });
  assert.equal(result.ok, true, result.reason);
});
test("pre-sign rejects source balance below Jupiter inAmount", async () => {
  const result = policy.validatePreSignInputAmount({ evidence: await classicEvidence({ wallet, mint, amount: "499" }), wallet, mint, inAmount: "500" });
  assert.equal(result.ok, false);
  assert.match(result.reason, /below Jupiter inAmount/);
});
test("pre-sign rejects missing or failed evidence", () => {
  assert.equal(policy.validatePreSignInputAmount({ wallet, mint, inAmount: "1" }).ok, false);
  assert.equal(policy.validatePreSignInputAmount({ evidence: { ...evidence("10"), ok: false }, wallet, mint, inAmount: "1" }).ok, false);
});
test("pre-sign rejects wallet and mint identity mismatches", () => {
  assert.equal(policy.validatePreSignInputAmount({ evidence: evidence("10"), wallet: mint, mint, inAmount: "1" }).ok, false);
  assert.equal(policy.validatePreSignInputAmount({ evidence: evidence("10"), wallet, mint: wallet, inAmount: "1" }).ok, false);
});
test("pre-sign rejects malformed and out-of-range u64 amounts", () => {
  for (const inAmount of ["01", "-1", "1.0", "18446744073709551616"]) {
    assert.equal(policy.validatePreSignInputAmount({ evidence: evidence("10"), wallet, mint, inAmount }).ok, false);
  }
});
test("pre-sign rejects evidence without confirmed RPC provenance or valid slot", () => {
  assert.equal(policy.validatePreSignInputAmount({ evidence: { ...evidence("10"), commitment: "processed" }, wallet, mint, inAmount: "1" }).ok, false);
  assert.equal(policy.validatePreSignInputAmount({ evidence: { ...evidence("10"), slot: 0 }, wallet, mint, inAmount: "1" }).ok, false);
});
test("post-swap accepts balance delta meeting minOutAmount", async () => {
  const result = policy.validatePostSwapOutputAmount({ before: await classicEvidence({ wallet, mint, amount: "100", slot: 10 }), after: await classicEvidence({ wallet, mint, amount: "150", slot: 11 }), minOutAmount: "50" });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.receivedAmount, "50");
});
test("post-swap accepts balance delta above minOutAmount", async () => {
  const result = policy.validatePostSwapOutputAmount({ before: await classicEvidence({ wallet, mint, amount: "100", slot: 10 }), after: await classicEvidence({ wallet, mint, amount: "170", slot: 11 }), minOutAmount: "50" });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.receivedAmount, "70");
});
test("post-swap rejects balance delta below minOutAmount", async () => {
  const result = policy.validatePostSwapOutputAmount({ before: await classicEvidence({ wallet, mint, amount: "100", slot: 10 }), after: await classicEvidence({ wallet, mint, amount: "149", slot: 11 }), minOutAmount: "50" });
  assert.equal(result.ok, false);
  assert.match(result.reason, /below Jupiter minOutAmount/);
});
test("post-swap rejects missing minimum output amount", () => {
  assert.equal(policy.validatePostSwapOutputAmount({ before: evidence("100", 10), after: evidence("200", 11) }).ok, false);
});
test("post-swap rejects stale slots, changed identity, and decreasing balances", () => {
  assert.equal(policy.validatePostSwapOutputAmount({ before: evidence("100", 10), after: evidence("150", 10), minOutAmount: "1" }).ok, false);
  assert.equal(policy.validatePostSwapOutputAmount({ before: evidence("100", 10), after: { ...evidence("150", 11), mint: wallet }, minOutAmount: "1" }).ok, false);
  assert.equal(policy.validatePostSwapOutputAmount({ before: evidence("100", 10), after: evidence("99", 11), minOutAmount: "1" }).ok, false);
});
test("post-swap rejects unsupported token program and hostile evidence without throwing", () => {
  assert.equal(policy.validatePostSwapOutputAmount({ before: evidence("100", 10), after: { ...evidence("150", 11), tokenProgramId: wallet }, minOutAmount: "1" }).ok, false);
  assert.equal(policy.validatePostSwapOutputAmount(null).ok, false);
});

test("Token-2022 net output includes the active epoch transfer fee", () => {
  const result = policy.validateToken2022NetOutputAmount({
    grossAmount: "10000", epoch: "10", transferFeeConfig: token2022FeeConfig(), minOutAmount: "9700"
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.feeAmount, "300");
  assert.equal(result.netAmount, "9700");
});

test("Token-2022 net output rejects a gross quote whose post-fee amount misses minOut", () => {
  const result = policy.validateToken2022NetOutputAmount({
    grossAmount: "10000", epoch: "10", transferFeeConfig: token2022FeeConfig(), minOutAmount: "9701"
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /net output after transfer fee/);
});

test("Token-2022 net output fails closed for forged fee config and malformed values", () => {
  const forged = { older: { epoch: "0", maximumFee: "0", basisPoints: 0 }, newer: { epoch: "0", maximumFee: "0", basisPoints: 0 } };
  assert.equal(policy.validateToken2022NetOutputAmount({ grossAmount: "1", epoch: "0", transferFeeConfig: forged, minOutAmount: "0" }).ok, false);
  const config = token2022FeeConfig();
  assert.equal(policy.validateToken2022NetOutputAmount({ grossAmount: "01", epoch: "0", transferFeeConfig: config, minOutAmount: "0" }).ok, false);
  assert.equal(policy.validateToken2022NetOutputAmount({ grossAmount: "1", epoch: "0", transferFeeConfig: config, minOutAmount: "18446744073709551616" }).ok, false);
});

test("pre-sign accepts authentic opaque Token-2022 RPC evidence for balance coverage", async () => {
  const raw = await token2022EvidenceFixture();
  assert.equal(raw.ok, true, raw.reason);
  const result = policy.validatePreSignInputAmount({
    evidence: raw, wallet: raw.wallet, mint: raw.mint, inAmount: "40"
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.availableAmount, "42");
});

test("pre-sign rejects copied or caller-forged Token-2022 evidence", async () => {
  const raw = await token2022EvidenceFixture();
  assert.equal(policy.validatePreSignInputAmount({
    evidence: { ...raw }, wallet: raw.wallet, mint: raw.mint, inAmount: "1"
  }).ok, false);
  assert.equal(policy.validatePreSignInputAmount({
    evidence: { ...evidence("42"), tokenProgramId: accountEvidence.TOKEN_2022_PROGRAM_ID },
    wallet, mint, inAmount: "1"
  }).ok, false);
});

test("Token-2022 output fee gate requires opaque RPC evidence and confirmed epoch provenance", async () => {
  const outputEvidence = await token2022EvidenceFixture({ requireEpochEvidence: true });
  assert.equal(outputEvidence.ok, true, outputEvidence.reason);
  assert.equal(accountEvidence.isVerifiedToken2022EpochEvidence(outputEvidence), true);
  const result = policy.validateToken2022NetOutputFromEvidence({
    grossAmount: "10000", outputEvidence, minOutAmount: "9700"
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.feeAmount, "300");
  assert.equal(result.netAmount, "9700");
  assert.equal(result.appliedEpoch, "10");
});

test("Token-2022 output fee gate rejects cloned evidence and fee shortfall", async () => {
  const outputEvidence = await token2022EvidenceFixture({ requireEpochEvidence: true });
  assert.equal(policy.validateToken2022NetOutputFromEvidence({
    grossAmount: "10000", outputEvidence: { ...outputEvidence }, minOutAmount: "9700"
  }).ok, false);
  const result = policy.validateToken2022NetOutputFromEvidence({
    grossAmount: "10000", outputEvidence, minOutAmount: "9701"
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /net output after transfer fee/);
});

test("Token-2022 output fee gate rejects epoch snapshots crossing an epoch boundary", async () => {
  const outputEvidence = await token2022EvidenceFixture({
    requireEpochEvidence: true, accountSlot: 1000,
    epochInfo: { epoch: 10, absoluteSlot: 550, slotIndex: 431999, slotsInEpoch: 432000 }
  });
  assert.equal(outputEvidence.ok, false);
  assert.match(outputEvidence.reason, /crossing an epoch boundary/);
});

test("route_v2 Token-2022 output evidence binds the exact wallet, mint, ATA, and epoch snapshot", async () => {
  const outputEvidence = await token2022EvidenceFixture({ requireEpochEvidence: true });
  assert.equal(outputEvidence.ok, true, outputEvidence.reason);
  assert.equal(outputEvidence.transferFeeAmount, "3");
  const inspection = {
    ok: true, instruction: "route_v2", routeV2BaseAccountBindingsVerified: true, remainingAccountsBound: true,
    feePayer: outputEvidence.wallet, destinationMint: outputEvidence.mint,
    userDestinationTokenAccount: outputEvidence.derivedAta,
    destinationTokenProgram: accountEvidence.TOKEN_2022_PROGRAM_ID,
    quotedOutAmount: "10000", slippageBps: 50
  };
  const result = policy.bindJupiterRouteV2Token2022OutputEvidence({ inspection, outputEvidence });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.outputAtaMintEpochEvidenceBound, true);
  assert.equal(result.outputBalanceBefore, "42");
  assert.equal(result.outputTransferFeeAmountBefore, "3");
  assert.equal(result.minimumOutputCandidate, "9950");
  assert.equal(result.minimumOutputVerified, false);
  assert.equal(result.token2022FeeSemanticsVerified, false);
  assert.equal(result.executionApproval, "BLOCKED");
});

test("route_v2 Token-2022 output evidence rejects wrong instruction, ATA, mint, and cloned RPC evidence", async () => {
  const outputEvidence = await token2022EvidenceFixture({ requireEpochEvidence: true });
  const inspection = {
    ok: true, instruction: "route_v2", routeV2BaseAccountBindingsVerified: true, remainingAccountsBound: true,
    feePayer: outputEvidence.wallet, destinationMint: outputEvidence.mint,
    userDestinationTokenAccount: outputEvidence.derivedAta,
    destinationTokenProgram: accountEvidence.TOKEN_2022_PROGRAM_ID
  };
  assert.equal(policy.bindJupiterRouteV2Token2022OutputEvidence({
    inspection: { ...inspection, instruction: "route" }, outputEvidence
  }).ok, false);
  assert.equal(policy.bindJupiterRouteV2Token2022OutputEvidence({
    inspection: { ...inspection, userDestinationTokenAccount: ata }, outputEvidence
  }).ok, false);
  assert.equal(policy.bindJupiterRouteV2Token2022OutputEvidence({
    inspection: { ...inspection, destinationMint: wallet }, outputEvidence
  }).ok, false);
  assert.equal(policy.bindJupiterRouteV2Token2022OutputEvidence({
    inspection, outputEvidence: { ...outputEvidence }
  }).ok, false);
});

test("route_v2 Token-2022 output binding rejects missing destination TransferFeeAmount extension and classic token program", async () => {
  const outputEvidence = await token2022EvidenceFixture({ requireEpochEvidence: true, includeTransferFeeAmount: false });
  assert.equal(outputEvidence.ok, true, outputEvidence.reason);
  const inspection = {
    ok: true, instruction: "route_v2", routeV2BaseAccountBindingsVerified: true, remainingAccountsBound: true,
    feePayer: outputEvidence.wallet, destinationMint: outputEvidence.mint,
    userDestinationTokenAccount: outputEvidence.derivedAta,
    destinationTokenProgram: accountEvidence.TOKEN_2022_PROGRAM_ID
  };
  const missingExtension = policy.bindJupiterRouteV2Token2022OutputEvidence({ inspection, outputEvidence });
  assert.equal(missingExtension.ok, false);
  assert.match(missingExtension.reason, /TransferFeeAmount/);
  const classicProgram = policy.bindJupiterRouteV2Token2022OutputEvidence({
    inspection: { ...inspection, destinationTokenProgram: TOKEN_PROGRAM_ID }, outputEvidence
  });
  assert.equal(classicProgram.ok, false);
  assert.match(classicProgram.reason, /not canonical Token-2022/);
});

test("Jupiter route_v2 derives a conservative minimum-output candidate with ceil division", () => {
  const exact = policy.deriveJupiterRouteV2MinimumOutputCandidate({
    quotedOutAmount: "10000", slippageBps: 50
  });
  assert.equal(exact.ok, true, exact.reason);
  assert.equal(exact.minimumOutputCandidate, "9950");
  assert.equal(exact.minimumOutputVerified, false);
  assert.equal(exact.executionApproval, "BLOCKED");

  const roundedUp = policy.deriveJupiterRouteV2MinimumOutputCandidate({
    quotedOutAmount: "10001", slippageBps: 1
  });
  assert.equal(roundedUp.ok, true, roundedUp.reason);
  assert.equal(roundedUp.minimumOutputCandidate, "10000");

  const zeroSlip = policy.deriveJupiterRouteV2MinimumOutputCandidate({
    quotedOutAmount: "18446744073709551615", slippageBps: 0
  });
  assert.equal(zeroSlip.ok, true, zeroSlip.reason);
  assert.equal(zeroSlip.minimumOutputCandidate, "18446744073709551615");
});

test("Jupiter route_v2 minimum-output candidate rejects malformed quote, slippage, and overflow", () => {
  for (const input of [
    { quotedOutAmount: "0", slippageBps: 0 },
    { quotedOutAmount: "01", slippageBps: 1 },
    { quotedOutAmount: "100", slippageBps: 10000 },
    { quotedOutAmount: "100", slippageBps: -1 },
    { quotedOutAmount: "100", slippageBps: 1.5 }
  ]) {
    assert.equal(policy.deriveJupiterRouteV2MinimumOutputCandidate(input).ok, false);
  }
});


test("fails closed on hand-built or copied classic SPL evidence", async () => {
  const real = await classicEvidence({ wallet, mint, amount: "500" });
  for (const forged of [evidence("500"), { ...real }, { ...real, amount: "999999" }]) {
    const result = policy.validatePreSignInputAmount({ evidence: forged, wallet, mint, inAmount: "1" });
    assert.equal(result.ok, false);
    assert.match(result.reason, /opaque RPC provenance/);
  }
  const after = await classicEvidence({ wallet, mint, amount: "900", slot: 101 });
  for (const pair of [{ before: real, after: { ...after } }, { before: { ...real, amount: "0" }, after }]) {
    const result = policy.validatePostSwapOutputAmount({ ...pair, minOutAmount: "1" });
    assert.equal(result.ok, false);
    assert.match(result.reason, /opaque RPC provenance/);
  }
});
