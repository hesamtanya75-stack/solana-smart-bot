// Strategy lab: PAPER ONLY. Several rule sets watch the same market data side by side.
// No wallet, no keys, no signing, no orders: it only reads public Jupiter token and price data.
const SOL = "So11111111111111111111111111111111111111112";
const API = "https://api.jup.ag";
const BET = 5;                        // virtual dollars per position
const MAX_OPEN = 5;                   // per strategy
const REBUY_MS = 6 * 3600e3;
const LOST_PRICE_MS = 3600e3;         // no price for 1h => counted as a total loss
const MAX_PRICE_RATIO = 20;           // 20x the entry price between ticks = bad price data, not a trade
const LOG_MAX = 1000;                 // closed trades kept per strategy, for learning
export const PASS = { closed: 200, days: 14 };

// cost = assumed slippage + fees on EACH side; age in minutes; h1/h24 = price change in %
export const STRATEGIES = {
  young:    { title: "کۆینی نوێ (بۆ بەراورد)", age: [15, 1440], liq: 5000,   h1: [-30, 150], h24: null,      tp: 40, sl: 15, holdH: 6,  cost: 0.03 },
  big:      { title: "کۆینی گەورە و کۆن",      age: [10080, 1e9], liq: 250000, h1: [0, 15],   h24: [2, 100],  tp: 12, sl: 7,  holdH: 24, cost: 0.005 },
  dip:      { title: "کڕین لە دابەزینی کاتی",  age: [1440, 1e9],  liq: 100000, h1: [-12, -3], h24: [15, 200], tp: 15, sl: 10, holdH: 12, cost: 0.01 },
  trend:    { title: "شوێنکەوتنی ڕەوت",        age: [1440, 1e9],  liq: 100000, h1: [3, 30],   h24: [10, 200], tp: 30, sl: 10, holdH: 24, cost: 0.01, trail: [15, 8] }
};

// Every missing field rejects the token (fail closed).
export function readToken(t, now) {
  const num = v => typeof v === "number" && Number.isFinite(v) ? v : null;
  const created = Date.parse(t?.firstPool?.createdAt || "");
  const token = {
    mint: t?.id, symbol: String(t?.symbol || "").slice(0, 12), price: num(t?.usdPrice), liq: num(t?.liquidity),
    age: Number.isFinite(created) ? (now - created) / 60000 : null,
    h1: num(t?.stats1h?.priceChange), h24: num(t?.stats24h?.priceChange),
    buys: num(t?.stats1h?.numBuys), sells: num(t?.stats1h?.numSells)
  };
  if ([token.price, token.liq, token.age, token.h1, token.h24, token.buys, token.sells].includes(null)) return null;
  if (!token.mint || token.mint === SOL || !(token.price > 0)) return null;
  if (t.audit?.mintAuthorityDisabled !== true || t.audit?.freezeAuthorityDisabled !== true) return null;
  if (Number(t.audit?.topHoldersPercentage) > 60) return null;
  if ((t.tags || []).some(tag => /stable|lst/i.test(tag))) return null;
  return token;
}

export function matches(rule, t) {
  const within = (v, range) => !range || (v >= range[0] && v <= range[1]);
  return within(t.age, rule.age) && t.liq >= rule.liq && within(t.h1, rule.h1) && within(t.h24, rule.h24) &&
    t.buys + t.sells >= 20 && t.buys > t.sells;
}

export function emptyState(now) {
  return { startedAt: now, solStart: null, solNow: null, lastTick: null, info: "", books: Object.fromEntries(
    Object.keys(STRATEGIES).map(k => [k, { open: [], closed: 0, wins: 0, net: 0, best: [], recent: {} }])) };
}

function close(book, pos, value, now) {
  const pnl = value - BET;
  book.closed++;
  if (pnl > 0) book.wins++;
  book.net += pnl;
  book.best = [...book.best, pnl].sort((a, b) => b - a).slice(0, 3);
  book.recent[pos.mint] = now;
  (book.log ||= []).push({ s: pos.symbol, pct: +(pnl / BET * 100).toFixed(2), min: Math.round((now - pos.at) / 60000), f: pos.f });
  if (book.log.length > LOG_MAX) book.log.splice(0, book.log.length - LOG_MAX);
}

const GROUPS = [
  ["بڕی پارەی کۆین", 1, [[50e3, "کەمتر لە 50k"], [250e3, "50k-250k"], [1e6, "250k-1M"], [Infinity, "زیاتر لە 1M"]]],
  ["تەمەن", 0, [[1440, "کەمتر لە 1 ڕۆژ"], [10080, "1-7 ڕۆژ"], [43200, "7-30 ڕۆژ"], [Infinity, "زیاتر لە 30 ڕۆژ"]]],
  ["گۆڕانی 1 کاتژمێر", 2, [[0, "دابەزیوە"], [5, "0-5%"], [15, "5-15%"], [Infinity, "زیاتر لە 15%"]]]
];
// Average result of recorded trades, split by what the coin looked like when it was bought.
export function breakdown(log = []) {
  const rows = log.filter(r => r.f);
  return GROUPS.map(([title, i, buckets]) => ({
    title,
    rows: buckets.map(([max, label], n) => {
      const min = n ? buckets[n - 1][0] : -Infinity;
      const hit = rows.filter(r => r.f[i] >= min && r.f[i] < max);
      return { label, n: hit.length, avg: hit.length ? hit.reduce((a, r) => a + r.pct, 0) / hit.length : 0 };
    }).filter(r => r.n)
  }));
}

// Removes results already booked from bad price data (only the 3 best are stored, so those are checked).
export function repair(state) {
  const limit = BET * (MAX_PRICE_RATIO - 1);
  for (const book of Object.values(state.books)) {
    const bad = book.best.filter(pnl => pnl > limit);
    if (!bad.length) continue;
    book.net -= bad.reduce((a, x) => a + x, 0);
    book.closed -= bad.length;
    book.wins -= bad.length;
    book.best = book.best.filter(pnl => pnl <= limit);
  }
  return state;
}

// Pure step: exits first (at the price seen now, gaps included), then entries.
export function step(state, tokens, prices, now) {
  state.lastTick = now;
  if (prices[SOL] > 0) { state.solStart ??= prices[SOL]; state.solNow = prices[SOL]; }
  for (const [key, rule] of Object.entries(STRATEGIES)) {
    const book = state.books[key];
    for (const [mint, at] of Object.entries(book.recent)) if (now - at > REBUY_MS) delete book.recent[mint];
    book.open = book.open.filter(pos => {
      const price = prices[pos.mint];
      if (!(price > 0)) {
        if (now - pos.seenAt < LOST_PRICE_MS) return true;
        close(book, pos, 0, now); return false;
      }
      // Bad data: drop the position without counting it as a win or a loss.
      if (price > pos.price * MAX_PRICE_RATIO) { book.recent[pos.mint] = now; return false; }
      pos.seenAt = now; pos.peak = Math.max(pos.peak, price);
      const change = (price / pos.price - 1) * 100;
      const trailed = rule.trail && (pos.peak / pos.price - 1) * 100 >= rule.trail[0] &&
        price <= pos.peak * (1 - rule.trail[1] / 100);
      if (change < rule.tp && change > -rule.sl && !trailed && now - pos.at < rule.holdH * 3600e3) return true;
      close(book, pos, BET * (price * (1 - rule.cost)) / (pos.price * (1 + rule.cost)), now); return false;
    });
    for (const t of tokens) {
      if (book.open.length >= MAX_OPEN) break;
      if (book.recent[t.mint] || book.open.some(p => p.mint === t.mint) || !matches(rule, t)) continue;
      book.open.push({ mint: t.mint, symbol: t.symbol, price: t.price, peak: t.price, at: now, seenAt: now,
        f: [Math.round(t.age), Math.round(t.liq), t.h1, t.h24] });   // age (min), liquidity, 1h %, 24h %
    }
  }
  return state;
}

export function summary(state, now) {
  const days = state ? (now - state.startedAt) / 86400e3 : 0;
  if (!state) return { started: false };
  return {
    started: true, days, lastTick: state.lastTick, info: state.info, need: PASS,
    solChange: state.solStart ? (state.solNow / state.solStart - 1) * 100 : null,
    strategies: Object.entries(STRATEGIES).map(([key, rule]) => {
      const b = state.books[key];
      const withoutBest = b.net - b.best.reduce((a, x) => a + Math.max(0, x), 0);
      return { key, title: rule.title, open: b.open.length, closed: b.closed, recorded: (b.log || []).filter(r => r.f).length, groups: breakdown(b.log), wins: b.wins, net: b.net, withoutBest,
        passed: b.closed >= PASS.closed && days >= PASS.days && withoutBest > 0 };
    })
  };
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function getJson(env, path) {
  const headers = { Accept: "application/json" };
  if (env.JUPITER_API_KEY) headers["x-api-key"] = String(env.JUPITER_API_KEY).trim();
  const r = await fetch(API + path, { headers, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error("Jupiter HTTP " + r.status);
  return r.json();
}

export class StrategyLab {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; this.gap = 2500; } // keyless limit is about 1 request / 2 s
  async fetch(request) {
    if (new URL(request.url).pathname === "/tick") await this.tick();
    return Response.json(summary(await this.ctx.storage.get("state"), Date.now()));
  }
  async tick() {
    const state = repair((await this.ctx.storage.get("state")) || emptyState(Date.now()));
    const raw = [], errors = [];
    for (const path of ["/tokens/v2/toptrending/1h?limit=100", "/tokens/v2/toporganicscore/24h?limit=100"]) {
      try { raw.push(...await getJson(this.env, path)); } catch (e) { errors.push(e.message); }
      await pause(this.gap);
    }
    const now = Date.now();
    const tokens = [...new Map(raw.map(t => [t?.id, readToken(t, now)])).values()].filter(Boolean);
    const ids = [...new Set([SOL, ...Object.values(state.books).flatMap(b => b.open.map(p => p.mint))])];
    let prices = null;
    try {
      const data = await getJson(this.env, "/price/v3?ids=" + ids.join(","));
      prices = Object.fromEntries(ids.map(id => [id, Number(data?.[id]?.usdPrice || 0)]));
    } catch (e) { errors.push(e.message); }
    state.info = "tokens " + raw.length + ", usable " + tokens.length + (errors.length ? ", " + errors.join("; ") : "");
    // Without a price answer nothing is judged: an outage must not look like a rug.
    if (prices) step(state, tokens, prices, now);
    else for (const b of Object.values(state.books)) for (const p of b.open) p.seenAt = now;
    await this.ctx.storage.put("state", state);
    console.info("strategy lab", state.info);
  }
}

export function labStub(env) {
  return env.STRATEGY_LAB?.get(env.STRATEGY_LAB.idFromName("lab"));
}
