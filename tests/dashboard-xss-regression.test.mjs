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
