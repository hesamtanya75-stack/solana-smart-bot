// Read-only: captures PoolState, AmmConfig and both vaults before and after ONE transaction.
import { createHash } from "node:crypto";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

const CPMM = "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C";
const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function b58(buf) {
  let n = BigInt("0x" + (buf.toString("hex") || "0")), s = "";
  while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b !== 0) break; s = "1" + s; }
  return s;
}

export async function capture({ rpc, pool, sleep, timeoutMs = 25 * 60000, pollMs = 5000, now = Date.now }) {
  const opts = { commitment: "finalized", encoding: "base64" };
  const first = await rpc("getAccountInfo", [pool, opts]);
  if (!first.value || first.value.owner !== CPMM) throw new Error("Not a CPMM pool");
  const p = Buffer.from(first.value.data[0], "base64");
  if (p.length !== 637) throw new Error("Unexpected PoolState length");
  const key = (o) => b58(p.subarray(o, o + 32));
  const keys = [pool, key(8), key(72), key(104)]; // pool, config, vault0, vault1
  const names = ["poolState", "ammConfig", "vault0", "vault1"];

  const snap = async () => {
    const r = await rpc("getMultipleAccounts", [keys, opts]);
    const accounts = r.value.map((a, i) => {
      if (!a) throw new Error("Missing " + names[i]);
      const okOwner = i < 2 ? a.owner === CPMM : TOKEN_PROGRAMS.includes(a.owner);
      if (!okOwner) throw new Error("Wrong owner: " + names[i]);
      const raw = Buffer.from(a.data[0], "base64");
      return { name: names[i], pubkey: keys[i], owner: a.owner, base64: a.data[0],
        sha256: createHash("sha256").update(raw).digest("hex") };
    });
    return { slot: r.context.slot, accounts };
  };
  const changed = (a, b) => [0, 2, 3].some((i) => a.accounts[i].sha256 !== b.accounts[i].sha256);
  const amount = (s, i) => Buffer.from(s.accounts[i].base64, "base64").readBigUInt64LE(64);

  const end = now() + timeoutMs;
  let before = await snap();
  console.log("Watching pool from slot", before.slot);
  while (now() < end) {
    await sleep(pollMs);
    const after = await snap();
    if (!changed(before, after)) { before = after; continue; }
    await sleep(pollMs);
    const found = new Set();
    for (const i of [0, 2, 3]) {
      const sigs = await rpc("getSignaturesForAddress", [keys[i], { limit: 1000, commitment: "finalized" }]);
      if (sigs.length === 1000 && sigs.at(-1).slot > before.slot) throw new Error("Pool too busy");
      for (const s of sigs) if (!s.err && s.slot > before.slot && s.slot <= after.slot) found.add(s.signature);
    }
    if (found.size === 1 && before.accounts[1].sha256 === after.accounts[1].sha256) {
      const [signature] = found;
      const tx = await rpc("getTransaction", [signature, { commitment: "finalized", encoding: "json", maxSupportedTransactionVersion: 0 }]);
      if (!tx || tx.meta.err) throw new Error("Transaction unavailable or failed");
      const all = [...tx.transaction.message.accountKeys,
        ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])];
      // Cross-check: transaction pre/post vault balances must equal the snapshot bytes.
      const match = [2, 3].every((i) => {
        const at = (list) => list.find((b) => all[b.accountIndex] === keys[i])?.uiTokenAmount.amount;
        return at(tx.meta.preTokenBalances) === String(amount(before, i)) &&
               at(tx.meta.postTokenBalances) === String(amount(after, i));
      });
      if (match) return { status: "CAPTURED", signature, transactionSlot: tx.slot, before, after,
        transaction: tx, executionApproval: "BLOCKED" };
    }
    console.log(`Rejected window (${found.size} transactions); retrying`);
    before = await snap();
  }
  throw new Error("Timeout: no single-transaction window captured");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
  const pool = readFileSync(process.argv[2] || "capture-request.txt", "utf8").trim().split(/\s+/)[0];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rpc = async (method, params) => {
    for (let t = 1; ; t++) {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      if (res.status === 429 && t < 6) { await sleep(3000 * t); continue; }
      const j = await res.json();
      if (j.error) throw new Error(method + ": " + j.error.message);
      return j.result;
    }
  };
  const out = await capture({ rpc, pool, sleep });
  writeFileSync("cpmm-capture.json", JSON.stringify(out, null, 2));
  console.log("CAPTURED", out.signature);
}
