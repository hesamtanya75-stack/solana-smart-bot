(function () {
  "use strict";
  if (window.__srvLive) return;
  window.__srvLive = 1;

  var tab = "recv", S = null, solPx = 0;
  var SOL = "So11111111111111111111111111111111111111112";

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function tok() { try { return localStorage.getItem("ssb_token") || ""; } catch (e) { return ""; } }
  function api(path, method, body) {
    return fetch(path, {
      method: method,
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + tok() },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store"
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, data: j }; });
    });
  }
  function f4(n) { return n == null ? "—" : Number(n).toFixed(4); }
  function ftime(ms) {
    return ms ? new Date(ms).toLocaleString("en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
  }

  var css = document.createElement("style");
  css.textContent =
    "#srvLive .lw-top{display:flex;justify-content:space-between;align-items:center;gap:8px;font-weight:800;font-size:18px}" +
    "#srvLive .lw-chip{font-size:14px;padding:2px 12px;border-radius:99px;border:1px solid #64748b;color:#cbd5e1}" +
    "#srvLive .lw-chip.on{border-color:#22c55e;color:#4ade80}#srvLive .lw-chip.bad{border-color:#f43f5e;color:#fb7185}" +
    "#srvLive .lw-bal{margin:10px 0;text-align:center;padding:12px;border-radius:14px;background:#0b0a35;border:1px solid #46349f}" +
    "#srvLive .lw-bal small{display:block;color:#b3afe0;font-size:14px}" +
    "#srvLive .lw-bal b{display:block;font-size:36px;font-weight:900;direction:ltr}" +
    "#srvLive .lw-bal span{color:#a9a4e6;font-size:15px;direction:ltr;display:block}" +
    "#srvLive .lw-seg{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;padding:4px;border-radius:14px;background:#0a0933;border:1px solid #4a2ba8;margin-bottom:10px}" +
    "#srvLive .lw-seg button{background:none;color:#b3afe0;padding:9px 0;border-radius:10px;font-size:15px;font-weight:800}" +
    "#srvLive .lw-seg button[aria-selected=true]{background:#2b1fa3;color:#fff}" +
    "#srvLive .lw-addr{margin-top:6px;padding:12px;border-radius:12px;background:#050a22;border:1px dashed #5b44c9;font-family:ui-monospace,Menlo,monospace;font-size:15px;direction:ltr;text-align:left;word-break:break-all}" +
    "#srvLive .lw-warn{margin-top:10px;padding:9px 12px;border-radius:12px;background:rgba(251,191,36,.1);border:1px solid rgba(251,191,36,.45);color:#fde68a;font-size:15px}" +
    "#srvLive .lw-warn.red{background:rgba(244,63,94,.12);border-color:rgba(244,63,94,.5);color:#fecdd3}" +
    "#srvLive .lw-in{width:100%;height:46px;margin-top:8px;border-radius:12px;border:1px solid #4a2ba8;background:#050a22;color:#f4f2ff;padding:0 12px;font:inherit;font-size:16px;direction:ltr}" +
    "#srvLive .lw-btn{width:100%;min-height:46px;margin-top:10px;border-radius:12px;font-weight:800;font-size:16px;color:#fff}" +
    "#srvLive .lw-btn.gray{background:#252058;border:1px solid #4a2ba8}#srvLive .lw-btn.red{background:linear-gradient(90deg,#e02844,#ec3450)}#srvLive .lw-btn.green{background:linear-gradient(90deg,#02b862,#03cc72)}" +
    "#srvLive .lw-kv{display:flex;justify-content:space-between;gap:8px;padding:9px 0;border-bottom:1px solid rgba(124,92,255,.22);font-size:16px}" +
    "#srvLive .lw-kv span:first-child{color:#b3afe0}#srvLive .lw-kv b{direction:ltr}" +
    "#srvLive .lw-pos{border:1px solid rgba(124,92,255,.3);border-radius:12px;padding:9px;margin-top:8px;font-size:15px}" +
    "#srvLive .lw-pos div{display:flex;justify-content:space-between;gap:8px;direction:ltr}" +
    "#srvLive .lw-pos a{color:#93c5fd}" +
    "#srvLive .lw-msg{margin-top:8px;font-size:15px;color:#fbbf24;word-break:break-word}#srvLive .lw-msg.ok{color:#4ade80}#srvLive .lw-msg.bad{color:#fb7185}" +
    "#srvLive .lw-opts{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:8px;direction:ltr}" +
    "#srvLive .lw-opts button{height:42px;border-radius:10px;background:#14124a;border:1px solid #4a2ba8;color:#b3afe0;font-weight:800}" +
    "#srvLive .lw-opts button.sel{background:#2b1fa3;color:#fff}" +
    "#srvLive .good{color:#4ade80}#srvLive .bad{color:#fb7185}";
  document.head.appendChild(css);

  var sec, chipEl, balEl, usdEl, segEl, panelEl;

  function mount() {
    if (document.getElementById("srvLive")) return true;
    var anchor = document.getElementById("srvBox");
    if (!anchor) {
      var list = document.querySelectorAll('[data-t="bot"]');
      anchor = list.length ? list[list.length - 1] : null;
    }
    if (!anchor || !anchor.parentNode) return false;

    sec = el("section", "box full");
    sec.id = "srvLive";
    sec.setAttribute("data-t", "bot");
    sec.style.order = "2";

    var top = el("div", "lw-top");
    top.appendChild(el("span", "", "👛 وۆڵێتی بۆت"));
    chipEl = el("span", "lw-chip", "...");
    top.appendChild(chipEl);
    sec.appendChild(top);

    var bal = el("div", "lw-bal");
    bal.appendChild(el("small", "", "باڵانس"));
    balEl = el("b", "", "—");
    usdEl = el("span", "", "");
    bal.appendChild(balEl); bal.appendChild(usdEl);
    sec.appendChild(bal);

    segEl = el("div", "lw-seg");
    [["recv", "وەرگرتن"], ["send", "ناردن"], ["pos", "پۆزیشنەکان"], ["ctl", "کۆنتڕۆڵ"]].forEach(function (t) {
      var b = el("button", "", t[1]);
      b.type = "button";
      b.dataset.tab = t[0];
      b.onclick = function () { tab = t[0]; renderPanel(); };
      segEl.appendChild(b);
    });
    sec.appendChild(segEl);

    panelEl = el("div");
    sec.appendChild(panelEl);

    anchor.parentNode.insertBefore(sec, anchor.nextSibling);
    renderPanel();
    load();
    return true;
  }

  function renderHead() {
    if (!S) return;
    var on = S.armed && S.masterOn && !S.halted;
    chipEl.className = "lw-chip " + (S.halted || S.walletError ? "bad" : on ? "on" : "");
    chipEl.textContent = S.walletError ? "وۆڵێت هەڵەیە" : S.halted ? "وەستێنراوە" : on ? "چالاک" : "ڕاوەستاو";
    balEl.textContent = S.sol == null ? "—" : f4(S.sol) + " SOL";
    usdEl.textContent = (S.sol != null && solPx > 0) ? "≈ $" + (S.sol * solPx).toFixed(2) : "";
  }

  function panelRecv() {
    var p = el("div");
    if (!S || !S.address) {
      p.appendChild(el("div", "lw-warn red", S && S.walletError ? S.walletError : (tok() ? "..." : "سەرەتا لە بەشی «بۆتی سێرڤەر» بچۆ ژوورەوە.")));
      return p;
    }
    p.appendChild(el("div", "lw-msg", "ناونیشانی وەرگرتن (Solana)"));
    p.appendChild(el("div", "lw-addr", S.address));
    var out = el("div", "lw-msg ok");
    var b = el("button", "lw-btn gray", "کۆپیکردنی ناونیشان");
    b.type = "button";
    b.onclick = function () {
      if (navigator.clipboard) navigator.clipboard.writeText(S.address).then(function () { out.textContent = "✓ کۆپی کرا"; }, function () { out.textContent = "کۆپی نەکرا"; });
    };
    p.appendChild(b); p.appendChild(out);
    p.appendChild(el("div", "lw-warn", "تەنها SOL (تۆڕی Solana) بنێرە بۆ ئەم ناونیشانە."));
    return p;
  }

  function panelSend() {
    var p = el("div");
    var max = S && S.sol != null ? Math.max(0, Math.floor((S.sol - 0.006) * 10000) / 10000) : 0;
    var k = el("div", "lw-kv");
    k.appendChild(el("span", "", "بەردەست بۆ ناردن")); k.appendChild(el("b", "", max.toFixed(4) + " SOL"));
    p.appendChild(k);
    if (S && S.withdrawLocked) p.appendChild(el("div", "lw-warn", "ناردن تەنها بۆ ناونیشانی پاراستراو ڕێگەپێدراوە."));
    var to = el("input", "lw-in"); to.placeholder = "ناونیشانی وەرگر (Solana)"; to.autocapitalize = "off"; to.spellcheck = false;
    var amt = el("input", "lw-in"); amt.placeholder = "بڕ بە SOL"; amt.inputMode = "decimal";
    var pw = el("input", "lw-in"); pw.type = "password"; pw.placeholder = "وشەی نهێنی (دووبارە)";
    var mx = el("button", "lw-btn gray", "MAX"); mx.type = "button";
    mx.onclick = function () { amt.value = String(max); };
    var out = el("div", "lw-msg");
    var go = el("button", "lw-btn red", "ناردن"); go.type = "button";
    go.onclick = function () {
      var a = Number(amt.value), dest = to.value.trim();
      out.className = "lw-msg";
      if (!dest || !(a > 0)) { out.textContent = "ناونیشان و بڕ بنووسە"; return; }
      if (!pw.value) { out.textContent = "وشەی نهێنی بنووسە"; return; }
      if (!confirm("بنێردرێت " + a + " SOL بۆ:\n" + dest + "\n\nگەڕانەوەی نییە. دڵنیایت؟")) return;
      out.textContent = "...";
      api("/live/send", "POST", { to: dest, amountSol: a, password: pw.value }).then(function (r) {
        pw.value = "";
        if (r.data && r.data.ok) {
          out.className = "lw-msg ok"; out.textContent = "✓ ناردرا ";
          var l = el("a", "", "Solscan");
          l.href = "https://solscan.io/tx/" + encodeURIComponent(r.data.signature);
          l.target = "_blank"; l.rel = "noopener"; l.style.color = "#93c5fd";
          out.appendChild(l);
          amt.value = ""; load();
        } else { out.className = "lw-msg bad"; out.textContent = "هەڵە: " + ((r.data && r.data.error) || r.status); }
      });
    };
    [to, amt, mx, pw, go, out].forEach(function (n) { p.appendChild(n); });
    return p;
  }

  function panelPos() {
    var p = el("div");
    if (!S || !S.positions || !S.positions.length) { p.appendChild(el("div", "lw-msg", "هێشتا هیچ پۆزیشنێکی ڕاستەقینە نییە.")); return p; }
    S.positions.slice().reverse().forEach(function (x) {
      var pl = x.sold && x.receivedSol != null ? x.receivedSol - x.spentSol : null;
      var box = el("div", "lw-pos");
      var r1 = el("div");
      r1.appendChild(el("b", "", x.symbol ? "$" + x.symbol : String(x.mint).slice(0, 6) + "…"));
      r1.appendChild(el("span", "", x.sold ? "داخراو" : "کراوە"));
      r1.appendChild(el("b", pl == null ? "" : (pl >= 0 ? "good" : "bad"), pl != null ? (pl >= 0 ? "+" : "") + pl.toFixed(4) + " SOL" : x.spentSol + " SOL"));
      var r2 = el("div"); r2.style.color = "#b3afe0";
      r2.appendChild(el("span", "", ftime(x.boughtAt)));
      var lk = el("span");
      [["buy", x.buySig], ["sell", x.sellSig]].forEach(function (s) {
        if (!s[1]) return;
        if (lk.firstChild) lk.appendChild(document.createTextNode(" · "));
        var a = el("a", "", s[0]);
        a.href = "https://solscan.io/tx/" + encodeURIComponent(s[1]); a.target = "_blank"; a.rel = "noopener";
        lk.appendChild(a);
      });
      r2.appendChild(lk);
      box.appendChild(r1); box.appendChild(r2);
      p.appendChild(box);
    });
    return p;
  }

  function act(path, body, out) {
    return api(path, "POST", body || {}).then(function (r) {
      if (out) {
        var bad = r.data && r.data.error;
        out.className = "lw-msg " + (bad ? "bad" : "ok");
        out.textContent = bad ? "هەڵە: " + r.data.error : "ئەنجامدرا ✓";
      }
      return load();
    });
  }
  function panelCtl() {
    var p = el("div");
    if (!S) return p;
    var out = el("div", "lw-msg");
    function kv(a, b, c) {
      var k = el("div", "lw-kv"); k.appendChild(el("span", "", a)); k.appendChild(el("b", c || "", b)); p.appendChild(k);
    }
    kv("LIVE_TRADING (Cloudflare)", S.masterOn ? "on" : "off", S.masterOn ? "good" : "bad");
    kv("کڕینی ڕاستەقینە", S.armed ? "چالاک" : "ڕاوەستاو", S.armed ? "good" : "bad");
    var tg = el("button", "lw-btn " + (S.armed ? "gray" : "green"), S.armed ? "ڕاگرتنی کڕینی ڕاستەقینە" : "چالاککردنی کڕینی ڕاستەقینە");
    tg.type = "button";
    tg.onclick = function () {
      if (!S.armed && !confirm("پارەی ڕاستەقینە بەکاردێت و دەکرێت هەمووی لەدەست بچێت. دڵنیایت؟")) return;
      act("/live/settings", { enabled: !S.armed }, out);
    };
    p.appendChild(tg);
    var opts = el("div", "lw-opts");
    [0.01, 0.02, 0.05].forEach(function (v) {
      var b = el("button", Number(S.buySol) === v ? "sel" : "", String(v)); b.type = "button";
      b.onclick = function () { act("/live/settings", { buySol: v }, out); };
      opts.appendChild(b);
    });
    p.appendChild(opts);
    if (S.limits) {
      kv("ئەمڕۆ کڕدراو", S.buysToday + " / " + S.limits.maxBuysPerDay);
      kv("زیانی بەدوای یەک", S.consecutiveLosses + " / " + S.limits.maxLosses);
      kv("زۆرترین پۆزیشنی کراوە", String(S.limits.maxOpen));
    }
    if (S.halted) {
      p.appendChild(el("div", "lw-warn red", "⛔ وەستێنراوە: " + S.haltReason));
      var rs = el("button", "lw-btn gray", "بەردەوامبوون دوای پشکنین"); rs.type = "button";
      rs.onclick = function () { act("/live/resume", {}, out); };
      p.appendChild(rs);
    }
    var sa = el("button", "lw-btn red", "🛑 فرۆشتنی هەموو پۆزیشنەکان ئێستا"); sa.type = "button";
    sa.onclick = function () {
      if (!confirm("هەموو پۆزیشنە ڕاستەقینەکان بفرۆشرێن؟")) return;
      out.className = "lw-msg"; out.textContent = "...";
      act("/live/sell-all", {}, out);
    };
    p.appendChild(sa); p.appendChild(out);
    return p;
  }

  function renderPanel() {
    if (!panelEl) return;
    Array.prototype.forEach.call(segEl.children, function (b) { b.setAttribute("aria-selected", b.dataset.tab === tab ? "true" : "false"); });
    panelEl.textContent = "";
    panelEl.appendChild(tab === "recv" ? panelRecv() : tab === "send" ? panelSend() : tab === "pos" ? panelPos() : panelCtl());
  }

  function load() {
    if (!tok()) { if (chipEl) chipEl.textContent = "چوونەژوورەوە پێویستە"; return Promise.resolve(); }
    return api("/live/status", "GET").then(function (r) {
      if (r.status === 401 || !r.data || r.data.error) { chipEl.textContent = "هەڵە"; return; }
      S = r.data;
      renderHead();
      if (tab !== "send") renderPanel();
    }).catch(function () {});
  }
  function loadPrice() {
    return fetch("https://lite-api.jup.ag/price/v3?ids=" + SOL, { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { var v = Number(j && j[SOL] && j[SOL].usdPrice); if (v > 0) solPx = v; })
      .catch(function () {});
  }

  function start() {
    if (!mount()) {
      var tries = 0;
      var t = setInterval(function () { if (mount() || ++tries > 50) clearInterval(t); }, 100);
    }
    loadPrice().then(load);
    setInterval(function () { if (!document.hidden) load(); }, 6000);
    setInterval(loadPrice, 60000);
  }
  start();

  // load the clean paper-bot card
  var pc = document.createElement("script");
  pc.src = "/paper-clean.js";
  document.body.appendChild(pc);
})();
