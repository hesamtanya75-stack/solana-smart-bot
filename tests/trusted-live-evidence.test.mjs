import test from "node:test";
import assert from "node:assert/strict";
import { fetchTrustedSolUsdQuote, fetchTrustedTokenRisk, validateUnsignedJupiterTransaction } from "../trusted-live-evidence.mjs";

const BOT_WALLET = "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy";
function encodeBase58(bytes) {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  let encoded = "";
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  while (value > 0n) {
    const remainder = Number(value % 58n);
    encoded = alphabet[remainder] + encoded;
    value /= 58n;
  }
  let leadingZeroes = 0;
  while (leadingZeroes < bytes.length && bytes[leadingZeroes] === 0) leadingZeroes++;
  return "1".repeat(leadingZeroes) + encoded;
}
function testPublicKey(suffix) {
  const bytes = new Uint8Array(32);
  bytes[31] = suffix;
  return encodeBase58(bytes);
}
function decodeBase58(value) {
  let number = 0n;
  for (const char of value) number = number * 58n +
    BigInt("123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz".indexOf(char));
  const bytes = [];
  while (number > 0n) { bytes.unshift(Number(number & 255n)); number >>= 8n; }
  for (let i = 0; i < value.length && value[i] === "1"; i++) bytes.unshift(0);
  return Uint8Array.from(bytes);
}
function validUnsignedTransaction(programIdBytes = new Array(32).fill(0), signatureByte = 0) {
  const key = decodeBase58(BOT_WALLET);
  const systemProgram = new Array(32).fill(0);
  const message = Uint8Array.from([
    1, 0, 1, 2, ...key, ...programIdBytes,
    ...new Array(32).fill(0),
    1, 1, 1, 0, 0
  ]);
  return Buffer.from(Uint8Array.from([1, ...new Array(64).fill(signatureByte), ...message])).toString("base64");
}

test("unknown instruction program is parsed structurally but never semantically trusted", () => {
  const unknownProgram = new Array(32).fill(17);
  const parsed = validateUnsignedJupiterTransaction(
    validUnsignedTransaction(unknownProgram),
    BOT_WALLET
  );
  assert.equal(parsed.instructionCount, 1);
  assert.equal(parsed.semanticInstructionVerification, false);
});

test("transaction pinned to a different wallet is rejected", () => {
  const differentWallet = "11111111111111111111111111111111";
  assert.throws(
    () => validateUnsignedJupiterTransaction(validUnsignedTransaction(), differentWallet),
    /not pinned to the expected bot wallet/
  );
});

test("non-canonical base64 transaction is rejected", () => {
  assert.throws(
    () => validateUnsignedJupiterTransaction("not base64!", BOT_WALLET),
    /not canonical base64/
  );
});

test("pre-signed Jupiter transaction is rejected", () => {
  assert.throws(
    () => validateUnsignedJupiterTransaction(validUnsignedTransaction(undefined, 1), BOT_WALLET),
    /must be unsigned/
  );
});

test("malformed Jupiter instruction program index is rejected", () => {
  const encoded = validUnsignedTransaction();
  const bytes = Buffer.from(encoded, "base64");
  // The final five bytes are the one-instruction header and its indexes/data.
  bytes[bytes.length - 4] = 250;
  assert.throws(
    () => validateUnsignedJupiterTransaction(bytes.toString("base64"), BOT_WALLET),
    /program index is invalid/
  );
});


test("unsupported versioned Jupiter message is rejected", () => {
  const bytes = Buffer.from(validUnsignedTransaction(), "base64");
  // Signature-count prefix + 64 signature bytes = message start.
  bytes[65] = 0x81;
  assert.throws(
    () => validateUnsignedJupiterTransaction(bytes.toString("base64"), BOT_WALLET),
    /Unsupported Jupiter transaction message version/
  );
});

test("out-of-range Jupiter instruction account index is rejected", () => {
  const bytes = Buffer.from(validUnsignedTransaction(), "base64");
  bytes[bytes.length - 2] = 250;
  assert.throws(
    () => validateUnsignedJupiterTransaction(bytes.toString("base64"), BOT_WALLET),
    /instruction account index is invalid/
  );
});

test("unparsed trailing Jupiter transaction bytes are rejected", () => {
  const bytes = Buffer.from(validUnsignedTransaction(), "base64");
  const extended = Buffer.concat([bytes, Buffer.from([0, 0, 0])]);
  assert.throws(
    () => validateUnsignedJupiterTransaction(extended.toString("base64"), BOT_WALLET),
    /trailing or unparsed bytes/
  );
});

test("SOL/USD quote is fetched and timestamped by the server", async () => {
  const quote = await fetchTrustedSolUsdQuote(async (url) => {
    assert.match(String(url), /api\.coinbase\.com\/v2\/prices\/SOL-USD\/spot/);
    return Response.json({ data: { base: "SOL", currency: "USD", amount: "205.25" } });
  });
  assert.equal(quote.provider, "Coinbase");
  assert.equal(quote.pair, "SOL/USD");
  assert.equal(quote.price, 205.25);
  assert.ok(Number.isFinite(quote.fetchedAt));
  assert.match(quote.quoteId, /^coinbase-sol-usd-/);
});

test("SOL/USD quote rejects wrong pair and invalid prices", async () => {
  await assert.rejects(
    fetchTrustedSolUsdQuote(async () => Response.json({
      data: { base: "BTC", currency: "USD", amount: "205.25" }
    })),
    /unexpected SOL\/USD quote/
  );
  await assert.rejects(
    fetchTrustedSolUsdQuote(async () => Response.json({
      data: { base: "SOL", currency: "USD", amount: "0" }
    })),
    /missing or invalid/
  );
});

test("risk inspection rejects invalid mint before external requests", async () => {
  await assert.rejects(fetchTrustedTokenRisk("not-a-mint", async () => {
    throw new Error("network should not be called");
  }), /valid non-SOL output mint/);
});

test("holder verification fails closed when Alchemy credentials are absent", async () => {
  const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  await assert.rejects(
    fetchTrustedTokenRisk(mint, async () => {
      throw new Error("network must not be called without Alchemy credentials");
    }),
    /Alchemy API key is required/
  );
});

test("risk inspection pages the complete Alchemy holder census and reconciles supply", async () => {
  const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const firstPage = Array.from({ length: 100 }, (_, i) => ({
    address: testPublicKey(i + 1),
    mint, owner: testPublicKey(200), amount: "10"
  }));
  let holderPages = 0;
  let walletBalanceProbeCalls = 0;
  let supplyAmount = "1001";
  let tokenPriceUsd = "1";
  let includeTransaction = false;
  let omitTransaction = false;
  let secondPageRows = [{ address: testPublicKey(101), mint, owner: testPublicKey(201), amount: "1" }];
  const mockFetch = async (url, options = {}) => {
    const value = String(url);
    if (value.includes("dexscreener.com")) return Response.json({ pairs: [{
      chainId: "solana", baseToken: { address: mint }, liquidity: { usd: 50000 },
      volume: { h24: 5000 }, priceUsd: tokenPriceUsd, txns: { h24: { sells: 20 } }
    }] });
    if (value.includes("rugcheck.xyz")) return Response.json({ score: 100 });
    if (value.includes("api.jup.ag/swap/v2/order")) {
      const url = new URL(value);
      const amount = url.searchParams.get("amount");
      assert.equal(url.searchParams.has("taker"), false);
      const quote = {
        requestId: "test-prebuy-exit-quote",
        inputMint: mint,
        outputMint: "So11111111111111111111111111111111111111112",
        inAmount: amount,
        outAmount: "1000000",
        router: "test-router",
        transaction: null
      };
      if (includeTransaction) quote.transaction = "must-not-be-returned";
      if (omitTransaction) delete quote.transaction;
      return Response.json(quote);
    }
    const request = JSON.parse(options.body);
    if (value.includes("solana-mainnet.g.alchemy.com")) {
      assert.equal(request.method, "getTokenAccounts");
      holderPages++;
      return Response.json({ result: {
        token_accounts: request.params.page === 1 ? firstPage : secondPageRows,
        errors: []
      } });
    }
    if (request.method === "getTokenAccountsByOwner") {
      walletBalanceProbeCalls++;
      throw new Error("pre-buy route must not require candidate-token wallet ownership");
    }
    if (request.method === "getAccountInfo") return Response.json({ result: {
      value: {
        owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
        data: { parsed: { info: {
          mintAuthority: null,
          freezeAuthority: null,
          extensions: [{ extension: "transferHook" }]
        } } }
      }
    } });
    if (request.method === "getTokenSupply") return Response.json({ result: {
      value: { amount: supplyAmount, decimals: 0 }
    } });
    throw new Error("Unexpected RPC method " + request.method);
  };
  const risk = await fetchTrustedTokenRisk(
    mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"
  );
  assert.equal(holderPages, 2);
  assert.equal(walletBalanceProbeCalls, 0);
  assert.equal(risk.holderSampleOnly, false);
  assert.equal(risk.holderAccountCount, 101);
  assert.equal(risk.holderOwnerCount, 2);
  assert.ok(risk.top10OwnerConcentrationPct > 99);
  assert.equal(risk.checks.token2022ExtensionsSafe, false);
  assert.equal(risk.checks.holderConcentrationSafe, false);
  assert.equal(risk.checks.preBuyExitRouteAvailable, true);
  assert.equal(risk.checks.sellRouteAvailable, false);
  assert.equal(risk.preBuyExitRoute.provider, "Jupiter Swap API V2");
  assert.equal(risk.preBuyExitRoute.requestId, "test-prebuy-exit-quote");
  assert.equal(risk.preBuyExitRoute.takerProvided, false);
  assert.equal(risk.preBuyExitRoute.walletBalanceRequired, false);
  assert.equal(risk.preBuyExitRoute.semanticInstructionVerification, false);
  assert.equal(risk.preBuyExitRoute.routeVerification, "pre-buy-quote-only");
  assert.equal(risk.preBuyExitRoute.outputLamports, "1000000");
  assert.equal(risk.passed, false);

  tokenPriceUsd = "1." + "0".repeat(24) + "1";
  await assert.rejects(
    fetchTrustedTokenRisk(mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"),
    /precision exceeds the supported 24 decimal places/
  );
  tokenPriceUsd = "1";

  includeTransaction = true;
  await assert.rejects(
    fetchTrustedTokenRisk(mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"),
    /quote-only pre-buy exit route/
  );
  includeTransaction = false;

  omitTransaction = true;
  await assert.rejects(
    fetchTrustedTokenRisk(mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"),
    /quote-only pre-buy exit route/
  );
  omitTransaction = false;

  holderPages = 0;
  firstPage[0].owner = "not-a-canonical-public-key";
  await assert.rejects(
    fetchTrustedTokenRisk(mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"),
    /invalid public-key/
  );

  holderPages = 0;
  firstPage[0].owner = testPublicKey(200);
  firstPage[0].address = "TokenAccountAddress-invalid";
  await assert.rejects(
    fetchTrustedTokenRisk(mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"),
    /invalid public-key/
  );

  holderPages = 0;
  firstPage[0].address = testPublicKey(1);
  firstPage[0].amount = 9007199254740992;
  await assert.rejects(
    fetchTrustedTokenRisk(mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"),
    /exact decimal string or safe integer/
  );

  // A concentration just above 50% must not be rounded down to a passing value.
  firstPage.forEach((row, index) => {
    row.amount = "10000";
    row.owner = testPublicKey(200 + Math.floor(index / 10));
  });
  supplyAmount = "2000001";
  secondPageRows = Array.from({ length: 10 }, (_, index) => ({
    address: testPublicKey(101 + index),
    mint,
    owner: testPublicKey(210 + index),
    amount: index === 0 ? "100001" : "100000"
  }));
  const justOverHalf = await fetchTrustedTokenRisk(
    mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"
  );
  assert.equal(justOverHalf.top10OwnerConcentrationPct, 50);
  assert.equal(justOverHalf.checks.holderConcentrationSafe, false);
  assert.equal(justOverHalf.passed, false);
});
