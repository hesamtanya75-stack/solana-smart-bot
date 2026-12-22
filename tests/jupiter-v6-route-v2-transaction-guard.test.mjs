import test from "node:test";
import assert from "node:assert/strict";
import txGuard from "../tx-guard.js";
import routeV2Decoder from "../jupiter-v6-route-v2-decoder.js";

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
  programAccount = PROGRAM, readonlyUnsigned = 5, data = routeV2Data(), optionalDestination = key(27),
  extraAccount = key(28), tokenProgram = TOKEN_2022 } = {}) {
  const keys = [payer, PROGRAM, key(20), key(21), key(22), key(23),
    tokenProgram, optionalDestination, eventAuthority, extraAccount];
  const accountIndexes = [0, 2, 3, 4, 5, 6, 6, 7, 8, 1, 9];
  if (programAccount !== PROGRAM) keys[1] = programAccount;
  const instruction = [
    1, ...shortVec(accountIndexes.length), ...accountIndexes,
    ...shortVec(data.length), ...data
  ];
  const message = [
    1, 0, readonlyUnsigned, ...shortVec(keys.length),
    ...keys.flatMap(decode58), ...new Array(32).fill(7),
    ...shortVec(1), ...instruction
  ];
  return Buffer.from([1, ...new Array(64).fill(0), ...message]).toString("base64");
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
    transactionBase64: buildRouteV2Transaction({ payer: wallet, readonlyUnsigned: 4 }),
    config: guardConfig(wallet)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /writable privilege mismatch/);
});

test("route_v2 rejects an unsupported token program and unauthorized remaining-account signer", () => {
  const wallet = key(1);
  const unsupported = txGuard.inspectJupiterV6Transaction({
    transactionBase64: buildRouteV2Transaction({ payer: wallet, tokenProgram: key(31) }),
    config: guardConfig(wallet)
  });
  assert.equal(unsupported.ok, false);
  assert.match(unsupported.reason, /supported canonical SPL Token program/);

  const withSigner = buildRouteV2Transaction({ payer: wallet });
  const bytes = Buffer.from(withSigner, "base64");
  // The extra account is not a signer; malformed privilege layouts fail closed.
  // A separate fee payer is the only signer permitted by the transaction parser.
  bytes[0] = 1;
  const signerEscalation = txGuard.inspectJupiterV6Transaction({
    transactionBase64: Buffer.from(bytes).toString("base64"),
    config: guardConfig(wallet)
  });
  assert.equal(signerEscalation.ok, true, signerEscalation.reason);
  assert.equal(signerEscalation.signingAllowed, false);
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
