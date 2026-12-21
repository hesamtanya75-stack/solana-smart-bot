import test from "node:test";
import assert from "node:assert/strict";
import policy from "../swap-amount-policy.js";

const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const wallet = "11111111111111111111111111111111";
const mint = "So11111111111111111111111111111111111111112";
const ata = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
function evidence(amount, slot = 100) {
  return { ok: true, source: "solana-json-rpc", commitment: "confirmed",
    tokenProgramId: TOKEN_PROGRAM_ID, wallet, mint, derivedAta: ata, amount, slot };
}

test("pre-sign accepts confirmed source balance equal to Jupiter inAmount", () => {
  const result = policy.validatePreSignInputAmount({ evidence: evidence("500"), wallet, mint, inAmount: "500" });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.availableAmount, "500");
});
test("pre-sign accepts source balance greater than Jupiter inAmount", () => {
  const result = policy.validatePreSignInputAmount({ evidence: evidence("501"), wallet, mint, inAmount: "500" });
  assert.equal(result.ok, true, result.reason);
});
test("pre-sign rejects source balance below Jupiter inAmount", () => {
  const result = policy.validatePreSignInputAmount({ evidence: evidence("499"), wallet, mint, inAmount: "500" });
  assert.equal(result.ok, false);
  assert.match(result.reason, /below Jupiter inAmount/);
});
test("pre-sign rejects missing or failed evidence", () => {
  assert.equal(policy.validatePreSignInputAmount({ wallet, mint, inAmount: "1" }).ok, false);
  assert.equal(policy.validatePreSignInputAmount({ evidence: { ...evidence("10"), ok: false }, wallet, mint, inAmount: "1" }).ok, false);
});
test("pre-sign rejects wallet and mint identity mismatches", () => {
  assert.equal(policy.validatePreSignInputAmount({ evidence: evidence("10"), wallet: mint, mint, inAmount: "1" }).ok, false);
  assert.equal(policy.validatePreSignInputAmount({ evidence: evidence("10"), wallet, mint: wallet, inAmount: "1" }).ok, false);
});
test("pre-sign rejects malformed and out-of-range u64 amounts", () => {
  for (const inAmount of ["01", "-1", "1.0", "18446744073709551616"]) {
    assert.equal(policy.validatePreSignInputAmount({ evidence: evidence("10"), wallet, mint, inAmount }).ok, false);
  }
});
test("pre-sign rejects evidence without confirmed RPC provenance or valid slot", () => {
  assert.equal(policy.validatePreSignInputAmount({ evidence: { ...evidence("10"), commitment: "processed" }, wallet, mint, inAmount: "1" }).ok, false);
  assert.equal(policy.validatePreSignInputAmount({ evidence: { ...evidence("10"), slot: 0 }, wallet, mint, inAmount: "1" }).ok, false);
});
test("post-swap accepts balance delta meeting minOutAmount", () => {
  const result = policy.validatePostSwapOutputAmount({ before: evidence("100", 10), after: evidence("150", 11), minOutAmount: "50" });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.receivedAmount, "50");
});
test("post-swap accepts balance delta above minOutAmount", () => {
  const result = policy.validatePostSwapOutputAmount({ before: evidence("100", 10), after: evidence("170", 11), minOutAmount: "50" });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.receivedAmount, "70");
});
test("post-swap rejects balance delta below minOutAmount", () => {
  const result = policy.validatePostSwapOutputAmount({ before: evidence("100", 10), after: evidence("149", 11), minOutAmount: "50" });
  assert.equal(result.ok, false);
  assert.match(result.reason, /below Jupiter minOutAmount/);
});
test("post-swap rejects missing minimum output amount", () => {
  assert.equal(policy.validatePostSwapOutputAmount({ before: evidence("100", 10), after: evidence("200", 11) }).ok, false);
});
test("post-swap rejects stale slots, changed identity, and decreasing balances", () => {
  assert.equal(policy.validatePostSwapOutputAmount({ before: evidence("100", 10), after: evidence("150", 10), minOutAmount: "1" }).ok, false);
  assert.equal(policy.validatePostSwapOutputAmount({ before: evidence("100", 10), after: { ...evidence("150", 11), mint: wallet }, minOutAmount: "1" }).ok, false);
  assert.equal(policy.validatePostSwapOutputAmount({ before: evidence("100", 10), after: evidence("99", 11), minOutAmount: "1" }).ok, false);
});
test("post-swap rejects unsupported token program and hostile evidence without throwing", () => {
  assert.equal(policy.validatePostSwapOutputAmount({ before: evidence("100", 10), after: { ...evidence("150", 11), tokenProgramId: wallet }, minOutAmount: "1" }).ok, false);
  assert.equal(policy.validatePostSwapOutputAmount(null).ok, false);
});
