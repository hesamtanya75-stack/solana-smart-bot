// Solana auto-trader. Separate Worker. Keys live ONLY in Cloudflare Secrets.
// Secrets: BOT_WALLET_KEY (base58 64-byte secret key of a dedicated wallet), BOT_LOGIN_PASSWORD (admin password).
const JUP = "https://lite-api.jup.ag/swap/v1";
const WSOL = "So11111111111111111111111111111111111111112";
const LIM = { maxTradeSol: 0.02, maxOpen: 3, dailyMaxSol: 0.05 };   // hard caps, cannot be raised from the UI
const FEE_RESERVE = 0.012, TP = 1.10, SL = 0.95, MAX_HOLD_MS = 24 * 3600e3;
const PUB_RPC = ["https://solana-rpc.publicnode.com", "https://solana.drpc.org"];
const RISKY_EXT = new Set([6, 9, 12, 14, 26]);
const A58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const K = "trader:";
let calls = 0;

const b58enc = b => { let n = 0n; for (const x of b) n = n * 256n + BigInt(x); let o = ""; while (n > 0n) { o = A58[Number(n % 58n)] + o; n /= 58n } for (const x of b) { if (x) break; o = "1" + o } return o || "1" };
const b58dec = s => { let n = 0n; for (const c of s) { const i = A58.indexOf(c); if (i < 0) throw new Error("bad base58"); n = n * 58n + BigInt(i) } const a = []; while (n > 0n) { a.unshift(Number(n & 255n)); n >>= 8n } for (const c of s) { if (c !== "1") break; a.unshift(0) } return Uint8Array.from(a) };
const b64d = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const b64e = b => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s) };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

async function F(url, opt = {}) {
  if (++calls > 45) throw new Error("subrequest budget reached");
  return fetch(url, { ...opt, signal: AbortSignal.timeout(12000) });
}
async function jget(url) { const r = await F(url); if (!r.ok) throw new Error(new URL(url).hostname + " HTTP " + r.status); return r.json() }
async function jup(path, body) {
  const r = await F(JUP + path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error("Jupiter: " + (j.error || j.message || r.status));
  return j;
}
async function rpc(env, method, params) {
  const urls = env.SOLANA_RPC_URL ? [env.SOLANA_RPC_URL, ...PUB_RPC] : PUB_RPC;
  let err;
  for (const u of urls) {
    try {
      const r = await F(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const j = await r.json();
      if (j.error) throw new Error(j.error.message);
      return j.result;
    } catch (e) { err = e }
  }
  throw err;
}

async function signer(env) {
  if (!env.BOT_WALLET_KEY) throw new Error("BOT_WALLET_KEY not set");
  const raw = b58dec(env.BOT_WALLET_KEY.trim());
  if (raw.length !== 64) throw new Error("BOT_WALLET_KEY must be the 64-byte base58 secret key");
  const pk8 = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20, ...raw.slice(0, 32)]);
  let key;
  try { key = await crypto.subtle.importKey("pkcs8", pk8, { name: "Ed25519" }, false, ["sign"]) }
  catch { key = await crypto.subtle.importKey("pkcs8", pk8, { name: "NODE-ED25519", namedCurve: "NODE-ED25519" }, false, ["sign"]) }
  return { key, pub: b58enc(raw.slice(32)), alg: key.algorithm.name };
}
async function solBalance(env, pub) { return (await rpc(env, "getBalance", [pub, { commitment: "confirmed" }])).value / 1e9 }
async function tokenBal(env, owner, mint) {
  const r = await rpc(env, "getTokenAccountsByOwner", [owner, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }]);
  let raw = 0n, dec = 6;
  for (const a of r.value || []) { const t = a.account.data.parsed.info.tokenAmount; raw += BigInt(t.amount); dec = t.decimals }
  return { raw, dec };
}
async function swap(env, sg, quote) {
  const sw = await jup("/swap", { quoteResponse: quote, userPublicKey: sg.pub, dynamicComputeUnitLimit: true, prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 1000000, priorityLevel: "high" } } });
  const tx = b64d(sw.swapTransaction);
  const n = tx[0];
  if (n < 1 || n >= 128) throw new Error("unexpected transaction layout");
  const msg = tx.slice(1 + 64 * n);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: sg.alg }, sg.key, msg));
  tx.set(sig, 1);
  const id = await rpc(env, "sendTransaction", [b64e(tx), { encoding: "base64", skipPreflight: false, maxRetries: 3, preflightCommitment: "confirmed" }]);
  for (let i = 0; i < 8; i++) {
    await sleep(3000);
    const st = (await rpc(env, "getSignatureStatuses", [[id], { searchTransactionHistory: true }])).value[0];
    if (st) { if (st.err) throw new Error("transaction failed: " + JSON.stringify(st.err)); if (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized") return id }
  }
  throw new Error("not confirmed in time: " + id);
}
async function chainConfirmedAt(env, id) {
  try {
    const status = (await rpc(env, "getSignatureStatuses", [[id], { searchTransactionHistory: true }])).value?.[0];
    if (status?.slot != null) {
      const blockTime = await rpc(env, "getBlockTime", [status.slot]);
      if (Number.isFinite(blockTime) && blockTime > 0) return { at: new Date(blockTime * 1000).toISOString(), source: "chain" };
    }
  } catch (_) {}
  return { at: new Date().toISOString(), source: "local-confirmation" };
}
const quote = (inM, outM, amt, bps = 300) => jup(`/quote?inputMint=${inM}&outputMint=${outM}&amount=${amt}&slippageBps=${bps}&restrictIntermediateTokens=true`);

function mintInfo(b64) {
  const b = b64d(b64), u32 = i => (b[i] | b[i + 1] << 8 | b[i + 2] << 16 | b[i + 3] << 24) >>> 0;
  const o = { mint: u32(0) === 1, freeze: u32(46) === 1, ext: [] };
  for (let p = 166; p + 4 <= b.length;) { const t = b[p] | b[p + 1] << 8, l = b[p + 2] | b[p + 3] << 8; if (!t && !l) break; o.ext.push(t); p += 4 + l }
  return o;
}
async function inspect(env, mint) {
  const dex = await jget("https://api.dexscreener.com/latest/dex/tokens/" + mint);
  const m = (dex.pairs || []).filter(p => p.chainId === "solana").sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
  if (!m) return { ok: false, reasons: ["no market"] };
  const [rug, acc, lg, sp] = await Promise.allSettled([
    jget("https://api.rugcheck.xyz/v1/tokens/" + mint + "/report"),
    rpc(env, "getAccountInfo", [mint, { encoding: "base64" }]),
    rpc(env, "getTokenLargestAccounts", [mint]),
    rpc(env, "getTokenSupply", [mint])]);
  const info = acc.value?.value?.data?.[0] ? mintInfo(acc.value.value.data[0]) : null;
  const total = Number(sp.value?.value?.amount);
  let hs = (lg.value?.value || []).slice(0, 10).map(x => Number(x.amount) / total * 100).filter(Number.isFinite);
  if (!hs.length && Array.isArray(rug.value?.topHolders)) hs = rug.value.topHolders.slice(0, 10).map(x => Number(x.pct));
  const top1 = hs.length ? Math.max(...hs) : NaN, top10 = hs.reduce((a, b) => a + b, 0);
  const R = [], liq = Number(m.liquidity?.usd || 0), vol = Number(m.volume?.h24 || 0), sells = Number(m.txns?.h24?.sells || 0), score = Number(rug.value?.score), price = Number(m.priceUsd || 0);
  if (!(price > 0)) R.push("no price");
  if (liq < 10000) R.push("liquidity<10k");
  if (vol < 1000) R.push("volume<1k");
  if (sells <= 0) R.push("no sells");
  if (!info || info.mint) R.push("mint authority");
  if (!info || info.freeze) R.push("freeze authority");
  if (!(top1 <= 30)) R.push("top holder>30%");
  if (!(hs.length && top10 <= 50)) R.push("top10>50%");
  if (!(Number.isFinite(score) && score <= 2500)) R.push("rugcheck");
  if ((info?.ext || []).some(t => RISKY_EXT.has(t))) R.push("risky extension");
  return { ok: !R.length, reasons: R, symbol: m.baseToken?.symbol || "?", name: m.baseToken?.name || "?" };
}


function ema(values, period) {
  if (!Array.isArray(values) || values.length < period) return null;
  const k = 2 / (period + 1);
  let v = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) v = values[i] * k + v * (1 - k);
  return v;
}
function rsiWilder(closes, period = 14) {
  if (!Array.isArray(closes) || closes.length <= period) return null;
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const delta = closes[i] - closes[i - 1];
    if (delta > 0) gain += delta; else loss -= delta;
  }
  let avgGain = gain / period, avgLoss = loss / period;
  for (let i = period + 1; i < closes.length; i++) {
    const delta = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(delta, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-delta, 0)) / period;
  }
  if (avgGain === 0 && avgLoss === 0) return 50;
  if (avgLoss === 0) return 100;
  if (avgGain === 0) return 0;
  return 100 - (100 / (1 + avgGain / avgLoss));
}
function analyzeCandles(raw) {
  const candles = (Array.isArray(raw) ? raw : []).map(x => ({
    time: Number(x[0]), open: Number(x[1]), high: Number(x[2]),
    low: Number(x[3]), close: Number(x[4]), volume: Number(x[5])
  })).filter(x => [x.time,x.open,x.high,x.low,x.close,x.volume].every(Number.isFinite)
    && x.time > 0 && x.open > 0 && x.high >= Math.max(x.open,x.close)
    && x.low > 0 && x.low <= Math.min(x.open,x.close) && x.volume >= 0)
    .sort((a,b)=>a.time-b.time);
  if (candles.length < 30) throw new Error("Not enough valid candles for chart analysis (minimum 30)");
  const closes = candles.map(x=>x.close), volumes=candles.map(x=>x.volume);
  const ema9=ema(closes,9), ema21=ema(closes,21);
  const rsi=rsiWilder(closes,14);
  const macdLine=ema(closes,12)-ema(closes,26);
  const macdSeries=[];
  for(let i=25;i<closes.length;i++)macdSeries.push(ema(closes.slice(0,i+1),12)-ema(closes.slice(0,i+1),26));
  const macdSignal=ema(macdSeries,9);
  const macdHist=macdLine-macdSignal;
  const recent=candles.slice(-20);
  let pv=0,vv=0;for(const x of recent){const typical=(x.high+x.low+x.close)/3;pv+=typical*x.volume;vv+=x.volume;}
  const vwap=vv>0?pv/vv:null;
  const last=candles[candles.length-1], prev=candles[candles.length-2];
  const support=Math.min(...recent.map(x=>x.low)), resistance=Math.max(...recent.map(x=>x.high));
  const avgVol=volumes.slice(-21,-1).reduce((a,b)=>a+b,0)/20, volumeRatio=avgVol>0?last.volume/avgVol:0;
  const bullish=(ema9>ema21?1:0)+(rsi>=50&&rsi<70?1:0)+(macdHist>0?1:0)+(vwap!==null&&last.close>vwap?1:0)+(last.close>prev.close?1:0);
  const bearish=(ema9<ema21?1:0)+(rsi<50?1:0)+(macdHist<0?1:0)+(vwap!==null&&last.close<vwap?1:0)+(last.close<prev.close?1:0);
  const signal=bullish>=4&&volumeRatio>=0.8?"BUY":bearish>=4?"SELL":"WAIT";
  return {signal,confidence:Math.round(Math.max(bullish,bearish)/5*100),candles:candles.length,price:last.close,changePct:(last.close/candles[0].open-1)*100,ema9,ema21,rsi,macd:macdLine,macdSignal,macdHist,vwap,support,resistance,volumeRatio,updatedAt:new Date(last.time*1000).toISOString(),warning:"Technical indicators are not a prediction. Confirm liquidity, slippage and token risks; signal does not execute trades."};
}

const today = () => new Date().toISOString().slice(0, 10);
async function load(env) {
  const cfg = { enabled: false, maxTradeSol: 0.01, maxOpen: 3, dailyMaxSol: 0.05, ...(await env.BOT_STATE.get(K + "cfg", "json") || {}) };
  const st = { positions: [], closed: [], log: [], seen: {}, day: { d: today(), spent: 0 }, ...(await env.BOT_STATE.get(K + "state", "json") || {}) };
  if (st.day.d !== today()) st.day = { d: today(), spent: 0 };
  return { cfg, st };
}
const clampCfg = c => ({ enabled: !!c.enabled, maxTradeSol: Math.min(LIM.maxTradeSol, Math.max(0.001, Number(c.maxTradeSol) || 0.01)), maxOpen: Math.min(LIM.maxOpen, Math.max(1, Math.round(Number(c.maxOpen) || 3))), dailyMaxSol: Math.min(LIM.dailyMaxSol, Math.max(0.005, Number(c.dailyMaxSol) || 0.05)) });
const log = (st, msg) => { st.log.unshift({ t: new Date().toISOString(), msg }); st.log = st.log.slice(0, 40) };

async function sellPos(env, sg, st, p, why) {
  // Never sell the wallet's whole mint balance: sell only the amount recorded for this position.
  const positionRaw = BigInt(p.tokensRaw || "0");
  if (positionRaw <= 0n) { log(st, `FAIL-CLOSED ${p.symbol}: invalid recorded token amount`); return }
  const { raw } = await tokenBal(env, sg.pub, p.mint);
  if (raw < positionRaw) {
    log(st, `FAIL-CLOSED ${p.symbol}: wallet balance below recorded position; no sale sent`);
    return;
  }
  const q = await quote(p.mint, WSOL, positionRaw.toString(), 500);
  const solBefore = await solBalance(env, sg.pub);
  const id = await swap(env, sg, q);
  const soldTime = await chainConfirmedAt(env, id);
  const solAfter = await solBalance(env, sg.pub);
  // Net wallet SOL change is the realized amount after transaction fees, unlike a Jupiter quote.
  const out = +(solAfter - solBefore).toFixed(9);
  if (!(out > 0)) {
    log(st, `FAIL-CLOSED ${p.symbol}: confirmed sale but no positive realized SOL delta; position retained for review`);
    return;
  }
  st.positions = st.positions.filter(x => x !== p);
  st.closed.unshift({ name: p.name || p.symbol, symbol: p.symbol, mint: p.mint, buySol: p.buySol, outSol: out, pnl: +(out - p.buySol).toFixed(5), tokensRaw: p.tokensRaw, dec: p.dec, boughtAt: p.boughtAt, buyTimeSource: p.buyTimeSource || "local-confirmation", buySig: p.sig, why, sig: id, t: soldTime.at, sellTimeSource: soldTime.source });
  st.closed = st.closed.slice(0, 30);
  log(st, `SOLD ${p.symbol} (${why}) → ${out.toFixed(5)} SOL net, pnl ${(out - p.buySol).toFixed(5)}`);
}
async function cycle(env, opts = {}) {
  calls = 0;
  const lock = await env.BOT_STATE.get(K + "lock");
  if (lock && Date.now() - Number(lock) < 150000 && !opts.force) return { skipped: "busy" };
  await env.BOT_STATE.put(K + "lock", String(Date.now()), { expirationTtl: 300 });
  const { cfg, st } = await load(env);
  try {
    const sg = await signer(env);
    // 1) exits always run
    for (const p of [...st.positions]) {
      try {
        const { raw } = await tokenBal(env, sg.pub, p.mint);
        if (raw <= 0n) { st.positions = st.positions.filter(x => x !== p); log(st, `${p.symbol}: balance gone, removed`); continue }
        const q = await quote(p.mint, WSOL, raw.toString(), 500);
        const val = Number(q.outAmount) / 1e9;
        p.lastValue = +val.toFixed(5);
        const why = opts.sellAll ? "manual" : val >= p.buySol * TP ? "take-profit" : val <= p.buySol * SL ? "stop-loss" : (Date.now() - Date.parse(p.boughtAt) > MAX_HOLD_MS ? "max-hold" : null);
        if (why) await sellPos(env, sg, st, p, why);
      } catch (e) { log(st, `exit error ${p.symbol}: ${e.message}`) }
    }
    // 2) entries
    if (cfg.enabled && !opts.sellAll) {
      const bal = await solBalance(env, sg.pub);
      const amt = cfg.maxTradeSol;
      if (st.positions.length < cfg.maxOpen && st.day.spent + amt <= cfg.dailyMaxSol && bal >= amt + FEE_RESERVE) {
        const prof = (await jget("https://api.dexscreener.com/token-profiles/latest/v1")).filter(t => t.chainId === "solana" && t.tokenAddress);
        let checked = 0;
        for (const t of prof) {
          if (checked >= 3 || calls > 28) break;
          if (st.positions.length >= cfg.maxOpen || st.day.spent + amt > cfg.dailyMaxSol) break;
          const mint = t.tokenAddress;
          if (st.positions.some(p => p.mint === mint)) continue;
          if (st.seen[mint] && Date.now() - st.seen[mint] < 2 * 3600e3) continue;
          st.seen[mint] = Date.now(); checked++;
          try {
            const r = await inspect(env, mint);
            if (!r.ok) { log(st, `skip ${r.symbol || mint.slice(0, 6)}: ${r.reasons.join(", ")}`); continue }
            const lamports = Math.round(amt * 1e9);
            const q = await quote(WSOL, mint, lamports);
            const back = await quote(mint, WSOL, q.outAmount, 500);   // honeypot / heavy-tax test
            if (Number(back.outAmount) < lamports * 0.8) { log(st, `skip ${r.symbol}: round-trip loss too high`); continue }
            // Snapshot before the swap so pre-existing wallet holdings are never attributed to this buy.
            const before = await tokenBal(env, sg.pub, mint);
            const solBefore = await solBalance(env, sg.pub);
            const id = await swap(env, sg, q);
            const boughtTime = await chainConfirmedAt(env, id);
            const after = await tokenBal(env, sg.pub, mint);
            const acquiredRaw = after.raw - before.raw;
            if (acquiredRaw <= 0n) {
              log(st, `FAIL-CLOSED ${r.symbol}: swap confirmed but acquired token delta is not positive; position not opened`);
              continue;
            }
            const solAfter = await solBalance(env, sg.pub);
            const actualCost = +(solBefore - solAfter).toFixed(9);
            if (!(actualCost > 0)) {
              log(st, `FAIL-CLOSED ${r.symbol}: unable to verify positive SOL spend; position not opened`);
              continue;
            }
            st.positions.push({ mint, symbol: r.symbol, name: r.name, buySol: actualCost, tokensRaw: acquiredRaw.toString(), dec: after.dec, boughtAt: boughtTime.at, buyTimeSource: boughtTime.source, sig: id });
            st.day.spent = +(st.day.spent + actualCost).toFixed(4);
            log(st, `BOUGHT ${r.symbol} for ${actualCost} SOL net`);
          } catch (e) { log(st, `entry error ${mint.slice(0, 6)}: ${e.message}`) }
        }
        for (const k of Object.keys(st.seen)) if (Date.now() - st.seen[k] > 6 * 3600e3) delete st.seen[k];
      } else log(st, `no entry (open ${st.positions.length}/${cfg.maxOpen}, spent ${st.day.spent}, sol ${bal.toFixed(4)})`);
    }
    st.lastRun = new Date().toISOString();
    return { ok: true };
  } catch (e) { log(st, "cycle error: " + e.message); st.lastRun = new Date().toISOString(); return { error: e.message } }
  finally { await env.BOT_STATE.put(K + "state", JSON.stringify(st)); await env.BOT_STATE.delete(K + "lock") }
}

async function authed(req, env) {
  const tok = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!env.BOT_LOGIN_PASSWORD || !tok) return false;
  const h = async s => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const a = await h(tok), b = await h(env.BOT_LOGIN_PASSWORD);
  let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  if (d !== 0) await sleep(1500);
  return d === 0;
}
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/bot/")) return env.ASSETS.fetch(req);
    if (!(await authed(req, env))) return json({ error: "unauthorized" }, 401);
    try {
      const { cfg, st } = await load(env);
      if (url.pathname === "/api/bot/chart") {
        calls = 0;
        const mint = (url.searchParams.get("mint") || "").trim();
        const tf = url.searchParams.get("tf") || "5m";
        if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return json({ error: "Invalid Solana mint address" }, 400);
        const frames = { "1m": ["minute",1], "5m": ["minute",5], "15m": ["minute",15], "1h": ["hour",1] };
        if (!frames[tf]) return json({ error: "Unsupported timeframe" }, 400);
        const pairs = await jget("https://api.dexscreener.com/latest/dex/tokens/" + encodeURIComponent(mint));
        const pair = (pairs.pairs || []).filter(p => p.chainId === "solana" && p.pairAddress).sort((a,b)=>(Number(b.liquidity?.usd)||0)-(Number(a.liquidity?.usd)||0))[0];
        if (!pair) return json({ error: "No Solana liquidity pool found for this mint" }, 404);
        const [timeframe,aggregate] = frames[tf];
        const endpoint = "https://api.geckoterminal.com/api/v2/networks/solana/pools/" + encodeURIComponent(pair.pairAddress) + "/ohlcv/" + timeframe + "?aggregate=" + aggregate + "&limit=100&currency=usd&token=" + encodeURIComponent(mint);
        const chart = await jget(endpoint);
        const intervalSeconds = aggregate * (timeframe === "hour" ? 3600 : 60);
        const nowSeconds = Math.floor(Date.now() / 1000);
        const candles = (chart.data?.attributes?.ohlcv_list || [])
          .filter(c => Array.isArray(c) && Number(c[0]) + intervalSeconds <= nowSeconds);
        const analysis = analyzeCandles(candles);
        return json({ mint, symbol: pair.baseToken?.symbol || "?", pool: pair.pairAddress, liquidityUsd: Number(pair.liquidity?.usd)||0, timeframe: tf, source: "GeckoTerminal", analysis });
      }
      if (url.pathname === "/api/bot/status") {
        let wallet = null, sol = null, alg = null, err = null;
        try { calls = 0; const sg = await signer(env); wallet = sg.pub; alg = sg.alg; sol = await solBalance(env, sg.pub) } catch (e) { err = e.message }
        return json({ configured: !!env.BOT_WALLET_KEY, wallet, sol, alg, err, cfg, caps: LIM, positions: st.positions, closed: st.closed.slice(0, 10), log: st.log.slice(0, 25), day: st.day, lastRun: st.lastRun || null });
      }
      if (req.method !== "POST") return json({ error: "POST required" }, 405);
      if (url.pathname === "/api/bot/config") {
        const body = await req.json().catch(() => ({}));
        const next = clampCfg({ ...cfg, ...body });
        await env.BOT_STATE.put(K + "cfg", JSON.stringify(next));
        return json({ ok: true, cfg: next });
      }
      if (url.pathname === "/api/bot/run") return json(await cycle(env, { force: true }));
      if (url.pathname === "/api/bot/sellall") { await env.BOT_STATE.put(K + "cfg", JSON.stringify({ ...cfg, enabled: false })); return json(await cycle(env, { force: true, sellAll: true })) }
      return json({ error: "not found" }, 404);
    } catch (e) { return json({ error: e.message }, 500) }
  },
  async scheduled(_e, env, ctx) { ctx.waitUntil(cycle(env)) }
};
