import test from "node:test";
import assert from "node:assert/strict";
import { assessCompleteHolderCensus, buildHolderCensusRpcParams } from "../holder-census.mjs";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const MINT = "11111111111111111111111111111111";
const OTHER_MINT = "11111111111111111111111111111113";
const TA1 = "11111111111111111111111111111112";
const TA2 = "11111111111111111111111111111114";
const TA3 = "11111111111111111111111111111115";
const WALLET_A = "11111111111111111111111111111116";
const WALLET_B = "11111111111111111111111111111117";

function record(pubkey, owner, raw, mint = MINT, decimals = 2, state = "initialized", tokenProgram = TOKEN_PROGRAM) {
  return {
    pubkey,
    account: {
      owner: tokenProgram,
      data: {
        program: tokenProgram === TOKEN_PROGRAM ? "spl-token" : "spl-token-2022",
        parsed: {
          type: "account",
          info: {
            mint,
            owner,
            state,
            tokenAmount: { amount: raw, decimals, uiAmount: Number(raw) / 100 }
          }
        }
      }
    }
  };
}
function census(value, supply = "10000") {
  return assessCompleteHolderCensus({
    mint: MINT,
    tokenProgramId: TOKEN_PROGRAM,
    response: { context: { slot: 123456 }, value },
    supplyAmount: supply,
    supplyDecimals: 2
  });
}

test("validates a complete account census and aggregates multiple accounts by owner", () => {
  const result = census([
    record(TA1, WALLET_A, "1800"),
    record(TA2, WALLET_A, "1200"),
    record(TA3, WALLET_B, "7000")
  ]);
  assert.equal(result.complete, true);
  assert.equal(result.status, "complete-rpc-census");
  assert.equal(result.source, "getProgramAccounts");
  assert.equal(result.slot, 123456);
  assert.equal(result.tokenAccounts, 3);
  assert.equal(result.uniqueOwners, 2);
  assert.equal(result.accountedAmount, "10000");
  assert.equal(result.largestHolderBps, 7000);
  assert.equal(result.topTenHolderBps, 10000);
  assert.equal(result.largestOver30Percent, true);
  assert.equal(result.topTenOver50Percent, true);
});

test("preserves exact threshold decisions when floored basis points equal 30 percent", () => {
  const result = census([
    record(TA1, WALLET_A, "300001"),
    record(TA2, WALLET_B, "233333"),
    record(TA3, OTHER_MINT, "233333"),
    record(WALLET_A, TA1, "233333")
  ], "1000000");
  assert.equal(result.largestHolderAmount, "300001");
  assert.equal(result.largestHolderBps, 3000);
  assert.equal(result.largestOver30Percent, true);
  assert.equal(result.topTenHolderAmount, "1000000");
});

test("accepts frozen and zero-balance accounts without dropping ownership", () => {
  const result = census([
    record(TA1, WALLET_A, "10000", MINT, 2, "frozen"),
    record(TA2, WALLET_B, "0")
  ]);
  assert.equal(result.complete, true);
  assert.equal(result.tokenAccounts, 2);
  assert.equal(result.uniqueOwners, 2);
});

test("rejects incomplete census when balances do not reconcile to mint supply", () => {
  assert.throws(() => census([record(TA1, WALLET_A, "9999")]), /do not reconcile/);
});

test("rejects malformed, duplicate, wrong-mint, wrong-program, and wrong-decimal records", () => {
  const good = record(TA1, WALLET_A, "10000");
  assert.throws(() => census([good, good]), /inconsistent token-account metadata/);
  assert.throws(() => census([record(TA1, WALLET_A, "10000", OTHER_MINT)]), /inconsistent token-account metadata/);
  const wrongProgram = record(TA1, WALLET_A, "10000");
  wrongProgram.account.owner = "unknown-program";
  assert.throws(() => census([wrongProgram]), /inconsistent token-account metadata/);
  assert.throws(() => census([record(TA1, WALLET_A, "10000", MINT, 9)]), /inconsistent token-account metadata/);
  assert.throws(() => census([record(TA1, WALLET_A, "1e4")], "10000"), /Invalid token-account raw amount/);
});

test("rejects invalid context, absent arrays, and unsupported token programs", () => {
  assert.throws(() => assessCompleteHolderCensus({
    mint: MINT, tokenProgramId: TOKEN_PROGRAM,
    response: { context: { slot: 0 }, value: [] },
    supplyAmount: "1", supplyDecimals: 0
  }), /context or account list/);
  assert.throws(() => assessCompleteHolderCensus({
    mint: MINT, tokenProgramId: TOKEN_PROGRAM,
    response: { context: { slot: 1 } },
    supplyAmount: "1", supplyDecimals: 0
  }), /context or account list/);
  assert.throws(() => assessCompleteHolderCensus({
    mint: MINT, tokenProgramId: "bad",
    response: { context: { slot: 1 }, value: [] },
    supplyAmount: "1", supplyDecimals: 0
  }), /approved token program/);
});

test("builds finalized withContext mint-filtered census RPC request with minimum snapshot slot", () => {
  assert.deepEqual(buildHolderCensusRpcParams(MINT, TOKEN_PROGRAM, 123), [
    TOKEN_PROGRAM,
    {
      commitment: "finalized",
      encoding: "jsonParsed",
      withContext: true,
      minContextSlot: 123,
      filters: [{ memcmp: { offset: 0, bytes: MINT } }]
    }
  ]);
  assert.throws(() => buildHolderCensusRpcParams("mint-1", TOKEN_PROGRAM, 123), /Invalid holder census RPC request/);
  assert.throws(() => buildHolderCensusRpcParams(MINT, TOKEN_PROGRAM, 0), /Invalid holder census RPC request/);
  assert.throws(() => buildHolderCensusRpcParams(MINT, "unknown", 123), /Invalid holder census RPC request/);
});

test("rejects malformed account and owner public keys even when supply reconciles", () => {
  assert.throws(() => census([record("not-a-pubkey", WALLET_A, "10000")]), /inconsistent token-account metadata/);
  assert.throws(() => census([record(TA1, "wallet-a", "10000")]), /inconsistent token-account metadata/);
  assert.throws(() => census([record("z".repeat(44), WALLET_A, "10000")]), /inconsistent token-account metadata/);
});

test("validates Token-2022 parsed account program identity", () => {
  const result = assessCompleteHolderCensus({
    mint: MINT,
    tokenProgramId: TOKEN_2022_PROGRAM,
    response: { context: { slot: 987 }, value: [
      record(TA1, WALLET_A, "10000", MINT, 2, "initialized", TOKEN_2022_PROGRAM)
    ] },
    supplyAmount: "10000",
    supplyDecimals: 2
  });
  assert.equal(result.complete, true);
  const invalid = record(TA1, WALLET_A, "10000", MINT, 2, "initialized", TOKEN_2022_PROGRAM);
  invalid.account.data.program = "spl-token";
  assert.throws(() => assessCompleteHolderCensus({
    mint: MINT, tokenProgramId: TOKEN_2022_PROGRAM,
    response: { context: { slot: 987 }, value: [invalid] },
    supplyAmount: "10000", supplyDecimals: 2
  }), /inconsistent token-account metadata/);
});
