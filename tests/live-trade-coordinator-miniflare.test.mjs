import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const INTERNAL_TOKEN = "coordinator-runtime-internal-token-longer-than-thirty-two";
const OPERATOR_TOKEN = "coordinator-runtime-operator-token-longer-than-thirty-two";

test("LiveTradeCoordinator persists emergency-stop state in Durable Objects storage across stub recreation", async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: [
      { type: "ESModule", path: "tests/fixtures/live-trade-coordinator-runtime.mjs" },
      { type: "ESModule", path: "live-trade-coordinator.mjs" },
      { type: "ESModule", path: "trusted-live-evidence.mjs" },
      { type: "ESModule", path: "raydium-cpmm-swap-instruction.mjs" },
      { type: "ESModule", path: "finalized-holder-census.mjs" },
      { type: "ESModule", path: "solana-programdata-evidence.mjs" },
      { type: "ESModule", path: "raydium-cpmm-pda.mjs" },
      { type: "ESModule", path: "rpc-response.mjs" }
    ],
    modulesRoot: process.cwd(),
    compatibilityDate: "2026-11-06",
    durableObjects: { LIVE_TRADE_COORDINATOR: "LiveTradeCoordinator" },
    bindings: {
      COORDINATOR_INTERNAL_TOKEN: INTERNAL_TOKEN,
      COORDINATOR_OPERATOR_TOKEN: OPERATOR_TOKEN
    }
  }));

  try {
    const namespace = await mf.getDurableObjectNamespace("LIVE_TRADE_COORDINATOR");
    const id = namespace.idFromName("coordinator-persistence-runtime");
    const stub = namespace.get(id);
    const call = async (path, { method = "GET", body, operator = false } = {}) => {
      const response = await stub.fetch("https://coordinator.internal" + path, {
        method,
        headers: {
          Authorization: "Bearer " + INTERNAL_TOKEN,
          ...(operator ? { "X-Operator-Token": OPERATOR_TOKEN } : {}),
          ...(body ? { "Content-Type": "application/json" } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
      return { status: response.status, body: await response.json() };
    };

    const initial = await call("/status");
    assert.equal(initial.status, 200);
    assert.equal(initial.body.killSwitch, true);

    const disabled = await call("/kill-switch", {
      method: "POST", operator: true, body: { enabled: false, reason: "runtime persistence test" }
    });
    assert.equal(disabled.status, 200);
    assert.equal(disabled.body.killSwitch, false);

    const recreatedNamespace = await mf.getDurableObjectNamespace("LIVE_TRADE_COORDINATOR");
    const recreatedStub = recreatedNamespace.get(recreatedNamespace.idFromName("coordinator-persistence-runtime"));
    const persisted = await recreatedStub.fetch("https://coordinator.internal/status", {
      headers: { Authorization: "Bearer " + INTERNAL_TOKEN }
    });
    assert.equal(persisted.status, 200);
    const persistedBody = await persisted.json();
    assert.equal(persistedBody.killSwitch, false);
    assert.equal(persistedBody.openPositions, 0);
    assert.equal(persistedBody.dailySpendUsdCents, 0);

    const enabled = await call("/kill-switch", {
      method: "POST", operator: true, body: { enabled: true, reason: "restore safe default" }
    });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.body.killSwitch, true);

    const finalStatus = await call("/status");
    assert.equal(finalStatus.body.killSwitch, true);
  } finally {
    await mf.dispose();
  }
});


test("concurrent emergency-stop activations serialize in Durable Object storage and retain audit history", async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: [
      { type: "ESModule", path: "tests/fixtures/live-trade-coordinator-runtime.mjs" },
      { type: "ESModule", path: "live-trade-coordinator.mjs" },
      { type: "ESModule", path: "trusted-live-evidence.mjs" },
      { type: "ESModule", path: "raydium-cpmm-swap-instruction.mjs" },
      { type: "ESModule", path: "finalized-holder-census.mjs" },
      { type: "ESModule", path: "solana-programdata-evidence.mjs" },
      { type: "ESModule", path: "raydium-cpmm-pda.mjs" },
      { type: "ESModule", path: "node_modules/@noble/curves/esm/ed25519.js" },
      { type: "ESModule", path: "rpc-response.mjs" }
    ],
    modulesRoot: process.cwd(),
    compatibilityDate: "2026-11-06",
    durableObjects: { LIVE_TRADE_COORDINATOR: "LiveTradeCoordinator" },
    bindings: {
      COORDINATOR_INTERNAL_TOKEN: INTERNAL_TOKEN,
      COORDINATOR_OPERATOR_TOKEN: OPERATOR_TOKEN
    }
  }));

  try {
    const namespace = await mf.getDurableObjectNamespace("LIVE_TRADE_COORDINATOR");
    const id = namespace.idFromName("coordinator-concurrent-kill-switch-runtime");
    const stub = namespace.get(id);
    const activate = () => stub.fetch("https://coordinator.internal/kill-switch", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + INTERNAL_TOKEN,
        "X-Operator-Token": OPERATOR_TOKEN,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ enabled: true, reason: "concurrent runtime activation" })
    });

    const responses = await Promise.all(Array.from({ length: 8 }, activate));
    for (const response of responses) {
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.killSwitch, true);
      assert.equal(body.auditRecorded, true);
    }

    const recreatedNamespace = await mf.getDurableObjectNamespace("LIVE_TRADE_COORDINATOR");
    const recreatedStub = recreatedNamespace.get(
      recreatedNamespace.idFromName("coordinator-concurrent-kill-switch-runtime")
    );
    const auditResponse = await recreatedStub.fetch("https://coordinator.internal/audit", {
      headers: {
        Authorization: "Bearer " + INTERNAL_TOKEN,
        "X-Operator-Token": OPERATOR_TOKEN
      }
    });
    assert.equal(auditResponse.status, 200);
    const audit = await auditResponse.json();
    assert.equal(audit.events.length, 8);
    for (const event of audit.events) {
      assert.equal(event.action, "activated");
      assert.equal(event.previousKillSwitch, true);
      assert.equal(event.killSwitch, true);
    }

    const statusResponse = await recreatedStub.fetch("https://coordinator.internal/status", {
      headers: { Authorization: "Bearer " + INTERNAL_TOKEN }
    });
    assert.equal(statusResponse.status, 200);
    assert.equal((await statusResponse.json()).killSwitch, true);
  } finally {
    await mf.dispose();
  }
});


test("concurrent emergency-stop toggles preserve a contiguous persisted audit chain", async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: [
      { type: "ESModule", path: "tests/fixtures/live-trade-coordinator-runtime.mjs" },
      { type: "ESModule", path: "live-trade-coordinator.mjs" },
      { type: "ESModule", path: "trusted-live-evidence.mjs" },
      { type: "ESModule", path: "raydium-cpmm-swap-instruction.mjs" },
      { type: "ESModule", path: "finalized-holder-census.mjs" },
      { type: "ESModule", path: "solana-programdata-evidence.mjs" },
      { type: "ESModule", path: "raydium-cpmm-pda.mjs" },
      { type: "ESModule", path: "node_modules/@noble/curves/esm/ed25519.js" },
      { type: "ESModule", path: "rpc-response.mjs" }
    ],
    modulesRoot: process.cwd(),
    compatibilityDate: "2026-11-06",
    durableObjects: { LIVE_TRADE_COORDINATOR: "LiveTradeCoordinator" },
    bindings: {
      COORDINATOR_INTERNAL_TOKEN: INTERNAL_TOKEN,
      COORDINATOR_OPERATOR_TOKEN: OPERATOR_TOKEN
    }
  }));

  try {
    const namespace = await mf.getDurableObjectNamespace("LIVE_TRADE_COORDINATOR");
    const id = namespace.idFromName("coordinator-concurrent-kill-switch-toggle-runtime");
    const stub = namespace.get(id);
    const requestedStates = Array.from({ length: 8 }, (_, index) => index % 2 === 0 ? false : true);
    const responses = await Promise.all(requestedStates.map(enabled => stub.fetch(
      "https://coordinator.internal/kill-switch",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + INTERNAL_TOKEN,
          "X-Operator-Token": OPERATOR_TOKEN,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ enabled, reason: "concurrent runtime toggle audit test" })
      }
    )));

    for (const response of responses) {
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.auditRecorded, true);
    }

    const auditResponse = await stub.fetch("https://coordinator.internal/audit", {
      headers: {
        Authorization: "Bearer " + INTERNAL_TOKEN,
        "X-Operator-Token": OPERATOR_TOKEN
      }
    });
    assert.equal(auditResponse.status, 200);
    const audit = await auditResponse.json();
    assert.equal(audit.events.length, requestedStates.length);

    let previousState = true;
    for (const event of audit.events) {
      assert.equal(event.previousKillSwitch, previousState);
      assert.equal(event.killSwitch, event.action === "activated");
      previousState = event.killSwitch;
    }

    const statusResponse = await stub.fetch("https://coordinator.internal/status", {
      headers: { Authorization: "Bearer " + INTERNAL_TOKEN }
    });
    assert.equal(statusResponse.status, 200);
    assert.equal((await statusResponse.json()).killSwitch, previousState);
  } finally {
    await mf.dispose();
  }
});


test("LiveTradeCoordinator recovers kill-switch state and audit history after a Miniflare runtime restart", async () => {
  const persistPath = await mkdtemp(join(tmpdir(), "live-trade-coordinator-do-"));
  const objectName = "coordinator-runtime-restart";
  let firstRuntime;
  let restartedRuntime;

  const createRuntime = () => new Miniflare(convertV4MiniflareOptions({
    modules: [
      { type: "ESModule", path: "tests/fixtures/live-trade-coordinator-runtime.mjs" },
      { type: "ESModule", path: "live-trade-coordinator.mjs" },
      { type: "ESModule", path: "trusted-live-evidence.mjs" },
      { type: "ESModule", path: "raydium-cpmm-swap-instruction.mjs" },
      { type: "ESModule", path: "finalized-holder-census.mjs" },
      { type: "ESModule", path: "solana-programdata-evidence.mjs" },
      { type: "ESModule", path: "raydium-cpmm-pda.mjs" },
      { type: "ESModule", path: "node_modules/@noble/curves/esm/ed25519.js" },
      { type: "ESModule", path: "rpc-response.mjs" }
    ],
    modulesRoot: process.cwd(),
    compatibilityDate: "2026-11-06",
    durableObjects: { LIVE_TRADE_COORDINATOR: "LiveTradeCoordinator" },
    resourcePersistencePath: persistPath,
    bindings: {
      COORDINATOR_INTERNAL_TOKEN: INTERNAL_TOKEN,
      COORDINATOR_OPERATOR_TOKEN: OPERATOR_TOKEN
    }
  }));

  const call = async (stub, path, { method = "GET", body, operator = false } = {}) => {
    const response = await stub.fetch("https://coordinator.internal" + path, {
      method,
      headers: {
        Authorization: "Bearer " + INTERNAL_TOKEN,
        ...(operator ? { "X-Operator-Token": OPERATOR_TOKEN } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {})
      },
      body: body === undefined ? null : JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() };
  };

  try {
    firstRuntime = createRuntime();
    const firstNamespace = await firstRuntime.getDurableObjectNamespace("LIVE_TRADE_COORDINATOR");
    const firstStub = firstNamespace.get(firstNamespace.idFromName(objectName));

    const initial = await call(firstStub, "/status");
    assert.equal(initial.status, 200);
    assert.equal(initial.body.killSwitch, true);

    const disabled = await call(firstStub, "/kill-switch", {
      method: "POST",
      operator: true,
      body: { enabled: false, reason: "isolated runtime restart test" }
    });
    assert.equal(disabled.status, 200);
    assert.equal(disabled.body.killSwitch, false);
    assert.equal(disabled.body.auditRecorded, true);

    await firstRuntime.dispose();
    firstRuntime = undefined;

    restartedRuntime = createRuntime();
    const restartedNamespace = await restartedRuntime.getDurableObjectNamespace("LIVE_TRADE_COORDINATOR");
    const restartedStub = restartedNamespace.get(restartedNamespace.idFromName(objectName));

    const recoveredStatus = await call(restartedStub, "/status");
    assert.equal(recoveredStatus.status, 200);
    assert.equal(recoveredStatus.body.killSwitch, false);
    assert.equal(recoveredStatus.body.openPositions, 0);
    assert.equal(recoveredStatus.body.dailySpendUsdCents, 0);

    const recoveredAudit = await call(restartedStub, "/audit", { operator: true });
    assert.equal(recoveredAudit.status, 200);
    assert.equal(recoveredAudit.body.events.length, 1);
    assert.equal(recoveredAudit.body.events[0].action, "deactivated");
    assert.equal(recoveredAudit.body.events[0].previousKillSwitch, true);
    assert.equal(recoveredAudit.body.events[0].killSwitch, false);

    const reactivated = await call(restartedStub, "/kill-switch", {
      method: "POST",
      operator: true,
      body: { enabled: true, reason: "restore safe default after restart" }
    });
    assert.equal(reactivated.status, 200);
    assert.equal(reactivated.body.killSwitch, true);
    assert.equal((await call(restartedStub, "/status")).body.killSwitch, true);
  } finally {
    if (firstRuntime) await firstRuntime.dispose();
    if (restartedRuntime) await restartedRuntime.dispose();
    await rm(persistPath, { recursive: true, force: true });
  }
});
