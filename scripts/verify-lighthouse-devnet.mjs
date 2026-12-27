// Read-only devnet check: simulateTransaction only. No keys, no signing, no submission.
const RPC = "https://api.devnet.solana.com";
const LIGHTHOUSE = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
const SYSTEM = "11111111111111111111111111111111";
const USDC_DEVNET = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const ASSERTION_FAILED = 6001;
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function decode58(s) {
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(ALPHABET.indexOf(c));
  const out = [];
  while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of s) { if (c !== "1") break; out.unshift(0); }
  if (out.length !== 32) throw new Error("bad public key: " + s);
  return out;
}

async function rpc(method, params) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(RPC, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
    });
    if (res.status === 429 && attempt < 6) { await new Promise(r => setTimeout(r, 3000 * attempt)); continue; }
    const json = await res.json();
    if (json.error) throw new Error(method + ": " + json.error.message);
    return json.result;
  }
}

// Same 12 bytes that tx-guard.js accepts.
function assertionData(minimum) {
  const data = Buffer.alloc(12);
  data.set([9, 0, 2], 0);
  data.writeBigUInt64LE(minimum, 3);
  data[11] = 4;
  return data;
}

function transaction(feePayer, tokenAccount, minimum) {
  return Buffer.from([
    1, ...new Array(64).fill(0),
    1, 0, 2, 3,
    ...decode58(feePayer), ...decode58(tokenAccount), ...decode58(LIGHTHOUSE),
    ...new Array(32).fill(0),
    1, 2, 1, 1, 12, ...assertionData(minimum)
  ]).toString("base64");
}

// Takes a live token account and a funded fee payer from a recent USDC transaction.
// getTokenLargestAccounts is avoided because the public endpoint rate-limits it.
async function findAccounts() {
  const signatures = await rpc("getSignaturesForAddress", [USDC_DEVNET, { limit: 25 }]);
  for (const { signature, err } of signatures) {
    if (err) continue;
    await new Promise(r => setTimeout(r, 1000));
    const tx = await rpc("getTransaction", [signature, { encoding: "json", maxSupportedTransactionVersion: 0 }]);
    const balance = tx?.meta?.postTokenBalances?.find(b => b.mint === USDC_DEVNET);
    if (!balance) continue;
    const keys = [
      ...tx.transaction.message.accountKeys,
      ...(tx.meta.loadedAddresses?.writable ?? []),
      ...(tx.meta.loadedAddresses?.readonly ?? [])
    ];
    const feePayer = keys[0];
    const tokenAccount = keys[balance.accountIndex];
    const payer = await rpc("getAccountInfo", [feePayer, { encoding: "base64" }]);
    const token = await rpc("getAccountInfo", [tokenAccount, { encoding: "base64" }]);
    if (payer.value?.owner === SYSTEM && payer.value.lamports > 1_000_000 && token.value) {
      return { tokenAccount, feePayer };
    }
  }
  throw new Error("no suitable devnet token account found");
}

async function simulate(feePayer, tokenAccount, minimum) {
  const { value } = await rpc("simulateTransaction", [
    transaction(feePayer, tokenAccount, minimum),
    { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true }
  ]);
  return value;
}

const { tokenAccount, feePayer } = await findAccounts();
const balance = BigInt((await rpc("getTokenAccountBalance", [tokenAccount])).value.amount);
console.log({ tokenAccount, balance: String(balance) });

const pass = await simulate(feePayer, tokenAccount, balance);
console.log("threshold = balance:", JSON.stringify(pass.err), pass.logs);
const fail = await simulate(feePayer, tokenAccount, balance + 1n);
console.log("threshold = balance + 1:", JSON.stringify(fail.err), fail.logs);

const passed = pass.err === null &&
  fail.err?.InstructionError?.[0] === 0 &&
  fail.err.InstructionError[1]?.Custom === ASSERTION_FAILED;
console.log(passed ? "LIGHTHOUSE_DEVNET_CHECK=PASS" : "LIGHTHOUSE_DEVNET_CHECK=FAIL");
process.exitCode = passed ? 0 : 1;
