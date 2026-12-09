// live-bot.js — بۆتی ڕاستەقینەی Mainnet بۆ Cloudflare Worker
//
// - key ـی وۆڵێتی بۆت تەنها لە Cloudflare Secret ـدایە: LIVE_BOT_SECRET_KEY
// - هەموو کڕین/فرۆشتنێک بە Jupiter Swap API v2 (/order + /execute)
// - سنوورەکان لە کۆدەکەدا چەسپاون و لە ڕێکخستنەکانەوە ناتوانرێت تێپەڕێنرێن
// - enabled=false  → بۆتەکە بە تەواوی ڕاوەستاوە
// - paused=true    → کڕینی نوێ نییە، بەڵام فرۆشتنی مامەڵە کراوەکان بەردەوامە

const SOL_MINT = "So11111111111111111111111111111111111111112";
const JUP = "https://api.jup.ag/swap/v2";
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

const LIMITS = { buySolMax: 0.1, maxOpenMax: 5, dailyMaxSolMax: 0.5 };
const DEFAULT_CONFIG = {
  enabled: false,
  paused: false,
  buySol: 0.02,
  maxOpen: 3,
  dailyMaxSol: 0.1,
  takeProfitPct: 25,
  stopLossPct: 12,
  maxHoldMin: 360,
  minLiquidityUsd: 15000,
  minPairAgeMin: 30
};
const DEFAULT_STATE = { positions: [], day: { date: "", spentSol: 0 }, seen: [], deferred: {}, lastRunAt: null, lastMessage: "", report: [] };
const FEE_RESERVE_LAMPORTS = 10_000_000; // 0.01 SOL بۆ کرێی تۆڕ دەمێنێتەوە
const MIN_ROUND_TRIP = 0.85;
const MAX_FAILS = 6;
const THROTTLE_MS = 2300;

let lastJupCall = 0;
let walletCache = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msg = (e) => String(e && e.message ? e.message : e);

/* ---------------- base58 / base64 ---------------- */
function b58decode(str) {
  let n = 0n;
  for (const c of str) {
    const v = B58.indexOf(c);
    if (v < 0) throw new Error("base58 نادروستە");
    n = n * 58n + BigInt(v);
  }
  const out = [];
  while (n > 0n) { out.push(Number(n & 255n)); n >>= 8n; }
  out.reverse();
  let zeros = 0;
  for (const c of str) { if (c === "1") zeros++; else break; }
  return Uint8Array.from([...new Array(zeros).fill(0), ...out]);
}
function b58encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = "1" + s; else break; }
  return s;
}
function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

/* ---------------- wallet (Ed25519 via WebCrypto) ---------------- */
async function loadWallet(env) {
  const raw = String(env.LIVE_BOT_SECRET_KEY || "").trim();
  if (!raw) return null;
  if (walletCache) return walletCache;
  const key = b58decode(raw);
  if (key.length !== 64) throw new Error("LIVE_BOT_SECRET_KEY دەبێت key ـی ٦٤-بایتی base58 بێت (وەک Phantom پیشانی دەدات)");
  const seed = key.slice(0, 32);
  const pub = key.slice(32);
  const pkcs8 = new Uint8Array(48);
  pkcs8.set([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);
  pkcs8.set(seed, 16);
  const priv = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
  const pubKey = await crypto.subtle.importKey("raw", pub, { name: "Ed25519" }, false, ["verify"]);
  const probe = new TextEncoder().encode("solana-smart-bot-key-check");
  const sig = await crypto.subtle.sign("Ed25519", priv, probe);
  if (!(await crypto.subtle.verify("Ed25519", pubKey, sig, probe))) {
    throw new Error("Secret key لەگەڵ public key ـەکەی یەک ناگرێتەوە");
  }
  walletCache = { address: b58encode(pub), pub, priv };
  return walletCache;
}

function readCompactU16(bytes, off) {
  let val = 0, shift = 0, i = off;
  for (;;) {
    const b = bytes[i++];
    val |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return [val, i];
}

// مامەڵەی Jupiter واژۆ دەکات؛ تەنها شوێنی واژۆی وۆڵێتی خۆمان پڕ دەکاتەوە.
async function signTransaction(txB64, wallet) {
  const tx = b64ToBytes(txB64);
  const [nSig, sigStart] = readCompactU16(tx, 0);
  const msgStart = sigStart + 64 * nSig;
  let p = msgStart;
  if ((tx[p] & 0x80) !== 0) p += 1;           // version byte (v0)
  const numRequired = tx[p];
  p += 3;                                      // message header
  const [, keysStart] = readCompactU16(tx, p);
  let idx = -1;
  for (let i = 0; i < numRequired; i++) {
    const s = keysStart + 32 * i;
    let same = true;
    for (let j = 0; j < 32; j++) { if (tx[s + j] !== wallet.pub[j]) { same = false; break; } }
    if (same) { idx = i; break; }
  }
  if (idx < 0 || idx >= nSig) throw new Error("مامەڵەکە داوای واژۆی وۆڵێتی بۆت ناکات");
  const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", wallet.priv, tx.slice(msgStart)));
  tx.set(sig, sigStart + 64 * idx);
  return bytesToB64(tx);
}

/* ---------------- Jupiter ---------------- */
async function jup(env, path, options = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const wait = THROTTLE_MS - (Date.now() - lastJupCall);
    if (wait > 0) await sleep(wait);
    lastJupCall = Date.now();
    const headers = { ...(options.headers || {}) };
    if (env.JUPITER_API_KEY) headers["x-api-key"] = env.JUPITER_API_KEY;
    const r = await fetch(JUP + path, { ...options, headers, signal: AbortSignal.timeout(20000) });
    if (r.status === 429 && attempt === 0) { await sleep(4000); continue; }
    const text = await r.text();
    let data = {};
    try { data = JSON.parse(text); } catch (_) {}
    if (!r.ok) throw new Error("Jupiter HTTP " + r.status + (data.error ? ": " + data.error : ""));
    return data;
  }
  throw new Error("Jupiter زۆر داواکاری هەیە");
}
function orderPath(inputMint, outputMint, amount, taker) {
  const q = new URLSearchParams({ inputMint, outputMint, amount: String(amount) });
  if (taker) q.set("taker", taker);
  return "/order?" + q.toString();
}
async function signAndExecute(env, wallet, order) {
  if (!order.transaction) {
    throw new Error("Jupiter مامەڵەی دروست نەکرد" + (order.errorMessage ? ": " + order.errorMessage : "") +
      (order.errorCode != null ? " (code " + order.errorCode + ")" : ""));
  }
  const signed = await signTransaction(order.transaction, wallet);
  return jup(env, "/execute", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ signedTransaction: signed, requestId: order.requestId })
  });
}

/* ---------------- chain reads ---------------- */
async function solBalanceLamports(deps, env, owner) {
  const res = await deps.rpc("getBalance", [owner, { commitment: "confirmed" }], env);
  return Number(res && res.value) || 0;
}
async function tokenBalanceRaw(deps, env, owner, mint) {
  const res = await deps.rpc("getTokenAccountsByOwner", [owner, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }], env);
  let total = 0n;
  for (const acc of (res && res.value) || []) {
    const amt = acc?.account?.data?.parsed?.info?.tokenAmount?.amount;
    if (amt) total += BigInt(amt);
  }
  return total;
}

/* ---------------- storage ---------------- */
async function getConfig(env) {
  const saved = await env.BOT_STATE.get("live:config", "json");
  return { ...DEFAULT_CONFIG, ...(saved && typeof saved === "object" ? saved : {}) };
}
async function saveConfig(env, cfg) { await env.BOT_STATE.put("live:config", JSON.stringify(cfg)); }
async function getState(env) {
  const saved = await env.BOT_STATE.get("live:state", "json");
  const s = { ...DEFAULT_STATE, ...(saved && typeof saved === "object" ? saved : {}) };
  s.positions = Array.isArray(s.positions) ? s.positions : [];
  s.seen = Array.isArray(s.seen) ? s.seen : [];
  s.deferred = s.deferred && typeof s.deferred === "object" ? s.deferred : {};
  s.report = Array.isArray(s.report) ? s.report : [];
  s.day = s.day && typeof s.day === "object" ? s.day : { date: "", spentSol: 0 };
  const today = new Date().toISOString().slice(0, 10);
  if (s.day.date !== today) s.day = { date: today, spentSol: 0 };
  return s;
}
async function saveState(env, st) {
  st.positions = st.positions.slice(-200);
  st.seen = st.seen.slice(-400);
  st.report = st.report.slice(-20);
  await env.BOT_STATE.put("live:state", JSON.stringify(st));
}
async function acquireLock(env) {
  const lock = await env.BOT_STATE.get("live:lock", "json");
  if (lock && Date.now() - Number(lock.at || 0) < 240000) return false;
  await env.BOT_STATE.put("live:lock", JSON.stringify({ at: Date.now() }), { expirationTtl: 300 });
  return true;
}
async function releaseLock(env) { try { await env.BOT_STATE.delete("live:lock"); } catch (_) {} }

/* ---------------- trading ---------------- */
async function buyToken(env, deps, cfg, st, wallet, mint, price) {
  const lamports = Math.round(cfg.buySol * 1e9);
  const bal = await solBalanceLamports(deps, env, wallet.address);
  if (bal < lamports + FEE_RESERVE_LAMPORTS) return { ok: false, reason: "SOL ی وۆڵێتی بۆت بەس نییە" };

  const q1 = await jup(env, orderPath(SOL_MINT, mint, lamports, null));
  const outRaw = String(q1.outAmount || "0");
  if (!/^\d+$/.test(outRaw) || BigInt(outRaw) <= 0n) return { ok: false, reason: "ڕێگای کڕین نەدۆزرایەوە" };

  let q2;
  try { q2 = await jup(env, orderPath(mint, SOL_MINT, outRaw, null)); }
  catch (e) { return { ok: false, reason: "ڕێگای فرۆشتن نییە: " + msg(e) }; }
  const back = Number(q2.outAmount || 0);
  if (!(back > 0)) return { ok: false, reason: "quote ی فرۆشتن بەتاڵە" };
  const ratio = back / lamports;
  if (ratio < MIN_ROUND_TRIP) return { ok: false, reason: "round-trip تەنها " + (ratio * 100).toFixed(1) + "%" };

  const order = await jup(env, orderPath(SOL_MINT, mint, lamports, wallet.address));
  let res = null, execError = "";
  try { res = await signAndExecute(env, wallet, order); } catch (e) { execError = msg(e); }

  await sleep(4000);
  const raw = await tokenBalanceRaw(deps, env, wallet.address, mint);
  if (raw <= 0n) {
    return { ok: false, reason: "کڕین سەرکەوتوو نەبوو" + (res ? " (code " + res.code + ")" : "") + (execError ? ": " + execError : "") };
  }
  st.day.spentSol = Number((st.day.spentSol + cfg.buySol).toFixed(6));
  st.positions.push({
    mint, status: "open", buySol: cfg.buySol, tokensRaw: raw.toString(), buyPriceUsd: price,
    openedAt: new Date().toISOString(), signature: res?.signature || null, failCount: 0
  });
  return { ok: true };
}

async function sellPosition(env, deps, wallet, pos, why) {
  const raw = await tokenBalanceRaw(deps, env, wallet.address, pos.mint);
  if (raw <= 0n) {
    pos.status = "closed-empty";
    pos.closedAt = new Date().toISOString();
    pos.reason = why + " (باڵانس نەماوە)";
    return true;
  }
  try {
    const order = await jup(env, orderPath(pos.mint, SOL_MINT, raw.toString(), wallet.address));
    const res = await signAndExecute(env, wallet, order);
    if (res.status === "Success") {
      pos.status = "sold";
      pos.sellSol = Number(res.totalOutputAmount || 0) / 1e9;
      pos.closedAt = new Date().toISOString();
      pos.reason = why;
      pos.sellSignature = res.signature || null;
      return true;
    }
    pos.failCount = Number(pos.failCount || 0) + 1;
    pos.lastError = "execute code " + res.code;
  } catch (e) {
    pos.failCount = Number(pos.failCount || 0) + 1;
    pos.lastError = msg(e);
  }
  if (pos.failCount >= MAX_FAILS) pos.status = "stuck";
  return false;
}

function summarize(st) {
  const open = st.positions.filter((p) => p.status === "open");
  const sold = st.positions.filter((p) => p.status === "sold");
  const pnl = sold.reduce((s, p) => s + (Number(p.sellSol || 0) - Number(p.buySol || 0)), 0);
  return {
    openCount: open.length,
    soldCount: sold.length,
    stuckCount: st.positions.filter((p) => p.status === "stuck").length,
    realizedPnlSol: Number(pnl.toFixed(6)),
    todaySpentSol: st.day.spentSol
  };
}

/* ---------------- cron cycle ---------------- */
export async function runLiveCycle(env, deps) {
  const cfg = await getConfig(env);
  if (!cfg.enabled) return;
  if (!(await acquireLock(env))) return;
  const st = await getState(env);
  const notes = [];
  try {
    const wallet = await loadWallet(env);
    if (!wallet) { st.lastMessage = "LIVE_BOT_SECRET_KEY دانەنراوە."; return; }

    // ١) دەرچوون: Take-profit / Stop-loss / کاتی زۆرترین ماوە
    const open = st.positions.filter((p) => p.status === "open");
    if (open.length) {
      const mints = [...new Set(open.map((p) => p.mint))].slice(0, 30);
      const data = await deps.getDexJson("https://api.dexscreener.com/latest/dex/tokens/" + mints.map(encodeURIComponent).join(","), env, 15);
      const best = new Map();
      for (const pair of (data.pairs || []).filter((p) => p.chainId === "solana")) {
        const m = pair.baseToken?.address;
        if (!m) continue;
        if (!best.has(m) || Number(pair.liquidity?.usd || 0) > Number(best.get(m).liquidity?.usd || 0)) best.set(m, pair);
      }
      for (const pos of open) {
        const price = Number(best.get(pos.mint)?.priceUsd || 0);
        const ageMin = (Date.now() - Date.parse(pos.openedAt)) / 60000;
        let why = "";
        if (price > 0) {
          pos.currentPriceUsd = price;
          const pct = (price / Number(pos.buyPriceUsd) - 1) * 100;
          pos.pnlPct = Number(pct.toFixed(2));
          if (pct >= cfg.takeProfitPct) why = "take-profit";
          else if (pct <= -cfg.stopLossPct) why = "stop-loss";
        }
        if (!why && ageMin >= cfg.maxHoldMin) why = "max-hold";
        if (why) {
          const ok = await sellPosition(env, deps, wallet, pos, why);
          notes.push((ok ? "فرۆشرا " : "فرۆشتن سەرنەکەوت ") + pos.mint.slice(0, 6) + " [" + why + "]");
          await saveState(env, st);
        }
      }
    }

    // ٢) کڕینی نوێ (تەنها یەک کڕین لە هەر خولێکدا)
    const openCount = st.positions.filter((p) => p.status === "open").length;
    if (cfg.paused) {
      notes.push("کڕینی نوێ ڕاگیراوە (paused).");
    } else if (openCount >= cfg.maxOpen) {
      notes.push("گەیشتە سنووری مامەڵە کراوەکان.");
    } else if (st.day.spentSol + cfg.buySol > cfg.dailyMaxSol) {
      notes.push("گەیشتە سنووری ڕۆژانە.");
    } else {
      const profiles = await deps.getDexJson("https://api.dexscreener.com/token-profiles/latest/v1", env, 15);
      const seen = new Set(st.seen);
      const held = new Set(st.positions.map((p) => p.mint));
      const list = (Array.isArray(profiles) ? profiles : []).filter((t) => {
        const m = String(t?.tokenAddress || "");
        return t?.chainId === "solana" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m) && !seen.has(m) && !held.has(m) &&
          !(Number(st.deferred[m]) > Date.now());
      }).filter((t, i, a) => a.findIndex((x) => x.tokenAddress === t.tokenAddress) === i).slice(0, 6);

      const report = [];
      for (const t of list) {
        const mint = t.tokenAddress;
        try {
          const r = await deps.inspectMint(mint, env);
          st.seen.push(mint);
          const reasons = [...r.reasons];
          const liq = Number(r.market?.liquidity?.usd || 0);
          if (liq < cfg.minLiquidityUsd) reasons.push("لیکوییدیتی لە $" + cfg.minLiquidityUsd + " کەمترە");
          const created = Number(r.market?.pairCreatedAt || 0);
          const ageMin = created ? (Date.now() - created) / 60000 : 0;
          if (!created || ageMin < cfg.minPairAgeMin) reasons.push("Pair زۆر نوێیە (کەمتر لە " + cfg.minPairAgeMin + " خولەک)");
          if (reasons.length) { report.push({ mint, status: "rejected", reasons }); continue; }

          const buy = await buyToken(env, deps, cfg, st, wallet, mint, r.price);
          report.push({ mint, status: buy.ok ? "bought" : "buy-failed", reasons: [buy.ok ? "کڕدرا" : buy.reason] });
          notes.push(buy.ok ? "کڕدرا " + mint.slice(0, 6) : "کڕین سەرنەکەوت: " + buy.reason);
          await saveState(env, st);
          break;
        } catch (e) {
          const m = msg(e);
          if (m === "No Solana market pair") {
            st.deferred[mint] = Date.now() + 5 * 60 * 1000;
            report.push({ mint, status: "deferred", reasons: ["هێشتا بازاڕ نییە؛ ٥ خولەکی تر"] });
          } else {
            report.push({ mint, status: "error", reasons: [m] });
          }
        }
      }
      st.report = report;
      notes.push("پشکنراو: " + list.length);
    }
    st.lastMessage = notes.join(" | ") || "هیچ کارێک نەبوو.";
  } catch (e) {
    st.lastMessage = "هەڵە: " + msg(e);
  } finally {
    st.lastRunAt = new Date().toISOString();
    try { await saveState(env, st); } catch (_) {}
    await releaseLock(env);
  }
}

/* ---------------- API (پێویستی بە چوونەژوورەوە هەیە؛ لە worker.js پشکنراوە) ---------------- */
function num(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export async function handleLiveApi(request, url, env, deps) {
  const json = deps.json;

  if (url.pathname === "/api/live/status" && request.method === "GET") {
    const cfg = await getConfig(env);
    const st = await getState(env);
    let wallet = null, walletError = "", sol = null;
    try {
      wallet = await loadWallet(env);
      if (wallet) sol = (await solBalanceLamports(deps, env, wallet.address)) / 1e9;
    } catch (e) { walletError = msg(e); }
    return json({
      ok: true,
      keyConfigured: !!wallet,
      walletError,
      wallet: wallet ? wallet.address : null,
      solBalance: sol,
      config: cfg,
      limits: LIMITS,
      summary: summarize(st),
      positions: st.positions.slice(-15).reverse().map((p) => ({
        mint: p.mint, status: p.status, buySol: p.buySol, sellSol: p.sellSol ?? null,
        pnlPct: p.pnlPct ?? null, reason: p.reason || null, lastError: p.lastError || null, openedAt: p.openedAt
      })),
      lastRunAt: st.lastRunAt,
      lastMessage: st.lastMessage,
      report: st.report
    });
  }

  if (url.pathname === "/api/live/config" && request.method === "POST") {
    let body;
    try { body = await request.json(); } catch { return json({ error: "داواکاری نادروستە" }, 400); }
    const cfg = await getConfig(env);
    if (body.buySol !== undefined) cfg.buySol = num(body.buySol, 0.001, LIMITS.buySolMax, cfg.buySol);
    if (body.maxOpen !== undefined) cfg.maxOpen = Math.round(num(body.maxOpen, 1, LIMITS.maxOpenMax, cfg.maxOpen));
    if (body.dailyMaxSol !== undefined) cfg.dailyMaxSol = num(body.dailyMaxSol, 0.001, LIMITS.dailyMaxSolMax, cfg.dailyMaxSol);
    if (body.takeProfitPct !== undefined) cfg.takeProfitPct = num(body.takeProfitPct, 5, 500, cfg.takeProfitPct);
    if (body.stopLossPct !== undefined) cfg.stopLossPct = num(body.stopLossPct, 3, 50, cfg.stopLossPct);
    if (body.maxHoldMin !== undefined) cfg.maxHoldMin = Math.round(num(body.maxHoldMin, 10, 2880, cfg.maxHoldMin));
    if (body.minLiquidityUsd !== undefined) cfg.minLiquidityUsd = num(body.minLiquidityUsd, 5000, 10000000, cfg.minLiquidityUsd);
    if (body.minPairAgeMin !== undefined) cfg.minPairAgeMin = Math.round(num(body.minPairAgeMin, 5, 1440, cfg.minPairAgeMin));
    if (cfg.dailyMaxSol < cfg.buySol) cfg.dailyMaxSol = cfg.buySol;
    if (typeof body.paused === "boolean") cfg.paused = body.paused;
    if (typeof body.enabled === "boolean") {
      if (body.enabled) {
        if (body.confirmRealMoney !== true) return json({ error: "پشتڕاستکردنەوەی پارەی ڕاستەقینە پێویستە" }, 400);
        let w = null;
        try { w = await loadWallet(env); } catch (e) { return json({ error: msg(e) }, 400); }
        if (!w) return json({ error: "LIVE_BOT_SECRET_KEY لە Cloudflare دانەنراوە" }, 400);
      }
      cfg.enabled = body.enabled;
    }
    await saveConfig(env, cfg);
    return json({ ok: true, config: cfg });
  }

  if (url.pathname === "/api/live/sell-all" && request.method === "POST") {
    if (!(await acquireLock(env))) return json({ error: "بۆتەکە ئێستا خەریکە؛ دوای ١ خولەک هەوڵ بدەوە" }, 409);
    const st = await getState(env);
    try {
      const wallet = await loadWallet(env);
      if (!wallet) return json({ error: "LIVE_BOT_SECRET_KEY دانەنراوە" }, 400);
      const targets = st.positions.filter((p) => p.status === "open" || p.status === "stuck");
      let sold = 0;
      for (const pos of targets.slice(0, 5)) {
        pos.status = "open";
        pos.failCount = 0;
        if (await sellPosition(env, deps, wallet, pos, "manual-sell-all")) sold++;
        await saveState(env, st);
      }
      return json({ ok: true, attempted: Math.min(5, targets.length), sold });
    } catch (e) {
      return json({ error: msg(e) }, 500);
    } finally {
      await releaseLock(env);
    }
  }

  return json({ error: "Not found" }, 404);
}
