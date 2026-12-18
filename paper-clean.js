(function () {
  "use strict";
  if (window.__paperClean) return;
  window.__paperClean = 1;

  var css = document.createElement("style");
  css.textContent =
    "#pcBalBig{margin:10px 0;text-align:center;padding:14px 8px;border-radius:16px;background:linear-gradient(180deg,#1a1060,#0b0a35);border:1px solid #46349f;box-shadow:0 0 16px rgba(88,40,200,.35)}" +
    "#pcBalBig small{display:block;color:#b3afe0;font-size:15px}" +
    "#pcBalBig b{display:block;font-size:40px;font-weight:900;direction:ltr;line-height:1.2;color:#fff}" +
    "#pcBalBig span{display:block;font-size:14px;color:#a9a4e6;margin-top:2px}" +
    "#pcStats{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:10px 0}" +
    "#pcStats div{background:#0c0933;border:1px solid #4a2ba8;border-radius:12px;padding:8px 4px;text-align:center}" +
    "#pcStats small{display:block;color:#b3afe0;font-size:13px}" +
    "#pcStats b{display:block;font-size:17px;direction:ltr;margin-top:2px}" +
    "#pcBar{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}" +
    "#pcBar button{min-height:42px;border-radius:12px;font-weight:800;font-size:15px;color:#fff}" +
    "#pcToggle{grid-column:1/-1}" +
    "#pcToggle.on{background:linear-gradient(90deg,#e02844,#ec3450)}" +
    "#pcToggle.off{background:linear-gradient(90deg,#02b862,#03cc72)}" +
    "#pcBar .g{background:#252058;border:1px solid #4a2ba8}" +
    "#pcStatus{margin-top:8px;font-size:15px;color:#b3afe0;text-align:center}" +
    "#pcDet{margin-top:10px}";
  document.head.appendChild(css);

  function $(id) { return document.getElementById(id); }
  function find(txt) {
    var bs = document.querySelectorAll("button");
    for (var i = 0; i < bs.length; i++) if (bs[i].textContent.indexOf(txt) > -1) return bs[i];
    return null;
  }
  function findCard() {
    var hs = document.querySelectorAll("section h2");
    for (var i = 0; i < hs.length; i++) if (hs[i].textContent.indexOf("Paper") > -1) return hs[i].parentNode;
    return null;
  }

  function build() {
    var card = findCard();
    if (!card || $("pcStats")) return !!card;

    var bStart = find("دەستپێکردنی خەیاڵی");
    var bStop = find("ڕاوەستاندنی خەیاڵی");
    var bHist = find("ڕیسێتی مێژوو");
    var bClear = find("سڕینەوەی کرێنە داخراوەکان");
    var bAll = find("ڕیسێتی تەواو");

    var kids = Array.prototype.slice.call(card.children);
    var h2 = kids[0];

    var statsBox = card.querySelector(".bs");
    var extra = card.querySelector(".extra");

    [bStart, bStop, bHist, bClear, bAll].forEach(function (b) {
      if (b) { b.style.display = "none"; if (b.parentNode && b.parentNode !== card) b.parentNode.style.display = "none"; }
    });

    var st = document.createElement("div");
    st.id = "pcStats";
    st.innerHTML =
      "<div><small>قازانج</small><b id='pcP' style='color:#4ade80'>—</b></div>" +
      "<div><small>زیان</small><b id='pcL' style='color:#fb7185'>—</b></div>" +
      "<div><small>کڕینەکان</small><b id='pcN'>—</b></div>";
    var big = document.createElement("div");
    big.id = "pcBalBig";
    big.innerHTML = "<small>باڵانسی خەیاڵی</small><b id='pcBal'>—</b><span>بۆتی تاقیکردنەوە (Paper)</span>";
    h2.parentNode.insertBefore(big, h2.nextSibling);
    big.parentNode.insertBefore(st, big.nextSibling);

    var bar = document.createElement("div");
    bar.id = "pcBar";
    var tg = document.createElement("button");
    tg.id = "pcToggle"; tg.type = "button";
    tg.onclick = function () {
      var on = tg.classList.contains("on");
      var b = on ? bStop : bStart;
      if (b) b.click();
    };
    var c1 = document.createElement("button");
    c1.className = "g"; c1.type = "button"; c1.textContent = "🗑️ سڕینەوەی داخراوەکان";
    c1.onclick = function () { if (bClear) bClear.click(); };
    var c2 = document.createElement("button");
    c2.className = "g"; c2.type = "button"; c2.textContent = "♻️ ڕیسێتی تەواو ($100)";
    c2.onclick = function () { if (bAll) bAll.click(); };
    bar.appendChild(tg); bar.appendChild(c1); bar.appendChild(c2);
    st.parentNode.insertBefore(bar, st.nextSibling);

    var ps = document.createElement("div");
    ps.id = "pcStatus";
    bar.parentNode.insertBefore(ps, bar.nextSibling);

    var det = document.createElement("details");
    det.id = "pcDet";
    var sm = document.createElement("summary");
    sm.textContent = "وردەکاری و مێژووی کڕینەکان";
    det.appendChild(sm);
    kids.forEach(function (k) {
      if (k === h2 || k === big || k === st || k === bar || k === ps) return;
      if (k.id === "pcBalBig" || k.id === "pcStats" || k.id === "pcBar" || k.id === "pcStatus") return;
      det.appendChild(k);
    });
    ps.parentNode.insertBefore(det, ps.nextSibling);
    if (extra) extra.style.display = "none";
    if (statsBox) statsBox.style.display = "none";
    return true;
  }

  function put(id, v) { var e = $(id); if (e) e.textContent = v; }
  function sync() {
    if (!build()) return;
    var bal = $("pBal"), pr = $("pProfit"), ls = $("pLoss"), tt = $("pTotal");
    put("pcBal", bal ? bal.textContent : "—");
    put("pcP", pr ? pr.textContent : "—");
    put("pcL", ls ? ls.textContent : "—");
    put("pcN", tt ? tt.textContent : "—");

    var card = findCard();
    var txt = card ? card.textContent : "";
    var running = txt.indexOf("چالاکە") > -1 && txt.indexOf("ڕاوەستاوە") === -1;
    var tg = $("pcToggle");
    if (tg) {
      tg.className = running ? "on" : "off";
      tg.textContent = running ? "⏸️ ڕاوەستاندنی بۆتی خەیاڵی" : "▶ دەستپێکردنی بۆتی خەیاڵی";
    }
    put("pcStatus", running ? "✅ بۆتی خەیاڵی چالاکە" : "⏹ بۆتی خەیاڵی ڕاوەستاوە");
  }

  function start() {
    var n = 0, t = setInterval(function () {
      if (build() || ++n > 100) { clearInterval(t); sync(); setInterval(sync, 2000); }
    }, 150);
  }
  start();
})();
