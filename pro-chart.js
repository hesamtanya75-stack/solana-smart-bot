// pro-chart.js — professional TradingView-style chart for the dashboard (replaces the small SVG chart).
//  • Candlesticks + volume, last-price line, price/time axes, HiDPI canvas
//  • Moving averages MA7 / MA25 / MA99 (toggle), volume (toggle), 2 colour palettes
//  • B / S markers for your buys and sells (paper bot, real bot, manual Phantom swaps)
//  • Pan (drag), zoom (pinch / wheel / buttons), crosshair + OHLC (tap), double-tap reset
//  • Scrolling left loads older history automatically (GeckoTerminal)
// It reuses the dashboard's own data layer (CH, loadCandles, applyPrice, timeframe buttons), so live prices keep working.
(function () {
  "use strict";
  if (window.__proChart) return;
  window.__proChart = 1;

  var SOL = "So11111111111111111111111111111111111111112";
  var PALS = [{ up: "#22c55e", dn: "#f43f5e" }, { up: "#c6ff4d", dn: "#ec4899" }];
  var MAS = [[7, "#f59e0b"], [25, "#ec4899"], [99, "#38bdf8"]];
  var PAD_R = 60, PAD_T = 6, PAD_B = 18;
  var P = { ma: true, vol: true, pal: 0, cross: null, W: 300, H: 300, marks: [], marksMint: null, marksBusy: false,
    older: {}, exhausted: {}, loadingOlder: false, dead: false };
  try { P.pal = Number(localStorage.getItem("ssb_pal")) || 0; P.ma = localStorage.getItem("ssb_ma") !== "0"; P.vol = localStorage.getItem("ssb_vol") !== "0"; } catch (e) {}

  /* ---------------- helpers ---------------- */
  function two(n) { return n < 10 ? "0" + n : "" + n; }
  function fmtP(p) {
    if (!isFinite(p)) return "—";
    var a = Math.abs(p);
    if (a >= 1000) return p.toFixed(0);
    if (a >= 1) return p.toFixed(2);
    if (a === 0) return "0";
    var d = Math.min(12, Math.max(4, 3 - Math.floor(Math.log10(a))));
    return p.toFixed(d);
  }
  function fmtV(v) { return v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : v >= 1e3 ? (v / 1e3).toFixed(1) + "K" : v.toFixed(0); }
  function tfDef() { return (typeof TFS !== "undefined" && TFS[CH.tf]) ? TFS[CH.tf] : ["minute", 5, 300]; }
  function tlabel(ts, dayStart) {
    var d = new Date(ts * 1000), tf = tfDef();
    if (tf[0] === "day" || dayStart) return two(d.getDate()) + "/" + two(d.getMonth() + 1);
    return two(d.getHours()) + ":" + two(d.getMinutes());
  }
  function mk(tag, css, text) { var n = document.createElement(tag); if (css) n.style.cssText = css; if (text != null) n.textContent = text; return n; }
  function maSeries(c, p) {
    var out = new Array(c.length), s = 0;
    for (var i = 0; i < c.length; i++) { s += c[i].c; if (i >= p) s -= c[i - p].c; out[i] = i >= p - 1 ? s / p : null; }
    return out;
  }
  function tok() { try { return localStorage.getItem("ssb_token") || ""; } catch (e) { return ""; } }

  /* ---------------- trade markers ---------------- */
  async function getJ(path) {
    var r = await fetch(path, { headers: { Authorization: "Bearer " + tok() }, cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  }
  async function loadMarks(mint) {
    if (P.marksBusy) return;
    P.marksBusy = true;
    var items = [];
    try {
      if (tok()) {
        try {
          var s = await getJ("/api/state");
          (s.trades || []).forEach(function (t) {
            if (t.mint !== mint) return;
            var b = Date.parse(t.boughtAt);
            if (isFinite(b)) items.push({ t: b / 1000, side: "B", real: false });
            if (t.sold) { var so = Date.parse(t.soldAt); if (isFinite(so)) items.push({ t: so / 1000, side: "S", real: false }); }
          });
        } catch (e) {}
        try {
          var l = await getJ("/live/status");
          (l.positions || []).forEach(function (p) {
            if (p.mint !== mint) return;
            if (p.boughtAt) items.push({ t: p.boughtAt / 1000, side: "B", real: true });
            if (p.sold && p.soldAt) items.push({ t: p.soldAt / 1000, side: "S", real: true });
          });
        } catch (e) {}
      }
      try {
        JSON.parse(localStorage.getItem("ssb_marks") || "[]").forEach(function (m) {
          if (m.mint === mint) items.push({ t: m.t / 1000, side: m.side, real: true });
        });
      } catch (e) {}
    } finally { P.marks = items; P.marksMint = mint; P.marksBusy = false; }
    render();
  }

  /* ---------------- DOM ---------------- */
  var old, box, head1, head2, cv, ctx, tools;

  function build() {
    old = document.getElementById("chart");
    if (!old || typeof CH === "undefined" || typeof drawChart !== "function" || typeof loadCandles !== "function") return false;

    box = mk("div", "display:none;direction:ltr;text-align:left;background:#050a22;border:1px solid rgba(124,92,255,.25);border-radius:10px;overflow:hidden;font:11px system-ui,sans-serif;color:#e4e0ff");
    box.id = "proChart";
    head1 = mk("div", "padding:5px 8px 0;white-space:nowrap;overflow:hidden;font-size:11px");
    head2 = mk("div", "padding:1px 8px 2px;white-space:nowrap;overflow:hidden;font-size:10.5px");
    var wrap = mk("div", "position:relative;height:330px;width:100%;touch-action:none;-webkit-user-select:none;user-select:none");
    cv = mk("canvas", "display:block;width:100%;height:100%;touch-action:none");
    wrap.appendChild(cv);
    ctx = cv.getContext("2d");

    tools = mk("div", "display:flex;gap:5px;padding:6px;border-top:1px solid rgba(124,92,255,.2)");
    function tb(label, title, fn, grow) {
      var b = mk("button", "flex:" + (grow || 1) + ";min-width:0;height:38px;border-radius:8px;background:#14124a;border:1px solid #4a2ba8;color:#fff;font:700 15px system-ui,sans-serif;cursor:pointer", label);
      b.type = "button"; b.title = title; b.onclick = fn; tools.appendChild(b); return b;
    }
    var bMA, bVol;
    tb("−", "zoom out", function () { zoomAt(1 / 1.4, plotW()); });
    tb("+", "zoom in", function () { zoomAt(1.4, plotW()); });
    tb("◀", "older", function () { CH.off += CH.n * 0.3; clampView(); render(); maybeOlder(); });
    tb("▶", "newer", function () { CH.off -= CH.n * 0.3; clampView(); render(); });
    tb("⟲", "latest", resetView);
    bMA = tb("MA", "moving averages", function () { P.ma = !P.ma; try { localStorage.setItem("ssb_ma", P.ma ? "1" : "0"); } catch (e) {} paintToggles(); render(); });
    bVol = tb("VOL", "volume", function () { P.vol = !P.vol; try { localStorage.setItem("ssb_vol", P.vol ? "1" : "0"); } catch (e) {} paintToggles(); render(); });
    tb("🎨", "colours", function () { P.pal = (P.pal + 1) % PALS.length; try { localStorage.setItem("ssb_pal", String(P.pal)); } catch (e) {} render(); });
    function paintToggles() {
      bMA.style.background = P.ma ? "#2b1fa3" : "#14124a";
      bVol.style.background = P.vol ? "#2b1fa3" : "#14124a";
    }
    paintToggles();

    box.appendChild(head1); box.appendChild(head2); box.appendChild(wrap); box.appendChild(tools);
    old.parentNode.insertBefore(box, old.nextSibling);

    // the dashboard writes loading / error messages into #chart: show them whenever there is no data
    new MutationObserver(function () { if (!CH.candles || !CH.candles.length) showPro(false); }).observe(old, { childList: true });
    if (window.ResizeObserver) new ResizeObserver(function () { render(); }).observe(cv);
    gestures(cv);
    return true;
  }
  function showPro(on) { box.style.display = on ? "block" : "none"; old.style.display = on ? "none" : ""; }
  function plotW() { return Math.max(40, P.W - PAD_R); }

  /* ---------------- view ---------------- */
  function clampView() {
    var L = CH.candles ? CH.candles.length : 0;
    CH.n = Math.min(Math.max(8, Math.min(700, L + 20)), Math.max(8, CH.n));
    CH.off = Math.min(L - 8, Math.max(-CH.n * 0.2, CH.off));
  }
  function zoomAt(f, ax) {
    var L = CH.candles.length, pw = plotW(), right = L - CH.off, bw = pw / CH.n;
    var anchor = right - (pw - ax) / bw;
    CH.n = CH.n / f; clampView();
    var bw2 = pw / CH.n;
    CH.off = L - (anchor + (pw - ax) / bw2);
    clampView(); render(); maybeOlder();
  }
  function resetView() { CH.n = 60; CH.off = 0; P.cross = null; clampView(); render(); }

  /* ---------------- older history ---------------- */
  async function maybeOlder() {
    var L = CH.candles ? CH.candles.length : 0;
    if (!L || P.loadingOlder || !CH.pool) return;
    var key = CH.pool + ":" + CH.tf;
    if (P.exhausted[key]) return;
    if (L - CH.off - CH.n > 12) return;
    P.loadingOlder = true;
    try {
      var fr = tfDef(), first = CH.candles[0].t;
      var r = await fetch("https://api.geckoterminal.com/api/v2/networks/solana/pools/" + encodeURIComponent(CH.pool) + "/ohlcv/" + fr[0] +
        "?aggregate=" + fr[1] + "&limit=300&currency=usd&before_timestamp=" + first, { headers: { Accept: "application/json;version=20230302" } });
      if (!r.ok) throw new Error("HTTP " + r.status);
      var j = await r.json();
      var list = (j && j.data && j.data.attributes && j.data.attributes.ohlcv_list) || [];
      var add = list.map(function (x) { return { t: +x[0], o: +x[1], h: +x[2], l: +x[3], c: +x[4], v: +x[5] }; })
        .filter(function (k) { return isFinite(k.t) && isFinite(k.o) && isFinite(k.h) && isFinite(k.l) && isFinite(k.c) && k.t < first; })
        .sort(function (a, b) { return a.t - b.t; });
      if (!add.length) P.exhausted[key] = true;
      else { P.older[key] = add.concat(P.older[key] || []); CH.candles = add.concat(CH.candles); }
    } catch (e) { /* rate limited: try again on the next gesture */ }
    P.loadingOlder = false;
    render();
  }
  function mergeOlder() {
    if (!CH.pool || !CH.candles || !CH.candles.length) return;
    var old2 = P.older[CH.pool + ":" + CH.tf];
    if (!old2 || !old2.length) return;
    var first = CH.candles[0].t, add = old2.filter(function (k) { return k.t < first; });
    if (add.length) CH.candles = add.concat(CH.candles);
  }

  /* ---------------- gestures ---------------- */
  function gestures(el) {
    var ps = {}, n0 = 60, d0 = 1, moved = false, downX = 0, lastTap = 0;
    function ids() { return Object.keys(ps); }
    function dist() { var k = ids(), a = ps[k[0]], b = ps[k[1]]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; }
    function lx(e) { var r = el.getBoundingClientRect(); return (e.clientX - r.left) * (P.W / (r.width || P.W)); }
    function ly(e) { var r = el.getBoundingClientRect(); return (e.clientY - r.top) * (P.H / (r.height || P.H)); }
    el.addEventListener("pointerdown", function (e) {
      try { el.setPointerCapture(e.pointerId); } catch (x) {}
      ps[e.pointerId] = { x: e.clientX, y: e.clientY };
      downX = e.clientX;
      if (ids().length === 2) { d0 = dist(); n0 = CH.n; }
      if (ids().length === 1) moved = false;
    });
    el.addEventListener("pointermove", function (e) {
      var p = ps[e.pointerId];
      if (!p) { if (e.pointerType === "mouse") { P.cross = { x: lx(e), y: ly(e) }; render(); } return; }
      var dx = e.clientX - p.x; p.x = e.clientX; p.y = e.clientY;
      if (!CH.candles || !CH.candles.length) return;
      if (ids().length >= 2) {
        moved = true;
        var k = ids(), a = ps[k[0]], b = ps[k[1]], r = el.getBoundingClientRect();
        var cx = ((a.x + b.x) / 2 - r.left) * (P.W / (r.width || P.W));
        var target = Math.max(8, n0 * d0 / dist());
        zoomAt(CH.n / target, cx);
        return;
      }
      if (Math.abs(e.clientX - downX) > 5) moved = true;
      if (moved) {
        var bw = plotW() / CH.n, rr = el.getBoundingClientRect();
        CH.off += dx * (P.W / (rr.width || P.W)) / bw;
        clampView(); render();
      }
    });
    function up(e, cancel) {
      if (!ps[e.pointerId]) return;
      delete ps[e.pointerId];
      if (!moved && !cancel && ids().length === 0) {
        var now = Date.now();
        if (now - lastTap < 320) { resetView(); lastTap = 0; }
        else {
          lastTap = now;
          var x = lx(e), y = ly(e);
          P.cross = (P.cross && Math.abs(P.cross.x - x) < 24 && Math.abs(P.cross.y - y) < 24) ? null : { x: x, y: y };
          render();
        }
      }
      if (ids().length === 1) moved = true;
      maybeOlder();
    }
    el.addEventListener("pointerup", function (e) { up(e, false); });
    el.addEventListener("pointercancel", function (e) { up(e, true); });
    el.addEventListener("pointerleave", function (e) { if (e.pointerType === "mouse") { P.cross = null; render(); } });
    el.addEventListener("wheel", function (e) {
      if (!CH.candles || !CH.candles.length) return;
      e.preventDefault();
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) { CH.off -= (e.deltaX || e.deltaY) / (plotW() / CH.n); clampView(); render(); maybeOlder(); }
      else zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, lx(e));
    }, { passive: false });
  }

  /* ---------------- rendering ---------------- */
  function sizeCanvas() {
    var r = cv.getBoundingClientRect();
    if (r.width < 50 || r.height < 50) return false;
    var dpr = Math.min(3, window.devicePixelRatio || 1);
    if (Math.abs(P.W - r.width) > 0.5 || Math.abs(P.H - r.height) > 0.5 || cv.width !== Math.round(r.width * dpr)) {
      P.W = r.width; P.H = r.height;
      cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return true;
  }

  function setHead(k, idx, mas, markTxt) {
    var pal = PALS[P.pal], col = k.c >= k.o ? pal.up : pal.dn, chg = k.o ? (k.c - k.o) / k.o * 100 : 0;
    var sym = (document.getElementById("sym") || {}).textContent || "";
    head1.textContent = "";
    var s0 = mk("span", "font-weight:800;color:#fff", (sym ? sym + " · " : "") + tfDef()[1] + (tfDef()[0] === "minute" ? "m" : tfDef()[0] === "hour" ? "h" : "D") + "  ");
    head1.appendChild(s0);
    [["O", k.o], ["H", k.h], ["L", k.l], ["C", k.c]].forEach(function (x) {
      head1.appendChild(mk("span", "color:#9894c8", x[0] + " "));
      head1.appendChild(mk("span", "color:" + col + ";margin-right:6px", fmtP(x[1]) + " "));
    });
    head1.appendChild(mk("span", "color:" + col, (chg >= 0 ? "+" : "") + chg.toFixed(2) + "%  "));
    head1.appendChild(mk("span", "color:#9894c8", "V " + fmtV(k.v)));
    head2.textContent = "";
    if (P.ma) MAS.forEach(function (m, i) {
      var v = mas[i][idx];
      head2.appendChild(mk("span", "color:" + m[1] + ";margin-right:8px", "MA" + m[0] + " " + (v == null ? "—" : fmtP(v))));
    });
    if (markTxt) head2.appendChild(mk("span", "color:#fde68a", markTxt));
  }

  function render() {
    if (P.dead || !cv) return;
    var L = CH.candles ? CH.candles.length : 0;
    if (!L) { showPro(false); return; }
    showPro(true);
    if (!sizeCanvas()) return;
    clampView();
    if (CH.mint && CH.mint !== P.marksMint && !P.marksBusy) loadMarks(CH.mint);

    var c = CH.candles, W = P.W, H = P.H, pal = PALS[P.pal];
    var volH = P.vol ? Math.round(H * 0.15) : 0, pw = plotW();
    var priceH = H - PAD_T - PAD_B - volH - (volH ? 4 : 0);
    var n = CH.n, bw = pw / n, right = L - CH.off;
    var i0 = Math.max(0, Math.floor(right - n)), i1 = Math.min(L - 1, Math.ceil(right) - 1);
    ctx.clearRect(0, 0, W, H);
    ctx.font = "10.5px system-ui, sans-serif";
    if (i1 < i0) { i0 = i1 = L - 1; }

    var lo = Infinity, hi = -Infinity, vmax = 0, i, k;
    for (i = i0; i <= i1; i++) { k = c[i]; if (k.l < lo) lo = k.l; if (k.h > hi) hi = k.h; if (k.v > vmax) vmax = k.v; }
    var pad = (hi - lo) * 0.08 || hi * 0.02 || 1e-12; lo -= pad; hi += pad;
    function X(idx) { return pw - (right - idx - 0.5) * bw; }
    function Y(p) { return PAD_T + (hi - p) / (hi - lo) * priceH; }

    // grid + price axis
    ctx.lineWidth = 1; ctx.textAlign = "left";
    for (var g = 0; g <= 4; g++) {
      var pr = lo + (hi - lo) * g / 4, yy = Math.round(Y(pr)) + 0.5;
      ctx.strokeStyle = "rgba(140,110,255,.15)"; ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(pw, yy); ctx.stroke();
      ctx.fillStyle = "#9f9ad6"; ctx.fillText(fmtP(pr), pw + 4, yy + 3.5);
    }
    // time axis (day starts are labelled with the date)
    var step = Math.max(1, Math.round(88 / bw)); ctx.textAlign = "center";
    for (i = i0; i <= i1; i++) {
      if (i % step !== 0) continue;
      var tx = X(i);
      if (tx < 24 || tx > pw - 24) continue;
      var dayStart = i > 0 && new Date(c[i].t * 1000).getDate() !== new Date(c[i - 1].t * 1000).getDate();
      ctx.strokeStyle = "rgba(140,110,255,.10)"; ctx.beginPath(); ctx.moveTo(Math.round(tx) + 0.5, PAD_T); ctx.lineTo(Math.round(tx) + 0.5, PAD_T + priceH); ctx.stroke();
      ctx.fillStyle = dayStart ? "#d8d4ff" : "#9f9ad6"; ctx.fillText(tlabel(c[i].t, dayStart), tx, H - 5);
    }

    // volume
    var volTop = H - PAD_B - volH;
    if (volH && vmax > 0) {
      for (i = i0; i <= i1; i++) {
        k = c[i]; ctx.globalAlpha = 0.38; ctx.fillStyle = k.c >= k.o ? pal.up : pal.dn;
        var vh = k.v / vmax * (volH - 3), bx = X(i), vw = Math.max(1, bw * 0.72);
        ctx.fillRect(bx - vw / 2, volTop + volH - vh, vw, vh);
      }
      ctx.globalAlpha = 1;
    }
    // candles
    var body = Math.max(1, bw * 0.7);
    for (i = i0; i <= i1; i++) {
      k = c[i]; var x = X(i), up = k.c >= k.o, col = up ? pal.up : pal.dn;
      ctx.strokeStyle = col; ctx.fillStyle = col;
      ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, Y(k.h)); ctx.lineTo(Math.round(x) + 0.5, Y(k.l)); ctx.stroke();
      var yo = Y(k.o), yc = Y(k.c);
      ctx.fillRect(x - body / 2, Math.min(yo, yc), body, Math.max(1, Math.abs(yc - yo)));
    }
    // moving averages
    var mas = MAS.map(function (m) { return maSeries(c, m[0]); });
    if (P.ma) {
      MAS.forEach(function (m, mi) {
        ctx.strokeStyle = m[1]; ctx.lineWidth = 1.3; ctx.beginPath();
        var started = false;
        for (var j = Math.max(0, i0 - 1); j <= Math.min(L - 1, i1 + 1); j++) {
          var v = mas[mi][j];
          if (v == null) { started = false; continue; }
          var mx = X(j), my = Y(v);
          if (!started) { ctx.moveTo(mx, my); started = true; } else ctx.lineTo(mx, my);
        }
        ctx.stroke();
      });
      ctx.lineWidth = 1;
    }
    // B / S markers
    var per = tfDef()[2], stack = {}, byIdx = {};
    P.marks.slice().sort(function (a, b) { return a.t - b.t; }).forEach(function (m) {
      if (m.t < c[0].t) return;
      var idx = -1;
      for (var q = 0; q < L; q++) { if (c[q].t <= m.t) idx = q; else break; }
      if (idx < 0) return;
      if (idx === L - 1 && m.t >= c[L - 1].t + per * 3) return;
      (byIdx[idx] = byIdx[idx] || []).push(m);
      if (idx < i0 || idx > i1) return;
      var kk = c[idx], mxp = X(idx), key = m.side + idx, s = stack[key] = (stack[key] || 0) + 1, dy = (s - 1) * 16;
      var buy = m.side === "B", fill = buy ? "#c6ff4d" : "#ec4899", tc = buy ? "#14240a" : "#ffffff", y0;
      ctx.globalAlpha = m.real ? 1 : 0.85; ctx.fillStyle = fill;
      if (buy) {
        y0 = Y(kk.l) + 3 + dy;
        ctx.beginPath(); ctx.moveTo(mxp, y0); ctx.lineTo(mxp - 3.5, y0 + 5); ctx.lineTo(mxp + 3.5, y0 + 5); ctx.fill();
        rrect(mxp - 7, y0 + 5, 14, 14, 3.5, fill, m.real);
        ctx.fillStyle = tc; ctx.font = "800 10px system-ui, sans-serif"; ctx.textAlign = "center"; ctx.fillText("B", mxp, y0 + 15.5);
      } else {
        y0 = Y(kk.h) - 3 - dy;
        ctx.beginPath(); ctx.moveTo(mxp, y0); ctx.lineTo(mxp - 3.5, y0 - 5); ctx.lineTo(mxp + 3.5, y0 - 5); ctx.fill();
        rrect(mxp - 7, y0 - 19, 14, 14, 3.5, fill, m.real);
        ctx.fillStyle = tc; ctx.font = "800 10px system-ui, sans-serif"; ctx.textAlign = "center"; ctx.fillText("S", mxp, y0 - 8.5);
      }
      ctx.globalAlpha = 1; ctx.font = "10.5px system-ui, sans-serif";
    });
    // last price line + label
    var last = c[L - 1], ly2 = Y(last.c);
    if (ly2 > PAD_T && ly2 < PAD_T + priceH) {
      var lc = last.c >= last.o ? pal.up : pal.dn;
      ctx.strokeStyle = lc; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(0, ly2); ctx.lineTo(pw, ly2); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = lc; ctx.fillRect(pw, ly2 - 8, PAD_R - 2, 16);
      ctx.fillStyle = pal.up === "#c6ff4d" && last.c >= last.o ? "#14240a" : "#ffffff"; ctx.textAlign = "left"; ctx.font = "700 10.5px system-ui, sans-serif";
      ctx.fillText(fmtP(last.c), pw + 3, ly2 + 3.5); ctx.font = "10.5px system-ui, sans-serif";
    }
    // crosshair
    var info = last, infoIdx = L - 1, markTxt = "";
    if (P.cross && P.cross.x >= 0 && P.cross.x <= pw && P.cross.y >= PAD_T && P.cross.y <= PAD_T + priceH + volH) {
      var ci = Math.max(0, Math.min(L - 1, Math.round(right - 0.5 - (pw - P.cross.x) / bw)));
      var cx = Math.round(X(ci)) + 0.5, cyp = P.cross.y;
      ctx.strokeStyle = "rgba(255,255,255,.5)"; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(cx, PAD_T); ctx.lineTo(cx, H - PAD_B); ctx.moveTo(0, cyp); ctx.lineTo(pw, cyp); ctx.stroke(); ctx.setLineDash([]);
      var cp = hi - (cyp - PAD_T) / priceH * (hi - lo);
      if (cyp <= PAD_T + priceH) {
        ctx.fillStyle = "#6d4aff"; ctx.fillRect(pw, cyp - 8, PAD_R - 2, 16);
        ctx.fillStyle = "#fff"; ctx.textAlign = "left"; ctx.fillText(fmtP(cp), pw + 3, cyp + 3.5);
      }
      var tl = tlabel(c[ci].t, true) + " " + two(new Date(c[ci].t * 1000).getHours()) + ":" + two(new Date(c[ci].t * 1000).getMinutes());
      var tw = ctx.measureText(tl).width + 10, tx2 = Math.min(pw - tw / 2, Math.max(tw / 2, cx));
      ctx.fillStyle = "#6d4aff"; ctx.fillRect(tx2 - tw / 2, H - PAD_B + 1, tw, 15);
      ctx.fillStyle = "#fff"; ctx.textAlign = "center"; ctx.fillText(tl, tx2, H - 5);
      info = c[ci]; infoIdx = ci;
    }
    if (byIdx[infoIdx]) markTxt = byIdx[infoIdx].map(function (m) { return (m.side === "B" ? "Buy" : "Sell") + (m.real ? " (real)" : " (paper)"); }).join(", ");
    setHead(info, infoIdx, mas, markTxt);
    if (P.loadingOlder) { ctx.fillStyle = "#b8b2e8"; ctx.textAlign = "left"; ctx.fillText("…", 6, H - 24); }
  }
  function rrect(x, y, w, h, r, fill, ring) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
    ctx.fillStyle = fill; ctx.fill();
    if (ring) { ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 1.2; ctx.stroke(); ctx.lineWidth = 1; }
  }

  /* ---------------- hook into the dashboard ---------------- */
  function install() {
    if (!build()) return false;
    var origDraw = drawChart, origLoad = loadCandles;
    window.drawChart = function () {
      try { render(); }
      catch (e) { try { showPro(false); origDraw.apply(this, arguments); } catch (_) {} }
    };
    window.loadCandles = async function () {
      var r = await origLoad.apply(this, arguments);
      try { mergeOlder(); render(); } catch (e) {}
      return r;
    };
    if (typeof execSwap === "function") {            // remember manual Phantom swaps
      var oe = execSwap;
      window.execSwap = async function (quote) {
        var sig = await oe.apply(this, arguments);
        try {
          var buy = quote && quote.inputMint === SOL, mint = buy ? quote.outputMint : quote.inputMint;
          var a = JSON.parse(localStorage.getItem("ssb_marks") || "[]");
          a.push({ mint: mint, side: buy ? "B" : "S", t: Date.now(), sig: sig });
          localStorage.setItem("ssb_marks", JSON.stringify(a.slice(-200)));
          if (mint === CH.mint) { P.marksMint = null; render(); }
        } catch (e) {}
        return sig;
      };
    }
    setInterval(function () { if (CH.mint && !document.hidden) loadMarks(CH.mint); }, 30000);
    window.proChart = { render: render, reset: resetView };
    render();
    return true;
  }

  // small on-screen status so problems are visible without a console
  function missing() {
    var m = [];
    if (!document.getElementById("chart")) m.push("#chart");
    if (typeof CH === "undefined") m.push("CH");
    if (typeof drawChart !== "function") m.push("drawChart");
    if (typeof loadCandles !== "function") m.push("loadCandles");
    return m;
  }
  function note(text, bad, ms) {
    var n = document.createElement("div");
    n.style.cssText = "position:fixed;left:8px;bottom:calc(110px + env(safe-area-inset-bottom,0px));z-index:2147483600;padding:6px 10px;border-radius:10px;font:12px system-ui,sans-serif;color:#fff;background:" + (bad ? "#9f1239" : "#065f46");
    n.textContent = text;
    document.body.appendChild(n);
    if (ms) setTimeout(function () { if (n.parentNode) n.parentNode.removeChild(n); }, ms);
  }
  function tryInstall() {
    try { return install(); }
    catch (e) { note("pro-chart error: " + (e && e.message ? e.message : e), true); return true; }
  }
  if (tryInstall()) note("pro-chart ✓", false, 2500);
  else {
    var tries = 0, t = setInterval(function () {
      if (tryInstall()) { clearInterval(t); note("pro-chart ✓", false, 2500); }
      else if (++tries > 60) { clearInterval(t); note("pro-chart: missing " + missing().join(", "), true); }
    }, 100);
  }
})();
