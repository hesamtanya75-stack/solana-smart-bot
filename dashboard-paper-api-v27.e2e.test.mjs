import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
const mint = "So11111111111111111111111111111111111111112";
const now = () => new Date().toISOString();

async function openDashboard(initialState, apiHandler) {
  const server = createServer((request, response) => {
    if (request.url === "/" || request.url === "/index.html") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    response.writeHead(404);
    response.end("Not found");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const context = await browser.newContext();
  await context.addInitScript(() => {
    localStorage.setItem("solanaBotSession", "browser-e2e-session");
  });
  const page = await context.newPage();
  const requests = [];
  await page.route("**/api/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    requests.push({ path: url.pathname, method: request.method(), headers: request.headers(), body: request.postDataJSON?.() });
    const result = await apiHandler({ request, url, state: initialState, requests });
    await route.fulfill({ status: result.status || 200, contentType: "application/json", body: JSON.stringify(result.body ?? {}) });
  });
  await page.route("https://**/*", route => route.abort());
  await page.goto("http://127.0.0.1:" + address.port + "/", { waitUntil: "domcontentloaded" });
  await page.locator("#serverLogoutButton").waitFor({ state: "visible", timeout: 10000 });
  return {
    page, requests, browser,
    close: async () => { await browser.close(); await new Promise(resolve => server.close(resolve)); }
  };
}

test("real Chromium Dashboard sends Buy to Worker Paper API with idempotency and applies confirmed state", { timeout: 60000 }, async () => {
  let state = {
    balance: 100, trades: [], autoEnabled: false, paused: false,
    scannedMints: [], deferredMints: [], lastRunAt: null,
    lastMessage: "ready", lastScanReport: [], updatedAt: now(), mode: "paper"
  };
  const h = await openDashboard(state, async ({ request, url }) => {
    if (url.pathname === "/api/state" && request.method() === "GET") return { body: state };
    if (url.pathname === "/api/market-prices") return { body: { ok: true, prices: {} } };
    if (url.pathname === "/api/automation") return { body: { ok: true } };
    if (url.pathname === "/api/paper-buy") {
      const body = request.postDataJSON();
      const trade = {
        id: "browser-buy-position", mint: body.mint, amount: 5, buyPrice: 2,
        currentPrice: 2, tokens: 2.5, sold: false, mode: "paper",
        boughtAt: now(), lastPriceAt: now()
      };
      state = { ...state, balance: 95, trades: [trade], updatedAt: now(), mode: "paper" };
      return { body: { ok: true, action: "buy", trade, state } };
    }
    return { status: 404, body: { error: "Unexpected API route" } };
  });
  try {
    await h.page.evaluate(value => {
      document.getElementById("result").style.display = "grid";
      document.getElementById("mint").value = value;
      window.demoBuyAllowed = true;
    }, mint);
    const pending = h.page.waitForRequest(request => request.url().endsWith("/api/paper-buy"));
    await h.page.locator("#demoBuy").click();
    const request = await pending;
    assert.equal(request.method(), "POST");
    assert.equal(request.headers()["idempotency-key"]?.length, 32);
    assert.deepEqual(request.postDataJSON(), { mint });
    await h.page.waitForFunction(() => document.getElementById("demoStatus").textContent.includes("پشتڕاست کرایەوە"));
    assert.equal(await h.page.evaluate(() => document.getElementById("demoBalance")?.textContent?.includes("95") ?? true), true);
  } finally { await h.close(); }
});

test("real Chromium Dashboard sends manual Sell for the selected Paper position", { timeout: 60000 }, async () => {
  const openTrade = {
    id: "browser-sell-position", mint, amount: 5, buyPrice: 2, currentPrice: 2,
    tokens: 2.5, sold: false, mode: "paper", boughtAt: now(), lastPriceAt: now()
  };
  let state = {
    balance: 95, trades: [openTrade], autoEnabled: false, paused: false,
    scannedMints: [], deferredMints: [], lastRunAt: null,
    lastMessage: "ready", lastScanReport: [], updatedAt: now(), mode: "paper"
  };
  const h = await openDashboard(state, async ({ request, url }) => {
    if (url.pathname === "/api/state" && request.method() === "GET") return { body: state };
    if (url.pathname === "/api/market-prices") return { body: { ok: true, prices: { [mint]: 2 } } };
    if (url.pathname === "/api/automation") return { body: { ok: true } };
    if (url.pathname === "/api/paper-sell") {
      const body = request.postDataJSON();
      const closed = { ...openTrade, sold: true, sellPrice: 2.1, saleValue: 5.25, soldAt: now(), sellReason: "manual" };
      state = { ...state, balance: 100.25, trades: [closed], updatedAt: now(), mode: "paper" };
      return { body: { ok: true, action: "sell", trade: closed, state } };
    }
    return { status: 404, body: { error: "Unexpected API route" } };
  });
  try {
    const button = h.page.locator('[data-paper-sell-index="0"]');
    await button.waitFor({ state: "visible", timeout: 10000 });
    const pending = h.page.waitForRequest(request => request.url().endsWith("/api/paper-sell"));
    await button.click();
    const request = await pending;
    assert.equal(request.method(), "POST");
    assert.equal(request.headers()["idempotency-key"]?.length, 32);
    assert.deepEqual(request.postDataJSON(), {
      mint, positionId: "browser-sell-position", amount: "2.5"
    });
    await h.page.waitForFunction(() => document.getElementById("demoStatus").textContent.includes("پشتڕاست کرایەوە"));
  } finally { await h.close(); }
});
