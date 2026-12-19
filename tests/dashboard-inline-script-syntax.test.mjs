import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

test("dashboard inline scripts parse as valid JavaScript", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)[<][/]script\s*>/gi)]
    .map(match => match[1].trim())
    .filter(Boolean);

  assert.match(
    html,
    /row\("Token Program",safe\(programOwner\|\|"داتا نییە"\)\)/,
    "RPC-supplied token program identifiers must be HTML-escaped before innerHTML rendering"
  );
  assert.match(
    html,
    /foundExtensions\.map\(safe\)\.join/,
    "RPC-supplied Token-2022 extension names must be HTML-escaped before innerHTML rendering"
  );
  assert.match(
    html,
    /\.reference-dashboard\s*\{[\s\S]*?width:min\(100%,1100px\)/,
    "the rebuilt dashboard must use the reference-width desktop canvas"
  );
  assert.match(
    html,
    /#result\s*\{direction:ltr;display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/,
    "the reference dashboard must keep a two-column results grid on desktop"
  );
  assert.match(
    html,
    /@media\(max-width:600px\)[\s\S]*?\.reference-dashboard>header[\s\S]*?grid-template-columns:65px minmax\(0,1fr\) 75px/,
    "the compact mobile header must retain the logo, title, and trust columns"
  );
  assert.match(
    html,
    /@media\(max-width:600px\)[\s\S]*?#demoPanel\{grid-template-columns:minmax\(0,.8fr\) minmax\(0,1.2fr\)/,
    "the bot dashboard must collapse to one column on narrow phones"
  );
  assert.match(
    html,
    /@media\(max-width:350px\)[\s\S]*?\.coin-hero\{grid-template-columns:60px minmax\(0,1fr\) 70px\}/,
    "very narrow phones must use a single readable results column"
  );
  assert.match(
    html,
    /SB_REFERENCE_DESIGN_SYSTEM[\s\S]*?\.coin-hero[\s\S]*?\.coin-stats[\s\S]*?#demoPanel[\s\S]*?@media\(max-width:600px\)/,
    "one consolidated reference design system must style the token hero, metrics, bot panel, and mobile layout"
  );
  assert.match(
    html,
    /\.reference-dashboard>header\{direction:ltr;display:grid/,
    "the Solana mark must stay on the left and the trust shield on the right"
  );
  assert.match(
    html,
    /@media\(max-width:600px\)[\s\S]*?#result\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}#result>\.coin-overview\{grid-column:1\/-1\}/,
    "mobile data cards must follow the supplied two-column reference while token overview stays full width"
  );
  assert.match(
    html,
    /<div class="market-preview-chart"[\s\S]*?M0 18H360 M0 46H360 M0 74H360/,
    "the initial market chart must show an empty grid rather than fabricated price movement"
  );
  assert.doesNotMatch(
    html,
    /M0 68 L22 62 38 66/,
    "the dashboard must not ship a fabricated initial price curve"
  );
  assert.match(
    html,
    /class="brand-symbol"[\s\S]*class="header-copy"[\s\S]*class="header-trust"/,
    "the redesigned header must use explicit brand, title, and trust markup"
  );
  assert.match(
    html,
    /class="search-panel"[\s\S]*id="mint"[\s\S]*id="scan"[\s\S]*id="autoDiscover"/,
    "the redesigned search panel must preserve the Mint scan and discovery controls"
  );
  assert.match(
    html,
    /class="section coin-overview"[\s\S]*id="tokenHero"[\s\S]*id="tokenStats"/,
    "the token overview must preserve its live identity and four market statistics"
  );
  assert.match(
    html,
    /class="section data-card market-card"[\s\S]*id="market"[\s\S]*class="section data-card security-card"[\s\S]*id="security"/,
    "market and security cards must follow the supplied two-column reference composition"
  );
  assert.match(
    html,
    /class="section data-card holders-card"[\s\S]*id="holders"[\s\S]*class="section data-card selling-card"[\s\S]*id="selling"/,
    "holder distribution and sellability cards must remain in the dashboard"
  );
  assert.match(
    html,
    /id="risk"[\s\S]*id="conclusion"/,
    "risk and final assessment details must remain available inside the security card"
  );
  assert.match(
    html,
    /demoPanel\.innerHTML = `[\s\S]*class="bot-controls"[\s\S]*id="demoBuy"[\s\S]*id="demoStatus"[\s\S]*id="demoHistory"[\s\S]*id="demoProfit"/,
    "the redesigned bot panel must retain paper-buy, status, history, and profit controls"
  );
  assert.match(
    html,
    /demoPanel\.innerHTML = \`[\s\S]*class="dashboard"[\s\S]*id="dashPnl"[\s\S]*id="dashClosed"[\s\S]*document\.getElementById\("result"\)\.insertAdjacentElement\("afterend", demoPanel\)[\s\S]*const dashboardSection = document\.querySelector\("#extraInfo \.dashboard"\)[\s\S]*dashboardSection\.remove\(\)[\s\S]*const walletPanel = document\.getElementById\("walletPanel"\)[\s\S]*demoPanel\.appendChild\(walletPanel\)/,
    "dashboard statistics and the read-only wallet panel must move into the new bot section without losing their elements"
  );
  assert.match(
    html,
    /headerActions\.appendChild\(button\)/,
    "the administrator profile action must be integrated into the redesigned header"
  );
  assert.match(
    html,
    /id="walletPanel"[\s\S]*id="walletConnectButton"[\s\S]*id="walletOwnerInput"[\s\S]*id="walletCheckButton"[\s\S]*id="walletSnapshot"/,
    "the read-only wallet panel and Phantom ownership verification must remain available"
  );
  assert.match(
    html,
    /id="liveTradingNotice"[\s\S]*مامەڵەی ڕاستەقینە ناچالاکە/,
    "the live-trading-disabled safety notice must remain in the dashboard markup"
  );
  assert.match(
    html,
    /:where\(button,input,select,textarea,summary,a\):focus-visible[\s\S]*outline:3px solid/,
    "all interactive controls must retain visible keyboard focus styling"
  );
  assert.equal(
    (html.match(/<style\b/gi) || []).length,
    1,
    "the dashboard must use one consolidated stylesheet rather than stacked legacy overrides"
  );
  assert.match(html, /<h1>SOLANA <span>SMART BOT<\/span><\/h1>/,
    "dashboard header must use the SOLANA SMART BOT reference branding");
  assert.match(html, /id="tokenHero"[\s\S]*id="tokenSymbol"[\s\S]*id="tokenChange"[\s\S]*id="tokenStats"/,
    "dashboard must render the reference token identity and market summary card");
  assert.match(html, /const symbol=market\?\.baseToken\?\.symbol[\s\S]*?tokenSymbolNode\.textContent/,
    "token symbol must be initialized before the reference hero is rendered");
  assert.ok(scripts.length > 0, "expected at least one inline dashboard script");
  assert.match(html, /id="walletConnectButton"/, "dashboard must expose the Phantom ownership verification action");
  assert.match(html, /provider\.signMessage\(/, "wallet proof must use Phantom message signing");
  assert.match(html, /api\/wallet\/ownership\/challenge[\s\S]*api\/wallet\/ownership\/verify[\s\S]*api\/wallet\/ownership\/status/,
    "wallet ownership flow must issue, verify, and read the server challenge status");
  const walletProofStart = html.indexOf("const walletConnectButton");
  const walletProofEnd = html.indexOf('const walletCheckButton', walletProofStart);
  const walletProofHandler = html.slice(walletProofStart, walletProofEnd);
  assert.ok(walletProofStart >= 0 && walletProofEnd > walletProofStart, "expected the Phantom proof handler");
  assert.doesNotMatch(walletProofHandler, /signTransaction|sendTransaction/,
    "wallet ownership verification must never sign or submit a transaction");

  assert.match(
    html,
    /id="walletOwnerInput"[\s\S]*id="walletCheckButton"[\s\S]*id="walletSnapshot"/,
    "dashboard must expose the public-address-only read-only wallet panel"
  );
  assert.match(
    html,
    /serverRequest\("\/api\/wallet\/reconcile",\s*\{\s*method:\s*"POST",\s*body:\s*JSON\.stringify\(\{\s*owner\s*\}\)/,
    "wallet panel must send only the public owner address to the read-only reconciliation endpoint"
  );
  assert.match(
    html,
    /wallet\.execution !== "not-authorized"/,
    "wallet UI must refuse responses that do not explicitly deny execution authorization"
  );
  assert.match(
    html,
    /wallet\.mode !== "read-only-wallet-reconciliation"[\s\S]*wallet\.owner !== owner[\s\S]*wallet\.commitment !== "finalized"/,
    "wallet UI must verify the read-only mode, requested owner, and finalized commitment"
  );
  assert.match(
    html,
    /خوێندنەوەکان جیاجیا ئەنجام دەدرێن و snapshot ـێکی atomic نین/,
    "wallet UI must accurately disclose that separate finalized reads are not atomic"
  );
  assert.match(
    html,
    /content\.textContent = value/,
    "RPC-derived wallet values must be rendered as text, not interpolated HTML"
  );
  assert.match(
    html,
    /response\.status === 401[\s\S]*?!path\.startsWith\("\/api\/login"\)[\s\S]*?path !== "\/api\/totp\/confirm"/,
    "an incorrect TOTP setup code must not be treated as an expired admin session"
  );
  const mfaConfirmStart = html.indexOf('document.getElementById("totpConfirm").onclick');
  const mfaConfirmEnd = html.indexOf('})();', mfaConfirmStart);
  const mfaConfirmHandler = html.slice(mfaConfirmStart, mfaConfirmEnd);
  assert.ok(mfaConfirmStart >= 0 && mfaConfirmEnd > mfaConfirmStart, "expected the MFA setup confirmation handler");
  assert.ok(
    mfaConfirmHandler.indexOf('document.getElementById("totpBackupCode").textContent=p.backupCode') <
      mfaConfirmHandler.indexOf('localStorage.removeItem("solanaBotSession")'),
    "show the one-time backup code before invalidating the setup session"
  );
  assert.match(
    html,
    /if\(!serverModeReady\)\s*\{\s*serverLogin\.style\.display="flex"/,
    "closing the admin profile after MFA activation must reopen the login panel"
  );
  for (const [index, source] of scripts.entries()) {
    assert.doesNotThrow(
      () => new vm.Script(source, { filename: "index.html:inline-script-" + (index + 1) }),
      "inline script " + (index + 1) + " should parse"
    );
  }
});



test("static dashboard preview mirrors the runtime bot panel structure", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const workflow = readFileSync(
    new URL("../.github/workflows/cloudflare-preview.yml", import.meta.url),
    "utf8"
  );
  const runtimeStart = html.indexOf("demoPanel.innerHTML = `");
  const runtimeEnd = html.indexOf("`;", runtimeStart);
  assert.ok(runtimeStart >= 0 && runtimeEnd > runtimeStart, "expected runtime bot panel markup");
  const runtimeMarkup = html.slice(runtimeStart, runtimeEnd);
  const previewStart = workflow.indexOf('bot_preview = """');
  const previewEnd = workflow.indexOf('""" + wallet_preview', previewStart);
  assert.ok(previewStart >= 0 && previewEnd > previewStart, "expected static preview bot fixture");
  const previewMarkup = workflow.slice(previewStart, previewEnd);

  assert.match(runtimeMarkup, /class="dashboard"[\s\S]*class="bot-controls"[\s\S]*class="bot-head"/);
  assert.match(html, /@media\(max-width:600px\)[\s\S]*?#demoPanel \.bot-controls\{grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\)/,
    "mobile Paper Trading controls must use the compact two-button layout shown in the supplied reference");
  assert.match(previewMarkup, /<section class="dashboard"[\s\S]*<div class="bot-controls"[\s\S]*<div class="bot-head"/,
    "the static preview must preserve the runtime dashboard and nested bot-controls order");
  assert.equal((previewMarkup.match(/<article class="metric"/g) || []).length, 3,
    "the static preview must not invent dashboard statistics");
  assert.equal((previewMarkup.match(/<button\b/g) || []).length, 3,
    "the static preview must mirror the real automatic, pause, and manual Paper Trading controls");
  assert.match(previewMarkup, /<button id="autoDemoBuy" type="button" disabled>/,
    "the static preview must keep automatic Paper Trading inert");
  assert.match(previewMarkup, /<button id="pauseBuyBtn" type="button" disabled>/,
    "the static preview must keep the pause control inert");
  assert.match(previewMarkup, /<button id="demoBuy" type="button" disabled>/,
    "the static preview must keep the manual Paper Trading action inert");
  assert.match(workflow, /wallet_match = re\.search\(r'<details class="section" id="walletPanel"/,
    "the preview must move the real read-only wallet panel into the bot section");
  assert.match(workflow, /notice_match = re\.search\(r'<div class="section" id="liveTradingNotice"/,
    "the preview must preserve the live-trading-disabled notice in the bot section");
});

test("dashboard asset remains compatible with the strict nonce-based script CSP", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  // Ignore script source text: strings and JavaScript identifiers are not HTML
  // event-handler attributes. The browser parses attributes only in markup.
  const markup = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");

  assert.doesNotMatch(
    markup,
    /(?:^|\s)on[a-z][a-z0-9:_-]*\s*=/i,
    "dashboard markup must not add inline event handlers that require unsafe-inline"
  );
  assert.doesNotMatch(
    markup,
    /\b(?:href|src|action|formaction)\s*=\s*(["'])\s*javascript:/i,
    "dashboard navigation and form attributes must not use javascript: URLs"
  );
});

test("dashboard evidence preparation is wallet-bound and non-authorizing", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /id="liveOrderOutputMint"[\s\S]*id="liveOrderAmountSol"[\s\S]*id="prepareLiveOrderButton"/);
  assert.match(html, /serverRequest\("\/api\/live-order\/evidence"[\s\S]*owner,[\s\S]*inputMint:[\s\S]*outputMint,[\s\S]*amountAtomic/);
  assert.match(html, /verifiedWalletOwner = owner/);
  assert.match(html, /provider\.on\?\.\("accountChanged"[\s\S]*verifiedWalletOwner = ""/);
  assert.match(html, /prepared\?\.execution !== "not-authorized"[\s\S]*prepared\?\.reservation\?\.order\?\.record\?\.status !== "created"/);
  const start = html.indexOf("const prepareLiveOrderButton");
  const end = html.indexOf("const walletCheckButton", start);
  assert.ok(start >= 0 && end > start);
  assert.doesNotMatch(html.slice(start, end), /signTransaction|sendTransaction/);
});
