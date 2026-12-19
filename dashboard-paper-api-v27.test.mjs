import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
function between(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a);
  assert.ok(a >= 0 && b > a, "expected dashboard source anchors");
  return html.slice(a, b);
}

test("Dashboard Buy calls Worker Paper API and does not mutate local balance/trades", () => {
  const block = between('document.getElementById("demoBuy").onclick = async function () {', "function updateDemoProfit()");
  assert.match(block, /serverRequest\("\/api\/paper-buy"/);
  assert.match(block, /Idempotency-Key/);
  assert.match(block, /applyServerState\(result\.state\)/);
  assert.doesNotMatch(block, /demoBalance\s*[-+]=|demoTrades\.push|saveDemoState\(/);
});

test("Dashboard Sell calls Worker Paper API for a named Paper position", () => {
  assert.match(html, /serverRequest\("\/api\/paper-sell"/);
  assert.match(html, /positionId:\s*String\(trade\.id\s*\|\|\s*trade\.boughtAt/);
  assert.match(html, /trade\.mode !== "paper"/);
});

test("Dashboard persistence no longer PUTs full state", () => {
  const block = between("async function saveServerState()", "const localSaveDemoState = saveDemoState;");
  assert.match(block, /serverRequest\("\/api\/automation"/);
  assert.doesNotMatch(block, /method:\s*"PUT"|balance:\s*demoBalance|trades:\s*demoTrades/);
});

test("Dashboard migration is explicit, one-time, and retains retry identity", () => {
  assert.match(html, /IMPORT-LEGACY-PAPER-STATE-V1/);
  assert.match(html, /X-Paper-Migration-Confirm/);
  assert.match(html, /ssb:paper-migration:v27:key/);
  assert.match(html, /Authenticator/);
});
