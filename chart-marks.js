// chart-marks.js — shows your trades on the candlestick chart, like TradingView:
//   B (lime badge under the candle) = buy, S (pink badge above the candle) = sell.
// Sources: server paper bot trades, server real-bot positions, and manual Phantom swaps made on this phone.
// Real trades have a white ring; paper trades are slightly transparent. Tap-and-hold is not needed: it redraws with the chart.
(function () {
  "use strict";
  if (window.__chartMarks) return;
  window.__chartMarks = 1;

  var SOL = "So11111111111111111111111111111111111111112";
  var MK = { mint: null, items: [], busy: false };
  var NS = "http://www.w3.org/2000/svg";

  function tok() { try { return localStorage.getItem("ssb_token") || ""; } catch (e) { return ""; } }
  function localMarks(mint) {
    try { return JSON.parse(localStorage.getItem("ssb_marks") || "[]").filter(function (m) { return m.mint === mint; }); }
    catch (e) { return []; }
  }
  async function getJ(path) {
    var r = await fetch(path, { headers: { Authorization: "Bearer " + tok() }, cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  }

  async function loadMarks(mint) {
    if (MK.busy) return;
    MK.busy = true;
    var items = [];
    try {
      if (tok()) {
        try {
          var s = await getJ("/api/state");
          (s.trades || []).forEach(function (t) {
            if (t.mint !== mint) return;
            var b = Date.parse(t.boughtAt);
            if (isFinite(b)) items.push({ t: b / 1000, side: "B", real: false, price: Number(t.buyPrice) });
            if (t.sold) {
              var so = Date.parse(t.soldAt);
              if (isFinite(so)) items.push({ t: so / 1000, side: "S", real: false, price: Number(t.sellPrice) });
            }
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
      localMarks(mint).forEach(function (m) { items.push({ t: m.t / 1000, side: m.side, real: true }); });
    } finally {
      MK.mint = mint; MK.items = items; MK.busy = false;
    }
    if (typeof drawChart === "function") drawChart();
  }

  function el(tag, attrs, text) {
    var n = document.createElementNS(NS, tag);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    return n;
  }

  function paint() {
    var host = document.getElementById("chart");
    if (!host) return;
    var svg = host.querySelector("svg");
    if (!svg) return;
    var old = svg.querySelector("#mk-layer");
    if (old) old.parentNode.removeChild(old);
    if (!MK.items.length || typeof CH === "undefined" || !CH.candles || !CH.candles.length) return;

    var all = CH.candles;
    var nn = Math.max(8, Math.min(CH.n, all.length));
    var off = Math.max(0, Math.min(CH.off, all.length - nn));
    var c = all.slice(all.length - off - nn, all.length - off), n = c.length;
    if (!n) return;

    var vb = svg.viewBox && svg.viewBox.baseVal;
    var W = (vb && vb.width) || 360, H = (vb && vb.height) || 215;
    var R = 62, T = 8, volH = 36, axisH = 16;
    var priceH = H - T - volH - axisH - 6, plotW = W - R, step = plotW / n;
    var lo = Infinity, hi = -Infinity;
    c.forEach(function (k) { if (k.l < lo) lo = k.l; if (k.h > hi) hi = k.h; });
    var padv = (hi - lo) * 0.06 || hi * 0.02 || 1e-12;
    lo -= padv; hi += padv;
    function y(p) { return T + (hi - p) / (hi - lo) * priceH; }
    var per = (typeof TFS !== "undefined" && TFS[CH.tf]) ? TFS[CH.tf][2] : 300;

    var layer = el("g", { id: "mk-layer" });
    var stack = {};
    MK.items.slice().sort(function (a, b) { return a.t - b.t; }).forEach(function (m) {
      if (m.t < c[0].t) return;
      var idx = -1;
      for (var i = 0; i < n; i++) { if (c[i].t <= m.t) idx = i; else break; }
      if (idx < 0) return;
      if (idx === n - 1 && m.t >= c[n - 1].t + per) { if (!(off === 0 && m.t - c[n - 1].t < per * 3)) return; }
      var k = c[idx], x = idx * step + step / 2;
      var key = m.side + idx, s = stack[key] = (stack[key] || 0) + 1, dy = (s - 1) * 15;
      var buy = m.side === "B";
      var fill = buy ? "#c6ff4d" : "#ec4899", txt = buy ? "#14240a" : "#ffffff";
      var g = el("g", { opacity: m.real ? "1" : "0.85" });
      var tip = (buy ? "Buy" : "Sell") + (m.real ? " (real)" : " (paper)") + " · " + new Date(m.t * 1000).toLocaleString("en-GB");
      g.appendChild(el("title", {}, tip));
      var yy;
      if (buy) {
        yy = y(k.l) + 3 + dy;
        g.appendChild(el("polygon", { points: x + "," + yy + " " + (x - 3.2) + "," + (yy + 4.5) + " " + (x + 3.2) + "," + (yy + 4.5), fill: fill }));
        g.appendChild(el("rect", { x: x - 6.5, y: yy + 4.5, width: 13, height: 13, rx: 3, fill: fill, stroke: m.real ? "#ffffff" : "none", "stroke-width": 1.1 }));
        g.appendChild(el("text", { x: x, y: yy + 14.3, "text-anchor": "middle", "font-size": 9.5, "font-weight": 800, fill: txt }, "B"));
      } else {
        yy = y(k.h) - 3 - dy;
        g.appendChild(el("polygon", { points: x + "," + yy + " " + (x - 3.2) + "," + (yy - 4.5) + " " + (x + 3.2) + "," + (yy - 4.5), fill: fill }));
        g.appendChild(el("rect", { x: x - 6.5, y: yy - 17.5, width: 13, height: 13, rx: 3, fill: fill, stroke: m.real ? "#ffffff" : "none", "stroke-width": 1.1 }));
        g.appendChild(el("text", { x: x, y: yy - 7.7, "text-anchor": "middle", "font-size": 9.5, "font-weight": 800, fill: txt }, "S"));
      }
      layer.appendChild(g);
    });
    svg.appendChild(layer);
  }

  function install() {
    if (typeof drawChart !== "function" || typeof CH === "undefined") return false;
    var orig = drawChart;
    window.drawChart = function () {
      orig.apply(this, arguments);
      try {
        if (CH.mint && CH.mint !== MK.mint && !MK.busy) loadMarks(CH.mint);
        paint();
      } catch (e) {}
    };

    // remember manual Phantom swaps (buy: SOL -> token, sell: token -> SOL)
    if (typeof execSwap === "function") {
      var oe = execSwap;
      window.execSwap = async function (quote) {
        var sig = await oe.apply(this, arguments);
        try {
          var buy = quote && quote.inputMint === SOL;
          var mint = buy ? quote.outputMint : quote.inputMint;
          var a = JSON.parse(localStorage.getItem("ssb_marks") || "[]");
          a.push({ mint: mint, side: buy ? "B" : "S", t: Date.now(), sig: sig });
          localStorage.setItem("ssb_marks", JSON.stringify(a.slice(-200)));
          if (mint === CH.mint) { MK.mint = null; drawChart(); }
        } catch (e) {}
        return sig;
      };
    }

    setInterval(function () { if (CH.mint && !document.hidden) loadMarks(CH.mint); }, 30000);
    drawChart();
    return true;
  }

  if (!install()) {
    var tries = 0, t = setInterval(function () { if (install() || ++tries > 60) clearInterval(t); }, 100);
  }
})();
