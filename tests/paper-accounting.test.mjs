import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../app_final.html", import.meta.url), "utf8");
const match = html.match(/function paperAccounting\(paper\)\s*\{[\s\S]*?\n\}\nfunction renderP\(/);
assert.ok(match, "paperAccounting helper must exist in app_final.html");
const source = match[0].replace(/\nfunction renderP\($/, "");
const paperAccounting = vm.runInNewContext("(" + source + ")");

test("paper accounting reconciles cash, open value, equity and net PnL", () => {
  const stats = paperAccounting({
    balance: 97,
    trades: [
      { amount: 5, sold: true, saleValue: 10 },
      { amount: 5, sold: true, saleValue: 2 },
      { amount: 5, sold: false, tokens: 1, cur: 4, buy: 5 }
    ]
  });
  assert.equal(stats.cash, 97);
  assert.equal(stats.openValue, 4);
  assert.equal(stats.equity, 101);
  assert.equal(stats.initialCapital, 100);
  assert.equal(stats.realizedProfit, 5);
  assert.equal(stats.realizedLoss, 3);
  assert.equal(stats.realizedNet, 2);
  assert.equal(stats.unrealizedNet, -1);
  assert.equal(stats.netPnl, 1);
  assert.equal(stats.openCount, 1);
  assert.equal(stats.closedCount, 2);
  assert.equal(stats.wins, 1);
  assert.equal(stats.winRate, 50);
});

test("paper accounting handles empty and malformed trade data without NaN", () => {
  const stats = paperAccounting({ balance: "62.28", trades: [
    { sold: true, amount: 5, saleValue: "invalid" },
    { sold: false, amount: 5, tokens: 2, cur: "bad" }
  ] });
  for (const value of Object.values(stats)) {
    assert.equal(typeof value, "number");
    assert.ok(Number.isFinite(value));
  }
  assert.equal(stats.cash, 62.28);
  assert.equal(stats.openValue, 0);
  assert.equal(stats.closedCount, 1);
  assert.equal(stats.openCount, 1);
  assert.equal(stats.winRate, 0);
});
