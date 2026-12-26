import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import stagingWorker from "../staging-worker.js";

test("staging blocks every live trading and submission route", async () => {
  for (const [path, method] of [
    ["/api/live", "GET"],
    ["/api/live", "POST"],
    ["/api/live/start", "POST"],
    ["/api/live/execute", "POST"],
    ["/live", "GET"],
    ["/live/start", "POST"],
    ["/live/submit", "POST"]
  ]) {
    const response = await stagingWorker.fetch(new Request("https://staging.invalid" + path, { method }), {});
    assert.equal(response.status, 404, path + " must remain blocked");
    const body = await response.json();
    assert.equal(body.ok, false);
  }
});

test("staging scheduled handler writes only a fail-closed paper heartbeat", async () => {
  const writes = [];
  const state = {
    enabled: true, mode: "monitor-only", failClosed: false,
    tradingEnabled: true, balance: 100, trades: []
  };
  const env = {
    BOT_STATE: {
      async get(key, type) {
        assert.equal(key, "paper:v1:state");
        assert.equal(type, "json");
        return structuredClone(state);
      },
      async put(key, value) { writes.push({ key, value: JSON.parse(value) }); }
    }
  };
  await stagingWorker.scheduled({}, env);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].key, "paper:v1:state");
  assert.equal(writes[0].value.enabled, true);
  assert.equal(writes[0].value.mode, "monitor-only");
  assert.equal(writes[0].value.failClosed, true);
  assert.equal(writes[0].value.tradingEnabled, false);
});


test("V29 status endpoint is authenticated, read-only, and permanently fail-closed", async () => {
  const unauthorized = await stagingWorker.fetch(
    new Request("https://staging.invalid/api/v29/status"),
    { BOT_STATE: { async get() { return null; } } }
  );
  assert.equal(unauthorized.status, 401);

  const calls = [];
  const sessionId = "12345678-1234-1234-1234-123456789abc";
  const env = {
    BOT_STATE: {
      async get(key, type) {
        calls.push(["get", key, type]);
        assert.equal(key, "session:" + sessionId);
        assert.equal(type, "json");
        return { expiresAt: Date.now() + 60_000 };
      },
      async put(...args) { calls.push(["put", ...args]); throw new Error("status endpoint must not write"); },
      async delete(...args) { calls.push(["delete", ...args]); throw new Error("status endpoint must not delete"); }
    }
  };
  const response = await stagingWorker.fetch(new Request("https://staging.invalid/api/v29/status", {
    headers: { Authorization: "Bearer " + sessionId }
  }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.source, "checked-in-v29-program-manifest");
  assert.equal(body.failClosed, true);
  assert.equal(body.liveTradingEnabled, false);
  assert.equal(body.signingEnabled, false);
  assert.equal(body.submissionEnabled, false);
  assert.equal(body.executionApproval, "BLOCKED");
  assert.equal(body.executionApprovalGranted, false);
  assert.equal(body.manifestStatus, "BLOCKED_REVIEW_REQUIRED");
  assert.equal(body.jupiter.minimumOutputVerified, false);
  assert.equal(body.jupiter.token2022FeeSemanticsVerified, false);
  assert.equal(body.token2022.minimumOutputVerified, false);
  assert.equal(body.token2022.token2022FeeSemanticsVerified, false);
  assert.equal(body.approvedProgramCount, 0);
  assert.ok(body.programCount > 0);
  assert.ok(body.entries.every(entry => entry.executionApproved === false));
  assert.deepEqual(calls.map(call => call[0]), ["get"]);
});

test("V29 status endpoint rejects non-GET methods without reaching the base worker", async () => {
  const response = await stagingWorker.fetch(new Request("https://staging.invalid/api/v29/status", {
    method: "POST"
  }), {});
  assert.equal(response.status, 405);
});


test("dashboard V29 panel displays status through the existing authenticated read-only API", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /id="v29StatusCard"/);
  assert.match(html, /id="v29Refresh"/);
  assert.match(html, /api\("\/api\/v29\/status"\)/);
  assert.match(html, /Execution Approval/);
  assert.match(html, /پرۆگرامە پەسەندکراوەکان/);
  assert.match(html, /Manifest تەنها لیستی ناسنامە و بەڵگەیە، نەک لیستی ڕێگەپێدانی execution/);
  assert.match(html, /" لە "/);
  assert.match(html, /Jupiter Minimum Output/);
  assert.match(html, /Token-2022 Fee Semantics/);
  assert.match(html, /Live Trading \/ Signing \/ Submission/);
  assert.match(html, /countEl\.dir="ltr";countEl\.style\.unicodeBidi="isolate";countEl\.style\.textAlign="left"/);
  assert.doesNotMatch(html, /window\.TOKEN/);
  assert.match(html, /id="mainnetStagingLock"/);
  assert.match(html, /کڕین و فرۆشتنی ڕاستەقینە، واژۆ و ناردنی مامەڵە ناچالاکن/);
  assert.match(html, /id="liveBuy" class="btn green" disabled aria-disabled="true"/);
  assert.match(html, /id="liveSell" class="btn red" disabled aria-disabled="true"/);
  assert.match(html, /id="pWinDetail"/);
  assert.match(html, /realizedPnls\.filter\(p=>p>0\)\.length/);
  assert.match(html, /wins\/validClosed\.length/);
  assert.match(html, /const realizedPnls=validClosed\.map\(t=>Number\(\(Number\(t\.saleValue\)-Number\(t\.amount\)\)\.toFixed\(2\)\)\)/);
  assert.match(html, /allPnls\.reduce\(\(a,p\)=>a\+Math\.max\(0,-p\),0\)/);
  assert.match(html, /open\.length\+" \/ "\+validClosed\.length/);
});


test("profile refreshes account and sessions after login, logout, and token expiry", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /function authChanged\(\)\{loadAccount\(\);loadSessions\(\)\}/);
  assert.match(html, /window\.addEventListener\("ssb:auth-changed",authChanged\)/);
  assert.match(html, /window\.dispatchEvent\(new Event\("ssb:auth-changed"\)\)/);
  // Logged out (including token expiry): personal fields, TOTP secret and session list are cleared.
  const loggedOut = html.match(/async function loadAccount\(\)\{\s*if\(!TOKEN\)\{([\s\S]*?)return;/)?.[1] || "";
  for (const id of ["pfEmailInput", "pfPhoneInput", "pfTotpSecret", "pfTotpQr", "pfSessions"]) {
    assert.ok(loggedOut.includes(`"${id}"`), `${id} is cleared on logout`);
  }
});
