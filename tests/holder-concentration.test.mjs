import test from "node:test";
import assert from "node:assert/strict";
import { assessBoundedHolderConcentration } from "../holder-concentration.mjs";

function tokenAccount(address, owner, amount, mint = "mint-1") {
  return {
    address,
    data: { parsed: { info: { mint, owner, tokenAmount: { amount } } } }
  };
}

test("aggregates multiple sampled token accounts by wallet owner using exact integers", () => {
  const result = assessBoundedHolderConcentration({
    mint: "mint-1",
    largestAccounts: [{ address: "ta-1" }, { address: "ta-2" }, { address: "ta-3" }],
    accountInfos: [
      tokenAccount("ta-1", "wallet-a", "1800"),
      tokenAccount("ta-2", "wallet-a", "1200"),
      tokenAccount("ta-3", "wallet-b", "900")
    ],
    supplyAmount: "10000"
  });

  assert.equal(result.status, "bounded-sample");
  assert.equal(result.complete, false);
  assert.equal(result.sampleTokenAccounts, 3);
  assert.equal(result.sampledUniqueOwners, 2);
  assert.equal(result.largestHolderBps, 3000);
  assert.equal(result.topTenHolderBps, 3900);
  assert.equal(result.largestOver30Percent, false);
  assert.equal(result.topTenOver50Percent, false);
});

test("uses exact BigInt threshold comparisons beyond Number safe integer range", () => {
  const supply = "900719925474099312345";
  const result = assessBoundedHolderConcentration({
    mint: "mint-1",
    largestAccounts: [{ address: "ta-1" }],
    accountInfos: [tokenAccount("ta-1", "wallet-a", "270215977642229793704")],
    supplyAmount: supply
  });

  assert.equal(result.largestOver30Percent, true);
  assert.equal(result.complete, false);
});

test("rejects incomplete or misaligned owner-account responses", () => {
  assert.throws(() => assessBoundedHolderConcentration({
    mint: "mint-1",
    largestAccounts: [{ address: "ta-1" }, { address: "ta-2" }],
    accountInfos: [tokenAccount("ta-1", "wallet-a", "10")],
    supplyAmount: "100"
  }), /incomplete or malformed/);
});

test("rejects mint mismatch and malformed raw amounts", () => {
  assert.throws(() => assessBoundedHolderConcentration({
    mint: "mint-1",
    largestAccounts: [{ address: "ta-1" }],
    accountInfos: [tokenAccount("ta-1", "wallet-a", "10", "other-mint")],
    supplyAmount: "100"
  }), /incomplete or inconsistent/);

  assert.throws(() => assessBoundedHolderConcentration({
    mint: "mint-1",
    largestAccounts: [{ address: "ta-1" }],
    accountInfos: [tokenAccount("ta-1", "wallet-a", "1e3")],
    supplyAmount: "10000"
  }), /Invalid token-account raw amount/);
});

test("rejects sampled balances exceeding total supply", () => {
  assert.throws(() => assessBoundedHolderConcentration({
    mint: "mint-1",
    largestAccounts: [{ address: "ta-1" }],
    accountInfos: [tokenAccount("ta-1", "wallet-a", "101")],
    supplyAmount: "100"
  }), /exceeds mint supply/);
});
