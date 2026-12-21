import test from "node:test";
import assert from "node:assert/strict";
import evidence from "../solana-account-evidence.js";

const WALLET = "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy";
const MINT = "So11111111111111111111111111111111111111112";
const TOKEN = evidence.TOKEN_PROGRAM_ID;
function keyBytes(s) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n; for (const c of s) n = n * 58n + BigInt(alphabet.indexOf(c));
  let h = n.toString(16); if (h.length % 2) h = "0" + h;
  const body = h === "00" ? [] : h.match(/.{2}/g).map(x => parseInt(x, 16));
  let z = 0; while (z < s.length && s[z] === "1") z++;
  const out = new Uint8Array(z + body.length); out.set(body, z); return out;
}
function accountInfo(owner, bytes) {
  return { owner, executable: false, lamports: 2039280, data: [Buffer.from(bytes).toString("base64"), "base64"] };
}
async function fixture(amount = 42n) {
  const ata = await evidence.deriveAssociatedTokenAddress(WALLET, MINT);
  const token = new Uint8Array(165);
  token.set(keyBytes(MINT), 0); token.set(keyBytes(WALLET), 32);
  new DataView(token.buffer).setBigUint64(64, amount, true); token[108] = 1;
  const mint = new Uint8Array(82); mint[45] = 1;
  return { wallet: WALLET, mint: MINT, tokenAccountAddress: ata,
    tokenAccountInfo: accountInfo(TOKEN, token), mintAccountInfo: accountInfo(TOKEN, mint), expectedAmount: amount.toString() };
}

test("derives deterministic classic SPL associated token address", async () => {
  assert.equal(await evidence.deriveAssociatedTokenAddress(WALLET, MINT), "EZjHMWmqMwdNkqzdE5x9RSRSDsmn3YtbvNbfXQoUMPVg");
});
test("validates classic SPL ATA, wallet authority, mint, program owner and exact amount", async () => {
  const result = await evidence.verifyClassicSplAtaEvidence(await fixture());
  assert.equal(result.ok, true, result.reason); assert.equal(result.amount, "42");
});
test("rejects ATA address not derived from the supplied wallet and mint", async () => {
  const input = await fixture(); input.tokenAccountAddress = WALLET;
  const result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /associated token address/);
});
test("rejects token account with mismatched mint", async () => {
  const input = await fixture(); input.tokenAccountInfo.data = [Buffer.from(new Uint8Array(165)).toString("base64"), "base64"];
  const result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /mint does not match/);
});
test("rejects token account with mismatched wallet authority", async () => {
  const input = await fixture(); const bytes = Buffer.from(input.tokenAccountInfo.data[0], "base64"); bytes.fill(9, 32, 64);
  input.tokenAccountInfo.data = [bytes.toString("base64"), "base64"];
  const result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /authority does not match/);
});
test("rejects token amount mismatch and non-canonical expected amount", async () => {
  const input = await fixture(); input.expectedAmount = "41";
  let result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /amount does not match/);
  input.expectedAmount = "042"; result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /canonical u64/);
});
test("rejects wrong token program owner and wrong mint program owner", async () => {
  const input = await fixture(); input.tokenAccountInfo.owner = WALLET;
  let result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /token account program owner/);
  input.tokenAccountInfo.owner = TOKEN; input.mintAccountInfo.owner = WALLET;
  result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /mint program owner/);
});
test("rejects frozen or uninitialized token accounts and uninitialized mints", async () => {
  const input = await fixture(); let bytes = Buffer.from(input.tokenAccountInfo.data[0], "base64"); bytes[108] = 2;
  input.tokenAccountInfo.data = [bytes.toString("base64"), "base64"];
  let result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /initialized and unfrozen/);
  const fresh = await fixture(); input.tokenAccountInfo = fresh.tokenAccountInfo;
  bytes = Buffer.from(input.mintAccountInfo.data[0], "base64"); bytes[45] = 0;
  input.mintAccountInfo.data = [bytes.toString("base64"), "base64"];
  result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /mint is not initialized/);
});
test("rejects malformed RPC account data and unsupported Token-2022", async () => {
  const input = await fixture(); input.tokenAccountInfo.data = ["AA==", "base64"];
  let result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /data length is unsupported/);
  input.tokenProgramId = WALLET; result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /only the classic SPL Token Program/);
});
test("rejects invalid COption tags", async () => {
  const input = await fixture(); const bytes = Buffer.from(input.tokenAccountInfo.data[0], "base64"); bytes[72] = 2;
  input.tokenAccountInfo.data = [bytes.toString("base64"), "base64"];
  const result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /delegate option tag/);
});

test("fetches ATA and mint together at confirmed commitment and validates the RPC snapshot", async () => {
  const input = await fixture();
  let called;
  const result = await evidence.fetchAndVerifyClassicSplAtaEvidence({
    wallet: WALLET, mint: MINT, expectedAmount: "42",
    rpcRequest: async (method, params) => {
      called = { method, params };
      return { result: { context: { slot: 123456 }, value: [input.tokenAccountInfo, input.mintAccountInfo] } };
    }
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.slot, 123456);
  assert.equal(result.commitment, "confirmed");
  assert.equal(called.method, "getMultipleAccounts");
  assert.deepEqual(called.params, [[input.tokenAccountAddress, MINT], { encoding: "base64", commitment: "confirmed" }]);
});
test("fails closed when RPC omits either account or its context slot", async () => {
  const missing = await evidence.fetchAndVerifyClassicSplAtaEvidence({
    wallet: WALLET, mint: MINT, expectedAmount: "42",
    rpcRequest: async () => ({ result: { context: { slot: 10 }, value: [null, null] } })
  });
  assert.equal(missing.ok, false); assert.match(missing.reason, /both ATA and mint/);
  const noSlot = await evidence.fetchAndVerifyClassicSplAtaEvidence({
    wallet: WALLET, mint: MINT, expectedAmount: "42",
    rpcRequest: async () => ({ result: { context: {}, value: [{}, {}] } })
  });
  assert.equal(noSlot.ok, false); assert.match(noSlot.reason, /context slot/);
});
test("fails closed when RPC transport is absent or rejects", async () => {
  const absent = await evidence.fetchAndVerifyClassicSplAtaEvidence({ wallet: WALLET, mint: MINT, expectedAmount: "42" });
  assert.equal(absent.ok, false); assert.match(absent.reason, /RPC request function/);
  const failed = await evidence.fetchAndVerifyClassicSplAtaEvidence({
    wallet: WALLET, mint: MINT, expectedAmount: "42",
    rpcRequest: async () => { throw new Error("provider unavailable"); }
  });
  assert.equal(failed.ok, false); assert.equal(failed.reason, "provider unavailable");
});
