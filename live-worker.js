// live-worker.js — wraps the existing worker.js WITHOUT modifying it.
// wrangler.jsonc "main" points here. worker.js keeps doing discovery, checks and paper trades;
// after each cron run this file mirrors them as real swaps (only when LIVE_TRADING === "on").
// It also injects a small "auto bot" status panel into the main dashboard page.
import base from "./worker.js";
import { liveBuy, liveSweep } from "./live-trading.js";

// Floating panel injected at the end of <body> of "/" and "/index.html".
// NOTE: no backticks or dollar-brace sequences inside the script below.
const PANEL = `
<div id="abp" dir="rtl" style="position:fixed;left:8px;right:8px;bottom:calc(96px + env(safe-area-inset-bottom,0px));z-index:2147483000;font:14px system-ui,sans-serif;color:#fff">
  <div id="abpBar" style="background:#1b1650;border:1px solid #6d4aff;border-radius:14px;padding:10px 14px;display:flex;justify-content:space-between;align-items:center;cursor:pointer">
    <span id="abpTitle">🤖 بۆتی ئۆتۆماتیک</span><span id="abpArrow">▲</span>
  </div>
  <div id="abpBody" style="display:none;margin-top:6px;max-height:60vh;overflow:auto;background:#15133a;border:1px solid #3b2f8f;border-radius:14px;padding:12px"></div>
</div>
<script>
(function () {
  var tok = null; try { tok = sessionStorage.getItem("tok"); } catch (e) {}
  var body = document.getElementById("abpBody");
  var title = document.getElementById("abpTitle");
  var arrow = document.getElementById("abpArrow");
  var challenge = null, isOpen = false, timer = null;

  function el(tag, text, css) {
    var n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (css) n.style.cssText = css;
    return n;
  }
  function btn(text, bg, fn) {
    var b = el("button", text, "width:100%;padding:12px;margin-top:8px;border:0;border-radius:10px;font-size:15px;color:#fff;background:" + bg);
    b.onclick = fn; return b;
  }
  async function api(path, method, data, auth) {
    var h = { "Content-Type": "application/json" };
    if (auth && tok) h["Authorization"] = "Bearer " + tok;
    var r = await fetch(path, { method: method, headers: h, body: data ? JSON.stringify(data) : undefined, cache: "no-store" });
    var j = await r.json().catch(function () { return {}; });
    return { status: r.status, data: j };
  }
  function loginView(msg) {
    title.textContent = "🤖 بۆتی ئۆتۆماتیک (چوونەژوورەوە پێویستە)";
    body.textContent = "";
    var pw = el("input", null, "width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid #4b3fb0;background:#0b0a22;color:#fff;font-size:16px;direction:ltr");
    pw.type = "password"; pw.placeholder = "وشەی نهێنی";
    var code = el("input", null, "display:none;width:100%;box-sizing:border-box;padding:12px;margin-top:8px;border-radius:10px;border:1px solid #4b3fb0;background:#0b0a22;color:#fff;font-size:16px;direction:ltr");
    code.placeholder = "کۆدی Authenticator"; code.inputMode = "numeric";
    if (challenge) code.style.display = "block";
    var note = el("div", msg || "", "margin-top:8px;color:#ffd166");
    body.appendChild(pw); body.appendChild(code);
    body.appendChild(btn("چوونەژوورەوە", "#6d4aff", async function () {
      var r = challenge
        ? await api("/api/login/totp", "POST", { challengeId: challenge, code: code.value.trim() })
        : await api("/api/login", "POST", { password: pw.value });
      if (r.data && r.data.mfaRequired) { challenge = r.data.challengeId; loginView("کۆدی Authenticator بنووسە"); return; }
      if (r.data && r.data.token) {
        tok = r.data.token; challenge = null;
        try { sessionStorage.setItem("tok", tok); } catch (e) {}
        refresh(); return;
      }
      loginView((r.data && r.data.error) || ("هەڵە " + r.status));
    }));
    body.appendChild(note);
  }
  function row(k, v) {
    var d = el("div", null, "display:flex;justify-content:space-between;gap:10px;padding:4px 0;border-bottom:1px solid #2a2660");
    d.appendChild(el("span", k, "color:#b8b2ff"));
    d.appendChild(el("span", v, "direction:ltr;text-align:left;word-break:break-word"));
    return d;
  }
  async function setAuto(p) { await api("/api/automation", "POST", p, true); refresh(); }
  function render(s) {
    var trades = Array.isArray(s.trades) ? s.trades : [];
    var openT = trades.filter(function (t) { return !t.sold; });
    var closed = trades.filter(function (t) { return t.sold; });
    var on = s.autoEnabled === true && s.paused !== true;
    title.textContent = "🤖 بۆتی ئۆتۆماتیک: " + (on ? "✅ چالاکە" : (s.autoEnabled ? "⏸ وەستێنراوە" : "⛔ ناچالاکە"));
    body.textContent = "";
    body.appendChild(row("دۆخ", on ? "چالاک (paper)" : (s.autoEnabled ? "وەستێنراو" : "ناچالاک")));
    body.appendChild(row("باڵانسی خەیاڵی", "$" + Number(s.balance || 0).toFixed(2)));
    body.appendChild(row("پۆزیشنی کراوە", String(openT.length) + " / 10"));
    body.appendChild(row("داخراو", String(closed.length)));
    body.appendChild(row("دوایین cron", s.lastRunAt ? new Date(s.lastRunAt).toLocaleString() : "هێشتا نەکراوە"));
    var wins = closed.filter(function (t) { return Number(t.saleValue) > Number(t.amount); }).length;
    body.appendChild(row("ڕێژەی بردن", closed.length ? Math.round(wins / closed.length * 100) + "%" : "—"));
    if (openT.length) {
      body.appendChild(el("div", "پۆزیشنە کراوەکان", "margin-top:10px;font-weight:700"));
      openT.slice(-5).forEach(function (t) {
        var pct = (Number(t.currentPrice) > 0 && Number(t.buyPrice) > 0) ? ((t.currentPrice / t.buyPrice - 1) * 100).toFixed(1) + "%" : "—";
        body.appendChild(row(String(t.symbol || t.name || t.mint).slice(0, 18), pct));
      });
    }
    if (closed.length) {
      body.appendChild(el("div", "دواین مامەڵە داخراوەکان", "margin-top:10px;font-weight:700"));
      closed.slice(-5).reverse().forEach(function (t) {
        var pl = (Number(t.saleValue) - Number(t.amount)).toFixed(2);
        body.appendChild(row(String(t.symbol || t.name || t.mint).slice(0, 18), (pl >= 0 ? "+$" : "-$") + Math.abs(pl)));
      });
    }
    body.appendChild(el("div", String(s.lastMessage || "").slice(0, 300), "margin-top:10px;font-size:12px;color:#9a95d6;direction:ltr;text-align:left;word-break:break-word"));
    body.appendChild(btn("▶ چالاککردنی کڕینی خۆکار", "#1f9d62", function () { setAuto({ enabled: true, paused: false }); }));
    body.appendChild(btn("⏹ ناچالاککردن", "#c23b4f", function () { setAuto({ enabled: false }); }));
    body.appendChild(btn("↻ نوێکردنەوە", "#3a3868", refresh));
  }
  async function refresh() {
    if (!tok) { loginView(); return; }
    try {
      var r = await api("/api/state", "GET", null, true);
      if (r.status === 401) { tok = null; try { sessionStorage.removeItem("tok"); } catch (e) {} loginView(); return; }
      render(r.data);
    } catch (e) { title.textContent = "🤖 بۆتی ئۆتۆماتیک (هەڵەی پەیوەندی)"; }
  }
  document.getElementById("abpBar").onclick = function () {
    isOpen = !isOpen;
    body.style.display = isOpen ? "block" : "none";
    arrow.textContent = isOpen ? "▼" : "▲";
    if (isOpen) { refresh(); timer = setInterval(refresh, 60000); }
    else if (timer) { clearInterval(timer); timer = null; }
  };
  if (tok) refresh(); else loginView();
})();
</script>`;

export default {
  async fetch(request, env, ctx) {
    const res = await base.fetch(request, env, ctx);
    const path = new URL(request.url).pathname;
    const type = res.headers.get("Content-Type") || "";
    if (request.method === "GET" && (path === "/" || path === "/index.html") && res.ok && type.includes("text/html")) {
      const headers = new Headers(res.headers);
      headers.delete("content-length");
      return new HTMLRewriter()
        .on("body", { element(e) { e.append(PANEL, { html: true }); } })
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
