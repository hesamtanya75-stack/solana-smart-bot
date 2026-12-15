/* bot-wallet.js — makes the dashboard "والێت" tab show the BOT wallet (read-only).
   Needs: login in the "بۆت" tab first (token is read from localStorage "ssb_token"). */
(function () {
  "use strict";
  if (window.__botWallet) return;
  window.__botWallet = 1;

  try { localStorage.setItem("wl_pref", JSON.stringify("bot")); } catch (e) {}

  function token() {
    try { return localStorage.getItem("ssb_token") || ""; } catch (e) { return ""; }
  }

  var busy = false;
  function load() {
    var w = window.SSBWallet;
    var tok = token();
    if (busy || !w || !document.getElementById("wl") || !tok) return;
    if (w.state.mode === "phantom" && w.state.addr) return;
    busy = true;
    fetch("/live/status", { headers: { Authorization: "Bearer " + tok }, cache: "no-store" })
      .then(function (r) { return r.json(); })
      .then(function (s) {
        if (!s || !s.address) return;
        var st = w.state;
        if (st.addr === s.address && st.mode === "bot") return;
        st.addr = s.address;
        st.mode = "bot";
        st.sol = 0n;
        st.tokens = [];
        st.activity = [];
        st.at = 0;
        st.error = "";
        w.refresh();
      })
      .catch(function () {})
      .then(function () { busy = false; });
  }

  setTimeout(load, 400);
  setInterval(load, 4000);
})();
