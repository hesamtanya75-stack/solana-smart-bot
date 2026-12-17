// wallet-embed.js — puts the live-wallet panel (receive / send / arm live trading) into the dashboard "Bot" tab.
// It embeds /bot.html?embed=1 (same login token as the dashboard).
(function () {
  "use strict";
  if (window.__srvLive) return;
  window.__srvLive = 1;

  function mount() {
    if (document.getElementById("srvLive")) return true;
    var anchor = document.getElementById("srvBox");
    if (!anchor) {
      var list = document.querySelectorAll('[data-t="bot"]');
      anchor = list.length ? list[list.length - 1] : null;
    }
    if (!anchor || !anchor.parentNode) return false;

    var s = document.createElement("section");
    s.id = "srvLive";
    s.className = "box full";
    s.setAttribute("data-t", "bot");
    s.style.padding = "0";
    s.style.order = "2";
    s.style.overflow = "hidden";
    s.style.background = "#07061a";

    var f = document.createElement("iframe");
    f.src = "/bot.html?embed=1";
    f.height = "900";
    f.setAttribute("title", "wallet");
    f.setAttribute("scrolling", "no");
    f.style.cssText = "display:block;border:0;border-radius:14px;background:#07061a;max-width:none";
    s.appendChild(f);
    anchor.parentNode.insertBefore(s, anchor.nextSibling);

    // Safari applies the dashboard's zoom twice to iframes, so the width is set
    // explicitly in pixels from the card's real width.
    function fit() {
      var w = s.getBoundingClientRect().width;
      var wrap = document.querySelector(".wrap");
      var z = wrap ? (parseFloat(getComputedStyle(wrap).zoom) || 1) : 1;
      var px = Math.floor(w / z);
      if (px > 100) f.style.width = px + "px";
    }
    fit();
    window.addEventListener("resize", fit);
    window.addEventListener("orientationchange", fit);
    if (window.ResizeObserver) new ResizeObserver(fit).observe(s);
    setTimeout(fit, 300);
    setTimeout(fit, 1500);

    window.addEventListener("message", function (e) {
      if (e.origin !== location.origin) return;
      var h = e.data && e.data.botH;
      if (typeof h === "number" && h > 200 && h < 8000) f.height = String(Math.ceil(h));
    });
    return true;
  }

  if (!mount()) {
    var tries = 0;
    var t = setInterval(function () { if (mount() || ++tries > 50) clearInterval(t); }, 100);
  }
})();
