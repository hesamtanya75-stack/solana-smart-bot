// live-worker.js — wraps the existing worker.js WITHOUT modifying it.
// wrangler.jsonc "main" points here. worker.js keeps doing discovery, checks and paper trades;
// after each cron run this file mirrors them as real swaps (only when LIVE_TRADING === "on").
import base from "./worker.js";
import { liveBuy, liveSweep } from "./live-trading.js";

export default {
  fetch(request, env, ctx) {
    // TEMPORARY diagnostic: shows only the LENGTH of the login password secret and
    // whether it has stray spaces/non-English characters. Remove after fixing login.
    if (new URL(request.url).pathname === "/pw-check") {
      const p = String(env.BOT_LOGIN_PASSWORD || "");
      return new Response(JSON.stringify({
        configured: p.length > 0,
        length: p.length,
        hasEdgeWhitespace: p !== p.trim(),
        hasNonAscii: /[^\x20-\x7e]/.test(p)
      }), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    // TEMPORARY diagnostic: tests the Alchemy secret exactly as the Worker sees it.
    // Shows only length/format flags and the HTTP result, never the key itself.
    if (new URL(request.url).pathname === "/rpc-check") {
      return (async () => {
        const raw = String(env.ALCHEMY_API_KEY || "");
        const key = raw.trim();
        const info = {
          configured: raw.length > 0,
          length: raw.length,
          isUrl: /^https:\/\//i.test(key),
          hasEdgeWhitespace: raw !== key,
          startsWithAlch: key.startsWith("alch_"),
          hostLooksRight: false
        };
        try {
          const url = info.isUrl ? key.replace(/\/+$/, "") : "https://solana-mainnet.g.alchemy.com/v2/" + key;
          const u = new URL(url);
          info.hostLooksRight = u.hostname === "solana-mainnet.g.alchemy.com" && u.pathname.startsWith("/v2/");
          const r = await fetch(url, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot", params: [] }),
            signal: AbortSignal.timeout(8000)
          });
          info.httpStatus = r.status;
          const text = await r.text();
          info.responseStart = text.slice(0, 120).split(key).join("[KEY]");
        } catch (e) {
          info.error = String(e?.message || e).slice(0, 120);
        }
        return new Response(JSON.stringify(info), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
      })();
    }
    return base.fetch(request, env, ctx);
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      const startedAt = Date.now();
      const pending = [];
      // Run the original cron job and wait for everything it schedules.
      await base.scheduled(event, env, { waitUntil: p => pending.push(p) });
      await Promise.allSettled(pending);

      if (env.LIVE_TRADING !== "on" || !env.BOT_STATE) return;
      try {
        const state = await env.BOT_STATE.get("bot_state", "json");
        const trades = Array.isArray(state?.trades) ? state.trades : [];

        // 1) Sell live positions whose paper trade just exited (also retries failed sells).
        try { await liveSweep(env, { trades }); }
        catch (e) { console.error("live sweep failed", String(e?.message || e)); }

        // 2) Buy live for paper buys made in THIS cron run.
        const fresh = trades.filter(t => !t.sold && Date.parse(t.boughtAt) >= startedAt - 5000);
        for (const t of fresh) {
          try { console.info("live buy", t.mint, await liveBuy(env, t.mint, t.symbol)); }
          catch (e) { console.error("live buy failed", t.mint, String(e?.message || e)); }
        }
      } catch (e) {
        console.error("live wrapper failed", String(e?.message || e));
      }
    })());
  }
};
