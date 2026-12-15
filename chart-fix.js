// chart-fix.js — makes the dashboard's candlestick chart (#chart in app.html) reliably pannable and zoomable.
// It replaces the chart's gesture handlers (clone trick) and adds buttons: zoom out/in, older/newer, reset.
// Works with the existing globals of app.html: CH (state) and drawChart().
(function () {
  "use strict";
  if (window.__chartFix) return;
  window.__chartFix = 1;

  function ready() {
    return document.getElementById("chart") && typeof CH !== "undefined" && typeof drawChart === "function";
  }

  function init() {
    var old = document.getElementById("chart");
    var el = old.cloneNode(true);            // a clone has no old listeners
    old.parentNode.replaceChild(el, old);
    el.style.touchAction = "none";           // we handle ALL touch gestures ourselves
    el.style.webkitUserSelect = "none";
    el.style.userSelect = "none";

    var ps = {}, n0 = 60, d0 = 1, acc = 0, moved = false, lastTap = 0;

    function len() { return CH.candles ? CH.candles.length : 0; }
    function redraw() {
      var L = len(); if (!L) return;
      CH.n = Math.max(8, Math.min(Math.round(CH.n), L));
      CH.off = Math.max(0, Math.min(Math.round(CH.off), L - CH.n));
      drawChart();
    }
    function ids() { return Object.keys(ps); }
    function dist() {
      var k = ids(), a = ps[k[0]], b = ps[k[1]];
      return Math.hypot(a.x - b.x, a.y - b.y) || 1;
    }
    function reset() { CH.n = 60; CH.off = 0; redraw(); }

    el.addEventListener("pointerdown", function (e) {
      try { el.setPointerCapture(e.pointerId); } catch (x) {}
      ps[e.pointerId] = { x: e.clientX, y: e.clientY };
      if (ids().length === 2) { d0 = dist(); n0 = CH.n; }
      acc = 0;
      if (ids().length === 1) moved = false;
    });

    el.addEventListener("pointermove", function (e) {
      var p = ps[e.pointerId];
      if (!p || !len()) return;
      var dx = e.clientX - p.x;
      p.x = e.clientX; p.y = e.clientY;
      if (ids().length >= 2) {               // pinch: fingers apart = zoom in
        moved = true;
        CH.n = n0 * d0 / dist();
        redraw();
        return;
      }
      if (Math.abs(dx) > 0.5) moved = true;
      var w = el.getBoundingClientRect().width * (298 / 360);
      acc += dx / (w / Math.max(CH.n, 1));   // drag right = older candles
      var k = Math.trunc(acc);
      if (k) { acc -= k; CH.off += k; redraw(); }
    });

    function up(e) {
      var had = !!ps[e.pointerId];
      delete ps[e.pointerId];
      if (had && ids().length === 0 && !moved) {      // double tap = reset
        var now = Date.now();
        if (now - lastTap < 320) { reset(); lastTap = 0; } else lastTap = now;
      }
      acc = 0;
      if (ids().length === 1) moved = true;
    }
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);

    el.addEventListener("wheel", function (e) {      // mouse wheel / trackpad
      if (!len()) return;
      e.preventDefault();
      CH.n = CH.n * (e.deltaY > 0 ? 1.15 : 0.87);
      redraw();
    }, { passive: false });

    // ---- buttons (always work, even if touch gestures are blocked) ----
    var row = document.createElement("div");
    row.style.cssText = "display:flex;gap:6px;margin-top:6px;direction:ltr";
    function btn(label, title, fn) {
      var b = document.createElement("button");
      b.type = "button"; b.textContent = label; b.setAttribute("aria-label", title);
      b.style.cssText = "flex:1;min-width:0;height:44px;border-radius:9px;background:#14124a;border:1px solid #4a2ba8;color:#fff;font-size:20px;font-weight:800;cursor:pointer";
      b.onclick = fn;
      row.appendChild(b);
    }
    btn("−", "دوور", function () { CH.n = CH.n * 1.4; redraw(); });
    btn("+", "نزیک", function () { CH.n = CH.n / 1.4; redraw(); });
    btn("◀", "کۆنتر", function () { CH.off = CH.off + Math.max(1, Math.round(CH.n * 0.3)); redraw(); });
    btn("▶", "نوێتر", function () { CH.off = CH.off - Math.max(1, Math.round(CH.n * 0.3)); redraw(); });
    btn("⟲", "ئێستا", reset);
    el.parentNode.insertBefore(row, el.nextSibling);
  }

  function boot() {
    if (ready()) { init(); return true; }
    return false;
  }
  if (!boot()) {
    var tries = 0, t = setInterval(function () {
      if (boot() || ++tries > 50) clearInterval(t);
    }, 100);
  }
})();
