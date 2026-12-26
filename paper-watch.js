// Paper-only exits while the page is closed. No wallet, signing or live calls.
// The browser writes only WATCH and the cron writes only RESULT, so they never overwrite each other.
const WATCH = "paper:v1:watch", RESULT = "paper:v1:exits";
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
});
const idOf = p => p.mint + "|" + p.bAt;
const read = async env => (await env.BOT_STATE.get(RESULT, "json")) || { sold: {}, peak: {} };

export async function paperWatchApi(request, env) {
  if (request.method === "GET") return json({ ok: true, sold: (await read(env)).sold });
  if (request.method !== "POST") return json({ ok: false }, 405);
  const body = await request.json().catch(() => null);
  if (!Array.isArray(body?.positions)) return json({ ok: false, error: "positions required" }, 400);
  const list = body.positions.slice(0, 30)
    .map(p => ({ mint: String(p?.mint), buy: Number(p?.buy), peak: Number(p?.peak) || 0, bAt: Number(p?.bAt) }))
    .filter(p => MINT.test(p.mint) && p.buy > 0 && p.bAt > 0);
  await env.BOT_STATE.put(WATCH, JSON.stringify(list));
  return json({ ok: true, watching: list.length });
}

export function exitReason(p, price, peak) {
  const top = peak / p.buy, drop = price / peak;
  if (price <= p.buy * 0.80) return "stop-loss";
  if ((top >= 1.30 && drop <= 0.88) || (top >= 1.20 && drop <= 0.85)) return "پاراستنی قازانج";
  if (top >= 1.15 && price <= p.buy * 1.01) return "گەڕایەوە بۆ نرخی کڕین";
  return "";
}

async function prices(mints) {
  const out = new Map();
  try {
    const r = await fetch("https://lite-api.jup.ag/price/v3?ids=" + mints.join(","), { signal: AbortSignal.timeout(5000) });
    if (r.ok) { const j = await r.json(); for (const m of mints) if (Number(j?.[m]?.usdPrice) > 0) out.set(m, Number(j[m].usdPrice)); }
  } catch {}
  const rest = mints.filter(m => !out.has(m));
  if (rest.length) try {
    const r = await fetch("https://api.dexscreener.com/latest/dex/tokens/" + rest.join(","), { signal: AbortSignal.timeout(5000) });
    const best = new Map();
    for (const x of (await r.json()).pairs || []) {
      const m = x.baseToken?.address;
      if (x.chainId === "solana" && rest.includes(m) && (!best.has(m) || (x.liquidity?.usd || 0) > (best.get(m).liquidity?.usd || 0))) best.set(m, x);
    }
    for (const [m, x] of best) if (Number(x.priceUsd) > 0) out.set(m, Number(x.priceUsd));
  } catch {}
  return out;
}

export async function paperWatchScheduled(env) {
  if (!env?.BOT_STATE) return;
  const list = (await env.BOT_STATE.get(WATCH, "json")) || [];
  if (!list.length) return;
  const state = await read(env), before = JSON.stringify(state);
  const open = list.filter(p => !state.sold[idOf(p)]);
  if (!open.length) return;
  const px = await prices([...new Set(open.map(p => p.mint))]);
  for (const p of open) {
    const price = px.get(p.mint), id = idOf(p);
    if (!price) continue;
    const known = Math.max(p.buy, p.peak, state.peak[id] || 0), peak = Math.max(known, price);
    if (price > known * 1.01) state.peak[id] = price; // limit KV writes
    const why = exitReason(p, price, peak);
    if (why) state.sold[id] = { price, why, at: Date.now() };
  }
  const ids = new Set(list.map(idOf));
  for (const map of [state.sold, state.peak]) for (const id of Object.keys(map)) if (!ids.has(id)) delete map[id];
  if (JSON.stringify(state) !== before) await env.BOT_STATE.put(RESULT, JSON.stringify(state));
}
