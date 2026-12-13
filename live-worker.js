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
