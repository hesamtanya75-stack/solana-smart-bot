// Genuine (opaque) classic SPL evidence built through the real verifier with a mocked read-only RPC.
import assert from "node:assert/strict";
import accountEvidence from "../../solana-account-evidence.js";

function decode58(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const ch of value) n = n * 58n + BigInt(alphabet.indexOf(ch));
  const out = [];
  while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const ch of value) { if (ch !== "1") break; out.unshift(0); }
  return Uint8Array.from(out);
}

export async function classicEvidence({ wallet, mint, amount, slot = 100 }) {
  const token = new Uint8Array(165);
  token.set(decode58(mint), 0);
  token.set(decode58(wallet), 32);
  new DataView(token.buffer).setBigUint64(64, BigInt(amount), true);
  token[108] = 1;
  const mintBytes = new Uint8Array(82);
  mintBytes[45] = 1;
  const info = bytes => ({ owner: accountEvidence.TOKEN_PROGRAM_ID, executable: false, lamports: 1000000,
    data: [Buffer.from(bytes).toString("base64"), "base64"] });
  const result = await accountEvidence.fetchAndVerifyClassicSplAtaEvidence({
    wallet, mint, expectedAmount: amount,
    rpcRequest: async method => {
      assert.equal(method, "getMultipleAccounts");
      return { result: { context: { slot }, value: [info(token), info(mintBytes)] } };
    }
  });
  assert.equal(result.ok, true, result.reason);
  return result;
}
