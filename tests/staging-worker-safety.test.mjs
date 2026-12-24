import test from "node:test";
import assert from "node:assert/strict";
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
