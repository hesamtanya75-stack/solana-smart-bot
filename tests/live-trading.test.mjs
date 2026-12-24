import test from "node:test";
import assert from "node:assert/strict";
import { readLivePolicy, getJupiterOrder, executeLiveOrder, SOL_MINT, EXPECTED_BOT_WALLET } from "../live-trading.mjs";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function decodeBase58(value) {
  let number = 0n;
  for (const char of value) number = number * 58n + BigInt(BASE58_ALPHABET.indexOf(char));
  let hex = number.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? [] : hex.match(/.{2}/g).map(part => parseInt(part, 16));
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros++;
  return [...new Array(zeros).fill(0), ...body];
}

function shortVec(value) {
  const out = [];
  do {
    let byte = value & 0x7f;
    value >>>= 7;
    if (value) byte |= 0x80;
    out.push(byte);
  } while (value);
  return out;
}

function unsignedTransactionEnvelope(payer = EXPECTED_BOT_WALLET, { invalidInstructionIndex = false } = {}) {
  const keys = [
    decodeBase58(payer),
    new Array(32).fill(2),
    new Array(32).fill(3)
  ];
  const message = [
    1, 0, 1,
    ...shortVec(keys.length),
    ...keys.flat(),
    ...new Array(32).fill(7),
    ...shortVec(1),
    invalidInstructionIndex ? 3 : 2,
    ...shortVec(2), 0, 1,
    ...shortVec(1), 0
  ];
  return Buffer.from([1, ...new Array(64).fill(0), ...message]).toString("base64");
}

function unsignedV0TransactionEnvelope({ duplicateTable = false, duplicateIndex = false } = {}) {
  const keys = [
    decodeBase58(EXPECTED_BOT_WALLET),
    new Array(32).fill(2),
    new Array(32).fill(3)
  ];
  const tableKey = decodeBase58("11111111111111111111111111111111");
  const lookup = (firstIndex, secondIndex) => [
    ...tableKey, ...shortVec(2), firstIndex, secondIndex, ...shortVec(0)
  ];
  const lookups = duplicateTable
    ? [...lookup(0, 1), ...lookup(2, 3)]
    : lookup(0, duplicateIndex ? 0 : 1);
  const message = [
    0x80, 1, 0, 1,
    ...shortVec(keys.length),
    ...keys.flat(),
    ...new Array(32).fill(7),
    ...shortVec(1),
    2, ...shortVec(2), 0, 1, ...shortVec(1), 0,
    ...shortVec(duplicateTable ? 2 : 1),
    ...lookups
  ];
  return Buffer.from([1, ...new Array(64).fill(0), ...message]).toString("base64");
}

const goodEnv = {
  LIVE_TRADING_ENABLED: "true",
  LIVE_TRADING_KILL_SWITCH: "false",
  BOT_WALLET_PUBLIC_KEY: EXPECTED_BOT_WALLET,
  LIVE_MAX_TRADE_LAMPORTS: "10000000",
  LIVE_MAX_DAILY_LAMPORTS: "50000000",
  LIVE_MAX_SLIPPAGE_BPS: "50",
  LIVE_MIN_LIQUIDITY_USD: "10000",
  LIVE_MIN_VOLUME_24H_USD: "1000",
  LIVE_MAX_OPEN_POSITIONS: "3",
  JUPITER_API_KEY: "test-only"
};

test("live trading fails closed unless both feature flag and kill switch are explicitly set", () => {
  assert.equal(readLivePolicy({ LIVE_TRADING_ENABLED: "TRUE" }).enabled, false);
  assert.equal(readLivePolicy({ ...goodEnv, LIVE_TRADING_KILL_SWITCH: "true" }).enabled, false);
  assert.equal(readLivePolicy({}).enabled, false);
});

test("enabled policy requires pinned wallet and explicit bounded risk configuration", () => {
  assert.equal(readLivePolicy(goodEnv).wallet, EXPECTED_BOT_WALLET);
  assert.throws(() => readLivePolicy({ ...goodEnv, LIVE_MAX_SLIPPAGE_BPS: "500" }));
  assert.throws(() => readLivePolicy({ ...goodEnv, LIVE_MAX_DAILY_LAMPORTS: "1" }));
  assert.throws(() => readLivePolicy({ ...goodEnv, BOT_WALLET_PUBLIC_KEY: "BbUEve9uvdrhG2oKq9VKP8xdEGwR8ZeimYHxBtvFRrh9" }), /does not match/);
});

test("order request is blocked while live trading is disabled", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: { ...goodEnv, LIVE_TRADING_ENABLED: "false" },
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000,
    fetchImpl: async () => { throw new Error("fetch must not run"); }
  }), /not explicitly enabled/);
});

test("order request enforces the per-trade cap before network access", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 10000001,
    fetchImpl: async () => { throw new Error("fetch must not run"); }
  }), /per-trade limit/);
});

test("valid Jupiter order is parsed but never executed", async () => {
  let request;
  const result = await getJupiterOrder({
    env: goodEnv,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify({
        requestId: "req-test",
        transaction: unsignedTransactionEnvelope(),
        inputMint: SOL_MINT,
        outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
        inAmount: "1000000",
        outAmount: "12345",
        routePlan: [{
          percent: 100,
          bps: 10000,
          swapInfo: {
            ammKey: "11111111111111111111111111111111",
            label: "Raydium CLMM",
            inputMint: SOL_MINT,
            outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
            inAmount: "1000000",
            outAmount: "12345",
            feeAmount: "0",
            feeMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
          }
        }],
        router: "metis",
        transactionVersion: 0,
        feeBps: 0
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
  });
  assert.equal(result.requestId, "req-test");
  assert.equal(result.inputMint, SOL_MINT);
  assert.equal(result.router, "metis");
  assert.equal(result.routePlan.length, 1);
  assert.equal(result.routePlan[0].percent, 100);
  assert.equal(result.routePlan[0].swapInfo.ammKey, "11111111111111111111111111111111");
  assert.equal(result.routePlan[0].swapInfo.inAmount, "1000000");
  assert.equal(result.routePlan[0].swapInfo.feeAmount, "0");
  assert.equal(Object.isFrozen(result.routePlan), true);
  assert.equal(Object.isFrozen(result.routePlan[0]), true);
  assert.equal(Object.isFrozen(result.routePlan[0].swapInfo), true);
  assert.match(request.url, /taker=BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy/);
  assert.equal(request.options.headers["x-api-key"], "test-only");
  await assert.rejects(() => executeLiveOrder(), /not implemented/);
  assert.equal(result.guard.ok, false);
  assert.equal(result.guard.executionApproval, "BLOCKED");
  assert.equal(result.guard.signingAllowed, false);
  assert.equal(result.guard.submissionAllowed, false);
  assert.ok(result.guard.reason.length > 0);
});

test("rejects a structurally valid Jupiter transaction with a different fee payer", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-test", transaction: unsignedTransactionEnvelope("11111111111111111111111111111111"),
      outAmount: "12345", routePlan: [{ swapInfo: { label: "test" } }]
    }), { status: 200 })
  }), /fee payer does not match the pinned bot wallet/);
});

test("rejects duplicate static account keys in a Jupiter transaction", async () => {
  const bytes = Buffer.from(unsignedTransactionEnvelope(), "base64");
  // Signature vector + message header + key count: first static key starts at byte 69.
  bytes.copy(bytes, 101, 69, 101);
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-test", transaction: bytes.toString("base64"), outAmount: "12345",
      routePlan: [{ swapInfo: { label: "test" } }]
    }), { status: 200 })
  }), /duplicate static account keys/);
});

test("rejects duplicate address lookup table references in a Jupiter transaction", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-test", transaction: unsignedV0TransactionEnvelope({ duplicateTable: true }),
      outAmount: "12345", routePlan: [{ swapInfo: { label: "test" } }]
    }), { status: 200 })
  }), /duplicate address lookup table reference/);
});

test("rejects duplicate address indexes within a Jupiter ALT lookup", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-test", transaction: unsignedV0TransactionEnvelope({ duplicateIndex: true }),
      outAmount: "12345", routePlan: [{ swapInfo: { label: "test" } }]
    }), { status: 200 })
  }), /duplicate address lookup index/);
});

test("rejects compiled instruction indexes outside the resolved account list", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-test",
      transaction: unsignedTransactionEnvelope(EXPECTED_BOT_WALLET, { invalidInstructionIndex: true }),
      outAmount: "12345", routePlan: [{ swapInfo: { label: "test" } }]
    }), { status: 200 })
  }), /instruction account index is out of range/);
});

test("rejects tiny non-transaction payloads returned as a Jupiter transaction", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-test", transaction: "dGVzdA==", outAmount: "12345",
      routePlan: [{ swapInfo: { label: "test" } }]
    }), { status: 200 })
  }), /exactly one required signer|invalid signature count|truncated|invalid account header|invalid instruction count/);
});

test("rejects non-zero signature slots in an allegedly unsigned Jupiter order", async () => {
  const bytes = Buffer.from(unsignedTransactionEnvelope(), "base64");
  bytes[1] = 1;
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-test", transaction: bytes.toString("base64"), outAmount: "12345",
      routePlan: [{ swapInfo: { label: "test" } }]
    }), { status: 200 })
  }), /must be unsigned/);
});

test("malformed Jupiter order fails closed", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000,
    fetchImpl: async () => new Response(JSON.stringify({ requestId: "x", transaction: "", outAmount: "0", routePlan: [] }), { status: 200 })
  }), /incomplete or non-executable/);
});

test("rejects mint strings that look like Base58 but do not decode to 32 bytes", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv,
    inputMint: "11111111111111111111111111111111",
    outputMint: "111111111111111111111111111111111111111111111",
    amountLamports: 1000000,
    fetchImpl: async () => { throw new Error("fetch must not run for an invalid mint key"); }
  }), /Invalid token mint public key/);
});

test("rejects Base58-invalid mint characters before network access", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv,
    outputMint: "0EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000,
    fetchImpl: async () => { throw new Error("fetch must not run for an invalid mint key"); }
  }), /Invalid token mint public key/);
});


test("Jupiter order requires explicit mint and amount bindings", async () => {
  const base = {
    requestId: "req-test",
    transaction: unsignedTransactionEnvelope(),
    inputMint: SOL_MINT,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inAmount: "1000000",
    outAmount: "12345",
    routePlan: [{ swapInfo: { label: "test" } }]
  };
  for (const field of ["inputMint", "outputMint", "inAmount"]) {
    const incomplete = { ...base };
    delete incomplete[field];
    await assert.rejects(() => getJupiterOrder({
      env: goodEnv,
      outputMint: base.outputMint,
      amountLamports: 1000000,
      fetchImpl: async () => new Response(JSON.stringify(incomplete), { status: 200 })
    }), /incomplete or non-executable/);
  }
});

test("Jupiter order rejects a mismatched output mint", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-test", transaction: unsignedTransactionEnvelope(),
      inputMint: SOL_MINT, outputMint: SOL_MINT, inAmount: "1000000", outAmount: "12345",
      routePlan: [{ swapInfo: { label: "test" } }]
    }), { status: 200 })
  }), /output mint mismatch/);
});

test("Jupiter order rejects non-string or non-canonical amount fields", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-test", transaction: unsignedTransactionEnvelope(),
      inputMint: SOL_MINT, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      inAmount: 1000000, outAmount: "12345",
      routePlan: [{ swapInfo: { label: "test" } }]
    }), { status: 200 })
  }), /incomplete or non-executable/);
});

test("Jupiter cannot silently change the requested input amount or mint", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-test", transaction: unsignedTransactionEnvelope(), outAmount: "12345",
      inAmount: "999", inputMint: SOL_MINT, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      routePlan: [{ swapInfo: { label: "test" } }]
    }), { status: 200 })
  }), /input amount mismatch/);
});


test("rejects Jupiter V2 routers that are not supported by the pinned Metis V6 decoder", async () => {
  for (const router of ["jupiterz", "dflow", "okx", undefined]) {
    const order = {
      requestId: "req-test",
      transaction: unsignedTransactionEnvelope(),
      inputMint: SOL_MINT,
      outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      inAmount: "1000000",
      outAmount: "12345",
      routePlan: [{ swapInfo: { label: "test" } }]
    };
    if (router !== undefined) order.router = router;
    await assert.rejects(() => getJupiterOrder({
      env: goodEnv,
      outputMint: order.outputMint,
      amountLamports: 1000000,
      fetchImpl: async () => new Response(JSON.stringify(order), { status: 200 })
    }), /only Metis on-chain routing is supported/);
  }
});

test("rejects malformed Jupiter route-plan hops before returning route metadata", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-test",
      transaction: unsignedTransactionEnvelope(),
      inputMint: SOL_MINT,
      outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      inAmount: "1000000",
      outAmount: "12345",
      routePlan: [null],
      router: "metis"
    }), { status: 200 })
  }), /route plan hop 0 is malformed/);
});


test("rejects Jupiter route plans whose hop percentages do not total 100", async () => {
  await assert.rejects(() => getJupiterOrder({
    env: goodEnv,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amountLamports: 1000000,
    fetchImpl: async () => new Response(JSON.stringify({
      requestId: "req-test",
      transaction: unsignedTransactionEnvelope(),
      inputMint: SOL_MINT,
      outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      inAmount: "1000000",
      outAmount: "12345",
      router: "metis",
      routePlan: [{
        percent: 99,
        swapInfo: {
          ammKey: "11111111111111111111111111111111",
          label: "Raydium CLMM",
          inputMint: SOL_MINT,
          outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
          inAmount: "1000000",
          outAmount: "12345",
          feeAmount: "0",
          feeMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
        }
      }]
    }), { status: 200 })
  }), /percentages must total 100/);
});

test("rejects Jupiter route plans with invalid AMM pool or token amount metadata", async () => {
  const validSwapInfo = {
    ammKey: "11111111111111111111111111111111",
    label: "Raydium CLMM",
    inputMint: SOL_MINT,
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inAmount: "1000000",
    outAmount: "12345",
    feeAmount: "0",
    feeMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
  };
  for (const swapInfo of [
    { ...validSwapInfo, ammKey: "not-a-public-key" },
    { ...validSwapInfo, inputMint: "not-a-public-key" },
    { ...validSwapInfo, inAmount: "01" },
    { ...validSwapInfo, outAmount: "0" },
    { ...validSwapInfo, feeMint: undefined }
  ]) {
    await assert.rejects(() => getJupiterOrder({
      env: goodEnv,
      outputMint: validSwapInfo.outputMint,
      amountLamports: 1000000,
      fetchImpl: async () => new Response(JSON.stringify({
        requestId: "req-test",
        transaction: unsignedTransactionEnvelope(),
        inputMint: SOL_MINT,
        outputMint: validSwapInfo.outputMint,
        inAmount: "1000000",
        outAmount: "12345",
        router: "metis",
        routePlan: [{ percent: 100, swapInfo }]
      }), { status: 200 })
    }), /invalid pool, mint, amount, or fee metadata/);
  }
});
