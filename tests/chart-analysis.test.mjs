import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("../bot/worker.js", import.meta.url), "utf8");
const start = worker.indexOf("function ema(values, period)");
const end = worker.indexOf("\nconst today =", start);
assert.ok(start >= 0 && end > start, "chart analysis helpers must exist");
const source = worker.slice(start, end);
const api = vm.runInNewContext("(() => {\n" + source + "\nreturn { analyzeCandles };\n})()");

test("chart analysis calculates trend, RSI, MACD, VWAP and levels", () => {
  const candles = [];
  for (let i = 0; i < 60; i++) {
    const close = 1 + i * 0.01;
    candles.push([1700000000 + i * 300, close - 0.004, close + 0.01, close - 0.01, close, 100 + i]);
  }
  const a = api.analyzeCandles(candles);
  assert.equal(a.candles, 60);
  assert.equal(a.signal, "BUY");
  assert.ok(Number.isFinite(a.ema9));
  assert.ok(Number.isFinite(a.ema21));
  assert.ok(Number.isFinite(a.rsi));
  assert.ok(Number.isFinite(a.macdHist));
  assert.ok(Number.isFinite(a.vwap));
  assert.ok(a.resistance >= a.support);
});

test("chart analysis rejects insufficient or malformed candle history", () => {
  assert.throws(() => api.analyzeCandles([]), /minimum 30/);
  const bad = Array.from({ length: 40 }, (_, i) => [i, 0, 0, 0, 0, 0]);
  assert.throws(() => api.analyzeCandles(bad), /minimum 30/);
});
