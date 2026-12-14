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
const EMBED = `<style>#srvBot iframe{width:100%;border:0;display:block;border-radius:14px;background:#07061a}</style>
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
</script>
<script>
// Turns the "ڕۆبۆتی ئۆتۆماتیکی" card (paper stats) into the REAL bot card:
// real wallet balance / profit / loss, and start + stop control the real bot.
(function () {
  var card = document.querySelector(".botcard");
  if (!card || window.__liveCard) return; window.__liveCard = 1;
  var bs = card.querySelector(".bs"), extra = card.querySelector(".extra"), trades = document.getElementById("trades");
  if (extra) extra.style.display = "none";
  if (trades) trades.style.display = "none";
  var h2 = card.querySelector("h2");
  if (h2 && h2.lastChild && h2.lastChild.nodeType === 3) h2.lastChild.nodeValue = "ڕۆبۆتی ڕاستەقینە";
  var nb = document.createElement("div"); nb.className = "bs";
  nb.innerHTML = '<h3>🏆 ئاماری بۆتی ڕاستەقینە</h3><p><span>باڵانس:</span><b id="lvBal">—</b></p><p><span>قازانج:</span><b class="good" id="lvProfit">—</b></p><p><span>زیان:</span><b class="bad" id="lvLoss">—</b></p><p><span>مامەڵە:</span><b id="lvCnt">—</b></p>';
  if (bs) { bs.style.display = "none"; bs.parentNode.insertBefore(nb, bs); }
  var msg = document.createElement("p"); msg.className = "note"; msg.style.cssText = "margin-top:8px;font-size:15px";
  card.appendChild(msg);
  function fresh(id) { var o = document.getElementById(id); if (!o) return null; var n = o.cloneNode(true); o.parentNode.replaceChild(n, o); return n; }
  var start = fresh("botStart"), stop = fresh("botStop");
  function tok() { try { return localStorage.getItem("ssb_token") || ""; } catch (e) { return ""; } }
  function call(path, method, body) {
    return fetch(path, { method: method, headers: { "Content-Type": "application/json", "Authorization": "Bearer " + tok() }, body: body ? JSON.stringify(body) : undefined, cache: "no-store" })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, data: j }; }); });
  }
  function f4(n) { return (Math.round(n * 10000) / 10000).toFixed(4); }
  function put(id, t) { var e = document.getElementById(id); if (e) e.textContent = t; }
  function refresh() {
    if (!tok()) { msg.textContent = "بۆ بینینی ئاماری ڕاستەقینە لە بەشی «بۆت» بچۆ ژوورەوە."; return Promise.resolve(); }
    return call("/live/status", "GET").then(function (r) {
      var s = r.data;
      if (r.status === 401) { msg.textContent = "سێشنەکە بەسەرچووە؛ لە بەشی «بۆت» دووبارە بچۆ ژوورەوە."; return; }
      if (!s || s.error) { msg.textContent = "هەڵە: " + ((s && s.error) || r.status); return; }
      var profit = 0, loss = 0, n = 0;
      (s.positions || []).forEach(function (p) {
        n++;
        if (p.sold && p.receivedSol != null) { var d = p.receivedSol - p.spentSol; if (d > 0) profit += d; else loss -= d; }
      });
      put("lvBal", s.sol == null ? "—" : f4(s.sol) + " SOL");
      put("lvProfit", "+" + f4(profit) + " SOL");
      put("lvLoss", f4(loss) + " SOL");
      put("lvCnt", n + " (دوایین ١٠)");
      if (start) start.style.opacity = s.armed ? 0.55 : 1;
      if (stop) stop.style.opacity = s.armed ? 1 : 0.55;
      var w = [];
      if (!s.masterOn) w.push("LIVE_TRADING لە Cloudflare off ـە");
      if (s.halted) w.push("وەستێنراوە: " + s.haltReason);
      if (s.sol != null && s.sol < Number(s.buySol) + 0.02) w.push("باڵانس کەمە");
      msg.textContent = (s.armed ? "✅ بۆتی ڕاستەقینە چالاکە" : "⛔ بۆتی ڕاستەقینە ڕاوەستاوە") + (w.length ? " · " + w.join(" · ") : "");
    }).catch(function (e) { msg.textContent = "هەڵە: " + e.message; });
  }
  if (start) start.addEventListener("click", function () {
    if (!tok()) { msg.textContent = "سەرەتا لە بەشی «بۆت» بچۆ ژوورەوە."; return; }
    if (!confirm("بۆتی ڕاستەقینە دەست پێدەکات و بە پارەی ڕاستەقینە دەکڕێت. دڵنیایت؟")) return;
    call("/live/settings", "POST", { enabled: true }).then(function (r) {
      if (!r.data.ok) { msg.textContent = "هەڵە: " + (r.data.error || r.status); return; }
      return call("/api/automation", "POST", { enabled: true, paused: false }).then(refresh);
    });
  });
  if (stop) stop.addEventListener("click", function () {
    if (!tok()) { msg.textContent = "سەرەتا لە بەشی «بۆت» بچۆ ژوورەوە."; return; }
    call("/live/settings", "POST", { enabled: false }).then(function (r) {
      if (!r.data.ok) { msg.textContent = "هەڵە: " + (r.data.error || r.status); return; }
      return call("/api/automation", "POST", { enabled: false }).then(refresh);
    });
  });
  refresh(); setInterval(refresh, 6000);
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
