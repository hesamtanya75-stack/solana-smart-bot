const base = process.env.PREVIEW_URL;
const expectedBuild = process.env.EXPECTED_BUILD_ID;

if (!base || !expectedBuild) {
  throw new Error("PREVIEW_URL and EXPECTED_BUILD_ID are required");
}
const preview = new URL(base);
if (preview.protocol !== "https:" ||
    !/^[0-9a-f]{8}-solana-smart-bot-new\.hesamtanya75\.workers\.dev$/.test(preview.hostname)) {
  throw new Error("Refusing to smoke-test a non-Preview URL");
}

async function getJson(path) {
  const response = await fetch(new URL(path, preview), {
    redirect: "manual",
    signal: AbortSignal.timeout(15000)
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error(`${path}: refusing to follow redirect from the Preview origin`);
  }
  if (!response.ok) throw new Error(`${path}: expected HTTP 200, received ${response.status}`);
  const value = await response.json();
  if (!value || typeof value !== "object") throw new Error(`${path}: invalid JSON response`);
  return value;
}

const health = await getJson("/health");
if (health.ok !== true || health.mode !== "paper-trading" || health.build !== expectedBuild) {
  throw new Error("/health mismatch: " + JSON.stringify({ ok: health.ok, mode: health.mode, build: health.build, expectedBuild }));
}

const version = await getJson("/version");
if (version.ok !== true || version.build !== expectedBuild ||
    version.frontend !== "premium-dashboard-v2" || version.asset !== "index.html") {
  throw new Error("/version does not match the expected Preview build");
}

const asset = await getJson("/asset-check");
if (asset.ok !== true || asset.status !== 200 ||
    !String(asset.contentType || "").toLowerCase().includes("text/html") ||
    asset.hasPremiumDesign !== true || asset.hasFinalPurpleGlass !== true ||
    asset.hasOldClaudeSkin !== false || asset.hasLegacyPremiumSection !== false ||
    asset.hasLoginPanel !== true) {
  throw new Error("/asset-check did not confirm the expected dashboard asset");
}

const dashboardResponse = await fetch(new URL("/", preview), {
  redirect: "manual",
  signal: AbortSignal.timeout(15000)
});
if (dashboardResponse.status >= 300 && dashboardResponse.status < 400) {
  throw new Error("dashboard: refusing to follow redirect from the Preview origin");
}
if (!dashboardResponse.ok ||
    !String(dashboardResponse.headers.get("content-type") || "").toLowerCase().includes("text/html")) {
  throw new Error("dashboard: expected an HTTP 200 HTML response");
}
const csp = dashboardResponse.headers.get("content-security-policy") || "";
const scriptSrc = csp.split(";").map(value => value.trim()).find(value => value.startsWith("script-src "));
const nonceMatch = scriptSrc?.match(/^script-src 'self' 'nonce-([a-f0-9]{32})'$/);
if (!nonceMatch || /unsafe-inline|unsafe-eval/.test(scriptSrc)) {
  throw new Error("dashboard CSP does not enforce a nonce-only script policy");
}
const requiredConnectOrigins = [
  "https://solana.drpc.org",
  "https://api.mainnet-beta.solana.com",
  "https://solana-rpc.publicnode.com",
  "https://api.dexscreener.com",
  "https://api.rugcheck.xyz"
];
const connectSrc = csp.split(";").map(value => value.trim()).find(value => value.startsWith("connect-src "));
if (!connectSrc || !connectSrc.startsWith("connect-src 'self' ") ||
    !requiredConnectOrigins.every(origin => connectSrc.split(/\\s+/).includes(origin)) ||
    /connect-src[^;]*https:\s*;/.test(csp)) {
  throw new Error("dashboard CSP connect-src is missing a required API origin or is overly broad");
}
const dashboardHtml = await dashboardResponse.text();
const scriptTags = [...dashboardHtml.matchAll(/<script\\b([^>]*)>/gi)].map(match => match[1]);
const inlineScripts = scriptTags.filter(attributes => !/\\bsrc\\s*=/i.test(attributes));
if (inlineScripts.length === 0 ||
    inlineScripts.some(attributes => !new RegExp('\\\\bnonce="' + nonceMatch[1] + '"').test(attributes))) {
  throw new Error("dashboard inline scripts are missing the response CSP nonce");
}
if (/<[a-z][^>]*\\bon[a-z]+\\s*=/i.test(dashboardHtml)) {
  throw new Error("dashboard contains an inline event-handler attribute blocked by strict CSP");
}
for (const [header, expected] of [
  ["x-frame-options", "DENY"],
  ["x-content-type-options", "nosniff"],
  ["referrer-policy", "strict-origin-when-cross-origin"]
]) {
  if (dashboardResponse.headers.get(header) !== expected) {
    throw new Error("dashboard security header mismatch: " + header);
  }
}
if (!/no-store/.test(dashboardResponse.headers.get("cache-control") || "")) {
  throw new Error("dashboard HTML must not be cached with a reusable CSP nonce");
}

const privatePaths = [
  "/.git/config",
  "/.wrangler/",
  "/worker.js",
  "/paper-state-coordinator.js",
  "/mfa-rate-limiter.js",
  "/display-test.html",
  "/wrangler.jsonc",
  "/package.json",
  "/.dev.vars",
  "/deno-bot-state-backup.json"
];
for (const path of privatePaths) {
  const response = await fetch(new URL(path, preview), {
    redirect: "manual",
    signal: AbortSignal.timeout(15000)
  });
  if (response.status !== 404) {
    throw new Error(`Asset boundary failed: ${path} returned HTTP ${response.status}, expected 404`);
  }
}

console.log("PASS: Preview health/version match the requested SHA.");
console.log("PASS: dashboard asset and Purple Glass markers are present.");
console.log(`PASS: ${privatePaths.length} repository/source/diagnostic paths are not publicly served.`);
console.log("Read-only only; no login, state mutation, Cron, Deno import, or chain transaction was performed.");
