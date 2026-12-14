// live-worker.js — wraps the existing worker.js WITHOUT modifying it.
// wrangler.jsonc "main" points here. worker.js keeps doing discovery, checks and paper trades;
// after each cron run this file mirrors them as real swaps (see live-trading.js for the safety rules).
// It also serves the /live/* API used by /bot.html and embeds /bot.html into the dashboard "Bot" tab.
import base from "./worker.js";
import { liveBuy, liveSweep, liveStatus, setLiveSettings, resumeLive, sellAll, sendSol } from "./live-trading.js";

const jsonRes = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
});

async function sessionOk(request, env) {
  const m = (request.headers.get("Authorization") || "").match(/^Bearer ([0-9a-f-]{36})$/i);
  if (!m || !env?.BOT_STATE) return false;
  const s = await env.BOT_STATE.get("session:" + m[1], "json");
  return !!s && Number(s.expiresAt) > Date.now();
}

async function handleLive(request, env, path) {
  if (!(await sessionOk(request, env))) return jsonRes({ error: "Unauthorized" }, 401);
  try {
    if (path === "/live/status" && request.method === "GET") {
      return jsonRes({ ok: true, ...(await liveStatus(env)) });
    }
    if (request.method !== "POST") return jsonRes({ error: "Not found" }, 404);
    const body = await request.json().catch(() => ({}));

    if (path === "/live/settings") {
      await setLiveSettings(env, body);
      return jsonRes({ ok: true });
    }
    if (path === "/live/resume") {
      await resumeLive(env);
      return jsonRes({ ok: true });
    }
    if (path === "/live/sell-all") {
      return jsonRes({ ok: true, results: await sellAll(env) });
    }
    // Manual real buy of one coin typed in /bot. Order matters:
    //   1) cheap live pre-checks (so no orphan paper trade is created),
    //   2) worker.js /api/paper-buy runs the full safety inspection and opens the paper trade,
    //   3) liveBuy makes the real swap. The existing liveSweep sells it when the paper trade exits.
    if (path === "/live/buy") {
      const mint = String(body.mint || "").trim();
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return jsonRes({ error: "ئەدرەسی کۆین دروست نییە" }, 400);
      const st = await liveStatus(env);
      if (!st.masterOn) return jsonRes({ error: "LIVE_TRADING لە Cloudflare ڕێکنەخراوە بە on" }, 409);
      if (!st.armed) return jsonRes({ error: "سەرەتا «چالاککردنی کڕینی ڕاستەقینە» بکە" }, 409);
      if (st.halted) return jsonRes({ error: "بۆتەکە وەستێنراوە: " + st.haltReason }, 409);
      if (st.walletError || st.sol == null) return jsonRes({ error: "وۆڵێت ئامادە نییە: " + (st.walletError || "") }, 409);
      const need = Number(st.buySol) + 0.02;
      if (st.sol < need) return jsonRes({ error: "باڵانسی وۆڵێت کەمە؛ پێویستە لانیکەم " + need.toFixed(3) + " SOL" }, 409);
      const pr = await base.fetch(new Request(new URL("/api/paper-buy", request.url), {
        method: "POST",
        headers: { "Authorization": request.headers.get("Authorization") || "", "Content-Type": "application/json" },
        body: JSON.stringify({ mint })
      }), env, {});
      const pdata = await pr.json().catch(() => ({}));
      if (!pr.ok) return jsonRes({ error: pdata.error || ("پشکنین تێنەپەڕی (" + pr.status + ")") }, pr.status);
      const live = await liveBuy(env, mint, pdata.trade?.symbol || "");
      return jsonRes({ ok: true, live });
    }
    if (path === "/live/send") {
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const failKey = "send_fail:" + ip;
      const fails = await env.BOT_STATE.get(failKey, "json") || { count: 0 };
      if (Number(fails.count || 0) >= 5) return jsonRes({ error: "زۆر هەوڵی هەڵە؛ ١٥ خولەک چاوەڕێ بکە" }, 429);
      if (!env.BOT_LOGIN_PASSWORD || typeof body.password !== "string" || body.password !== env.BOT_LOGIN_PASSWORD) {
        await env.BOT_STATE.put(failKey, JSON.stringify({ count: Number(fails.count || 0) + 1 }), { expirationTtl: 900 });
        return jsonRes({ error: "وشەی نهێنی هەڵەیە" }, 401);
      }
      const to = String(body.to || "").trim();
      const locked = String(env.WITHDRAW_ADDRESS || "").trim();
      if (locked && to !== locked) return jsonRes({ error: "تەنها بۆ ناونیشانی پاراستراو (WITHDRAW_ADDRESS) دەتوانرێت بنێردرێت" }, 403);
      const lamports = Math.floor(Number(body.amountSol) * 1e9);
      const result = await sendSol(env, to, lamports);
      await env.BOT_STATE.delete(failKey).catch(() => {});
      return jsonRes({ ok: true, ...result });
    }
    return jsonRes({ error: "Not found" }, 404);
  } catch (e) {
    return jsonRes({ error: String(e?.message || e).slice(0, 200) }, 400);
  }
}

// Injected into the dashboard: hides the old browser-only bot card and embeds /bot.html in the "Bot" tab.
// NOTE: no backticks or dollar-brace sequences inside this string.
const EMBED = `<style>.botcard{display:none!important}#srvBot iframe{width:100%;border:0;display:block;border-radius:14px;background:#07061a}</style>
<script>
(function () {
  if (window.__srvBot) return; window.__srvBot = 1;
  var main = document.querySelector("main.wrap"); if (!main) return;
  var s = document.createElement("section");
  s.id = "srvBot"; s.className = "box full"; s.setAttribute("data-t", "bot"); s.style.padding = "0"; s.style.order = "1";
  var f = document.createElement("iframe");
  f.src = "/bot.html?embed=1"; f.height = "900"; f.setAttribute("title", "bot");
  s.appendChild(f);
  main.insertBefore(s, main.children[1] || null);
  window.addEventListener("message", function (e) {
    if (e.origin !== location.origin) return;
    var h = e.data && e.data.botH;
    if (typeof h === "number" && h > 200 && h < 8000) f.height = String(Math.ceil(h));
  });
})();
</script>`;

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/live/")) return handleLive(request, env, path);

    const res = await base.fetch(request, env, ctx);
    const type = res.headers.get("Content-Type") || "";
    const isPage = path === "/" || path === "/index.html" || path === "/app" || path === "/app.html";
    if (request.method === "GET" && isPage && res.ok && type.includes("text/html")) {
      const headers = new Headers(res.headers);
      headers.delete("content-length");
      return new HTMLRewriter()
        .on("body", { element(e) { e.append(EMBED, { html: true }); } })
        .transform(new Response(res.body, { status: res.status, headers }));
    }
    return res;
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      const startedAt = Date.now();
      const pending = [];
      // Run the original cron job and wait for everything it schedules.
      await base.scheduled(event, env, { waitUntil: p => pending.push(p) });
      await Promise.allSettled(pending);
      if (!env.BOT_STATE || !env.LIVE_WALLET_KEY) return;

      try {
        const state = await env.BOT_STATE.get("bot_state", "json");
        const trades = Array.isArray(state?.trades) ? state.trades : [];

        // 1) Sell live positions whose paper trade exited (always allowed, retries failures).
        try { await liveSweep(env, { trades }); }
        catch (e) { console.error("live sweep failed", String(e?.message || e)); }

        // 2) Buy live for paper buys made in THIS run (needs LIVE_TRADING=on AND armed in dashboard).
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
