/* Staging-safe placeholder.
 * The bot-managed wallet is intentionally disabled in this isolated staging build.
 * No private key is loaded, no wallet endpoint is called, and no transaction is signed or sent.
 * Keep this file because index.html references /bot-wallet.js.
 */
(function () {
  "use strict";
  window.__botWalletDisabled = true;
})();
