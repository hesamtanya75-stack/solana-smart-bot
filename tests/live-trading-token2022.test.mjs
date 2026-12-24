// Synthetic, read-only fixtures: never sign or submit transactions.
import test from "node:test";
import assert from "node:assert/strict";
import { getJupiterOrder, EXPECTED_BOT_WALLET, SOL_MINT } from "../live-trading.mjs";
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
  for (let i = 0; i < 8; i++) { out.push(Number(x & 255n)); x >>= 8n; }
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
function buildRouteV2Transaction({ payer = key(1), programAccountIndex = 5, sourceMintIndex = 6,
  data = routeV2Data(), optionalDestination = key(27), destinationAta = key(21),
  destinationMint = key(23), extraAccount = key(28), tokenProgram = TOKEN_2022,
  includeRemainingAccount = true } = {}) {
  const keys = [payer, key(20), destinationAta, optionalDestination, extraAccount,
    PROGRAM, key(22), destinationMint, tokenProgram, EVENT_AUTHORITY];
  const accountIndexes = [0, 1, 2, sourceMintIndex, 7, 8, 8, 5, 9, programAccountIndex];
  if (includeRemainingAccount) accountIndexes.push(4);
  const instruction = [5, ...shortVec(accountIndexes.length), ...accountIndexes,
    ...shortVec(data.length), ...data];
  const message = [1, 0, 6, ...shortVec(keys.length),
    ...keys.flatMap(decode58), ...new Array(32).fill(7),
    ...shortVec(1), ...instruction];
  return Buffer.from([1, ...new Array(64).fill(0), ...message]).toString("base64");
}
async function rpcFixture(wallet, mint) {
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
  const info = bytes => ({ owner: TOKEN_2022, executable: false, lamports: 1000000,
    data: [Buffer.from(bytes).toString("base64"), "base64"] });
  return async method => method === "getEpochInfo"
    ? { result: { epoch: 10, absoluteSlot: 550, slotIndex: 100, slotsInEpoch: 432000 } }
    : { result: { context: { slot: 555 }, value: [info(tokenBytes), info(mintBytes)] } };
}
const env = {
  LIVE_TRADING_ENABLED: "true", LIVE_TRADING_KILL_SWITCH: "false",
  BOT_WALLET_PUBLIC_KEY: EXPECTED_BOT_WALLET, LIVE_MAX_TRADE_LAMPORTS: "10000000",
  LIVE_MAX_DAILY_LAMPORTS: "50000000", LIVE_MAX_SLIPPAGE_BPS: "50",
  LIVE_MIN_LIQUIDITY_USD: "10000", LIVE_MIN_VOLUME_24H_USD: "1000",
  LIVE_MAX_OPEN_POSITIONS: "3", JUPITER_API_KEY: "test-only"
};
const MINT = key(23);

async function order(token2022) {
  const ata = await accountEvidence.deriveAssociatedTokenAddress(EXPECTED_BOT_WALLET, MINT, TOKEN_2022);
  const transaction = buildRouteV2Transaction({
    payer: EXPECTED_BOT_WALLET, destinationAta: ata, destinationMint: MINT,
    includeRemainingAccount: false,
    data: routeV2Data({ inAmount: 1000000n, quotedOutAmount: 10000n })
  });
  return getJupiterOrder({
    env, outputMint: MINT, amountLamports: 1000000, token2022,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req", transaction, router: "metis",
      inputMint: SOL_MINT, outputMint: MINT, inAmount: "1000000", outAmount: "10000",
      routePlan: [{ percent: 100, bps: 10000, swapInfo: {
        ammKey: SYSTEM_PROGRAM, label: "test", inputMint: SOL_MINT, outputMint: MINT,
        inAmount: "1000000", outAmount: "10000", feeAmount: "0", feeMint: MINT
      } }]
    }), { status: 200 })
  });
}
async function check(minNetOutAmount, extra = {}) {
  const rpcRequest = await rpcFixture(EXPECTED_BOT_WALLET, MINT);
  return (await order({ rpcRequest, expectedOutputBalance: "42", minNetOutAmount, ...extra })).netOutputCheck;
}
function assertBlocked(result) {
  assert.equal(result.executionApproval, "BLOCKED");
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);
  assert.equal(result.minimumOutputVerified, false);
  assert.equal(result.token2022FeeSemanticsVerified, false);
}

test("order net output passes at the exact fee-adjusted minimum and stays blocked", async () => {
  const result = await check("9651");
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.feeAmount, "299");
  assert.equal(result.netAmount, "9651");
  assertBlocked(result);
});

test("order net output fails one unit above the fee-adjusted amount", async () => {
  const result = await check("9652");
  assert.equal(result.ok, false);
  assert.match(result.reason, /below the supplied minimum/);
  assertBlocked(result);
});

test("order net output fails closed when not requested or RPC fails", async () => {
  const missing = (await order()).netOutputCheck;
  assert.equal(missing.ok, false);
  assertBlocked(missing);
  const failed = await check("1", { rpcRequest: async () => { throw new Error("rpc down"); } });
  assert.equal(failed.ok, false);
  assert.match(failed.reason, /rpc down/);
  assertBlocked(failed);
});
