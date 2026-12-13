// live-trading.js — real Jupiter swaps, mirroring the paper strategy.
// OFF unless the Cloudflare secret LIVE_TRADING === "on".
// Secrets (set in Cloudflare, never in GitHub): LIVE_WALLET_KEY (base58 64-byte secret key of a NEW dedicated wallet),
// LIVE_TRADING ("on"), optional JUPITER_API_KEY.

const SOL_MINT = "So11111111111111111111111111111111111111112";
const JUP = "https://api.jup.ag/swap/v1"; // verify against current Jupiter docs
const LIVE = {
  BUY_LAMPORTS: 10_000_000,        // 0.01 SOL per buy
  MIN_RESERVE_LAMPORTS: 20_000_000, // always keep 0.02 SOL for fees
  MAX_BUYS_PER_DAY: 5,
  MAX_OPEN: 3,
  MAX_CONSECUTIVE_LOSSES: 3,       // then bot halts buying
  SLIPPAGE_BPS: 300,               // 3%
  MAX_PRICE_IMPACT: 0.05,          // 5%
  MAX_PRIORITY_LAMPORTS: 1_000_000
};

// Own minimal RPC client (uses the same ALCHEMY_API_KEY secret as worker.js).
async function rpcRef(method, params, env) {
  const key = String(env.ALCHEMY_API_KEY || "").trim();
  if (!key) throw new Error("ALCHEMY_API_KEY missing");
  const url = /^https:\/\//i.test(key) ? key : "https://solana-mainnet.g.alchemy.com/v2/" + key;
  const r = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(8000)
  });
  if (!r.ok) throw new Error("RPC HTTP " + r.status);
  const d = await r.json();
  if (d.error) throw new Error(d.error.message || "RPC error");
  return d.result;
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58decode(str) {
  const bytes = [];
  for (const c of str) {
    const v = B58.indexOf(c);
    if (v < 0) throw new Error("bad base58");
    let carry = v;
    for (let i = 0; i < bytes.length; i++) { carry += bytes[i] * 58; bytes[i] = carry & 255; carry >>= 8; }
    while (carry) { bytes.push(carry & 255); carry >>= 8; }
  }
  for (let i = 0; i < str.length && str[i] === "1"; i++) bytes.push(0);
  return Uint8Array.from(bytes.reverse());
}
function b58encode(buf) {
  const digits = [];
  for (const b of buf) {
    let carry = b;
    for (let i = 0; i < digits.length; i++) { carry += digits[i] << 8; digits[i] = carry % 58; carry = (carry / 58) | 0; }
    while (carry) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }
  let out = "";
  for (let i = 0; i < buf.length && buf[i] === 0; i++) out += "1";
  for (let i = digits.length - 1; i >= 0; i--) out += B58[digits[i]];
  return out;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function loadWallet(env) {
  const raw = b58decode(String(env.LIVE_WALLET_KEY || "").trim());
  if (raw.length !== 64) throw new Error("LIVE_WALLET_KEY must be a 64-byte base58 secret key");
  const pkcs8 = new Uint8Array(48);
  pkcs8.set([0x30,0x2e,0x02,0x01,0x00,0x30,0x05,0x06,0x03,0x2b,0x65,0x70,0x04,0x22,0x04,0x20]);
  pkcs8.set(raw.slice(0, 32), 16);
  const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
  return { key, address: b58encode(raw.slice(32)) };
}

// Signs only if OUR wallet is the fee payer (first account) of the transaction.
async function signAndEncode(txB64, wallet) {
  const tx = Uint8Array.from(atob(txB64), c => c.charCodeAt(0));
  const n = tx[0];
  if (n >= 128 || n < 1) throw new Error("unexpected signature count");
  const msgStart = 1 + 64 * n;
  const msg = tx.slice(msgStart);
  let o = 0;
  if (msg[0] & 0x80) o += 1;        // versioned message prefix
  o += 3;                           // header
  if (msg[o] >= 128) throw new Error("unexpected account count");
  o += 1;                           // compact-u16 account count
  const feePayer = b58encode(msg.slice(o, o + 32));
  if (feePayer !== wallet.address) throw new Error("fee payer mismatch; refusing to sign");
  const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", wallet.key, msg));
  tx.set(sig, 1);
  let s = "";
  for (const b of tx) s += String.fromCharCode(b);
  return btoa(s);
}

async function confirmSig(sig, env) {
  for (let i = 0; i < 15; i++) {
    await sleep(2000);
    const r = await rpcRef("getSignatureStatuses", [[sig], { searchTransactionHistory: true }], env);
    const s = r?.value?.[0];
    if (s) {
      if (s.err) return "failed";
      if (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized") return "confirmed";
    }
  }
  return "unconfirmed";
}

function jupHeaders(env) {
  const h = { "Accept": "application/json", "Content-Type": "application/json" };
  if (env.JUPITER_API_KEY) h["x-api-key"] = String(env.JUPITER_API_KEY).trim();
  return h;
}

async function jupSwap(env, wallet, inputMint, outputMint, amount) {
  const qUrl = JUP + "/quote?inputMint=" + inputMint + "&outputMint=" + outputMint +
    "&amount=" + amount + "&slippageBps=" + LIVE.SLIPPAGE_BPS + "&restrictIntermediateTokens=true";
  const q = await fetch(qUrl, { headers: jupHeaders(env), signal: AbortSignal.timeout(10000) });
  if (!q.ok) throw new Error("Jupiter quote HTTP " + q.status);
  const quote = await q.json();
  if (Number(quote.priceImpactPct || 0) > LIVE.MAX_PRICE_IMPACT) throw new Error("price impact too high");
  const s = await fetch(JUP + "/swap", {
    method: "POST", headers: jupHeaders(env), signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      quoteResponse: quote, userPublicKey: wallet.address, dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: LIVE.MAX_PRIORITY_LAMPORTS, priorityLevel: "high" } }
    })
  });
  if (!s.ok) throw new Error("Jupiter swap HTTP " + s.status);
  const { swapTransaction } = await s.json();
  if (!swapTransaction) throw new Error("Jupiter returned no transaction");
  const signed = await signAndEncode(swapTransaction, wallet);
  const sig = await rpcRef("sendTransaction",
    [signed, { encoding: "base64", skipPreflight: false, maxRetries: 3, preflightCommitment: "confirmed" }], env);
  const status = await confirmSig(sig, env);
  return { sig, status, outAmount: Number(quote.outAmount || 0) };
}

async function tokenBalanceRaw(owner, mint, env) {
  const r = await rpcRef("getTokenAccountsByOwner", [owner, { mint }, { encoding: "jsonParsed" }], env);
  let total = 0n;
  for (const a of r?.value || []) total += BigInt(a?.account?.data?.parsed?.info?.tokenAmount?.amount || "0");
  return total;
}

async function readLive(env) {
  return (await env.BOT_STATE.get("live_state", "json")) ||
    { positions: [], halted: false, haltReason: "", day: "", buysToday: 0, consecutiveLosses: 0 };
}
async function saveLive(env, st) { await env.BOT_STATE.put("live_state", JSON.stringify(st)); }
const today = () => new Date().toISOString().slice(0, 10);

export async function liveBuy(env, mint, symbol) {
  if (env.LIVE_TRADING !== "on") return "live off";
  const st = await readLive(env);
  if (st.day !== today()) { st.day = today(); st.buysToday = 0; }
  if (st.halted) return "halted: " + st.haltReason;
  if (st.buysToday >= LIVE.MAX_BUYS_PER_DAY) return "daily buy limit";
  if (st.positions.filter(p => !p.sold).length >= LIVE.MAX_OPEN) return "max open positions";
  if (st.positions.some(p => p.mint === mint)) return "already traded";
  const wallet = await loadWallet(env);
  const bal = Number(await rpcRef("getBalance", [wallet.address, { commitment: "confirmed" }], env).then(r => r?.value ?? r));
  if (bal < LIVE.BUY_LAMPORTS + LIVE.MIN_RESERVE_LAMPORTS) return "wallet balance too low";
  const res = await jupSwap(env, wallet, SOL_MINT, mint, LIVE.BUY_LAMPORTS);
  if (res.status === "failed") return "buy tx failed";
  st.positions.push({ mint, symbol: symbol || "", spentLamports: LIVE.BUY_LAMPORTS, expectedOut: res.outAmount,
    buySig: res.sig, status: res.status, boughtAt: Date.now(), sold: false });
  st.buysToday++;
  await saveLive(env, st);
  return "bought " + res.status;
}

export async function liveSell(env, mint) {
  if (env.LIVE_TRADING !== "on") return "live off";
  const st = await readLive(env);
  const pos = st.positions.find(p => p.mint === mint && !p.sold);
  if (!pos) return "no live position";
  const wallet = await loadWallet(env);
  const raw = await tokenBalanceRaw(wallet.address, mint, env);
  if (raw <= 0n) {
    if (pos.status === "unconfirmed" && Date.now() - pos.boughtAt < 3 * 60 * 1000) return "waiting for buy";
    pos.sold = true; pos.note = "no token balance (buy never landed)";
    await saveLive(env, st);
    return "closed empty";
  }
  const res = await jupSwap(env, wallet, mint, SOL_MINT, raw.toString());
  if (res.status !== "confirmed") return "sell " + res.status + " (will retry)";
  pos.sold = true; pos.sellSig = res.sig; pos.soldAt = Date.now(); pos.receivedLamports = res.outAmount;
  if (res.outAmount < pos.spentLamports) st.consecutiveLosses++; else st.consecutiveLosses = 0;
  if (st.consecutiveLosses >= LIVE.MAX_CONSECUTIVE_LOSSES) {
    st.halted = true; st.haltReason = LIVE.MAX_CONSECUTIVE_LOSSES + " losses in a row";
  }
  await saveLive(env, st);
  return "sold";
}

// Called every cron run: sells any live position whose paper trade has exited. Retries failures.
export async function liveSweep(env, state) {
  if (env.LIVE_TRADING !== "on") return;
  const st = await readLive(env);
  for (const pos of st.positions.filter(p => !p.sold)) {
    const paper = state.trades.find(t => t.mint === pos.mint);
    if (paper?.sold) {
      try { console.info("live sell", pos.mint, await liveSell(env, pos.mint)); }
      catch (e) { console.error("live sell failed", pos.mint, String(e?.message || e)); }
    }
  }
}
