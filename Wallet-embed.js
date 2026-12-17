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
    f.style.cssText = "display:block;width:100%;border:0;border-radius:14px;background:#07061a";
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
