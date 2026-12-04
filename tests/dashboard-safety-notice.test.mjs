import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const dashboard = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const style = dashboard.match(/<style[^>]*>([\\s\\S]*?)<\\/style>/i)?.[1] ?? "";

function hasDisplayNoneFor(selector) {
  return style.split("}").some(rule => {
    const brace = rule.lastIndexOf("{");
    if (brace < 0) return false;
    const selectors = rule.slice(0, brace).split(",").map(value => value.trim());
    const declarations = rule.slice(brace + 1);
    return selectors.some(value => value === selector || value.split(/\\s+/).includes(selector)) &&
      /display\\s*:\\s*none/i.test(declarations);
  });
}

test("dashboard keeps the paper-trading safety notice visible", () => {
  assert.match(
    dashboard,
    /<div[^>]*id="liveTradingNotice"[^>]*>[\\s\\S]*?Paper Trading[\\s\\S]*?<\\/div>/i
  );

  // The dashboard moves the notice into its demo panel and changes its class.
  assert.match(dashboard, /liveNotice\\.className\\s*=\\s*"bot-warning"/);
  assert.match(dashboard, /demoPanel\\.appendChild\\(liveNotice\\)/);
  assert.doesNotMatch(dashboard, /liveNotice\\.remove\\(\\)/);

  assert.equal(hasDisplayNoneFor("#liveTradingNotice"), false,
    "the original safety-notice ID must not be hidden");
  assert.equal(hasDisplayNoneFor(".bot-warning"), false,
    "the relocated safety notice must not be hidden by its warning class");
});
