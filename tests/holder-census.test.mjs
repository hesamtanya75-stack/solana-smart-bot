import test from "node:test";
import assert from "node:assert/strict";
import { assessCompleteHolderCensus } from "../holder-census.mjs";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

function record(pubkey, owner, raw, mint = "mint-1", decimals = 2, state = "initialized") {
  return {
    pubkey,
    account: {
      owner: TOKEN_PROGRAM,
      data: {
        program: "spl-token",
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
    mint: "mint-1",
    tokenProgramId: TOKEN_PROGRAM,
    response: { context: { slot: 123456 }, value },
    supplyAmount: supply,
    supplyDecimals: 2
  });
}

test("validates a complete account census and aggregates multiple accounts by owner", () => {
  const result = census([
    record("ta-1", "wallet-a", "1800"),
    record("ta-2", "wallet-a", "1200"),
    record("ta-3", "wallet-b", "7000")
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

test("accepts frozen and zero-balance accounts without dropping ownership", () => {
  const result = census([
    record("ta-frozen", "wallet-a", "10000", "mint-1", 2, "frozen"),
    record("ta-zero", "wallet-b", "0")
  ]);
  assert.equal(result.complete, true);
  assert.equal(result.tokenAccounts, 2);
  assert.equal(result.uniqueOwners, 2);
});

test("rejects incomplete census when balances do not reconcile to mint supply", () => {
  assert.throws(() => census([record("ta-1", "wallet-a", "9999")]), /do not reconcile/);
});

test("rejects malformed, duplicate, wrong-mint, wrong-program, and wrong-decimal records", () => {
  const good = record("ta-1", "wallet-a", "10000");
  assert.throws(() => census([good, good]), /inconsistent token-account metadata/);
  assert.throws(() => census([record("ta-1", "wallet-a", "10000", "other-mint")]), /inconsistent token-account metadata/);
  const wrongProgram = record("ta-1", "wallet-a", "10000");
  wrongProgram.account.owner = "unknown-program";
  assert.throws(() => census([wrongProgram]), /inconsistent token-account metadata/);
  assert.throws(() => census([record("ta-1", "wallet-a", "10000", "mint-1", 9)]), /inconsistent token-account metadata/);
  assert.throws(() => census([record("ta-1", "wallet-a", "1e4")], "10000"), /Invalid token-account raw amount/);
});

test("rejects invalid context, absent arrays, and unsupported token programs", () => {
  assert.throws(() => assessCompleteHolderCensus({
    mint: "mint-1", tokenProgramId: TOKEN_PROGRAM,
    response: { context: { slot: 0 }, value: [] },
    supplyAmount: "1", supplyDecimals: 0
  }), /context or account list/);
  assert.throws(() => assessCompleteHolderCensus({
    mint: "mint-1", tokenProgramId: TOKEN_PROGRAM,
    response: { context: { slot: 1 } },
    supplyAmount: "1", supplyDecimals: 0
  }), /context or account list/);
  assert.throws(() => assessCompleteHolderCensus({
    mint: "mint-1", tokenProgramId: "bad",
    response: { context: { slot: 1 }, value: [] },
    supplyAmount: "1", supplyDecimals: 0
  }), /approved token program/);
});
