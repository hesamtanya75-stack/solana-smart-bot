import test from "node:test";
import assert from "node:assert/strict";
import { createLaserstreamReadOnlyAdapter } from "../helius-laserstream-readonly-adapter.mjs";

const config = {
  apiKey: "test-key-never-logged",
  endpoint: "https://laserstream-devnet-example.helius-rpc.com",
  replay: true,
  intraSlotUpdates: true
};
const request = {
  accounts: { watched: { account: [], owner: [], filters: [] } },
  transactions: { watched: { accountInclude: [], accountExclude: [], accountRequired: [] } },
  slots: { progress: {} },
  commitment: 2
};

function fakeSubscribeHarness() {
  const harness = { data: null, error: null, cancelled: false, config: null, request: null };
  harness.subscribe = async (receivedConfig, receivedRequest, onData, onError) => {
    harness.config = receivedConfig;
    harness.request = receivedRequest;
    harness.data = onData;
    harness.error = onError;
    return { cancel() { harness.cancelled = true; } };
  };
  return harness;
}

test("does not connect or read environment on import; starts only on explicit call", async () => {
  const harness = fakeSubscribeHarness();
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: harness.subscribe, config, request, onEvent: async () => {}
  });
  assert.equal(harness.data, null);
  const status = await adapter.start();
  assert.equal(status.started, true);
  assert.equal(status.verified, false);
  assert.equal(harness.config.apiKey, config.apiKey);
  assert.equal(harness.config.endpoint, config.endpoint);
  assert.equal(harness.config.replay, true);
  assert.equal(harness.config.intraSlotUpdates, true);
});

test("requires HTTPS endpoint and rejects embedded credentials/query data", () => {
  for (const endpoint of [
    "http://laserstream.example",
    "https://user:pass@laserstream.example",
    "https://laserstream.example?api-key=secret",
    "https://attacker.example/collect",
    "https://laserstream-devnet-example.helius-rpc.com/other-path",
    "https://laserstream-devnet-example.helius-rpc.com:8443",
    "https://laserstream-devnet-.helius-rpc.com",
    "https://laserstream-mainnet-ewr.helius-rpc.com"
  ]) {
    assert.throws(() => createLaserstreamReadOnlyAdapter({
      subscribe: async () => ({ cancel() {} }), config: { ...config, endpoint },
      request, onEvent: async () => {}
    }), /endpoint/);
  }
});

test("validates the immutable request snapshot rather than Proxy get-trap values", () => {
  const deceptiveRequest = new Proxy({ ...request, commitment: 1 }, {
    get(target, key, receiver) {
      if (key === "commitment") return 2;
      return Reflect.get(target, key, receiver);
    }
  });
  assert.throws(() => createLaserstreamReadOnlyAdapter({
    subscribe: async () => ({ cancel() {} }), config,
    request: deceptiveRequest, onEvent: async () => {}
  }), /FINALIZED commitment/);
});

test("rejects sparse arrays in subscription request data", () => {
  const sparseRequest = structuredClone(request);
  sparseRequest.accounts.watched.account = new Array(1);
  assert.throws(() => createLaserstreamReadOnlyAdapter({
    subscribe: async () => ({ cancel() {} }), config,
    request: sparseRequest, onEvent: async () => {}
  }), /plain data|subscription request/);
});

test("bounds subscription request nesting and own-key counts before subscribe", () => {
  let deeplyNested = {};
  for (let index = 0; index < 40; index++) deeplyNested = { child: deeplyNested };
  let subscribeCalls = 0;
  const subscribe = async () => {
    subscribeCalls += 1;
    return { cancel() {} };
  };

  assert.throws(() => createLaserstreamReadOnlyAdapter({
    subscribe, config,
    request: { ...request, extra: deeplyNested },
    onEvent: async () => {}
  }), /nesting exceeds the supported depth/);

  const tooManyKeys = Object.fromEntries(
    Array.from({ length: 4097 }, (_, index) => ["field" + index, true])
  );
  assert.throws(() => createLaserstreamReadOnlyAdapter({
    subscribe, config,
    request: { ...request, extra: tooManyKeys },
    onEvent: async () => {}
  }), /too many keys/);

  assert.equal(subscribeCalls, 0);
});

test("bounds aggregate subscription request nodes and bytes before subscribe", () => {
  let subscribeCalls = 0;
  const subscribe = async () => {
    subscribeCalls += 1;
    return { cancel() {} };
  };

  const oversizedBranch = Array(4_000).fill({ value: "x" });
  const oversizedTree = Array(30).fill(oversizedBranch);
  assert.throws(() => createLaserstreamReadOnlyAdapter({
    subscribe, config,
    request: { ...request, extra: oversizedTree },
    onEvent: async () => {}
  }), /aggregate node limit/);

  assert.throws(() => createLaserstreamReadOnlyAdapter({
    subscribe, config,
    request: { ...request, extra: "x".repeat(16 * 1024 * 1024 + 1) },
    onEvent: async () => {}
  }), /aggregate byte limit/);

  assert.equal(subscribeCalls, 0);
});

test("requires account, transaction, and slot streams plus explicit commitment", () => {
  for (const invalidRequest of [
    { ...request, transactions: undefined },
    { ...request, slots: {} },
    { accounts: request.accounts, transactions: request.transactions },
    { ...request, commitment: undefined },
    { ...request, commitment: 1 }
  ]) {
    assert.throws(() => createLaserstreamReadOnlyAdapter({
      subscribe: async () => ({ cancel() {} }), config, request: invalidRequest,
      onEvent: async () => {}
    }));
  }
});

test("rejects transaction selectors that narrow full-slot corroboration coverage", () => {
  const narrowedFilters = [
    { vote: false },
    { vote: true },
    { failed: false },
    { failed: true },
    { signature: "5".repeat(88) },
    { accountInclude: ["11111111111111111111111111111111"] },
    { accountExclude: ["11111111111111111111111111111111"] },
    { accountRequired: ["11111111111111111111111111111111"] },
    { unexpectedSelector: true }
  ];
  for (const filter of narrowedFilters) {
    assert.throws(() => createLaserstreamReadOnlyAdapter({
      subscribe: async () => ({ cancel() {} }),
      config,
      request: { ...request, transactions: { watched: filter } },
      onEvent: async () => {}
    }), /full-slot|unknown transaction selector/);
  }

  assert.doesNotThrow(() => createLaserstreamReadOnlyAdapter({
    subscribe: async () => ({ cancel() {} }),
    config,
    request: {
      ...request,
      transactions: {
        watched: { accountInclude: [], accountExclude: [], accountRequired: [] }
      }
    },
    onEvent: async () => {}
  }));
});

test("delivers account, transaction, and slot notifications in callback order", async () => {
  const harness = fakeSubscribeHarness();
  const events = [];
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: harness.subscribe, config, request,
    onEvent: async event => { events.push(event); }
  });
  await adapter.start();
  await Promise.all([
    harness.data({ account: { slot: "10" } }),
    harness.data({ transaction: { slot: "10" } }),
    harness.data({ slot: { slot: "11", parent: "10" } })
  ]);
  await adapter.drain();
  assert.deepEqual(events.map(event => event.eventKind), ["account", "transaction", "slot"]);
  assert.ok(events.every(event => event.trust.verified === false));
  assert.equal(adapter.status.providerEventCompletenessVerified, false);
});

test("latches provider stream errors and never restores trust", async () => {
  const harness = fakeSubscribeHarness();
  const faults = [];
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: harness.subscribe, config, request, onEvent: async () => {},
    onFault: fault => faults.push(fault)
  });
  await adapter.start();
  await harness.error(new Error("simulated disconnect"));
  assert.equal(adapter.status.faulted, true);
  assert.equal(adapter.status.verified, false);
  assert.equal(faults.length, 1);
  await harness.data({ slot: { slot: "12" } });
  assert.equal(adapter.status.verified, false);
});

test("rejects ambiguous or unsupported update envelopes and latches fault", async () => {
  const harness = fakeSubscribeHarness();
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: harness.subscribe, config, request, onEvent: async () => {}
  });
  await adapter.start();
  const callbackResult = harness.data({ account: {}, transaction: {} });
  assert.equal(callbackResult, undefined);
  await adapter.drain();
  assert.equal(adapter.status.faulted, true);
  assert.equal(adapter.status.firstFault, "unsupported-or-ambiguous-notification");
});

test("latches consumer failures and does not deliver subsequent updates", async () => {
  const harness = fakeSubscribeHarness();
  let calls = 0;
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: harness.subscribe, config, request,
    onEvent: async () => { calls += 1; throw new Error("consumer failed"); }
  });
  await adapter.start();
  const callbackResult = harness.data({ slot: { slot: "1" } });
  assert.equal(callbackResult, undefined);
  await adapter.drain();
  assert.equal(adapter.status.faulted, true);
  await harness.data({ slot: { slot: "2" } });
  assert.equal(calls, 1);
});

test("enforces bounded pending deliveries", async () => {
  const harness = fakeSubscribeHarness();
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: harness.subscribe, config, request, maxPending: 1,
    onEvent: async () => blocked
  });
  await adapter.start();
  const first = harness.data({ slot: { slot: "1" } });
  await new Promise(resolve => setImmediate(resolve));
  const second = harness.data({ slot: { slot: "2" } });
  assert.equal(second, undefined);
  assert.equal(adapter.status.faulted, true);
  release();
  await adapter.drain();
  assert.equal(adapter.status.faulted, true);
  assert.equal(adapter.status.firstFault, "consumer-backpressure-limit-exceeded");
});

test("stop cancels stream and drains already accepted events", async () => {
  const harness = fakeSubscribeHarness();
  const seen = [];
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: harness.subscribe, config, request,
    onEvent: async event => { seen.push(event.eventKind); }
  });
  await adapter.start();
  await harness.data({ slot: { slot: "3" } });
  const status = await adapter.stop();
  assert.equal(harness.cancelled, true);
  assert.equal(status.stopped, true);
  assert.deepEqual(seen, ["slot"]);
  assert.equal(status.verified, false);
});

test("handles hostile provider error objects without throwing or returning a rejected promise", async () => {
  for (const hostile of [
    new Proxy({}, { get(_target, key) {
      if (key === "code") throw new Error("hostile error code trap");
      return undefined;
    } }),
    Object.defineProperty({}, "code", {
      enumerable: true,
      get() { throw new Error("hostile error code getter"); }
    })
  ]) {
    const harness = fakeSubscribeHarness();
    const adapter = createLaserstreamReadOnlyAdapter({
      subscribe: harness.subscribe, config, request, onEvent: async () => {}
    });
    await adapter.start();
    assert.doesNotThrow(() => {
      assert.equal(harness.error(hostile), undefined);
    });
    assert.equal(adapter.status.faulted, true);
    assert.equal(adapter.status.firstFault, "provider-stream-error");
    assert.equal(adapter.status.verified, false);
    await adapter.drain();
  }
});

test("does not expose credentials in public status or faults", async () => {
  const harness = fakeSubscribeHarness();
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: harness.subscribe, config, request, onEvent: async () => {},
    onFault: () => {}
  });
  await adapter.start();
  await harness.error(new Error("secret transport error"));
  const serialized = JSON.stringify({ status: adapter.status });
  assert.equal(serialized.includes(config.apiKey), false);
  assert.equal(serialized.includes("secret transport error"), false);
});


test("stop drains accepted queued events before returning", async () => {
  const harness = fakeSubscribeHarness();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const seen = [];
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: harness.subscribe, config, request,
    onEvent: async event => {
      seen.push(event.eventKind);
      if (seen.length === 1) await gate;
    }
  });
  await adapter.start();
  const first = harness.data({ slot: { slot: "20" } });
  await new Promise(resolve => setImmediate(resolve));
  const second = harness.data({ account: { slot: "20" } });
  const stopping = adapter.stop();
  release();
  await Promise.all([first, second, stopping]);
  assert.deepEqual(seen, ["slot", "account"]);
  assert.equal(harness.cancelled, true);
});


test("rejects unsupported oneof variants even when a supported field is also present", async () => {
  const harness = fakeSubscribeHarness();
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: harness.subscribe, config, request, onEvent: async () => {}
  });
  await adapter.start();
  const callbackResult = harness.data({ account: {}, block: {} });
  assert.equal(callbackResult, undefined);
  await adapter.drain();
  assert.equal(adapter.status.faulted, true);
});


test("requires replay and intra-slot updates for transaction-boundary account history", () => {
  for (const overrides of [{ replay: false }, { intraSlotUpdates: false }]) {
    assert.throws(() => createLaserstreamReadOnlyAdapter({
      subscribe: async () => ({ cancel() {} }),
      config: { ...config, ...overrides },
      request,
      onEvent: async () => {}
    }), /replay, and intra-slot updates are required/);
  }
});


test("classifies the SDK decoded envelope with undefined oneof fields", async () => {
  const harness = fakeSubscribeHarness();
  const events = [];
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: harness.subscribe, config, request,
    onEvent: async event => { events.push(event); }
  });
  await adapter.start();
  const decoded = {
    filters: [],
    account: { slot: "30" },
    slot: undefined,
    transaction: undefined,
    transactionStatus: undefined,
    block: undefined,
    blockMeta: undefined,
    entry: undefined,
    ping: undefined,
    pong: undefined,
    blockFooter: undefined,
    entryUpdateParent: undefined,
    createdAt: null
  };
  assert.equal(harness.data(decoded), undefined);
  await adapter.drain();
  assert.equal(events.length, 1);
  assert.equal(events[0].eventKind, "account");
});


test("stop waits for a pending subscription handshake and cancels its stream", async () => {
  let resolveSubscription;
  let cancelled = false;
  const subscription = new Promise(resolve => { resolveSubscription = resolve; });
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: () => subscription,
    config,
    request,
    onEvent: async () => {}
  });

  const starting = adapter.start();
  const stopping = adapter.stop();
  resolveSubscription({ cancel() { cancelled = true; } });

  const status = await stopping;
  await starting;
  assert.equal(cancelled, true);
  assert.equal(status.stopped, true);
  assert.equal(adapter.status.stopped, true);
});


test("does not latch a provider fault when a pending subscription rejects after stop", async () => {
  let rejectSubscription;
  const subscription = new Promise((_resolve, reject) => { rejectSubscription = reject; });
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: () => subscription,
    config,
    request,
    onEvent: async () => {}
  });

  const starting = adapter.start();
  const stopping = adapter.stop();
  rejectSubscription(new Error("subscription cancelled during shutdown"));

  await assert.rejects(starting, /subscription cancelled during shutdown/);
  const status = await stopping;
  assert.equal(status.stopped, true);
  assert.equal(status.faulted, false);
  assert.equal(status.firstFault, null);
});

test("cancels the stream when a fault arrives before subscribe returns its handle", async () => {
  let cancelled = false;
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: async (_config, _request, onData) => {
      onData({ account: {}, transaction: {} });
      return { cancel() { cancelled = true; } };
    },
    config,
    request,
    onEvent: async () => {}
  });
  const status = await adapter.start();
  assert.equal(status.faulted, true);
  assert.equal(cancelled, true);
});


test("snapshots and freezes the subscription request before the SDK receives it", async () => {
  const harness = fakeSubscribeHarness();
  const mutableRequest = structuredClone(request);
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: harness.subscribe, config, request: mutableRequest, onEvent: async () => {}
  });
  mutableRequest.accounts.watched.account.push("mutated-after-construction");
  mutableRequest.commitment = 1;
  await adapter.start();
  assert.deepEqual(harness.request.accounts.watched.account, []);
  assert.equal(harness.request.commitment, 2);
  assert.equal(Object.isFrozen(harness.request), true);
  assert.equal(Object.isFrozen(harness.request.accounts), true);
  assert.equal(Object.isFrozen(harness.request.accounts.watched), true);
});


test("preserves replay duplicates for a downstream idempotency layer", async () => {
  const harness = fakeSubscribeHarness();
  const events = [];
  const duplicate = { account: { slot: "40", writeVersion: "7", pubkey: "same-account" } };
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: harness.subscribe, config, request,
    onEvent: async event => { events.push(event); }
  });
  await adapter.start();
  await harness.data(duplicate);
  await harness.data(duplicate);
  await adapter.drain();
  assert.equal(events.length, 2);
  assert.deepEqual(events[0], events[1]);
  assert.equal(adapter.status.providerEventCompletenessVerified, false);
});

test("snapshots provider-owned notification objects and byte fields before queued delivery", async () => {
  const harness = fakeSubscribeHarness();
  const events = [];
  const update = {
    account: {
      slot: "40",
      account: { data: new Uint8Array([1, 2, 3]) }
    }
  };
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: harness.subscribe, config, request,
    onEvent: async event => { events.push(event); }
  });
  await adapter.start();

  harness.data(update);
  // Mutate the original provider-owned object before the queued consumer runs.
  update.account.slot = "41";
  update.account.account.data[0] = 9;

  await adapter.drain();
  assert.equal(events.length, 1);
  assert.equal(events[0].raw.account.slot, "40");
  assert.deepEqual([...events[0].raw.account.account.data], [1, 2, 3]);
  assert.equal(Object.isFrozen(events[0].raw), true);
  assert.equal(Object.isFrozen(events[0].raw.account), true);
});

test("does not mistake callback order for monotonic slot ordering", async () => {
  const harness = fakeSubscribeHarness();
  const observedSlots = [];
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: harness.subscribe, config, request,
    onEvent: async event => { observedSlots.push(event.raw.slot.slot); }
  });
  await adapter.start();
  await harness.data({ slot: { slot: "42", parent: "41" } });
  await harness.data({ slot: { slot: "41", parent: "40" } });
  await adapter.drain();
  assert.deepEqual(observedSlots, ["42", "41"]);
  assert.equal(adapter.status.verified, false);
  assert.equal(adapter.status.providerEventCompletenessVerified, false);
});

test("fails closed on hostile notification proxies without throwing into the SDK callback", async () => {
  for (const hostile of [
    new Proxy({}, { getPrototypeOf() { throw new Error("hostile prototype trap"); } }),
    new Proxy({ account: {} }, { ownKeys() { throw new Error("hostile ownKeys trap"); } })
  ]) {
    const harness = fakeSubscribeHarness();
    const adapter = createLaserstreamReadOnlyAdapter({
      subscribe: harness.subscribe, config, request, onEvent: async () => {}
    });
    await adapter.start();
    assert.doesNotThrow(() => {
      assert.equal(harness.data(hostile), undefined);
    });
    assert.equal(adapter.status.faulted, true);
    assert.equal(adapter.status.verified, false);
    await adapter.drain();
  }
});



test("fails closed when one notification exceeds aggregate node or byte budgets", async () => {
  for (const oversized of [
    { account: { payload: Array(100_000).fill(null) } },
    { account: { payload: "x".repeat(16 * 1024 * 1024 + 1) } },
    { account: { payload: new Uint8Array(16 * 1024 * 1024 + 1) } }
  ]) {
    const harness = fakeSubscribeHarness();
    let delivered = 0;
    const adapter = createLaserstreamReadOnlyAdapter({
      subscribe: harness.subscribe, config, request,
      onEvent: async () => { delivered += 1; }
    });
    await adapter.start();
    assert.doesNotThrow(() => {
      assert.equal(harness.data(oversized), undefined);
    });
    await adapter.drain();
    assert.equal(delivered, 0);
    assert.equal(adapter.status.faulted, true);
    assert.equal(adapter.status.firstFault, "malformed-notification-envelope");
    assert.equal(adapter.status.verified, false);
  }
});


test("fails closed when individually valid strings and byte arrays exceed the aggregate byte budget", async () => {
  const harness = fakeSubscribeHarness();
  let delivered = 0;
  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe: harness.subscribe, config, request,
    onEvent: async () => { delivered += 1; }
  });
  await adapter.start();

  const combinedPayload = {
    account: {
      payload: [
        "x".repeat(8 * 1024 * 1024),
        new Uint8Array(8 * 1024 * 1024)
      ]
    }
  };
  assert.doesNotThrow(() => {
    assert.equal(harness.data(combinedPayload), undefined);
  });
  await adapter.drain();

  assert.equal(delivered, 0);
  assert.equal(adapter.status.faulted, true);
  assert.equal(adapter.status.firstFault, "malformed-notification-envelope");
  assert.equal(adapter.status.providerEventCompletenessVerified, false);
  assert.equal(adapter.status.verified, false);
});
