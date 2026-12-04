import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const dashboard = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const style = dashboard.match(/<style[^>]*>([\\s\\S]*?)<\\/style>/i)?.[1] ?? "";

test("dashboard keeps the paper-trading safety notice visible", () => {
  assert.match(dashboard, /id="liveTradingNotice"/);
  assert.match(dashboard, /Paper Trading/);

  const hidesSafetyNotice = style.split("}").some(rule => {
    const brace = rule.lastIndexOf("{");
    if (brace < 0) return false;
    const selectors = rule.slice(0, brace).split(",").map(value => value.trim());
    const declarations = rule.slice(brace + 1);
    return selectors.includes("#liveTradingNotice") &&
      /display\\s*:\\s*none/i.test(declarations);
  });

  assert.equal(hidesSafetyNotice, false,
    "the paper-trading notice must not be hidden by a display:none CSS rule");
});
