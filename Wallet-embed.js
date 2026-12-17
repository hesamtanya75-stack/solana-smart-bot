// wallet-embed.js — puts the live-wallet panel (receive / send / arm live trading) into the dashboard "Bot" tab.
// It embeds /bot.html?embed=1 (same login token as the dashboard). Add to app.html before </body>:
//   <script src="/wallet-embed.js"></script>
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
    s.setAttribute("data-t", "bot");   // shown only in the Bot tab (same rule as the other Bot cards)
    s.style.padding = "0";
    s.style.order = "2";
var wrapEl = document.querySelector(".wrap");
var z = wrapEl ? (parseFloat(getComputedStyle(wrapEl).zoom) || 1) : 1;
if (z !== 1) s.style.zoom = String(1 / z);
    var f = document.createElement("iframe");
    f.src = "/bot.html?embed=1";
    f.height = "900";
    f.setAttribute("title", "wallet");
    f.style.cssText = "width:100%;max-width:100%;border:0;display:block;border-radius:14px;background:#07061a;overflow:hidden";
f.setAttribute("scrolling", "no");
    s.appendChild(f);
    anchor.parentNode.insertBefore(s, anchor.nextSibling);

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
