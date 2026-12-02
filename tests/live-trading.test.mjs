import test from "node:test";
import assert from "node:assert/strict";
import {
  readLivePolicy, evaluateLiveTradeEligibility, getJupiterBuild,
  validateJupiterBuildUnsignedTransaction, getJupiterOrder,
  executeLiveOrder, SOL_MINT, EXPECTED_BOT_WALLET
} from "../live-trading.mjs";

const OUTPUT_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
function validRoutePlan(ammKey = EXPECTED_BOT_WALLET) {
  return [{
    swapInfo: {
      ammKey, label: "test",
      inputMint: SOL_MINT, outputMint: OUTPUT_MINT,
      inAmount: "1000000", outAmount: "12345"
    },
    percent: 100, bps: 10000
  }];
}

const goodEnv = {
  LIVE_TRADING_ENABLED: "true", LIVE_TRADING_KILL_SWITCH: "false",
  BOT_WALLET_PUBLIC_KEY: EXPECTED_BOT_WALLET,
  LIVE_MAX_TRADE_LAMPORTS: "10000000", LIVE_MAX_DAILY_LAMPORTS: "50000000",
  LIVE_MAX_SLIPPAGE_BPS: "50", LIVE_MIN_LIQUIDITY_USD: "10000",
  LIVE_MIN_VOLUME_24H_USD: "1000", LIVE_MAX_OPEN_POSITIONS: "10",
  LIVE_MAX_PRIORITY_FEE_LAMPORTS: "20000",
  JUPITER_API_KEY: "test-only"
};
function validUnsignedLegacyTransaction() {
  // Build the minimal unsigned legacy message with the pinned signer and one program key.
  const decode = value => { const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"; let n = 0n; for (const ch of value) n = n * 58n + BigInt(alphabet.indexOf(ch)); const out=[]; while(n>0n){out.unshift(Number(n & 255n));n >>= 8n;} for(let i=0;i<value.length && value[i]==="1";i++) out.unshift(0); return Buffer.from(out); };
  const key = decode(EXPECTED_BOT_WALLET);
  const message = Buffer.from([1,0,1,2,...key,...new Array(32).fill(9),...new Array(32).fill(0),1,1,1,0,0]);
  return Buffer.from([1,...new Array(64).fill(0),...message]).toString("base64");
}

function buildV6RouteData({ amount = 1000000n, outAmount = 12345n, slippageBps = 50 } = {}) {
  const u64 = value => Array.from({ length: 8 }, (_, i) =>
    Number((BigInt(value) >> BigInt(i * 8)) & 255n));
  return Buffer.from([
    0xe5, 0x17, 0xcb, 0x97, 0x7a, 0xe3, 0xad, 0x2a,
    1, 0, 0, 0, // one RoutePlanStep
    7, 100, 0, 1, // Raydium, 100%, input token index 0 -> output index 1
    ...u64(amount), ...u64(outAmount),
    slippageBps & 255, (slippageBps >> 8) & 255,
    0 // no platform fee
  ]).toString("base64");
}

function validBuildResponse(overrides = {}) {
  return {
    inputMint: SOL_MINT,
    outputMint: OUTPUT_MINT,
    inAmount: "1000000",
    outAmount: "12345",
    otherAmountThreshold: "12000",
    swapMode: "ExactIn",
    slippageBps: 50,
    routePlan: [{
      swapInfo: {
        ammKey: EXPECTED_BOT_WALLET,
        label: "test",
        inputMint: SOL_MINT,
        outputMint: OUTPUT_MINT,
        inAmount: "1000000",
        outAmount: "12345"
      },
      percent: 100,
      bps: 10000
    }],
    computeBudgetInstructions: [],
    setupInstructions: [],
    swapInstruction: {
      programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
      accounts: [
        { pubkey: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", isSigner: false, isWritable: false },
        { pubkey: EXPECTED_BOT_WALLET, isSigner: true, isWritable: false },
        { pubkey: SOL_MINT, isSigner: false, isWritable: true },
        { pubkey: OUTPUT_MINT, isSigner: false, isWritable: true },
        { pubkey: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", isSigner: false, isWritable: true },
        { pubkey: OUTPUT_MINT, isSigner: false, isWritable: false },
        { pubkey: "11111111111111111111111111111111", isSigner: false, isWritable: true }
      ],
      data: buildV6RouteData()
    },
    cleanupInstruction: null,
    otherInstructions: [],
    tipInstruction: null,
    addressesByLookupTableAddress: {},
    transactionVersion: 1,
    computeUnitPrice: "12000",
    blockhashWithMetadata: { blockhash: new Array(32).fill(1), lastValidBlockHeight: 123456 },
    ...overrides
  };
}

const goodEligibility = {
  dailySpentLamports: 1000000, openPositions: 1,
  liquidityUsd: 25000, volume24hUsd: 5000,
  riskChecks: {
    mintAuthoritySafe: true, freezeAuthoritySafe: true,
    token2022ExtensionsSafe: true, holderConcentrationSafe: true,
    sellRouteAvailable: true
  }
};

function validUnsignedV1TransactionForBuild() {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const decode = value => {
    let n = 0n;
    for (const ch of value) n = n * 58n + BigInt(alphabet.indexOf(ch));
    const out = [];
    while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
    for (let i = 0; i < value.length && value[i] === "1"; i++) out.unshift(0);
    return out;
  };
  const signer = decode(EXPECTED_BOT_WALLET);
  const message = Buffer.from([
    0x81, 1, 0, 1, 0x0c, 0, 0, 0,
    ...new Array(32).fill(0),
    1, 2, ...signer, ...new Array(32).fill(0),
    0x20, 0x4e, 0, 0, 0, 0, 0x40, 0,
    1, 1, 1, 0, 0,
    ...new Array(64).fill(0)
  ]);
  return message.toString("base64");
}

test("Jupiter Build is bound to the exact unsigned v1 transaction before runtime evidence is returned", async () => {
  const build = {
    inputMint: SOL_MINT,
    outputMint: OUTPUT_MINT,
    inAmount: "1000000",
    outAmount: "12345",
    otherAmountThreshold: "12000",
    swapMode: "ExactIn",
    slippageBps: 50,
    routePlan: validRoutePlan(),
    transactionVersion: 1,
    computeUnitPrice: "0",
    computeBudgetInstructions: [],
    setupInstructions: [],
    swapInstruction: {
      programId: "11111111111111111111111111111111",
      accounts: [{ pubkey: EXPECTED_BOT_WALLET, isSigner: true, isWritable: true }],
      data: "AA=="
    },
    cleanupInstruction: null,
    otherInstructions: [],
    tipInstruction: null,
    addressesByLookupTableAddress: {},
    blockhashWithMetadata: { blockhash: new Array(32).fill(0), lastValidBlockHeight: 1 },
    router: "metis",
    taker: EXPECTED_BOT_WALLET,
    decodedInstruction: { transferAuthority: EXPECTED_BOT_WALLET }
  };

  const result = await validateJupiterBuildUnsignedTransaction({
    build,
    transaction: validUnsignedV1TransactionForBuild()
  });
  assert.equal(result.transactionEvidence.messageVersion, 1);
  assert.equal(result.buildParity.verified, true);
  assert.equal(result.buildParity.verification, "build-to-unsigned-transaction-structural-parity");
  assert.equal(result.semanticInstructionVerification, false);
  assert.equal(result.cpiVerification, false);
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);

  await assert.rejects(() => validateJupiterBuildUnsignedTransaction({
    build: { ...build, taker: "11111111111111111111111111111111" },
    transaction: validUnsignedV1TransactionForBuild()
  }), /pinned unsigned v1 build/);
});

test("live trading fails closed unless both feature flag and kill switch are explicitly set", () => {test("live trading fails closed unless both feature flag and kill switch are explicitly set", () => {
  assert.equal(readLivePolicy({ LIVE_TRADING_ENABLED: "TRUE" }).enabled, false);
  assert.equal(readLivePolicy({ ...goodEnv, LIVE_TRADING_KILL_SWITCH: "true" }).enabled, false);
  assert.equal(readLivePolicy({}).enabled, false);
});

test("enabled policy requires pinned wallet and explicit bounded risk configuration", () => {
  assert.equal(readLivePolicy(goodEnv).wallet, EXPECTED_BOT_WALLET);
  assert.throws(() => readLivePolicy({ ...goodEnv, LIVE_MAX_SLIPPAGE_BPS: "500" }));
  assert.throws(() => readLivePolicy({ ...goodEnv, LIVE_MAX_DAILY_LAMPORTS: "1" }));
  assert.throws(() => readLivePolicy({ ...goodEnv, LIVE_MAX_PRIORITY_FEE_LAMPORTS: "0" }));
  assert.throws(() => readLivePolicy({ ...goodEnv, LIVE_MAX_PRIORITY_FEE_LAMPORTS: undefined }));
  assert.throws(() => readLivePolicy({ ...goodEnv, BOT_WALLET_PUBLIC_KEY: "BbUEve9uvdrhG2oKq9VKP8xdEGwR8ZeimYHxBtvFRrh9" }), /does not match/);
});

test("eligibility gate enforces daily spend, open positions, liquidity, volume and token safety", () => {
  const policy = readLivePolicy(goodEnv);
  assert.deepEqual(evaluateLiveTradeEligibility({
    policy, amountLamports: 1000000, ...goodEligibility
  }), { allowed: true });
  assert.throws(() => evaluateLiveTradeEligibility({
    policy, amountLamports: 1000000, ...goodEligibility, dailySpentLamports: 49500000
  }), /daily spend limit/);
  assert.throws(() => evaluateLiveTradeEligibility({
    policy, amountLamports: 1000000, ...goodEligibility, openPositions: 10
  }), /Maximum open positions/);
  assert.throws(() => evaluateLiveTradeEligibility({
    policy, amountLamports: 1000000, ...goodEligibility, liquidityUsd: 9999
  }), /liquidity/);
  assert.throws(() => evaluateLiveTradeEligibility({
    policy, amountLamports: 1000000, ...goodEligibility, volume24hUsd: 999
  }), /24-hour volume/);
  assert.throws(() => evaluateLiveTradeEligibility({
    policy, amountLamports: 1000000, ...goodEligibility,
    riskChecks: { ...goodEligibility.riskChecks, freezeAuthoritySafe: false }
  }), /Token safety checks/);
});

test("eligibility gate enforces the exact per-trade cap and accepts its boundary", () => {
  const policy = readLivePolicy(goodEnv);
  assert.deepEqual(evaluateLiveTradeEligibility({
    policy, amountLamports: policy.maxTradeLamports, ...goodEligibility
  }), { allowed: true });
  assert.throws(() => evaluateLiveTradeEligibility({
    policy, amountLamports: policy.maxTradeLamports + 1, ...goodEligibility
  }), /per-trade limit/);
  for (const amountLamports of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => evaluateLiveTradeEligibility({
      policy, amountLamports, ...goodEligibility
    }), /per-trade limit/);
  }
});

test("eligibility gate enforces exact remaining daily budget without arithmetic overflow", () => {
  const policy = readLivePolicy(goodEnv);
  assert.deepEqual(evaluateLiveTradeEligibility({
    policy, amountLamports: 1000000,
    ...goodEligibility, dailySpentLamports: policy.maxDailyLamports - 1000000
  }), { allowed: true });
  assert.throws(() => evaluateLiveTradeEligibility({
    policy, amountLamports: 1000001,
    ...goodEligibility, dailySpentLamports: policy.maxDailyLamports - 1000000
  }), /daily spend limit/);
  assert.throws(() => evaluateLiveTradeEligibility({
    policy, amountLamports: 1000000,
    ...goodEligibility, dailySpentLamports: policy.maxDailyLamports + 1
  }), /daily spend limit/);
});

test("eligibility gate rejects missing or invalid server-side state", () => {
  const policy = readLivePolicy(goodEnv);
  assert.throws(() => evaluateLiveTradeEligibility({ policy, amountLamports: 1000000 }), /daily spend limit/);
  assert.throws(() => evaluateLiveTradeEligibility({
    policy, amountLamports: 1000000, ...goodEligibility, dailySpentLamports: -1
  }), /daily spend limit/);
  assert.throws(() => evaluateLiveTradeEligibility({
    policy, amountLamports: 1000000, ...goodEligibility, liquidityUsd: Number.NaN
  }), /liquidity/);
});

test("Jupiter build and order requests reject redirects before parsing provider data", async () => {
  const requests = [];
  const redirectedFetch = async (url, options) => {
    requests.push({ url: String(url), options });
    return { ok: true, status: 200, redirected: true };
  };

  await assert.rejects(() => getJupiterBuild({
    env: goodEnv, outputMint: OUTPUT_MINT, amountLamports: 1000000,
    eligibility: goodEligibility, fetchImpl: redirectedFetch
  }), /redirected provider response/);
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv, outputMint: OUTPUT_MINT, amountLamports: 1000000,
    eligibility: goodEligibility, fetchImpl: redirectedFetch
  }), /redirected provider response/);

  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.options.redirect, "error");
    assert.equal(request.options.headers["x-api-key"], "test-only");
    assert.match(request.url, /^https:\/\/api\.jup\.ag\/swap\/v2\/(?:build|order)\?/);
  }
});

test("Router build retrieval is blocked while live trading is disabled", async () => {
  await assert.rejects(() => getJupiterBuild({
    env: { ...goodEnv, LIVE_TRADING_ENABLED: "false" },
    outputMint: OUTPUT_MINT,
    amountLamports: 1000000,
    eligibility: goodEligibility,
    fetchImpl: async () => { throw new Error("fetch must not run"); }
  }), /not explicitly enabled/);
});

test("Router build retrieval enforces eligibility before network access", async () => {
  let called = false;
  await assert.rejects(() => getJupiterBuild({
    env: goodEnv,
    outputMint: OUTPUT_MINT,
    amountLamports: 1000000,
    eligibility: { ...goodEligibility, dailySpentLamports: 49500000 },
    fetchImpl: async () => { called = true; throw new Error("fetch must not run"); }
  }), /daily spend limit/);
  assert.equal(called, false);
});

test("Router build retrieval requests pinned exact-input v1 instructions and remains untrusted", async () => {
  let requestedUrl;
  const build = await getJupiterBuild({
    env: goodEnv,
    outputMint: OUTPUT_MINT,
    amountLamports: 1000000,
    eligibility: goodEligibility,
    fetchImpl: async (url, options) => {
      requestedUrl = new URL(url);
      assert.equal(options.method, "GET");
      assert.equal(options.headers["x-api-key"], "test-only");
      return Response.json(validBuildResponse());
    }
  });
  assert.equal(requestedUrl.pathname, "/swap/v2/build");
  assert.equal(requestedUrl.searchParams.get("inputMint"), SOL_MINT);
  assert.equal(requestedUrl.searchParams.get("outputMint"), OUTPUT_MINT);
  assert.equal(requestedUrl.searchParams.get("amount"), "1000000");
  assert.equal(requestedUrl.searchParams.get("taker"), EXPECTED_BOT_WALLET);
  assert.equal(requestedUrl.searchParams.get("transactionVersion"), "1");
  assert.equal(build.router, "metis");
  assert.equal(build.taker, EXPECTED_BOT_WALLET);
  assert.equal(build.transactionVersion, 1);
  assert.equal(build.computeUnitPrice, "12000");
  assert.equal(build.swapMode, "ExactIn");
  assert.equal(build.semanticInstructionVerification, false);
  assert.equal(build.routeVerification, "v6-exact-in-decoded-cpi-unverified");
  assert.equal(build.semanticInstructionVerification, false);
  assert.equal(build.cpiVerification, false);
  assert.equal(build.decodedInstruction.instructionName, "route");
  assert.equal(build.decodedInstruction.inAmount, "1000000");
  assert.equal(build.decodedInstruction.quotedOutAmount, "12345");
  assert.equal(build.worstCasePriorityFeeLamports, "16800");
  assert.equal(build.decodedInstruction.transferAuthority, EXPECTED_BOT_WALLET);
  assert.equal(build.swapInstruction.programId, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
});

test("Router build retrieval rejects quote mismatches and unsupported build modes", async () => {
  for (const responseBody of [
    validBuildResponse({ inAmount: "1000001" }),
    validBuildResponse({ transactionVersion: 0 }),
    validBuildResponse({ computeUnitPrice: undefined }),
    validBuildResponse({ swapInstruction: {
      ...validBuildResponse().swapInstruction,
      programId: "11111111111111111111111111111111"
    } }),
    validBuildResponse({ transactionVersion: 1, computeBudgetInstructions: [{
      programId: "11111111111111111111111111111111", accounts: [], data: ""
    }] }),
    validBuildResponse({ swapInstruction: {
      ...validBuildResponse().swapInstruction,
      data: buildV6RouteData({ amount: 1000001n })
    } }),
    validBuildResponse({ swapInstruction: {
      ...validBuildResponse().swapInstruction,
      accounts: validBuildResponse().swapInstruction.accounts.map((account, index) =>
        index === 1 ? { ...account, isSigner: false } : account)
    } }),
    validBuildResponse({ swapInstruction: {
      ...validBuildResponse().swapInstruction,
      accounts: validBuildResponse().swapInstruction.accounts.map((account, index) =>
        index === 5 ? { ...account, pubkey: SOL_MINT } : account)
    } }),
    validBuildResponse({ swapMode: "ExactOut" }),
    validBuildResponse({ otherAmountThreshold: "12346" }),
    validBuildResponse({ computeUnitPrice: "15000" }), // 21,000 lamports at the 1.4M CU ceiling
    validBuildResponse({ setupInstructions: [validBuildResponse().swapInstruction] }),
    validBuildResponse({ otherInstructions: [validBuildResponse().swapInstruction] }),
    validBuildResponse({ cleanupInstruction: validBuildResponse().swapInstruction }),
    validBuildResponse({ tipInstruction: validBuildResponse().swapInstruction })
  ]) {
    await assert.rejects(() => getJupiterBuild({
      env: goodEnv,
      outputMint: OUTPUT_MINT,
      amountLamports: 1000000,
      eligibility: goodEligibility,
      fetchImpl: async () => Response.json(responseBody)
    }));
  }
});

test("Router build retrieval reports upstream HTTP failures without accepting a body", async () => {
  await assert.rejects(() => getJupiterBuild({
    env: goodEnv,
    outputMint: OUTPUT_MINT,
    amountLamports: 1000000,
    eligibility: goodEligibility,
    fetchImpl: async () => new Response("unavailable", { status: 503 })
  }), /HTTP 503/);
});

test("order request is blocked while live trading is disabled", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: { ...goodEnv, LIVE_TRADING_ENABLED: "false" },
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000, eligibility: goodEligibility,
    fetchImpl: async () => { throw new Error("fetch must not run"); }
  }), /not explicitly enabled/);
});

test("order request enforces eligibility before network access", async () => {
  let called = false;
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000,
    eligibility: { ...goodEligibility, dailySpentLamports: 49500000 },
    fetchImpl: async () => { called = true; throw new Error("fetch must not run"); }
  }), /daily spend limit/);
  assert.equal(called, false);
});


function validUnsignedV1Transaction() {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const ch of EXPECTED_BOT_WALLET) n = n * 58n + BigInt(alphabet.indexOf(ch));
  const signer = [];
  while (n > 0n) { signer.unshift(Number(n & 255n)); n >>= 8n; }
  for (let i = 0; i < EXPECTED_BOT_WALLET.length && EXPECTED_BOT_WALLET[i] === "1"; i++) signer.unshift(0);
  const message = Uint8Array.from([
    0x81, 1, 0, 1, 0x0c, 0, 0, 0,
    ...new Array(32).fill(0), 1, 2, ...signer,
    ...new Array(32).fill(17),
    0x20, 0x4e, 0, 0, 0, 0, 0x40, 0,
    1, 1, 1, 0, 0, 0,
    ...new Array(64).fill(0)
  ]);
  return Buffer.from(message).toString("base64");
}

function validUnsignedV0TransactionWithLookup() {
  const decode = value => {
    const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let n = 0n;
    for (const ch of value) n = n * 58n + BigInt(alphabet.indexOf(ch));
    const out = [];
    while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
    for (let i = 0; i < value.length && value[i] === "1"; i++) out.unshift(0);
    return out;
  };
  const signer = decode(EXPECTED_BOT_WALLET);
  const message = Uint8Array.from([
    0x80, 1, 0, 1, 2, ...signer, ...new Array(32).fill(17),
    ...new Array(32).fill(0), 1, 1, 1, 2, 0,
    1, ...new Array(32).fill(42), 1, 0, 1, 1
  ]);
  return Buffer.from(Uint8Array.from([
    1, ...new Array(64).fill(0), ...message
  ])).toString("base64");
}
function mockLookupTableAccount(owner = "AddressLookupTab1e1111111111111111111111111") {
  const data = Buffer.alloc(56 + 64);
  data.writeUInt32LE(1, 0);
  data.writeBigUInt64LE(0xffffffffffffffffn, 4);
  data.writeBigUInt64LE(90n, 12);
  data[20] = 2;
  data[21] = 0;
  data.fill(7, 56, 88);
  data.fill(8, 88, 120);
  return { owner, data: [data.toString("base64"), "base64"], executable: false, lamports: 1 };
}

test("Jupiter v0 order resolves finalized ALT addresses before returning route evidence", async () => {
  let rpcRequest;
  const result = await getJupiterOrder({
    env: goodEnv, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000, eligibility: goodEligibility,
    fetchImpl: async (url, options = {}) => {
      if (String(url).startsWith("https://api.jup.ag/")) {
        return new Response(JSON.stringify({
          requestId: "req-v0-alt", transaction: validUnsignedV0TransactionWithLookup(),
          inputMint: SOL_MINT, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
          inAmount: "1000000", outAmount: "12345",
          routePlan: validRoutePlan("US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx"), router: "metis",
          transactionVersion: 0, feeBps: 0
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      rpcRequest = JSON.parse(options.body);
      return Response.json({ jsonrpc: "2.0", id: 1, result: {
        context: { slot: 100 }, value: [mockLookupTableAccount()]
      } });
    }
  });
  assert.equal(result.transactionEvidence.messageVersion, 0);
  assert.equal(result.transactionEvidence.lookupTableResolution, "finalized-resolved");
  assert.equal(result.transactionEvidence.lookupContextSlot, 100);
  assert.deepEqual(result.transactionEvidence.resolvedWritableAddresses, ["US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx"]);
  assert.deepEqual(result.transactionEvidence.resolvedReadonlyAddresses, ["YMN9Qj5jPNp7j14VPcML1B6xGgcPWVZUGLFU3Mnyfaf"]);
  assert.equal(rpcRequest.method, "getMultipleAccounts");
  assert.deepEqual(rpcRequest.params[0], ["3qbR1eZRqXUWroWKKYhbDmR3FfqTHfqSU8zZSxtANzYh"]);
  assert.equal(rpcRequest.params[1].commitment, "finalized");
  assert.equal(result.semanticInstructionVerification, false);
  assert.equal(result.routeVerification, "unsigned-structure-and-alt-only");
  assert.equal(result.instructionProgramInventory.scope, "resolved-compiled-program-address-inventory-only");
  assert.equal(result.instructionProgramInventory.instructionProgramAddressMappingVerified, true);
  assert.ok(result.instructionProgramInventory.programIds.length > 0);
  assert.ok(result.instructionProgramInventory.programIds.every(program => (
    Number.isInteger(program.programIdIndex) &&
    ["static", "lookup-readonly"].includes(program.messageKeySource) &&
    program.isSigner === false &&
    program.isWritable === false &&
    Number.isInteger(program.instructionCount) &&
    program.instructionCount > 0
  )));
  assert.equal(result.instructionProgramInventory.executableCodeIdentityVerified, false);
  assert.equal(result.instructionProgramInventory.dexProgramIdentityVerified, false);
  assert.equal(result.instructionProgramInventory.approvedRegistryMatch, false);
  assert.equal(result.instructionProgramInventory.cpiProgramIdsVerified, false);
  assert.equal(result.instructionProgramInventory.semanticInstructionVerification, false);
});

test("Jupiter v0 order fails closed when its ALT owner is not the lookup-table program", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000, eligibility: goodEligibility,
    fetchImpl: async (url) => {
      if (String(url).startsWith("https://api.jup.ag/")) {
        return new Response(JSON.stringify({
          requestId: "req-v0-bad-alt", transaction: validUnsignedV0TransactionWithLookup(),
          inputMint: SOL_MINT, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
          inAmount: "1000000", outAmount: "12345",
          routePlan: validRoutePlan("US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx"), router: "metis",
          transactionVersion: 0, feeBps: 0
        }), { status: 200 });
      }
      return Response.json({ jsonrpc: "2.0", id: 1, result: {
        context: { slot: 100 }, value: [mockLookupTableAccount("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")]
      } });
    }
  }), /unexpected program/);
});

test("valid Jupiter order is parsed but never executed", async () => {
  let request;
  const result = await getJupiterOrder({
    env: goodEnv, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000, eligibility: goodEligibility,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify({
        requestId: "req-test", transaction: validUnsignedLegacyTransaction(),
        inputMint: SOL_MINT, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
        inAmount: "1000000", outAmount: "12345",
        routePlan: validRoutePlan(), router: "metis",
        transactionVersion: 0, feeBps: 0
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
  });
  assert.equal(result.requestId, "req-test");
  assert.equal(result.transactionEvidence.messageVersion, "legacy");
  assert.equal(result.transactionVersion, 0);
  assert.equal(result.transactionEvidence.lookupTableResolution, "not-required");
  assert.equal(result.semanticInstructionVerification, false);
  assert.equal(result.routeVerification, "unsigned-structure-and-alt-only");
  assert.equal(result.inputMint, SOL_MINT);
  assert.deepEqual(result.routePlan, validRoutePlan());
  assert.match(request.url, /taker=BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy/);
  const orderUrl = new URL(request.url);
  assert.equal(orderUrl.searchParams.get("taker"), EXPECTED_BOT_WALLET);
  assert.equal(orderUrl.searchParams.has("receiver"), false);
  assert.equal(orderUrl.searchParams.get("excludeRouters"), "jupiterz,dflow,okx");
  assert.equal(orderUrl.searchParams.get("maxSupportedTransactionVersion"), "1");
  assert.equal(request.options.headers["x-api-key"], "test-only");
  await assert.rejects(() => executeLiveOrder(), /not implemented/);
});


test("Jupiter v1 order reports the parsed message version, not provider metadata", async () => {
  const result = await getJupiterOrder({
    env: goodEnv, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000, eligibility: goodEligibility,
    fetchImpl: async (url) => {
      if (String(url).startsWith("https://api.jup.ag/")) {
        return new Response(JSON.stringify({
          requestId: "req-v1", transaction: validUnsignedV1Transaction(),
          inputMint: SOL_MINT, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
          inAmount: "1000000", outAmount: "12345", routePlan: validRoutePlan(),
          router: "metis", transactionVersion: 1, feeBps: 0
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      throw new Error("v1 transactions must not trigger ALT RPC lookup");
    }
  });
  assert.equal(result.transactionEvidence.messageVersion, 1);
  assert.equal(result.transactionVersion, 1);
  assert.equal(result.transactionEvidence.lookupTableResolution, "not-required");
  assert.equal(result.semanticInstructionVerification, false);
});

test("Jupiter order rejects every router except a returned Metis route", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000, eligibility: goodEligibility,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-dflow", transaction: validUnsignedLegacyTransaction(),
      inputMint: SOL_MINT, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      inAmount: "1000000", outAmount: "12345",
      routePlan: validRoutePlan(), router: "dflow",
      transactionVersion: 0, feeBps: 0
    }), { status: 200, headers: { "Content-Type": "application/json" } })
  }), /incomplete or non-executable/);
});

test("malformed Jupiter order fails closed", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000, eligibility: goodEligibility,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "x", transaction: "bad*base64", outAmount: "0", routePlan: []
    }), { status: 200 })
  }), /incomplete or non-executable/);
});

test("Jupiter cannot silently change the requested input amount or mint", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000, eligibility: goodEligibility,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-test", transaction: "dGVzdA==", outAmount: "12345",
      inAmount: "999", inputMint: SOL_MINT,
      outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      routePlan: validRoutePlan()
    }), { status: 200 })
  }), /incomplete or non-executable/);
});

test("empty or malformed unsigned transaction is rejected", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000, eligibility: goodEligibility,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-test", transaction: "", inputMint: SOL_MINT,
      outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      inAmount: "1000000", outAmount: "12345",
      routePlan: validRoutePlan()
    }), { status: 200 })
  }), /incomplete or non-executable/);
});


test("Jupiter order bounds request identifiers and serialized transaction size", async () => {
  const base = {
    requestId: "req-bounded",
    transaction: validUnsignedLegacyTransaction(),
    transactionVersion: 0,
    inputMint: SOL_MINT,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inAmount: "1000000", outAmount: "12345",
    routePlan: validRoutePlan(),
    router: "metis", feeBps: 0
  };
  for (const overrides of [
    { requestId: "bad\nrequest" },
    { requestId: "x".repeat(257) },
    { transaction: "A".repeat(1648) },
    { transaction: "A".repeat(5468) }
  ]) {
    await assert.rejects(() => getJupiterOrder({
      env: goodEnv, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      amountLamports: 1000000, eligibility: goodEligibility,
      fetchImpl: async () => new Response(JSON.stringify({ ...base, ...overrides }), { status: 200 })
    }), /incomplete or non-executable/);
  }
});

test("Jupiter order rejects output amounts outside canonical u64 bounds", async () => {
  for (const outAmount of [
    "18446744073709551616",
    "999999999999999999999999999999999999",
    "012345",
    "0"
  ]) {
    await assert.rejects(() => getJupiterOrder({
      env: goodEnv, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      amountLamports: 1000000, eligibility: goodEligibility,
      fetchImpl: async () => new Response(JSON.stringify({
        requestId: "req-bad-output", transaction: validUnsignedLegacyTransaction(),
        inputMint: SOL_MINT, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
        inAmount: "1000000", outAmount, routePlan: validRoutePlan(),
        router: "metis", feeBps: 0
      }), { status: 200 })
    }), /incomplete or non-executable/);
  }
});

test("Jupiter order rejects invalid fee basis points", async () => {
  for (const feeBps of [-1, 10001, 1.5, "10"]) {
    await assert.rejects(() => getJupiterOrder({
      env: goodEnv, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      amountLamports: 1000000, eligibility: goodEligibility,
      fetchImpl: async () => new Response(JSON.stringify({
        requestId: "req-bad-fee", transaction: validUnsignedLegacyTransaction(),
        inputMint: SOL_MINT, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
        inAmount: "1000000", outAmount: "12345",
        routePlan: validRoutePlan(),
        router: "metis", feeBps
      }), { status: 200 })
    }), /incomplete or non-executable/);
  }
});


test("Jupiter order rejects route-plan fields outside the documented bounded schema", async () => {
  const badPlans = [
    [{ swapInfo: { ...validRoutePlan()[0].swapInfo, ammKey: "not-a-public-key" }, percent: 100, bps: 10000 }],
    [{ swapInfo: { ...validRoutePlan()[0].swapInfo, outAmount: "01" }, percent: 100, bps: 10000 }],
    [{ swapInfo: validRoutePlan()[0].swapInfo, percent: 101, bps: 10000 }],
    [{ swapInfo: validRoutePlan()[0].swapInfo, percent: 100, bps: 10001 }]
  ];
  for (const routePlan of badPlans) {
    await assert.rejects(() => getJupiterOrder({
      env: goodEnv, outputMint: OUTPUT_MINT, amountLamports: 1000000,
      eligibility: goodEligibility,
      fetchImpl: async () => new Response(JSON.stringify({
        requestId: "req-bad-route", transaction: validUnsignedLegacyTransaction(),
        transactionVersion: 0, inputMint: SOL_MINT, outputMint: OUTPUT_MINT,
        inAmount: "1000000", outAmount: "12345", router: "metis",
        feeBps: 0, routePlan
      }), { status: 200 })
    }), /route plan step/);
  }
});

test("Jupiter order rejects route-plan AMM accounts absent from compiled transaction accounts", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv, outputMint: OUTPUT_MINT, amountLamports: 1000000,
    eligibility: goodEligibility,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-amm-mismatch", transaction: validUnsignedLegacyTransaction(),
      transactionVersion: 0, inputMint: SOL_MINT, outputMint: OUTPUT_MINT,
      inAmount: "1000000", outAmount: "12345", router: "metis",
      feeBps: 0, routePlan: validRoutePlan(OUTPUT_MINT)
    }), { status: 200 })
  }), /AMM account is absent or not writable/);
});

test("Jupiter order rejects a response transactionVersion that disagrees with message bytes", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv, outputMint: OUTPUT_MINT, amountLamports: 1000000,
    eligibility: goodEligibility,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-version-mismatch", transaction: validUnsignedLegacyTransaction(),
      transactionVersion: 1, inputMint: SOL_MINT, outputMint: OUTPUT_MINT,
      inAmount: "1000000", outAmount: "12345", router: "metis",
      feeBps: 0, routePlan: validRoutePlan()
    }), { status: 200 })
  }), /transactionVersion does not match/);
});

test("Jupiter order rejects route plans exceeding the bounded entry count", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000, eligibility: goodEligibility,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-too-many-routes", transaction: validUnsignedLegacyTransaction(),
      inputMint: SOL_MINT, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      inAmount: "1000000", outAmount: "12345",
      routePlan: Array.from({ length: 65 }, () => validRoutePlan()[0]),
      router: "metis", feeBps: 0
    }), { status: 200 })
  }), /incomplete or non-executable/);
});


test("Jupiter order response is rejected before reading an oversized provider body", async () => {
  let reads = 0;
  const body = {
    getReader() {
      return {
        async read() {
          reads++;
          return { done: false, value: new TextEncoder().encode("{}") };
        },
        async cancel() {},
        releaseLock() {}
      };
    }
  };
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000, eligibility: goodEligibility,
    fetchImpl: async () => ({
      ok: true, status: 200, body,
      headers: { get(name) {
        return name.toLowerCase() === "content-length"
          ? String(2 * 1024 * 1024 + 1) : null;
      } }
    })
  }), /exceeds the 2097152-byte limit/);
  assert.equal(reads, 0);
});


