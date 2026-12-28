// live-worker.js — wraps the existing worker.js WITHOUT modifying its exports.
// wrangler.jsonc "main" points here. worker.js keeps doing discovery, checks and paper trades;
// this file mirrors them as real swaps (see live-trading.js for the safety rules).
// It also serves the /live/* API used by /bot.html and embeds /bot.html into the dashboard "Bot" tab.
//
// v2: during every cron run (~50 s) the live positions are checked every LIVE_TICK_MS (default 10 s)
// instead of once at the end, and a new paper buy is mirrored as a real buy within a few seconds.
import base from "./worker.js";
import { liveBuy, liveSweep, liveStatus, setLiveSettings, resumeLive, sellAll, sendSol, LiveGuard } from "./live-trading.js";

export { LiveGuard, handleLive };

const jsonRes = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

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
    //   3) liveBuy makes the real swap. The live sweep sells it later (live exits are independent).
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
      // Without a fixed destination the password alone could empty the wallet, so sending stays off.
      if (!locked) return jsonRes({ error: "ناردن ناچالاکە تا WITHDRAW_ADDRESS لە Cloudflare دانەنرێت" }, 403);
      if (to !== locked) return jsonRes({ error: "تەنها بۆ ناونیشانی پاراستراو (WITHDRAW_ADDRESS) دەتوانرێت بنێردرێت" }, 403);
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

// Injected into the dashboard: embeds /bot.html in the "Bot" tab and turns the "ڕۆبۆتی ئۆتۆماتیکی"
// card into the REAL bot card. The paper-bot stats are kept in their own visible card.
// NOTE: no backticks or dollar-brace sequences inside this string.
const EMBED = `<style>header.box.full{display:none!important}#srvBot{zoom:1.3514}#srvBot iframe{width:100%;border:0;display:block;border-radius:14px;background:#07061a}</style>
<script>
(function () {
  try { var st = document.querySelector(".stats"), mb = document.getElementById("mktBox"); if (st && mb) mb.appendChild(st); } catch (e) {}
})();
</script>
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
(function () {
  var card = document.querySelector(".botcard");
  if (!card || window.__liveCard2) return; window.__liveCard2 = 1;
  // An older copy of this script may already be inlined in the page and have restructured it.
  // In that case only add the paper-bot buttons on top of what is already there.
  var already = !!(window.__liveCard || document.getElementById("lvBal"));
  window.__liveCard = 1;
  // The paper bot state must not restyle the REAL bot buttons (they share the ids botStart/botStop).
  window.paintAuto = function () {};
  var bs = already ? null : card.querySelector(".bs"), extra = card.querySelector(".extra"), trades = document.getElementById("trades");
  var h2 = card.querySelector("h2");
  if (!already && h2 && h2.lastChild && h2.lastChild.nodeType === 3) h2.lastChild.nodeValue = "ڕۆبۆتی ڕاستەقینە";
  var nb = document.createElement("div"); nb.className = "bs";
  nb.innerHTML = '<h3>🏆 ئاماری بۆتی ڕاستەقینە</h3><p><span>باڵانس:</span><b id="lvBal">—</b></p><p><span>قازانج:</span><b class="good" id="lvProfit">—</b></p><p><span>زیان:</span><b class="bad" id="lvLoss">—</b></p><p><span>مامەڵە:</span><b id="lvCnt">—</b></p>';
  if (bs) {
    bs.parentNode.insertBefore(nb, bs);
    var paper = document.createElement("section");
    paper.className = "box full"; paper.setAttribute("data-t", "bot"); paper.style.order = "2";
    var ph = document.createElement("h2"); ph.textContent = "🧪 بۆتی خەیاڵی (Paper)";
    paper.appendChild(ph); paper.appendChild(bs);
    if (extra) paper.appendChild(extra);
    if (trades) paper.appendChild(trades);
    card.parentNode.insertBefore(paper, card.nextSibling);
  } else if (already) {
    var hs = document.querySelectorAll("h2");
    for (var hi = 0; hi < hs.length; hi++) {
      if (hs[hi].textContent.indexOf("Paper") >= 0) { ph = hs[hi]; paper = hs[hi].parentNode; break; }
    }
  }
  var msg = already && card.lastElementChild && card.lastElementChild.className === "note" ? card.lastElementChild : null;
  if (!msg) { msg = document.createElement("p"); msg.className = "note"; msg.style.cssText = "margin-top:8px;font-size:15px"; card.appendChild(msg); }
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
      return refresh().then(function () { msg.textContent = "✅ " + msg.textContent; });
    });
  });
  if (stop) stop.addEventListener("click", function () {
    if (!tok()) { msg.textContent = "سەرەتا لە بەشی «بۆت» بچۆ ژوورەوە."; return; }
    call("/live/settings", "POST", { enabled: false }).then(function (r) {
      if (!r.data.ok) { msg.textContent = "هەڵە: " + (r.data.error || r.status); return; }
      return refresh().then(function () { msg.textContent = "✅ ڕاگیرا (کڕینی نوێ ناکات). " + msg.textContent + " · پۆزیشنە کراوەکان هەر بە stop-loss/take-profit دەفرۆشرێن؛ بۆ فرۆشتنی دەستبەجێ: بەشی کۆنتڕۆڵ ← فرۆشتنی هەموو."; });
    });
  });
  refresh(); setInterval(refresh, 6000);

  // ===== Paper bot: its OWN start / stop / reset buttons (separate from the real bot) =====
  if (paper && ph) {
    var bcls = (stop && stop.className) || "", scls = (start && start.className) || "";
    var pbar = document.createElement("div"); pbar.id = "lwPaperBar"; pbar.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;margin:10px 0";
    function mk(label, cls) { var b = document.createElement("button"); b.type = "button"; b.textContent = label; b.className = cls; b.style.cssText = "flex:1 1 140px;min-height:44px;opacity:1;cursor:pointer"; pbar.appendChild(b); return b; }
    var pStart = mk("▶ دەستپێکردنی خەیاڵی", scls), pStop = mk("⏸ ڕاوەستاندنی خەیاڵی", bcls);
    var pHist = mk("🗑 ڕیسێتی مێژوو", bcls), pAll = mk("♻ ڕیسێتی تەواو ($1000)", bcls);
    var pmsg = document.createElement("p"); pmsg.className = "note"; pmsg.style.cssText = "margin:4px 0 8px;font-size:15px";
    paper.insertBefore(pmsg, ph.nextSibling); paper.insertBefore(pbar, pmsg);
    var pdiag = document.createElement("div"); pdiag.style.cssText = "margin:4px 0 8px;font:12px monospace;color:#b3afe0;direction:ltr;text-align:left;word-break:break-word";
    paper.insertBefore(pdiag, pmsg.nextSibling);
    function diagText(d) {
      var rep = Array.isArray(d.lastScanReport) ? d.lastScanReport : [];
      var counts = {}, src = [];
      rep.forEach(function (x) {
        if (x.status === "discovery-source" || x.status === "discovery-error") { src.push(x.mint + ": " + ((x.reasons && x.reasons[0]) || x.status)); return; }
        (x.reasons || []).forEach(function (r) { var k = String(r).slice(0, 70); counts[k] = (counts[k] || 0) + 1; });
      });
      var top = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; }).slice(0, 6).map(function (k) { return counts[k] + "x " + k; });
      var when = d.lastRunAt ? new Date(d.lastRunAt).toLocaleTimeString("en-GB") : "never";
      return "last run: " + when + " | pending: " + ((d.pendingMints || []).length) + " | scanned: " + ((d.scannedMints || []).length) + (src.length ? " | " + src.join(" ; ") : "") + (top.length ? " | rejects: " + top.join(" ; ") : "") + " | " + String(d.lastMessage || "").slice(0, 220);
    }
    function prefresh() {
      if (!tok()) { pmsg.textContent = "سەرەتا لە بەشی «بۆت» بچۆ ژوورەوە."; return Promise.resolve(); }
      return call("/api/state", "GET").then(function (r) {
        var d = r.data;
        if (r.status !== 200 || !d) { pmsg.textContent = "هەڵە: " + ((d && d.error) || r.status); return; }
        var on = d.autoEnabled === true && d.paused !== true;
        pmsg.textContent = on ? "✅ بۆتی خەیاڵی چالاکە" : "⛔ بۆتی خەیاڵی ڕاوەستاوە (کڕینی نوێ ناکات)";
        pStart.style.opacity = on ? 0.55 : 1;
        pdiag.textContent = diagText(d);
      }).catch(function (e) { pmsg.textContent = "هەڵە: " + e.message; });
    }
    function pauto(body) {
      return call("/api/automation", "POST", body).then(function (r) {
        if (!r.data.ok) { pmsg.textContent = "هەڵە: " + (r.data.error || r.status); return; }
        return prefresh();
      });
    }
    pStart.addEventListener("click", function () { pauto({ enabled: true, paused: false }); });
    pStop.addEventListener("click", function () { pauto({ enabled: false }); });
    function preset(mode, q) {
      if (!confirm(q)) return;
      call("/api/reset-paper", "POST", { mode: mode }).then(function (r) {
        if (!r.data.ok) { pmsg.textContent = "هەڵە: " + (r.data.error || r.status); return; }
        location.reload();
      });
    }
    pHist.addEventListener("click", function () { preset("history", "مێژووی مامەڵە داخراوەکانی بۆتی خەیاڵی دەسڕدرێتەوە. دڵنیایت؟"); });
    pAll.addEventListener("click", function () { preset("all", "هەموو مامەڵەکانی بۆتی خەیاڵی دەسڕدرێنەوە و باڵانس دەگەڕێتەوە $1000. دڵنیایت؟"); });
    prefresh(); setInterval(prefresh, 6000);
  }
})();
</script>
<style id="pbal-style">
.pbal{display:block;position:relative;overflow:hidden;margin:2px 0 12px;padding:16px 16px 14px;border-radius:20px;background:radial-gradient(120% 140% at 100% 0%,rgba(139,92,246,.35),transparent 55%),linear-gradient(145deg,#1d1356,#0b0830);border:1px solid rgba(139,92,246,.55);box-shadow:0 10px 30px rgba(59,20,160,.35),inset 0 1px 0 rgba(255,255,255,.08);color:#f4f2ff}
.pbal-top{display:flex;justify-content:space-between;align-items:center;gap:8px}
.pbal-lab{font-size:14px;font-weight:700;color:#b3afe0}
.pbal-chip{font-size:13px;font-weight:800;padding:4px 10px;border-radius:999px;direction:ltr;background:rgba(255,255,255,.08);color:#b3afe0}
.pbal-chip.up{background:rgba(34,197,94,.16);color:#4ade80}
.pbal-chip.dn{background:rgba(244,63,94,.16);color:#fb7185}
.pbal .pbal-num{display:block;margin:10px 0 0;direction:ltr;text-align:center;font-size:44px;line-height:1.1;font-weight:800;letter-spacing:-.5px;font-variant-numeric:tabular-nums;background:linear-gradient(180deg,#fff,#c4b5fd);-webkit-background-clip:text;background-clip:text;color:transparent;-webkit-text-fill-color:transparent}
.pbal-sub{display:block;text-align:center;font-size:12px;color:#b3afe0;margin-top:2px}
.pbal-bar{display:block;height:6px;border-radius:99px;background:rgba(255,255,255,.08);margin:14px 0 12px;overflow:hidden;direction:ltr}
.pbal-bar i{display:block;height:100%;width:0;border-radius:99px;background:linear-gradient(90deg,#8b5cf6,#22c55e);transition:width .5s}
.pbal-row{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.pbal-cell{display:block;text-align:center;padding:9px 4px;border-radius:14px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.06)}
.pbal-cell small{display:block;font-size:11px;color:#b3afe0;margin-bottom:3px}
.pbal-cell b{display:block;font-size:16px;font-weight:800;direction:ltr;font-variant-numeric:tabular-nums}
.pbal-cell b.up{color:#4ade80}.pbal-cell b.dn{color:#fb7185}
</style>
<script>
(function () {
  if (window.__pbalCard) return;
  function num(id) { var e = document.getElementById(id); return e ? parseFloat(String(e.textContent).replace(/[^0-9.\-]/g, "")) : NaN; }
  function txt(id) { var e = document.getElementById(id); return e ? e.textContent : ""; }
  function build() {
    if (window.__pbalCard) return true;
    var bal = document.getElementById("pBal");
    var p = bal && bal.closest ? bal.closest(".extra") : null;
    if (!p) return false;
    window.__pbalCard = 1;
    var hid = document.createElement("span");
    hid.style.display = "none";
    while (p.firstChild && p.firstChild.nodeName !== "BR") hid.appendChild(p.firstChild);
    if (p.firstChild) p.removeChild(p.firstChild);
    var card = document.createElement("span");
    card.className = "pbal";
    card.innerHTML = '<span class="pbal-top"><span class="pbal-lab">\uD83D\uDCB0 \u0628\u0627\u06B5\u0627\u0646\u0633\u06CC \u062E\u06D5\u06CC\u0627\u06B5\u06CC</span><span class="pbal-chip" id="cChip">\u2014</span></span>' +
      '<b class="pbal-num" id="cBal">$100.00</b><span class="pbal-sub">\u062F\u06D5\u0633\u062A\u067E\u06CE\u06A9 $100.00</span>' +
      '<span class="pbal-bar"><i id="cFill"></i></span><span class="pbal-row">' +
      '<span class="pbal-cell"><small>\u06A9\u0631\u0627\u0648\u06D5 / \u062F\u0627\u062E\u0631\u0627\u0648</small><b id="cCount">0 / 0</b></span>' +
      '<span class="pbal-cell"><small>\u0695\u06CE\u0698\u06D5\u06CC \u0628\u0631\u062F\u0646</small><b id="cWin">0%</b></span>' +
      '<span class="pbal-cell"><small>\u0642\u0627\u0632\u0627\u0646\u062C\u06CC \u062E\u0627\u06B5\u06CC</small><b id="cNet">\u2014</b></span></span>';
    p.insertBefore(hid, p.firstChild);
    p.insertBefore(card, p.firstChild);
    return true;
  }
  function upd() {
    if (!build()) return;
    try {
      document.getElementById("cBal").textContent = txt("pBal");
      document.getElementById("cCount").textContent = txt("pCount");
      document.getElementById("cWin").textContent = txt("pWin");
      var w = num("pWin"), pr = num("pProfit"), ls = num("pLoss");
      if (!isNaN(w)) document.getElementById("cFill").style.width = Math.max(0, Math.min(100, w)) + "%";
      if (isNaN(pr) || isNaN(ls)) return;
      var n = pr - ls, up = n >= 0, sg = up ? "+" : "-";
      var net = document.getElementById("cNet"), chip = document.getElementById("cChip");
      net.textContent = sg + "$" + Math.abs(n).toFixed(2);
      net.className = up ? "up" : "dn";
      chip.textContent = (up ? "\u25B2 " : "\u25BC ") + sg + Math.abs(n).toFixed(1) + "%";
      chip.className = "pbal-chip " + (up ? "up" : "dn");
    } catch (e) {}
  }
  upd();
  setInterval(upd, 1000);
})();
</script>`;

// One live step: sweep open positions (stop-loss / take-profit / trailing / max hold) and mirror any paper
// buy made in this cron run as a real buy. `tried` makes sure a coin is attempted only once per run.
async function liveStep(env, startedAt, tried) {
  try { await liveSweep(env); }
  catch (e) { console.error("live sweep failed", String(e?.message || e)); }
  try {
    const state = await env.BOT_STATE.get("bot_state", "json");
    const trades = Array.isArray(state?.trades) ? state.trades : [];
    const fresh = trades.filter(t => !t.sold && !tried.has(t.mint) && Date.parse(t.boughtAt) >= startedAt - 5000);
    for (const t of fresh) {
      tried.add(t.mint);
      try {
        const result = await liveBuy(env, t.mint, t.symbol);
        if (result.startsWith("busy")) tried.delete(t.mint); // try again on the next tick
        console.info("live buy", t.mint, result);
      }
      catch (e) { console.error("live buy failed", t.mint, String(e?.message || e)); }
    }
  } catch (e) {
    console.error("live buy scan failed", String(e?.message || e));
  }
}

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
      // Run the original cron job in the background (it takes ~50 s because it re-checks prices every 10 s).
      const pending = [];
      let baseDone = false;
      const baseRun = (async () => {
        await base.scheduled(event, env, { waitUntil: p => pending.push(p) });
        await Promise.allSettled(pending);
      })().catch(e => console.error("base cron failed", String(e?.message || e))).finally(() => { baseDone = true; });

      if (!env.BOT_STATE || !env.LIVE_WALLET_KEY) { await baseRun; return; }

      const tried = new Set();
      const tickMs = Math.max(5000, Number(env.LIVE_TICK_MS) || 10000);
      // While the paper cron is running: check live positions and mirror new buys every tickMs.
      while (!baseDone && Date.now() - startedAt < 58000) {
        await Promise.race([baseRun, sleep(tickMs)]);
        if (baseDone) break;
        await liveStep(env, startedAt, tried);
      }
      await baseRun;
      // Final pass after the paper cron finished (state is saved by then).
      await liveStep(env, startedAt, tried);
    })());
  }
};
