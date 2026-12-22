import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const tokenPolicy = require("../token-2022-extension-policy.js");
const swapPolicy = require("../swap-amount-policy.js");

const U64_MAX = 18446744073709551615n;

function verifiedConfig({ olderBps = 100, olderMax = 1000n, newerBps = 300, newerMax = 1000n } = {}) {
  const value = new Uint8Array(108);
  const view = new DataView(value.buffer);
  view.setBigUint64(72, 0n, true);
  view.setBigUint64(80, olderMax, true);
  view.setUint16(88, olderBps, true);
  view.setBigUint64(90, 10n, true);
  view.setBigUint64(98, newerMax, true);
  view.setUint16(106, newerBps, true);

  const raw = new Uint8Array(170 + value.length);
  raw[165] = 1;
  raw[166] = 1;
  raw[168] = value.length & 255;
  raw[169] = value.length >>> 8;
  raw.set(value, 170);
  const decoded = tokenPolicy.decodeToken2022Account({
    owner: tokenPolicy.TOKEN_2022_PROGRAM_ID,
    data: raw,
    kind: "mint"
  });
  assert.equal(decoded.ok, true, decoded.reason);
  return decoded.transferFeeConfig;
}

test("Token-2022 fee reference vectors: ceil rounding matches SPL fee semantics", () => {
  const config = verifiedConfig();
  const vectors = [
    { amount: "1", epoch: "10", fee: "1", net: "0" },
    { amount: "10001", epoch: "0", fee: "101", net: "9900" },
    { amount: "10001", epoch: "10", fee: "301", net: "9700" }
  ];
  for (const vector of vectors) {
    const result = tokenPolicy.calculateTransferFee({
      amount: vector.amount, epoch: vector.epoch, config
    });
    assert.equal(result.ok, true, result.reason);
    assert.equal(result.feeAmount, vector.fee);
    assert.equal(result.netAmount, vector.net);
  }
});

test("Token-2022 fee reference vectors: maximum fee cap is applied after rounding", () => {
  const config = verifiedConfig({ newerBps: 300, newerMax: 1000n });
  const result = tokenPolicy.calculateTransferFee({
    amount: "1000000", epoch: "10", config
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.feeAmount, "1000");
  assert.equal(result.netAmount, "999000");
});

test("Token-2022 fee schedule switches at the configured epoch boundary", () => {
  const config = verifiedConfig();
  const before = tokenPolicy.calculateTransferFee({ amount: "10000", epoch: "9", config });
  const at = tokenPolicy.calculateTransferFee({ amount: "10000", epoch: "10", config });
  assert.equal(before.feeAmount, "100");
  assert.equal(at.feeAmount, "300");
  assert.equal(before.appliedEpoch, "0");
  assert.equal(at.appliedEpoch, "10");
});

test("Token-2022 fee calculation rejects u64 overflow and invalid basis points", () => {
  const config = verifiedConfig();
  assert.equal(tokenPolicy.calculateTransferFee({
    amount: (U64_MAX + 1n).toString(), epoch: "10", config
  }).ok, false);
  assert.equal(verifiedConfig({ newerBps: 10001 }).ok, undefined);
});

test("swap net-output gate compares the fee-deducted amount, not gross", () => {
  const config = verifiedConfig();
  const fee = tokenPolicy.calculateTransferFee({ amount: "10000", epoch: "10", config });
  assert.equal(fee.netAmount, "9700");
  const passes = swapPolicy.validateToken2022NetOutputAmount({
    grossAmount: "10000", epoch: "10", transferFeeConfig: config, minOutAmount: "9700"
  });
  const fails = swapPolicy.validateToken2022NetOutputAmount({
    grossAmount: "10000", epoch: "10", transferFeeConfig: config, minOutAmount: "9701"
  });
  assert.equal(passes.ok, true, passes.reason);
  assert.equal(fails.ok, false);
  assert.match(fails.reason, /net output after transfer fee/);
});
