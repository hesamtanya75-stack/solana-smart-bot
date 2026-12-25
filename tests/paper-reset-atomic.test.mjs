import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const start = html.indexOf("async function paperServerReset(mode){");
const end = html.indexOf('\n}\n$("paperReset").onclick', start);
assert.notEqual(start, -1, "paperServerReset handler must exist");
assert.notEqual(end, -1, "paperServerReset handler must have a clear boundary");
const handler = html.slice(start, end + 2);

test("authenticated reset is confirmed by server before local state mutation", () => {
  const serverCall = handler.indexOf('api("/api/reset-paper"');
  const localMutation = handler.indexOf('if(mode==="all")LP=');
  assert.ok(serverCall >= 0, "must call the paper reset API when authenticated");
  assert.ok(localMutation > serverCall, "local state must not change before server confirmation");
});

test("failed server reset reports failure without saving or rendering mutated state", () => {
  const catchBlock = handler.slice(handler.indexOf("}catch(e){"));
  assert.match(catchBlock, /داتای ناوخۆیی نەگۆڕدرا/);
  assert.doesNotMatch(catchBlock, /saveP\(\)|renderP\(\)|LP\s*=/);
});

test("reset confirmation can be cancelled before any API or local mutation", () => {
  assert.ok(handler.indexOf("if(!confirm(ask))return;") < handler.indexOf('api("/api/reset-paper"'));
  assert.ok(handler.indexOf("if(!confirm(ask))return;") < handler.indexOf('if(mode==="all")LP='));
});

test("history reset preserves open paper trades", () => {
  assert.match(handler, /LP\.trades=LP\.trades\.filter\(t=>!t\.sold\)/);
});

test("full reset is limited to local paper portfolio data", () => {
  assert.match(handler, /LP=\{balance:100,trades:\[\]\}/);
  assert.match(handler, /api\("\/api\/reset-paper",\{method:"POST",body:JSON\.stringify\(\{mode:mode\}\)\}\)/);
});
