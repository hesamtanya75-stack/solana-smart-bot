import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("../bot/worker.js", import.meta.url), "utf8");
const start = worker.indexOf("function ema(values, period)");
const end = worker.indexOf("\nconst today =", start);
assert.ok(start >= 0 && end > start, "chart analysis helpers must exist");
const source = worker.slice(start, end);
const api = vm.runInNewContext("(() => {\n" + source + "\nreturn { analyzeCandles, rsiWilder };\n})()");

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
  assert.ok(a.rsi >= 0 && a.rsi <= 100);
  assert.ok(Number.isFinite(a.macdHist));
  assert.ok(Number.isFinite(a.vwap));
  assert.ok(a.resistance >= a.support);
});

test("chart analysis rejects insufficient or malformed candle history", () => {
  assert.throws(() => api.analyzeCandles([]), /minimum 30/);
  const bad = Array.from({ length: 40 }, (_, i) => [i, 0, 0, 0, 0, 0]);
  assert.throws(() => api.analyzeCandles(bad), /minimum 30/);
});

test("RSI uses Wilder smoothing and handles flat, rising and falling series", () => {
  const flat = Array(20).fill(5);
  assert.equal(api.rsiWilder(flat, 14), 50);
  const rising = Array.from({ length: 20 }, (_, i) => i + 1);
  assert.equal(api.rsiWilder(rising, 14), 100);
  const falling = Array.from({ length: 20 }, (_, i) => 20 - i);
  assert.equal(api.rsiWilder(falling, 14), 0);
  assert.equal(api.rsiWilder([1, 2, 3], 14), null);
});

test("VWAP and support/resistance use the latest 20 candles only", () => {
  const candles = [];
  for (let i = 0; i < 40; i++) {
    const close = i < 20 ? 10 : 20;
    candles.push([1700000000 + i * 300, close, close + 1, close - 1, close, 10]);
  }
  const a = api.analyzeCandles(candles);
  assert.ok(a.vwap > 19 && a.vwap < 21);
  assert.ok(a.support >= 19);
  assert.ok(a.resistance <= 21);
});

test("chart analysis rejects invalid OHLC candle geometry", () => {
  const bad = Array.from({ length: 40 }, (_, i) => [1700000000 + i * 300, 10, 9, 8, 10, 1]);
  assert.throws(() => api.analyzeCandles(bad), /minimum 30/);
});
