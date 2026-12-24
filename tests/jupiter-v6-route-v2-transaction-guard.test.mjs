import test from "node:test";
import assert from "node:assert/strict";
import txGuard from "../tx-guard.js";
import routeV2Decoder from "../jupiter-v6-route-v2-decoder.js";
import accountEvidence from "../solana-account-evidence.js";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function encode58(bytes) {
  let zeros = 0; while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  let n = 0n; for (const b of bytes) n = (n << 8n) + BigInt(b);
  let out = "";
  while (n > 0n) { const r = Number(n % 58n); out = ALPHABET[r] + out; n /= 58n; }
  return "1".repeat(zeros) + out;
}
function key(fill) { return encode58(new Uint8Array(32).fill(fill)); }
function decode58(value) {
  let n = 0n; for (const c of value) n = n * 58n + BigInt(ALPHABET.indexOf(c));
  let hex = n.toString(16); if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? [] : hex.match(/.{2}/g).map(v => parseInt(v, 16));
  let zeros = 0; while (zeros < value.length && value[zeros] === "1") zeros++;
  const out = new Uint8Array(zeros + body.length); out.set(body, zeros);
  return Array.from(out);
}
function shortVec(n) {
  const out = [];
  do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n);
  return out;
}
function u16(n) { return [n & 255, (n >>> 8) & 255]; }
function u32(n) { return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]; }
function u64(n) {
  let x = BigInt(n); const out = [];
  for (let i=0;i<8;i++) { out.push(Number(x & 255n)); x >>= 8n; }
  return out;
}
const PROGRAM = routeV2Decoder.JUPITER_V6_PROGRAM_ID;
const EVENT_AUTHORITY = "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";

function routeV2Data({ discriminator = routeV2Decoder.ROUTE_V2_DISCRIMINATOR, inAmount = 1000n,
  quotedOutAmount = 900n, slippageBps = 50, platformFeeBps = 0, positiveSlippageBps = 0,
  swapVariant = 0, stepBps = 10000 } = {}) {
  return Buffer.from([
    ...Buffer.from(discriminator, "hex"),
    ...u64(inAmount), ...u64(quotedOutAmount), ...u16(slippageBps),
    ...u16(platformFeeBps), ...u16(positiveSlippageBps), ...u32(1),
    swapVariant, ...u16(stepBps), 0, 1
  ]);
}
function buildRouteV2Transaction({ payer = key(1), eventAuthority = EVENT_AUTHORITY,
  programAccountIndex = 5, sourceMintIndex = 6, data = routeV2Data(), optionalDestination = key(27),
  destinationAta = key(21), destinationMint = key(23), extraAccount = key(28), tokenProgram = TOKEN_2022,
  includeRemainingAccount = true, extraProgramId = null, extraInstructionData = [2, 0, 0, 0],
  redirectOutput = false } = {}) {
  const keys = [payer, key(20), destinationAta, optionalDestination, extraAccount,
    PROGRAM, key(22), destinationMint, tokenProgram, eventAuthority];
  if (extraProgramId) keys.push(extraProgramId);
  const accountIndexes = [0, 1, 2, sourceMintIndex, 7, 8, 8, redirectOutput ? 3 : 5, 9, programAccountIndex];
  if (includeRemainingAccount) accountIndexes.push(4);
  const instruction = [
    5, ...shortVec(accountIndexes.length), ...accountIndexes,
    ...shortVec(data.length), ...data
  ];
  const instructions = [instruction];
  if (extraProgramId) {
    const extraIndex = keys.length - 1;
    instructions.push([
      extraIndex, ...shortVec(0), ...shortVec(extraInstructionData.length), ...extraInstructionData
    ]);
  }
  const message = [
    1, 0, redirectOutput ? keys.length - 5 : keys.length - 4, ...shortVec(keys.length),
    ...keys.flatMap(decode58), ...new Array(32).fill(7),
    ...shortVec(instructions.length), ...instructions.flat()
  ];
  return Buffer.from([1, ...new Array(64).fill(0), ...message]).toString("base64");
}
async function token2022OutputEvidenceFixture(wallet, mint) {
  const ata = await accountEvidence.deriveAssociatedTokenAddress(wallet, mint, TOKEN_2022);
  const feeConfig = new Uint8Array(108);
  const feeView = new DataView(feeConfig.buffer);
  feeView.setBigUint64(72, 0n, true);
  feeView.setBigUint64(80, 1000n, true);
  feeView.setUint16(88, 100, true);
  feeView.setBigUint64(90, 10n, true);
  feeView.setBigUint64(98, 1000n, true);
  feeView.setUint16(106, 300, true);
  const mintBytes = new Uint8Array(170 + feeConfig.length);
  mintBytes[45] = 1; mintBytes[165] = 1;
  mintBytes[166] = 1; mintBytes[168] = feeConfig.length & 255;
  mintBytes[169] = feeConfig.length >>> 8;
  mintBytes.set(feeConfig, 170);
  const tokenBytes = new Uint8Array(178);
  tokenBytes.set(decode58(mint), 0);
  tokenBytes.set(decode58(wallet), 32);
  new DataView(tokenBytes.buffer).setBigUint64(64, 42n, true);
  tokenBytes[108] = 1; tokenBytes[165] = 2;
  tokenBytes[166] = 2; tokenBytes[167] = 0; tokenBytes[168] = 8; tokenBytes[169] = 0;
  new DataView(tokenBytes.buffer).setBigUint64(170, 3n, true);
  const info = bytes => ({
    owner: TOKEN_2022, executable: false, lamports: 1000000,
    data: [Buffer.from(bytes).toString("base64"), "base64"]
  });
  const evidence = await accountEvidence.fetchAndVerifyToken2022AtaEvidence({
    wallet, mint, expectedAmount: "42", requireEpochEvidence: true,
    rpcRequest: async method => method === "getEpochInfo"
      ? { result: { epoch: 10, absoluteSlot: 550, slotIndex: 100, slotsInEpoch: 432000 } }
      : method === "getMultipleAccounts"
        ? { result: { context: { slot: 555 }, value: [info(tokenBytes), info(mintBytes)] } }
        : (() => { throw new Error("unexpected RPC method"); })()
  });
  assert.equal(evidence.ok, true, evidence.reason);
  return evidence;
}

function guardConfig(wallet) {
  return { walletPublicKey: wallet, systemProgramId: SYSTEM_PROGRAM,
    allowedProgramIds: [SYSTEM_PROGRAM], expectedSwapAccounts: [key(29)], maxInstructions: 4 };
}

test("Transaction Guard decodes route_v2 and verifies fixed IDL account roles for inspection only", () => {
  const wallet = key(1);
  const transactionBase64 = buildRouteV2Transaction({ payer: wallet });
  const result = txGuard.inspectJupiterV6Transaction({
    transactionBase64, config: guardConfig(wallet)
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.instructionDecoded, true);
  assert.equal(result.instruction, "route_v2");
  assert.equal(result.inAmount, "1000");
  assert.equal(result.quotedOutAmount, "900");
  assert.equal(result.slippageBps, 50);
  assert.equal(result.platformFeeBps, 0);
  assert.equal(result.positiveSlippageBps, 0);
  assert.equal(result.routeV2BaseAccountBindingsVerified, true);
  assert.equal(result.remainingAccountSignerPrivilegesRejected, true);
  assert.equal(result.remainingAccountsBound, false);
  assert.equal(result.resolvedBaseAccounts.length, 10);
  assert.equal(result.remainingAccounts.length, 1);
  assert.equal(result.sourceTokenProgram, TOKEN_2022);
  assert.equal(result.destinationTokenProgram, TOKEN_2022);
  assert.equal(result.minimumOutputVerified, false);
  assert.equal(result.executionApproval, "BLOCKED");
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);
});

test("guardJupiterTransaction binds route_v2 decoding but never authorizes execution", () => {
  const wallet = key(1);
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: buildRouteV2Transaction({ payer: wallet }),
    config: guardConfig(wallet)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /decoded by Transaction Guard.*execution remains blocked/);
  assert.equal(result.instructionDecoded, true);
  assert.equal(result.instruction, "route_v2");
  assert.equal(result.routeV2BaseAccountBindingsVerified, true);
  assert.equal(result.remainingAccountsBound, false);
  assert.equal(result.executionApproval, "BLOCKED");
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);
});

test("route_v2 rejects a mismatched event authority", () => {
  const wallet = key(1);
  const result = txGuard.inspectJupiterV6Transaction({
    transactionBase64: buildRouteV2Transaction({ payer: wallet, eventAuthority: key(30) }),
    config: guardConfig(wallet)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /event authority or program account/);
  assert.equal(result.executionApproval, "BLOCKED");
});

test("route_v2 rejects writable escalation on readonly base accounts", () => {
  const wallet = key(1);
  const result = txGuard.inspectJupiterV6Transaction({
    transactionBase64: buildRouteV2Transaction({ payer: wallet, sourceMintIndex: 3 }),
    config: guardConfig(wallet)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /writable privilege mismatch/);
});

test("route_v2 rejects unsupported token programs and a mismatched program account", () => {
  const wallet = key(1);
  const unsupported = txGuard.inspectJupiterV6Transaction({
    transactionBase64: buildRouteV2Transaction({ payer: wallet, tokenProgram: key(31) }),
    config: guardConfig(wallet)
  });
  assert.equal(unsupported.ok, false);
  assert.match(unsupported.reason, /supported canonical SPL Token program/);

  const wrongProgram = txGuard.inspectJupiterV6Transaction({
    transactionBase64: buildRouteV2Transaction({ payer: wallet, programAccountIndex: 6 }),
    config: guardConfig(wallet)
  });
  assert.equal(wrongProgram.ok, false);
  assert.match(wrongProgram.reason, /event authority or program account/);
});

test("route_v2 rejects unknown swap enum, malformed BPS, and other V2 discriminators", () => {
  const wallet = key(1);
  const badEnum = txGuard.inspectJupiterV6Transaction({
    transactionBase64: buildRouteV2Transaction({ payer: wallet, data: routeV2Data({ swapVariant: 250 }) }),
    config: guardConfig(wallet)
  });
  assert.equal(badEnum.ok, false);
  assert.match(badEnum.reason, /unknown Swap enum variant/);

  const badBps = txGuard.inspectJupiterV6Transaction({
    transactionBase64: buildRouteV2Transaction({ payer: wallet, data: routeV2Data({ stepBps: 0 }) }),
    config: guardConfig(wallet)
  });
  assert.equal(badBps.ok, false);
  assert.match(badBps.reason, /step bps/);

  const otherV2 = txGuard.inspectJupiterV6Transaction({
    transactionBase64: buildRouteV2Transaction({
      payer: wallet, data: routeV2Data({ discriminator: "9d8ab85215f4f324" })
    }),
    config: guardConfig(wallet)
  });
  assert.equal(otherV2.ok, false);
  assert.equal(otherV2.executionApproval, "BLOCKED");
});

test("Transaction Guard binds route_v2 Token-2022 output ATA and mint to opaque confirmed RPC evidence", async () => {
  const wallet = key(1), destinationMint = key(23);
  const outputEvidence = await token2022OutputEvidenceFixture(wallet, destinationMint);
  const transactionBase64 = buildRouteV2Transaction({
    payer: wallet, destinationAta: outputEvidence.derivedAta, destinationMint, includeRemainingAccount: false
  });
  const result = txGuard.inspectJupiterV6RouteV2WithToken2022OutputEvidence({
    transactionBase64, config: guardConfig(wallet), outputEvidence, minNetOutAmount: "1"
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.outputEvidence.outputAtaMintEpochEvidenceBound, true);
  assert.equal(result.outputEvidence.outputBalanceBefore, "42");
  assert.equal(result.outputEvidence.minimumOutputCandidate, "896");
  assert.equal(result.minimumOutputVerified, false);
  assert.equal(result.token2022FeeSemanticsVerified, false);
  assert.equal(result.executionApproval, "BLOCKED");
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);
});

test("Transaction Guard rejects route_v2 output evidence cloned or bound to a different ATA", async () => {
  const wallet = key(1), destinationMint = key(23);
  const outputEvidence = await token2022OutputEvidenceFixture(wallet, destinationMint);
  const transactionBase64 = buildRouteV2Transaction({
    payer: wallet, destinationAta: outputEvidence.derivedAta, destinationMint, includeRemainingAccount: false
  });
  const cloned = txGuard.inspectJupiterV6RouteV2WithToken2022OutputEvidence({
    transactionBase64, config: guardConfig(wallet), outputEvidence: { ...outputEvidence }
  });
  assert.equal(cloned.ok, false);
  assert.equal(cloned.executionApproval, "BLOCKED");

  const wrongAtaTransaction = buildRouteV2Transaction({ payer: wallet, destinationMint, includeRemainingAccount: false });
  const wrongAta = txGuard.inspectJupiterV6RouteV2WithToken2022OutputEvidence({
    transactionBase64: wrongAtaTransaction, config: guardConfig(wallet), outputEvidence
  });
  assert.equal(wrongAta.ok, false);
  assert.match(wrongAta.reason, /does not match route_v2 wallet/);
  assert.equal(wrongAta.signingAllowed, false);
});



test("Token-2022 net-output inspection rejects unbound route_v2 remaining accounts", async () => {
  const wallet = key(1), destinationMint = key(23);
  const outputEvidence = await token2022OutputEvidenceFixture(wallet, destinationMint);
  const transactionBase64 = buildRouteV2Transaction({
    payer: wallet, destinationAta: outputEvidence.derivedAta, destinationMint,
    includeRemainingAccount: true
  });
  const result = txGuard.inspectJupiterV6RouteV2WithToken2022OutputEvidence({
    transactionBase64, config: guardConfig(wallet), outputEvidence, minNetOutAmount: "1"
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /remaining accounts are present but not bound/);
  assert.equal(result.executionApproval, "BLOCKED");
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);
});

test("Transaction Guard enforces the minimum net output after the Token-2022 fee", async () => {
  const wallet = key(1), destinationMint = key(23);
  const outputEvidence = await token2022OutputEvidenceFixture(wallet, destinationMint);
  const transactionBase64 = buildRouteV2Transaction({
    payer: wallet, destinationAta: outputEvidence.derivedAta, destinationMint, includeRemainingAccount: false
  });
  const run = minNetOutAmount => txGuard.inspectJupiterV6RouteV2WithToken2022OutputEvidence({
    transactionBase64, config: guardConfig(wallet), outputEvidence, minNetOutAmount
  });
  const { netOutput } = run("1");
  assert.equal(BigInt(netOutput.grossAmount) - BigInt(netOutput.feeAmount), BigInt(netOutput.netAmount));
  assert.ok(BigInt(netOutput.feeAmount) > 0n);
  assert.equal(run(netOutput.netAmount).ok, true);
  const tooHigh = run((BigInt(netOutput.netAmount) + 1n).toString());
  assert.equal(tooHigh.ok, false);
  assert.match(tooHigh.reason, /below the supplied minimum net-output threshold/);
  assert.equal(run(undefined).ok, false);
  assert.equal(run(netOutput.grossAmount).signingAllowed, false);
});


test("route_v2 rejects every unbound top-level wrapper instruction", () => {
  const wallet = key(1);
  const cases = [
    ["Compute Budget", "ComputeBudget111111111111111111111111111111"],
    ["Associated Token Account", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"],
    ["System Program (including wrapped-SOL setup)", SYSTEM_PROGRAM],
    ["unknown wrapper", key(32)]
  ];
  for (const [label, programId] of cases) {
    const result = txGuard.inspectJupiterV6Transaction({
      transactionBase64: buildRouteV2Transaction({ payer: wallet, extraProgramId: programId }),
      config: guardConfig(wallet)
    });
    assert.equal(result.ok, false, label);
    assert.match(result.reason, /unsupported additional top-level instructions/);
    assert.equal(result.executionApproval, "BLOCKED");
    assert.equal(result.signingAllowed, false);
    assert.equal(result.submissionAllowed, false);
  }
});


test("Token-2022 output inspection rejects a redirected route_v2 destination account", async () => {
  const wallet = key(1), destinationMint = key(23);
  const outputEvidence = await token2022OutputEvidenceFixture(wallet, destinationMint);
  const result = txGuard.inspectJupiterV6RouteV2WithToken2022OutputEvidence({
    transactionBase64: buildRouteV2Transaction({
      payer: wallet, destinationAta: outputEvidence.derivedAta, destinationMint,
      includeRemainingAccount: false, redirectOutput: true
    }),
    config: guardConfig(wallet), outputEvidence, minNetOutAmount: "1"
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /redirects output/);
  assert.equal(result.executionApproval, "BLOCKED");
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);
});
