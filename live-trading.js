// live-trading.js — real Jupiter swaps + SOL transfers for the bot wallet.
// Secrets (Cloudflare, never GitHub): LIVE_WALLET_KEY (base58 64-byte secret key of a NEW dedicated wallet),
// LIVE_TRADING ("on" = master permission to BUY), optional JUPITER_API_KEY, optional WITHDRAW_ADDRESS.
// Buying also needs the "armed" switch inside the dashboard (stored in KV, default OFF).
// Selling/exiting works whenever the wallet key exists, so positions can always be closed.
//
// v2 changes: exits can no longer be blocked by the price-impact limit, sells use higher slippage and
// priority fee, trailing stop added, peak tracking, unconfirmed sells are tracked, positions that cannot
// be sold for 2 hours are written off (so they stop blocking new buys), cheaper priority fee on buys.

const SOL_MINT = "So11111111111111111111111111111111111111112";
// With a JUPITER_API_KEY secret (free at portal.jup.ag) the official api.jup.ag gateway is used; otherwise the keyless lite-api (being phased out by Jupiter).
const jupBase = env => (env && String(env.JUPITER_API_KEY || "").trim()) ? "https://api.jup.ag/swap/v1" : "https://lite-api.jup.ag/swap/v1";
import { shadowCheck, blockingWarnings } from "./presign-check.js";

export const LIVE = {
  MIN_RESERVE_LAMPORTS: 20_000_000,  // keep 0.02 SOL for fees before buying
  SEND_RESERVE_LAMPORTS: 5_000_000,  // keep 0.005 SOL after a withdrawal
  MAX_BUYS_PER_DAY: 5,
  MAX_OPEN: 3,
  MAX_CONSECUTIVE_LOSSES: 3,         // then buying halts until you resume
  // --- buys ---
  SLIPPAGE_BPS: 300,                 // 3% on buys
  MAX_PRICE_IMPACT: 0.05,            // buys are refused above 5% price impact
  BUY_PRIORITY_LAMPORTS: 100_000,    // max 0.0001 SOL priority fee on a buy (was 0.001 = 10% of a 0.01 SOL buy)
  BUY_MIN_SOL: 0.005,
  BUY_MAX_SOL: 0.05,
  BUY_DEFAULT_SOL: 0.01,
  // --- sells (exits must succeed, so they are more permissive than buys) ---
  SELL_SLIPPAGE_BPS: 1000,           // 10% on sells so a falling price cannot make the exit fail
  SELL_MAX_PRICE_IMPACT: 0.5,        // sells are only refused above 50% impact (was 5%: could block every exit in a dump)
  SELL_PRIORITY_LAMPORTS: 500_000,   // max 0.0005 SOL priority fee on a sell
  // --- safety filters (checked before every buy) ---
  MIN_MCAP_SOL: 100,                 // rough market-cap floor, estimated from a sell quote
  MAX_SELL_IMPACT: 0.15,             // test-sell price impact must be < 15%
  // --- exits (live exits are independent of paper exits) ---
  STOP_LOSS: 0.15,                   // sell if position value falls 15% (value is measured by a real sell quote)
  TAKE_PROFIT: 0.60,                 // sell everything at +60%
  TRAIL_START: 0.20,                 // once the position was +20% ...
  TRAIL_DROP: 0.10,                  // ... sell if it falls 10% from its peak
  MAX_HOLD_MS: 30 * 60 * 1000,       // sell anyway after 30 minutes
  ABANDON_AFTER_MS: 2 * 60 * 60 * 1000, // cannot sell for 2h (and 20+ tries): write it off so it stops blocking buys
  MAX_DAILY_LOSS_LAMPORTS: 30_000_000 // halt buying after losing 0.03 SOL in one day
};

// ---------- RPC (uses the same ALCHEMY_API_KEY secret as worker.js) ----------
export async function rpc(method, params, env) {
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

// ---------- base58 ----------
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function b58decode(str) {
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
export function b58encode(buf) {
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
function toB64(bytes) { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); }

// ---------- wallet ----------
// Reads LIVE_WALLET_KEY (base58 64-byte secret key, or a JSON array of 64 numbers).
// Error messages only mention lengths, never the key itself.
function parseSecret(value) {
  const s = String(value || "").trim().replace(/^["']|["']$/g, "");
  if (!s) throw new Error("LIVE_WALLET_KEY is empty / not set");
  if (s.startsWith("[")) {
    let arr = null;
    try { arr = JSON.parse(s); } catch { throw new Error("LIVE_WALLET_KEY looks like a JSON array but is not valid JSON"); }
    if (!Array.isArray(arr) || arr.length !== 64) throw new Error("LIVE_WALLET_KEY JSON array must contain 64 numbers");
    return Uint8Array.from(arr);
  }
  let bytes;
  try { bytes = b58decode(s.replace(/\s+/g, "")); }
  catch { throw new Error("LIVE_WALLET_KEY is not valid base58 (" + s.length + " characters)"); }
  if (bytes.length === 32) throw new Error("LIVE_WALLET_KEY is only 32 bytes (" + s.length + " chars): this looks like a wallet ADDRESS, not the private key");
  if (bytes.length !== 64) throw new Error("LIVE_WALLET_KEY decodes to " + bytes.length + " bytes (" + s.length + " chars); need 64 bytes (about 87-88 chars)");
  return bytes;
}
export async function loadWallet(env) {
  const raw = parseSecret(env.LIVE_WALLET_KEY);
  const pkcs8 = new Uint8Array(48);
  pkcs8.set([0x30,0x2e,0x02,0x01,0x00,0x30,0x05,0x06,0x03,0x2b,0x65,0x70,0x04,0x22,0x04,0x20]);
  pkcs8.set(raw.slice(0, 32), 16);
  const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
  return { key, address: b58encode(raw.slice(32)) };
}

// Signs a Jupiter transaction only if OUR wallet is its fee payer.
async function signAndEncode(txB64, wallet) {
  const tx = Uint8Array.from(atob(txB64), c => c.charCodeAt(0));
  const n = tx[0];
  if (n >= 128 || n < 1) throw new Error("unexpected signature count");
  const msg = tx.slice(1 + 64 * n);
  let o = 0;
  if (msg[0] & 0x80) o += 1;
  o += 3;
  if (msg[o] >= 128) throw new Error("unexpected account count");
  o += 1;
  if (b58encode(msg.slice(o, o + 32)) !== wallet.address) throw new Error("fee payer mismatch; refusing to sign");
  const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", wallet.key, msg));
  tx.set(sig, 1);
  return toB64(tx);
}

async function confirmSig(sig, env) {
  for (let i = 0; i < 15; i++) {
    await sleep(2000);
    // A temporary RPC error here must NOT abort the trade: the transaction was already sent and may have landed.
    let r;
    try { r = await rpc("getSignatureStatuses", [[sig], { searchTransactionHistory: true }], env); }
    catch (e) { continue; }
    const s = r?.value?.[0];
    if (s) {
      if (s.err) return "failed";
      if (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized") return "confirmed";
    }
  }
  return "unconfirmed";
}

// ---------- Jupiter swap ----------
function jupHeaders(env) {
  const h = { "Accept": "application/json", "Content-Type": "application/json" };
  if (env.JUPITER_API_KEY) h["x-api-key"] = String(env.JUPITER_API_KEY).trim();
  return h;
}
async function jupQuote(env, inMint, outMint, amount, slippageBps = LIVE.SLIPPAGE_BPS) {
  const url = jupBase(env) + "/quote?inputMint=" + inMint + "&outputMint=" + outMint +
    "&amount=" + amount + "&slippageBps=" + slippageBps + "&restrictIntermediateTokens=true";
  const r = await fetch(url, { headers: jupHeaders(env), signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error("Jupiter quote HTTP " + r.status);
  return r.json();
}
// isSell = true: higher slippage + priority fee and a much looser price-impact limit, so exits do not get stuck.
// onSigned runs after signing and BEFORE sending, so a trade is recorded even if sending times out.
async function jupSwap(env, wallet, inputMint, outputMint, amount, isSell = false, onSigned = null) {
  const quote = await jupQuote(env, inputMint, outputMint, amount, isSell ? LIVE.SELL_SLIPPAGE_BPS : LIVE.SLIPPAGE_BPS);
  const maxImpact = isSell ? LIVE.SELL_MAX_PRICE_IMPACT : LIVE.MAX_PRICE_IMPACT;
  if (Number(quote.priceImpactPct || 0) > maxImpact) throw new Error("price impact too high");
  const s = await fetch(jupBase(env) + "/swap", {
    method: "POST", headers: jupHeaders(env), signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      quoteResponse: quote, userPublicKey: wallet.address, dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: { priorityLevelWithMaxLamports: {
        maxLamports: isSell ? LIVE.SELL_PRIORITY_LAMPORTS : LIVE.BUY_PRIORITY_LAMPORTS, priorityLevel: "high" } }
    })
  });
  if (!s.ok) throw new Error("Jupiter swap HTTP " + s.status);
  const { swapTransaction } = await s.json();
  if (!swapTransaction) throw new Error("Jupiter returned no transaction");
  // Safety check: a blocked transaction is never signed.
  const warnings = await shadowCheck(swapTransaction, {
    wallet: wallet.address, isSell, amount: String(amount), inputMint, outputMint, env, rpc, b58: b58encode,
    minOut: quote.otherAmountThreshold,
    maxPriorityLamports: isSell ? LIVE.SELL_PRIORITY_LAMPORTS : LIVE.BUY_PRIORITY_LAMPORTS
  });
  const blocked = blockingWarnings(warnings, isSell);
  if (blocked.length) throw new Error("blocked by presign check: " + blocked.join(" | ").slice(0, 160));
  const signed = await signAndEncode(swapTransaction, wallet);
  const sig = b58encode(Uint8Array.from(atob(signed), c => c.charCodeAt(0)).slice(1, 65));
  if (onSigned) await onSigned(sig, Number(quote.outAmount || 0));
  try {
    await rpc("sendTransaction",
      [signed, { encoding: "base64", skipPreflight: false, maxRetries: 3, preflightCommitment: "confirmed" }], env);
  } catch (e) {
    // It may still have reached the network: fall through and ask for its status.
    console.error("send failed", sig, String(e?.message || e).slice(0, 160));
  }
  const status = await confirmSig(sig, env);
  return { sig, status, outAmount: Number(quote.outAmount || 0) };
}
async function tokenBalanceRaw(owner, mint, env) {
  const r = await rpc("getTokenAccountsByOwner", [owner, { mint }, { encoding: "jsonParsed" }], env);
  let total = 0n;
  for (const a of r?.value || []) total += BigInt(a?.account?.data?.parsed?.info?.tokenAmount?.amount || "0");
  return total;
}
// SOL that really arrived in our wallet (fee already subtracted); the quote is only the fallback.
async function receivedByTx(sig, env, fallback) {
  try {
    const tx = await rpc("getTransaction", [sig, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 }], env);
    const delta = Number(tx.meta.postBalances[0]) - Number(tx.meta.preBalances[0]);
    return Number.isFinite(delta) ? Math.max(0, delta) : fallback;
  } catch { return fallback; }
}
async function solBalanceLamports(address, env) {
  const r = await rpc("getBalance", [address, { commitment: "confirmed" }], env);
  return Number(r?.value ?? 0);
}

// ---------- safety checks ----------
// Returns null if the token looks safe, otherwise a short reason string.
export async function checkSafety(env, mint) {
  const mi = await rpc("getAccountInfo", [mint, { encoding: "jsonParsed" }], env);
  const info = mi?.value?.data?.parsed?.info;
  if (!info) return "not a valid token mint";
  if (info.mintAuthority) return "mint authority not revoked";
  if (info.freezeAuthority) return "freeze authority not revoked";
  for (const x of info.extensions || []) {
    if (["transferFeeConfig", "nonTransferable", "pausableConfig"].includes(x.extension) ||
        (x.extension === "transferHook" && x.state?.programId) ||
        (x.extension === "permanentDelegate" && x.state?.delegate) ||
        (x.extension === "defaultAccountState" && x.state?.accountState === "frozen"))
      return "dangerous token extension: " + x.extension;
  }
  const supply = Number(info.supply);
  if (!(supply > 0)) return "zero supply";

  // holder concentration is already checked by worker.js (inspectMint), so it is not repeated here.

  // sell test: can 0.1% of supply be sold back to SOL? (basic honeypot / liquidity check)
  const testAmt = Math.max(1, Math.floor(supply / 1000));
  let q;
  try { q = await jupQuote(env, mint, SOL_MINT, String(testAmt)); }
  catch { return "no sell route (possible honeypot / no liquidity)"; }
  if (Number(q.priceImpactPct || 0) > LIVE.MAX_SELL_IMPACT) return "sell price impact too high";
  const mcapSol = (Number(q.outAmount || 0) * 1000) / 1e9;
  if (mcapSol < LIVE.MIN_MCAP_SOL) return "market cap too low (~" + Math.round(mcapSol) + " SOL)";
  return null;
}

// ---------- state (KV) ----------
const DEFAULT_LIVE = { positions: [], halted: false, haltReason: "", day: "", buysToday: 0,
  consecutiveLosses: 0, lossToday: 0, enabled: false, buySol: LIVE.BUY_DEFAULT_SOL };
// LiveGuard (Durable Object): one strongly consistent home for live_state plus a lock, so overlapping
// cron runs and dashboard buttons cannot buy or sell the same thing twice.
const LOCK_TTL_MS = 120_000;
export class LiveGuard {
  constructor(ctx) { this.ctx = ctx; }
  async fetch(request) {
    const { op, value, token } = await request.json();
    const s = this.ctx.storage;
    let out = {};
    if (op === "get") out = { value: (await s.get("live_state")) ?? null };
    else if (op === "put") {
      // Trade code never overwrites the owner's switches: those change only through "patch".
      const cur = await s.get("live_state");
      await s.put("live_state", cur ? { ...value, enabled: cur.enabled, buySol: cur.buySol } : value);
    } else if (op === "patch") await s.put("live_state", { ...((await s.get("live_state")) ?? value.initial), ...value.fields });
    else if (op === "lock") {
      const cur = await s.get("lock");
      out = { ok: !cur || cur.until <= Date.now() };
      if (out.ok) await s.put("lock", { token, until: Date.now() + LOCK_TTL_MS });
    } else if (op === "unlock") {
      if ((await s.get("lock"))?.token === token) await s.delete("lock");
    }
    return Response.json(out);
  }
}
async function guard(env, body) {
  const stub = env.LIVE_GUARD.get(env.LIVE_GUARD.idFromName("live"));
  const r = await stub.fetch("https://guard/", { method: "POST", body: JSON.stringify(body) });
  return r.json();
}
const BUSY = "busy: another trade is running";
async function withLock(env, fn) {
  if (!env.LIVE_GUARD) return fn();
  const token = crypto.randomUUID();
  if (!(await guard(env, { op: "lock", token })).ok) return BUSY;
  try { return await fn(); }
  finally { await guard(env, { op: "unlock", token }).catch(() => {}); }
}

async function readLive(env) {
  let st = null;
  if (env.LIVE_GUARD) st = (await guard(env, { op: "get" })).value;
  if (!st) st = await env.BOT_STATE.get("live_state", "json"); // state saved before LiveGuard existed
  return { ...DEFAULT_LIVE, ...(st && typeof st === "object" ? st : {}) };
}
async function saveLive(env, st) {
  // keep every open position and only the last 100 closed ones, so the KV value never grows without limit
  const skip = Math.max(0, st.positions.filter(p => p.sold).length - 100);
  let seen = 0;
  st.positions = st.positions.filter(p => !p.sold || seen++ >= skip);
  if (env.LIVE_GUARD) await guard(env, { op: "put", value: st });
  else await env.BOT_STATE.put("live_state", JSON.stringify(st));
}
const today = () => new Date().toISOString().slice(0, 10);

// Updates win/loss counters and the daily / consecutive-loss halts after a position is closed.
function applyLossRules(st, pos, receivedLamports) {
  if (st.day !== today()) { st.day = today(); st.buysToday = 0; st.lossToday = 0; }
  if (receivedLamports < pos.spentLamports) {
    st.consecutiveLosses++;
    st.lossToday += pos.spentLamports - receivedLamports;
  } else st.consecutiveLosses = 0;
  if (st.lossToday >= LIVE.MAX_DAILY_LOSS_LAMPORTS && !st.halted) {
    st.halted = true; st.haltReason = "daily loss limit reached";
  }
  if (st.consecutiveLosses >= LIVE.MAX_CONSECUTIVE_LOSSES) {
    st.halted = true; st.haltReason = LIVE.MAX_CONSECUTIVE_LOSSES + " losses in a row";
  }
}

// ---------- trading ----------
export async function liveBuy(env, mint, symbol) {
  // Without the guard two runs could buy twice, so no buying (selling still works).
  if (!env.LIVE_GUARD) return "LIVE_GUARD binding missing";
  return withLock(env, () => buyLocked(env, mint, symbol));
}
async function buyLocked(env, mint, symbol) {
  if (env.LIVE_TRADING !== "on") return "live off (master secret)";
  if (!env.LIVE_WALLET_KEY) return "no wallet";
  const st = await readLive(env);
  if (!st.enabled) return "not armed in dashboard";
  if (st.day !== today()) { st.day = today(); st.buysToday = 0; st.lossToday = 0; }
  if (st.halted) return "halted: " + st.haltReason;
  if (st.buysToday >= LIVE.MAX_BUYS_PER_DAY) return "daily buy limit";
  if (st.positions.filter(p => !p.sold).length >= LIVE.MAX_OPEN) return "max open positions";
  if (st.positions.some(p => p.mint === mint)) return "already traded";
  const buyLamports = Math.round(Math.min(LIVE.BUY_MAX_SOL, Math.max(LIVE.BUY_MIN_SOL, Number(st.buySol) || LIVE.BUY_DEFAULT_SOL)) * 1e9);
  const unsafe = await checkSafety(env, mint);
  if (unsafe) return "skipped, unsafe: " + unsafe;
  const wallet = await loadWallet(env);
  const bal = await solBalanceLamports(wallet.address, env);
  if (bal < buyLamports + LIVE.MIN_RESERVE_LAMPORTS) return "wallet balance too low";
  // Re-read before every save: the owner may have changed settings while the swap was running.
  const res = await jupSwap(env, wallet, SOL_MINT, mint, buyLamports, false, async (sig, out) => {
    const now = await readLive(env);
    if (!now.enabled || now.halted) throw new Error("stopped by owner before sending");
    if (now.day !== today()) { now.day = today(); now.buysToday = 0; now.lossToday = 0; }
    now.positions.push({ mint, symbol: symbol || "", spentLamports: buyLamports, expectedOut: out,
      buySig: sig, status: "unconfirmed", boughtAt: Date.now(), sold: false, peakRatio: 1 });
    now.buysToday++;
    await saveLive(env, now);
  });
  const after = await readLive(env);
  const pos = after.positions.find(p => p.buySig === res.sig);
  if (pos) {
    pos.status = res.status;
    if (res.status === "failed") { pos.sold = true; pos.soldAt = Date.now(); pos.receivedLamports = null; pos.note = "buy tx failed"; }
    await saveLive(env, after);
  }
  return res.status === "failed" ? "buy tx failed" : "bought " + res.status;
}

export async function liveSell(env, mint) {
  return withLock(env, () => sellLocked(env, mint));
}
async function sellLocked(env, mint) {
  if (!env.LIVE_WALLET_KEY) return "no wallet";
  const st = await readLive(env);
  const pos = st.positions.find(p => p.mint === mint && !p.sold);
  if (!pos) return "no live position";
  const wallet = await loadWallet(env);
  const raw = await tokenBalanceRaw(wallet.address, mint, env);
  if (raw <= 0n) {
    // A sell that was sent earlier but not confirmed in time may have landed since: check it.
    if (pos.pendingSell) {
      try {
        const r = await rpc("getSignatureStatuses", [[pos.pendingSell.sig], { searchTransactionHistory: true }], env);
        const s = r?.value?.[0];
        if (s && !s.err && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) {
          pos.sold = true; pos.sellSig = pos.pendingSell.sig; pos.soldAt = Date.now();
          pos.receivedLamports = await receivedByTx(pos.sellSig, env, pos.pendingSell.out); delete pos.pendingSell;
          applyLossRules(st, pos, pos.receivedLamports);
          await saveLive(env, st);
          return "sold";
        }
      } catch (e) { /* fall through */ }
    }
    // A lagging RPC node can show 0 right after a buy, so never close a position younger than 3 minutes.
    if (Date.now() - pos.boughtAt < 3 * 60 * 1000) return "waiting for buy";
    pos.sold = true; pos.note = "no token balance (buy never landed)"; pos.soldAt = Date.now();
    await saveLive(env, st);
    return "closed empty";
  }
  const res = await jupSwap(env, wallet, mint, SOL_MINT, raw.toString(), true, async (sig, out) => {
    const now = await readLive(env);
    const p = now.positions.find(x => x.mint === mint && !x.sold);
    if (p) { p.pendingSell = { sig, out }; await saveLive(env, now); }
  });
  if (res.status !== "confirmed") return "sell " + res.status + " (will retry)";
  const received = await receivedByTx(res.sig, env, res.outAmount);
  const now = await readLive(env);
  const p = now.positions.find(x => x.mint === mint && !x.sold);
  if (!p) return "sold";
  p.sold = true; p.sellSig = res.sig; p.soldAt = Date.now(); p.receivedLamports = received;
  delete p.pendingSell;
  applyLossRules(now, p, received);
  await saveLive(env, now);
  return "sold";
}

// Counts a failed exit attempt; after ABANDON_AFTER_MS of failures the position is written off
// (the tokens stay in the wallet) so it stops occupying one of the MAX_OPEN slots.
async function bumpSellFail(env, mint) {
  await withLock(env, () => bumpLocked(env, mint));
}
async function bumpLocked(env, mint) {
  const st = await readLive(env);
  const pos = st.positions.find(p => p.mint === mint && !p.sold);
  if (!pos) return;
  pos.sellFails = (pos.sellFails || 0) + 1;
  pos.firstSellFailAt = pos.firstSellFailAt || Date.now();
  if (pos.sellFails >= 20 && Date.now() - pos.firstSellFailAt > LIVE.ABANDON_AFTER_MS) {
    pos.sold = true; pos.soldAt = Date.now(); pos.receivedLamports = 0;
    pos.note = "abandoned: could not be sold for 2 hours (tokens stay in the wallet)";
    applyLossRules(st, pos, 0);
  }
  await saveLive(env, st);
}

// Called repeatedly (every ~10 s during the cron run, see live-worker.js):
// sells live positions on stop-loss, take-profit, trailing stop or max hold time (also retries failures).
// The position value is measured with a real sell quote, so it already includes price impact.
export async function liveSweep(env) {
  if (!env.LIVE_WALLET_KEY) return;
  const st = await readLive(env);
  const open = st.positions.filter(p => !p.sold);
  if (!open.length) return;
  let wallet;
  try { wallet = await loadWallet(env); }
  catch (e) { console.error("live sweep: wallet error", String(e?.message || e)); return; }
  const peaks = new Map();
  for (const pos of open) {
    let exit = "";
    if (Date.now() - pos.boughtAt > LIVE.MAX_HOLD_MS) exit = "max hold time";
    if (!exit) {
      try {
        const raw = await tokenBalanceRaw(wallet.address, pos.mint, env);
        if (raw > 0n) {
          const q = await jupQuote(env, pos.mint, SOL_MINT, raw.toString(), LIVE.SELL_SLIPPAGE_BPS);
          const ratio = Number(q.outAmount || 0) / pos.spentLamports;
          const oldPeak = Number(pos.peakRatio || 1);
          const peak = Math.max(oldPeak, ratio);
          if (peak > oldPeak + 0.03) peaks.set(pos.mint, peak);
          if (ratio <= 1 - LIVE.STOP_LOSS) exit = "stop-loss";
          else if (ratio >= 1 + LIVE.TAKE_PROFIT) exit = "take-profit";
          else if (peak >= 1 + LIVE.TRAIL_START && ratio <= peak * (1 - LIVE.TRAIL_DROP)) exit = "trailing-stop";
        }
      } catch (e) { console.error("value check failed", pos.mint, String(e?.message || e)); }
    }
    if (exit) {
      let result = "";
      try { result = await liveSell(env, pos.mint); console.info("live sell", exit, pos.mint, result); }
      catch (e) { result = "error: " + String(e?.message || e).slice(0, 100); console.error("live sell failed", pos.mint, result); }
      if (!/^(sold|closed empty|waiting for buy|busy)/.test(result)) await bumpSellFail(env, pos.mint);
    }
  }
  // Persist new peaks (re-read first: liveSell may have changed the state meanwhile).
  if (peaks.size) await withLock(env, async () => {
    const fresh = await readLive(env);
    let changed = false;
    for (const p of fresh.positions) {
      const v = peaks.get(p.mint);
      if (v && !p.sold && v > Number(p.peakRatio || 1)) { p.peakRatio = v; changed = true; }
    }
    if (changed) await saveLive(env, fresh);
  });
}

// Emergency: sell every open live position right now.
export async function sellAll(env) {
  const st = await readLive(env);
  const out = [];
  for (const pos of st.positions.filter(p => !p.sold)) {
    try { out.push({ mint: pos.mint, result: await liveSell(env, pos.mint) }); }
    catch (e) { out.push({ mint: pos.mint, result: "error: " + String(e?.message || e).slice(0, 100) }); }
  }
  return out;
}

// ---------- dashboard helpers ----------
export async function liveStatus(env) {
  const st = await readLive(env);
  let address = null, sol = null, walletError = null;
  try {
    const w = await loadWallet(env);
    address = w.address;
    sol = (await solBalanceLamports(address, env)) / 1e9;
  } catch (e) { walletError = String(e?.message || e).slice(0, 120); }
  return {
    address, sol, walletError,
    masterOn: env.LIVE_TRADING === "on",
    armed: st.enabled === true,
    halted: st.halted === true, haltReason: st.haltReason || "",
    buySol: st.buySol, buysToday: st.day === today() ? st.buysToday : 0,
    consecutiveLosses: st.consecutiveLosses,
    withdrawLocked: !!String(env.WITHDRAW_ADDRESS || "").trim(),
    limits: { maxOpen: LIVE.MAX_OPEN, maxBuysPerDay: LIVE.MAX_BUYS_PER_DAY, maxLosses: LIVE.MAX_CONSECUTIVE_LOSSES,
      buyMin: LIVE.BUY_MIN_SOL, buyMax: LIVE.BUY_MAX_SOL },
    positions: st.positions.slice(-10).map(p => ({
      mint: p.mint, symbol: p.symbol, spentSol: p.spentLamports / 1e9,
      receivedSol: p.receivedLamports != null ? p.receivedLamports / 1e9 : null,
      sold: p.sold === true, status: p.status, note: p.note || "",
      boughtAt: p.boughtAt, soldAt: p.soldAt || null, buySig: p.buySig || "", sellSig: p.sellSig || ""
    }))
  };
}

export async function setLiveSettings(env, body) {
  const st = await readLive(env);
  if (typeof body.buySol === "number" && Number.isFinite(body.buySol)) {
    st.buySol = Math.min(LIVE.BUY_MAX_SOL, Math.max(LIVE.BUY_MIN_SOL, body.buySol));
  }
  if (typeof body.enabled === "boolean") {
    if (body.enabled && env.LIVE_TRADING !== "on") throw new Error("LIVE_TRADING secret is not 'on' in Cloudflare");
    if (body.enabled && !env.LIVE_WALLET_KEY) throw new Error("LIVE_WALLET_KEY is missing");
    st.enabled = body.enabled;
  }
  await saveOwner(env, st, { enabled: st.enabled, buySol: st.buySol });
}
export async function resumeLive(env) {
  const st = await readLive(env);
  const fields = { halted: false, haltReason: "", consecutiveLosses: 0 };
  await saveOwner(env, { ...st, ...fields }, fields);
}
async function saveOwner(env, st, fields) {
  if (env.LIVE_GUARD) await guard(env, { op: "patch", value: { initial: st, fields } });
  else await saveLive(env, st);
}

// ---------- send SOL (System Program transfer) ----------
function u64le(n) {
  const b = new Uint8Array(8); let v = BigInt(n);
  for (let i = 0; i < 8; i++) { b[i] = Number(v & 255n); v >>= 8n; }
  return b;
}
export async function sendSol(env, to, lamports) {
  const wallet = await loadWallet(env);
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(to)) throw new Error("invalid address");
  const toBytes = b58decode(to);
  if (toBytes.length !== 32) throw new Error("invalid address");
  if (to === wallet.address) throw new Error("cannot send to the same wallet");
  if (!Number.isFinite(lamports) || lamports < 1_000_000) throw new Error("minimum is 0.001 SOL");
  const bal = await solBalanceLamports(wallet.address, env);
  if (bal - lamports < LIVE.SEND_RESERVE_LAMPORTS) throw new Error("amount too high; keep at least 0.005 SOL for fees");
  const bh = await rpc("getLatestBlockhash", [{ commitment: "confirmed" }], env);
  const blockhash = b58decode(bh.value.blockhash);
  if (blockhash.length !== 32) throw new Error("bad blockhash");
  const from = b58decode(wallet.address);
  const sysProgram = new Uint8Array(32); // 11111111111111111111111111111111
  const data = new Uint8Array(12); data.set([2, 0, 0, 0], 0); data.set(u64le(lamports), 4);
  const parts = [
    Uint8Array.from([1, 0, 1]),        // header: 1 signer, 0 readonly signed, 1 readonly unsigned
    Uint8Array.from([3]), from, toBytes, sysProgram,
    blockhash,
    Uint8Array.from([1, 2, 2, 0, 1, 12]), // 1 instruction, program idx 2, 2 accounts [0,1], data len 12
    data
  ];
  let len = 0; for (const p of parts) len += p.length;
  const msg = new Uint8Array(len); let o = 0; for (const p of parts) { msg.set(p, o); o += p.length; }
  const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", wallet.key, msg));
  const tx = new Uint8Array(1 + 64 + msg.length);
  tx[0] = 1; tx.set(sig, 1); tx.set(msg, 65);
  const signature = await rpc("sendTransaction",
    [toB64(tx), { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed" }], env);
  const status = await confirmSig(signature, env);
  return { signature, status };
}
