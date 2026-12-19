import test from "node:test";
import assert from "node:assert/strict";
import { resolveLiveOrderBudgetPolicy } from "../live-order-budget-policy.js";

const validEnv = () => ({
  LIVE_ORDER_MAX_ORDER_LAMPORTS: "100000000",
  LIVE_ORDER_MAX_DAILY_LAMPORTS: "500000000",
  LIVE_ORDER_MAX_FEE_LAMPORTS: "2000000",
  LIVE_ORDER_MAX_OPEN_POSITIONS: "3"
});

test("resolves a complete server-controlled budget policy without defaults", () => {
  const policy = resolveLiveOrderBudgetPolicy(validEnv());
  assert.deepEqual(policy, {
    maxOrderLamports: "100000000",
    maxDailyLamports: "500000000",
    maxFeeLamports: "2000000",
    maxOpenPositions: 3
  });
  assert.equal(Object.isFrozen(policy), true);
});

test("fails closed when any required policy field is absent", () => {
  for (const key of Object.keys(validEnv())) {
    const env = validEnv();
    delete env[key];
    assert.equal(resolveLiveOrderBudgetPolicy(env), null, key);
  }
});

test("rejects malformed, zero, signed, fractional, and overlong atomic values", () => {
  for (const value of ["0", "01", "-1", "+1", "1.5", "1e6", "x", "1".repeat(41)]) {
    const env = validEnv();
    env.LIVE_ORDER_MAX_FEE_LAMPORTS = value;
    assert.equal(resolveLiveOrderBudgetPolicy(env), null, value);
  }
});

test("rejects fee ceiling above per-order cap", () => {
  const env = validEnv();
  env.LIVE_ORDER_MAX_FEE_LAMPORTS = "100000001";
  assert.equal(resolveLiveOrderBudgetPolicy(env), null);
});

test("rejects daily cap below per-order cap", () => {
  const env = validEnv();
  env.LIVE_ORDER_MAX_DAILY_LAMPORTS = "99999999";
  assert.equal(resolveLiveOrderBudgetPolicy(env), null);
});

test("rejects invalid or excessive open-position limits", () => {
  for (const value of ["0", "01", "-1", "1.5", "101", "1000", "x"]) {
    const env = validEnv();
    env.LIVE_ORDER_MAX_OPEN_POSITIONS = value;
    assert.equal(resolveLiveOrderBudgetPolicy(env), null, value);
  }
});

test("rejects non-object environment input", () => {
  assert.equal(resolveLiveOrderBudgetPolicy(null), null);
  assert.equal(resolveLiveOrderBudgetPolicy([]), null);
});
