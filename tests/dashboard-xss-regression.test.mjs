import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");

test("HTML encoder neutralizes markup and attribute delimiters", () => {
  const match = html.match(/function safe\(v\)\s*\{[\s\S]*?\n\}/);
  assert.ok(match, "safe() encoder must exist");
  const safe = vm.runInNewContext("(" + match[0] + ")");
  assert.equal(
    safe('<img src=x onerror="alert(1)"> & \'quoted\''),
    "&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;quoted&#39;"
  );
});

test("RPC-controlled program and Token-2022 extension names are escaped before HTML rendering", () => {
  assert.match(html, /row\("Token Program",\s*safe\(programOwner\|\|"داتا نییە"\)\)/);
  assert.match(html, /foundExtensions\.map\(safe\)\.join\(/);
});

test("persisted paper-trade mint values are HTML-escaped before dashboard insertion", () => {
  assert.match(html, /\$\{safe\(t\.mint\)\}/);
  assert.doesNotMatch(html, /String\(t\.mint\)\.replace\(/);
});

test("bearer session token is memory-only and is not restored from Web Storage", () => {
  assert.match(html, /let serverToken = ""/);
  assert.doesNotMatch(html, /localStorage\.(?:getItem|setItem)\(["']solanaBotSession["']/);
  assert.match(html, /localStorage\.removeItem\("solanaBotSession"\)/);
});

test("market links only allow the official DexScreener HTTPS origin", () => {
  assert.match(html, /url\.protocol === "https:" && url\.hostname === "dexscreener\.com"/);
  assert.match(html, /rel='noopener noreferrer'/);
});

test("dangerous dynamic-code execution primitives are absent from the dashboard", () => {
  assert.doesNotMatch(html, /\beval\s*\(/);
  assert.doesNotMatch(html, /\bnew\s+Function\s*\(/);
  assert.doesNotMatch(html, /document\.write\s*\(/);
});

test("expired protected API sessions clear the in-memory token and return the UI to login", async () => {
  const match = html.match(/async function serverRequest\(path, options = \{\}\) \{[\s\S]*?\n\}/);
  assert.ok(match, "serverRequest() must exist");
  const nodes = {
    serverLoginError: { textContent: "" },
    serverPassword: { value: "old-password" },
    serverTotpCode: { value: "123456" }
  };
  const context = {
    serverToken: "expired-token",
    serverModeReady: true,
    serverMfaChallenge: "old-challenge",
    serverLogin: { style: { display: "none" } },
    document: { getElementById: id => nodes[id] || null },
    fetch: async () => ({
      status: 401,
      ok: false,
      json: async () => ({ error: "Unauthorized" })
    })
  };
  const clear = html.match(/function clearExpiredServerSession\(\) \{[\s\S]*?\n\}/);
  assert.ok(clear, "clearExpiredServerSession() must exist");
  context.localStorage = { removeItem() {} };
  let otpRemoved = false;
  nodes.serverTotpCode.remove = () => { otpRemoved = true; };
  const request = vm.runInNewContext(clear[0] + "; " + match[0] + "; serverRequest", context);
  await assert.rejects(() => request("/api/state"), /Unauthorized/);
  assert.equal(context.serverToken, "");
  assert.equal(context.serverModeReady, false);
  assert.equal(context.serverLogin.style.display, "flex");
  assert.match(nodes.serverLoginError.textContent, /دووبارە بچۆ ژوورەوە/);
  assert.equal(nodes.serverPassword.value, "");
  assert.equal(otpRemoved, true);
  assert.equal(context.serverMfaChallenge, "");
});

test("a failed password or MFA login does not get misclassified as an expired session", async () => {
  const match = html.match(/async function serverRequest\(path, options = \{\}\) \{[\s\S]*?\n\}/);
  assert.ok(match, "serverRequest() must exist");
  let loginHeaders;
  const context = {
    serverToken: "stale-token",
    serverModeReady: false,
    serverMfaChallenge: "challenge-in-progress",
    serverLogin: { style: { display: "flex" } },
    document: { getElementById: () => null },
    fetch: async (_path, options) => {
      loginHeaders = options.headers;
      return {
        status: 401,
        ok: false,
        json: async () => ({ error: "Invalid password" })
      };
    }
  };
  const request = vm.runInNewContext(match[0] + "; serverRequest", context);
  await assert.rejects(() => request("/api/login", { method: "POST" }), /Invalid password/);
  assert.equal(context.serverToken, "stale-token");
  assert.equal(loginHeaders.Authorization, undefined);
  assert.equal(context.serverModeReady, false);
  assert.equal(context.serverMfaChallenge, "challenge-in-progress");
});
