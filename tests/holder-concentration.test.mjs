import test from "node:test";
import assert from "node:assert/strict";
import { assessBoundedHolderConcentration } from "../holder-concentration.mjs";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

function tokenAccount(address, owner, amount, mint = "mint-1", decimals = 2, programId = TOKEN_PROGRAM) {
  return {
    owner: programId,
    data: { parsed: { info: { mint, owner, tokenAmount: { amount, decimals } } } }
  };
}

function largest(address, amount, decimals = 2) {
  return { address, amount, decimals };
}

function assess(largestAccounts, accountInfos, supplyAmount = "10000", supplyDecimals = 2, tokenProgramId = TOKEN_PROGRAM) {
  return assessBoundedHolderConcentration({
    mint: "mint-1",
    largestAccounts,
    accountInfos,
    supplyAmount,
    supplyDecimals,
    tokenProgramId
  });
}

test("aggregates multiple sampled token accounts by wallet owner using exact integers", () => {
  const result = assess(
    [largest("ta-1", "1800"), largest("ta-2", "1200"), largest("ta-3", "900")],
    [
      tokenAccount("ta-1", "wallet-a", "1800"),
      tokenAccount("ta-2", "wallet-a", "1200"),
      tokenAccount("ta-3", "wallet-b", "900")
    ]
  );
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
  const result = assess(
    [largest("ta-1", "270215977642229793704")],
    [tokenAccount("ta-1", "wallet-a", "270215977642229793704")],
    "900719925474099312345"
  );
  assert.equal(result.largestOver30Percent, true);
  assert.equal(result.complete, false);
});

test("rejects incomplete or misaligned owner-account responses", () => {
  assert.throws(() => assess(
    [largest("ta-1", "10"), largest("ta-2", "10")],
    [tokenAccount("ta-1", "wallet-a", "10")],
    "100"
  ), /incomplete or malformed/);
});

test("rejects mint mismatch and malformed raw amounts", () => {
  assert.throws(() => assess(
    [largest("ta-1", "10")],
    [tokenAccount("ta-1", "wallet-a", "10", "other-mint")],
    "100"
  ), /incomplete or inconsistent/);

  assert.throws(() => assess(
    [largest("ta-1", "1e3")],
    [tokenAccount("ta-1", "wallet-a", "1e3")],
    "10000"
  ), /Invalid token-account raw amount/);
});

test("rejects mismatched amount, decimals, token program, and duplicate addresses", () => {
  assert.throws(() => assess(
    [largest("ta-1", "11")],
    [tokenAccount("ta-1", "wallet-a", "10")],
    "100"
  ), /does not match parsed/);

  assert.throws(() => assess(
    [largest("ta-1", "10", 3)],
    [tokenAccount("ta-1", "wallet-a", "10", "mint-1", 3)],
    "100",
    2
  ), /decimals do not match/);

  const wrongProgram = tokenAccount("ta-1", "wallet-a", "10");
  wrongProgram.owner = "unexpected-program";
  assert.throws(() => assess(
    [largest("ta-1", "10")], [wrongProgram], "100"
  ), /incomplete or inconsistent/);

  assert.throws(() => assess(
    [largest("ta-1", "10"), largest("ta-1", "10")],
    [tokenAccount("ta-1", "wallet-a", "10"), tokenAccount("ta-1", "wallet-a", "10")],
    "100"
  ), /incomplete or inconsistent/);
});

test("allows only the canonical SPL Token and Token-2022 program IDs", () => {
  assert.throws(() => assess(
    [largest("ta-1", "10")],
    [tokenAccount("ta-1", "wallet-a", "10", "mint-1", 2, "unknown-program")],
    "100",
    2,
    "unknown-program"
  ), /not an approved SPL Token program/);

  const token2022 = assess(
    [largest("ta-1", "10")],
    [tokenAccount("ta-1", "wallet-a", "10", "mint-1", 2, TOKEN_2022_PROGRAM)],
    "100",
    2,
    TOKEN_2022_PROGRAM
  );
  assert.equal(token2022.complete, false);
  assert.equal(token2022.status, "bounded-sample");
});

test("accepts zero-balance sampled token accounts without inventing concentration", () => {
  const result = assess(
    [largest("ta-zero", "0")],
    [tokenAccount("ta-zero", "wallet-zero", "0")],
    "100"
  );
  assert.equal(result.largestHolderBps, 0);
  assert.equal(result.topTenHolderBps, 0);
  assert.equal(result.largestOver30Percent, false);
  assert.equal(result.topTenOver50Percent, false);
  assert.equal(result.complete, false);
});

test("rejects sampled balances exceeding total supply", () => {
  assert.throws(() => assess(
    [largest("ta-1", "101")],
    [tokenAccount("ta-1", "wallet-a", "101")],
    "100"
  ), /exceeds mint supply/);
});

test("uses strict greater-than semantics at exact 30 and 50 percent thresholds", () => {
  const largestBoundary = assess(
    [largest("ta-1", "3000")],
    [tokenAccount("ta-1", "wallet-a", "3000")],
    "10000"
  );
  assert.equal(largestBoundary.largestOver30Percent, false);

  const ten = Array.from({ length: 10 }, (_, i) => largest("ta-" + i, "500"));
  const infos = Array.from({ length: 10 }, (_, i) => tokenAccount("ta-" + i, "wallet-" + i, "500"));
  const topTenBoundary = assess(ten, infos, "10000");
  assert.equal(topTenBoundary.topTenOver50Percent, false);
});
