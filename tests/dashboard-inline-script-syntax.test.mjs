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
    /@media\s*\(min-width:\s*900px\)[\s\S]*?max-width:\s*1180px[\s\S]*?grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/,
    "desktop dashboard must expand beyond the mobile 440px layout and use a three-column results grid"
  );
  assert.match(
    html,
    /@media\s*\(max-width:\s*600px\)/,
    "the compact mobile dashboard layout must remain available"
  );
  assert.match(
    html,
    /SB_REFERENCE_RESPONSIVE_FINAL[\s\S]*?@media \(max-width: 600px\)[\s\S]*?grid-template-rows: auto auto auto[\s\S]*?#serverLogoutButton:not\(\[hidden\]\)[\s\S]*?grid-column: 2[\s\S]*?grid-row: 3[\s\S]*?width: 110px[\s\S]*?white-space: nowrap/,
    "final reference mobile header must place a fixed-width, non-wrapping logout control below the title"
  );
  assert.match(
    html,
    /@media \(max-width:360px\)[\s\S]*?main > header \{[\s\S]*?grid-template-columns:32px minmax\(0,1fr\) 32px/,
    "very narrow phones must keep the reference header's compact side columns"
  );
  assert.match(
    html,
    /SB_MOBILE_COMPACT_HEADER_AND_SPACING[\s\S]*?#result[\s\S]*?grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/,
    "mobile results must remain a balanced two-column card grid"
  );
  assert.match(
    html,
    /SB_COMPLETE_DASHBOARD_VISUAL_RESTORE[\s\S]*?#extraInfo\s*\{[\s\S]*?display:\s*block\s*!important[\s\S]*?#walletPanel[\s\S]*?display:\s*block\s*!important/,
    "dashboard summary and read-only wallet panel must be visible instead of suppressed by legacy CSS"
  );
  assert.match(
    html,
    /SB_COMPLETE_DASHBOARD_VISUAL_RESTORE[\s\S]*?#liveTradingNotice[\s\S]*?display:\s*block\s*!important/,
    "the dashboard must show its live-trading safety notice"
  );
  assert.match(
    html,
    /SB_REFERENCE_DESIGN_REBUILD[\s\S]*?grid-template-areas:\s*"input input"\s*"discover scan"[\s\S]*?#demoPanel[\s\S]*?grid-template-columns:\s*repeat\(\s*2,\s*minmax\(\s*0,\s*1fr\)\)/,
    "dashboard must retain the reference brand header, RTL search order, two-column data cards, and paper-bot panel"
  );
  assert.match(
    html,
    /SB_REFERENCE_DESIGN_REBUILD[\s\S]*?#demoPanel #walletPanel[\s\S]*?display:block[\s\S]*?#demoPanel \.bot-warning/,
    "wallet and safety notices must remain visible in the rebuilt dashboard"
  );
  assert.match(
    html,
    /SB_REFERENCE_RESPONSIVE_FINAL[\s\S]*?@media\s*\(min-width:\s*900px\)[\s\S]*?max-width:\s*1180px[\s\S]*?#result\s*\{[\s\S]*?grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/,
    "the final reference layout must retain the wide desktop canvas and three-column results grid"
  );
  assert.match(
    html,
    /SB_REFERENCE_RESPONSIVE_FINAL[\s\S]*?grid-template-rows:\s*auto auto auto[\s\S]*?#serverLogoutButton:not\(\[hidden\]\)[\s\S]*?width:\s*110px[\s\S]*?white-space:\s*nowrap/,
    "the final mobile reference layout must keep logout fixed-width and on one line"
  );
  assert.match(
    html,
    /SB_ACCESSIBLE_VISUAL_POLISH[\\s\\S]*?:focus-visible[\\s\\S]*?outline:3px solid[\\s\\S]*?@media \\(max-width:600px\\)[\\s\\S]*?min-height:44px/,
    "dashboard controls must have visible keyboard focus and comfortable mobile touch targets"
  );
  assert.match(html, /<h1>SOLANA <span>SMART BOT<\\/span><\\/h1>/,
    "dashboard header must use the SOLANA SMART BOT reference branding");
  assert.match(html, /id="tokenHero"[\\s\\S]*id="tokenSymbol"[\\s\\S]*id="tokenChange"[\\s\\S]*id="tokenStats"/,
    "dashboard must render the reference token identity and market summary card");
  assert.match(html, /SB_REFERENCE_IMAGE_MATCH[\\s\\S]*?\.coin-hero[\\s\\S]*?\.coin-stats[\\s\\S]*?#demoPanel[\\s\\S]*?@media \\(max-width:700px\\)/,
    "dashboard must preserve the supplied reference layout across desktop and mobile");
  assert.match(html, /const symbol=market\?\.baseToken\?\.symbol[\\s\\S]*?tokenSymbolNode\.textContent/,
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
