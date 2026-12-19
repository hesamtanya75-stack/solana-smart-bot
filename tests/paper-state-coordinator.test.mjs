import test from "node:test";
import assert from "node:assert/strict";
import { PaperStateCoordinator } from "../paper-state-coordinator.js";
import { trustedTimeSigningPayload } from "../trusted-time-attestation.js";
import { trustedTimeV2SigningPayload } from "../trusted-time-attestation-v2.js";

class MemoryStorage {
  values = new Map();
  tail = Promise.resolve();
  async transaction(callback) {
    let release;
    const previous = this.tail;
    this.tail = new Promise(resolve => { release = resolve; });
    await previous;
    const tx = {
      get: async key => this.values.get(key),
      put: async (key, value) => { this.values.set(key, structuredClone(value)); }
    };
    try { return await callback(tx); }
    finally { release(); }
  }
}
function fixture(env = {}) {
  const storage = new MemoryStorage();
  return { storage, coordinator: new PaperStateCoordinator({ storage }, env) };
}

async function trustedTimeFixtureProof(timestampMs, keyPair, nonce = timestampMs.toString(16).padStart(64, "0")) {
  const payload = new TextEncoder().encode(trustedTimeSigningPayload(nonce, timestampMs));
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, keyPair.privateKey, payload);
  return {
    nonce,
    timestampMs,
    signature: btoa(String.fromCharCode(...new Uint8Array(signature)))
  };
}
const initial = {
  balance: 100, trades: [], autoEnabled: false, paused: false,
  scannedMints: [], deferredMints: [], lastRunAt: null,
  lastMessage: "ready", lastScanReport: [], updatedAt: null
};

test("Durable Object storage failures return service unavailable", async () => {
  const storage = {
    transaction: async () => { throw new Error("storage unavailable"); }
  };
  const coordinator = new PaperStateCoordinator({ storage });
  const response = await coordinator.fetch(new Request("https://paper-state.internal/snapshot"));
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /storage unavailable/);
});

test("malformed coordinator JSON is rejected as a bad request", async () => {
  const { coordinator } = fixture();
  const response = await coordinator.fetch(new Request("https://paper-state.internal/patch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{"
  }));
  assert.equal(response.status, 400);
});

test("snapshot remains uninitialized until an explicit import", async () => {
  const { coordinator, storage } = fixture();
  assert.deepEqual(await coordinator.snapshot(), { initialized: false, state: null, version: 0 });
  assert.equal(storage.values.size, 0);
});

test("two concurrent commits from one version: exactly one wins", async () => {
  const { coordinator } = fixture();
  await coordinator.importOnce(initial);
  const results = await Promise.allSettled([
    coordinator.commit(1, { ...initial, balance: 90 }),
    coordinator.commit(1, { ...initial, balance: 80 })
  ]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(results.filter(result => result.status === "rejected").length, 1);
  assert.equal((await coordinator.snapshot()).version, 2);
  assert.ok([90, 80].includes((await coordinator.snapshot()).state.balance));
});

test("concurrent patches preserve both independent changes", async () => {
  const { coordinator } = fixture();
  await coordinator.importOnce(initial);
  const results = await Promise.all([
    coordinator.patch({ autoEnabled: true }),
    coordinator.patch({ paused: true })
  ]);
  const snapshot = await coordinator.snapshot();
  assert.equal(snapshot.version, 3);
  assert.equal(snapshot.state.autoEnabled, true);
  assert.equal(snapshot.state.paused, true);
  assert.ok(results.every(result => result.ok));
});

test("stale Cron commit cannot overwrite a newer dashboard patch", async () => {
  const { coordinator } = fixture();
  await coordinator.importOnce(initial);
  const stale = { ...initial, balance: 95 };
  await coordinator.patch({ paused: true });
  await assert.rejects(() => coordinator.commit(1, stale), /Version conflict/);
  const snapshot = await coordinator.snapshot();
  assert.equal(snapshot.state.balance, 100);
  assert.equal(snapshot.state.paused, true);
});

test("import is once-only and never overwrites existing state", async () => {
  const { coordinator } = fixture();
  await coordinator.importOnce(initial);
  await assert.rejects(() => coordinator.importOnce({ ...initial, balance: 1 }), /Already initialized/);
  assert.equal((await coordinator.snapshot()).state.balance, 100);
  assert.equal((await coordinator.status()).imported, true);
});

test("concurrent imports cannot replace each other", async () => {
  const { coordinator } = fixture();
  const results = await Promise.allSettled([
    coordinator.importOnce({ ...initial, balance: 70 }),
    coordinator.importOnce({ ...initial, balance: 60 })
  ]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(results.filter(result => result.status === "rejected").length, 1);
});

test("invalid and oversized state is rejected without writing", async () => {
  const { coordinator, storage } = fixture();
  await assert.rejects(() => coordinator.importOnce({ ...initial, trades: Array(501).fill({}) }), /Invalid or oversized trades/);
  assert.equal(storage.values.size, 0);
  await assert.rejects(() => coordinator.importOnce({ ...initial, balance: -1 }), /Invalid balance/);
  assert.equal(storage.values.size, 0);
});

test("paper state rejects payloads larger than one megabyte", async () => {
  const { coordinator, storage } = fixture();
  const oversized = { ...initial, trades: [{ mint: "legacy-token", note: "x".repeat(1_000_001) }] };
  await assert.rejects(() => coordinator.importOnce(oversized), /1 MB storage limit/);
  assert.equal(storage.values.size, 0);
});

test("patch rejects attempts to alter version or import metadata", async () => {
  const { coordinator } = fixture();
  await coordinator.importOnce(initial);
  await assert.rejects(() => coordinator.patch({ version: 999 }), /unsupported fields/);
  assert.equal((await coordinator.snapshot()).version, 1);
});


test("import rejects unknown fields instead of silently persisting them", async () => {
  const { coordinator, storage } = fixture();
  await assert.rejects(
    () => coordinator.importOnce({ ...initial, walletPrivateKey: "must-not-be-stored" }),
    /unsupported fields/
  );
  assert.equal(storage.values.size, 0);
});

test("state validation rejects coercible balances and malformed metadata", async () => {
  const { coordinator, storage } = fixture();
  await assert.rejects(() => coordinator.importOnce({ ...initial, balance: "100" }), /Invalid balance/);
  await assert.rejects(() => coordinator.importOnce({ ...initial, lastRunAt: 123 }), /Invalid lastRunAt/);
  await assert.rejects(() => coordinator.importOnce({ ...initial, autoEnabled: 1 }), /Invalid automation flags/);
  assert.equal(storage.values.size, 0);
});

test("collection entries are validated before paper state is persisted", async () => {
  const { coordinator, storage } = fixture();
  const invalidStates = [
    { ...initial, trades: [{ mint: "So11111111111111111111111111111111111111112", buyPrice: "1", tokens: 2 }] },
    { ...initial, scannedMints: [null] },
    { ...initial, deferredMints: [{ mint: "So11111111111111111111111111111111111111112", retryAt: "later" }] },
    { ...initial, lastScanReport: [{ mint: "So11111111111111111111111111111111111111112", status: "blocked", reasons: "not-an-array" }] }
  ];
  for (const state of invalidStates) {
    await assert.rejects(() => coordinator.importOnce(state));
    assert.equal(storage.values.size, 0);
  }
});

test("valid legacy-shaped paper trades and scan metadata remain accepted", async () => {
  const { coordinator } = fixture();
  const state = {
    ...initial,
    trades: [
      { mint: "legacy-token", amount: 5 },
      {
        mint: "So11111111111111111111111111111111111111112",
        amount: 5, buyPrice: 1.25, currentPrice: 1.3, tokens: 4,
        sold: false, boughtAt: "2026-01-01T00:00:00.000Z", mode: "paper"
      }
    ],
    scannedMints: ["So11111111111111111111111111111111111111112"],
    deferredMints: [{ mint: "So11111111111111111111111111111111111111112", retryAt: 123456 }],
    lastScanReport: [{
      mint: "So11111111111111111111111111111111111111112",
      status: "rejected", reasons: ["Liquidity too low"]
    }]
  };
  await coordinator.importOnce(state);
  assert.deepEqual((await coordinator.snapshot()).state, state);
});

test("paper state rejects oversized metadata and collection strings", async () => {
  const { coordinator, storage } = fixture();
  const mint = "S".repeat(65);
  const invalidStates = [
    { ...initial, lastMessage: "x".repeat(2001) },
    { ...initial, lastRunAt: "x".repeat(65) },
    { ...initial, scannedMints: [mint] },
    { ...initial, deferredMints: [{ mint, retryAt: 1 }] },
    { ...initial, lastScanReport: [{
      mint: "So11111111111111111111111111111111111111112",
      status: "rejected", reasons: Array(13).fill("reason")
    }] },
    { ...initial, trades: [{
      mint, buyPrice: 1, tokens: 1, sold: false
    }] }
  ];
  for (const state of invalidStates) {
    await assert.rejects(() => coordinator.importOnce(state));
    assert.equal(storage.values.size, 0);
  }
});

test("durable trusted-time watermark rejects rollback and replay across coordinator restart", async () => {
  const keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = btoa(String.fromCharCode(...new Uint8Array(
    await crypto.subtle.exportKey("raw", keyPair.publicKey)
  )));
  const { storage, coordinator } = fixture({ TRUSTED_TIME_PUBLIC_KEY: publicKey });
  const first = await trustedTimeFixtureProof(1_800_000_000_000, keyPair);
  const second = await trustedTimeFixtureProof(1_800_000_000_010, keyPair);

  assert.equal((await coordinator.advanceTrustedTime(first)).ok, true);
  assert.equal((await coordinator.advanceTrustedTime(second)).previousTimestampMs, first.timestampMs);

  const restarted = new PaperStateCoordinator({ storage }, { TRUSTED_TIME_PUBLIC_KEY: publicKey });
  await assert.rejects(() => restarted.advanceTrustedTime(second), /rollback or replay/);
  const rollback = await trustedTimeFixtureProof(1_800_000_000_009, keyPair);
  await assert.rejects(() => restarted.advanceTrustedTime(rollback), /rollback or replay/);
  const forward = await trustedTimeFixtureProof(1_800_000_000_011, keyPair);
  assert.equal((await restarted.advanceTrustedTime(forward)).timestampMs, forward.timestampMs);
});

test("durable trusted-time watermark rejects forged proof without changing stored time", async () => {
  const keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = btoa(String.fromCharCode(...new Uint8Array(
    await crypto.subtle.exportKey("raw", keyPair.publicKey)
  )));
  const { storage, coordinator } = fixture({ TRUSTED_TIME_PUBLIC_KEY: publicKey });
  const valid = await trustedTimeFixtureProof(1_800_000_000_000, keyPair);
  await coordinator.advanceTrustedTime(valid);
  const forged = { ...await trustedTimeFixtureProof(1_800_000_000_100, keyPair), timestampMs: 1_800_000_000_101 };
  await assert.rejects(() => coordinator.advanceTrustedTime(forged), /signature verification failed/);
  assert.equal(storage.values.get("trusted-time-watermark"), valid.timestampMs);
});

test("trusted-time advance endpoint requires an exact signed proof payload", async () => {
  const { coordinator } = fixture();
  const response = await coordinator.fetch(new Request("https://paper-state.internal/trusted-time/advance", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nonce: "a".repeat(64), timestampMs: 1_800_000_000_000, signature: "x", extra: true })
  }));
  assert.equal(response.status, 400);
});


test("trusted-time advance rejects non-JSON and oversized bodies before parsing", async () => {
  const { coordinator, storage } = fixture();
  const wrongType = await coordinator.fetch(new Request("https://paper-state.internal/trusted-time/advance", {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ nonce: "a".repeat(64), timestampMs: 1_800_000_000_000, signature: "x" })
  }));
  assert.equal(wrongType.status, 400);
  assert.match((await wrongType.json()).error, /content type/);

  const oversized = await coordinator.fetch(new Request("https://paper-state.internal/trusted-time/advance", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nonce: "a".repeat(64), timestampMs: 1_800_000_000_000, signature: "x".repeat(1100) })
  }));
  assert.equal(oversized.status, 400);
  assert.match((await oversized.json()).error, /size limit|oversized/);
  assert.equal(storage.values.size, 0);
});

test("trusted-time advance rejects a declared body length that does not match bytes", async () => {
  const { coordinator, storage } = fixture();
  const payload = JSON.stringify({ nonce: "a".repeat(64), timestampMs: 1_800_000_000_000, signature: "x" });
  const response = await coordinator.fetch(new Request("https://paper-state.internal/trusted-time/advance", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Content-Length": String(payload.length + 1) },
    body: payload
  }));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /length does not match/);
  assert.equal(storage.values.size, 0);
});

async function makeTrustedTimeV2Proof(keyPair, overrides = {}) {
  const fields = {
    keyId: "gateway-v2-test-key",
    nonce: crypto.randomUUID().replaceAll("-", "").padEnd(64, "0").slice(0, 64),
    timestampMs: 1_800_000_000_000,
    uncertaintyMs: 100,
    sourceOperatorIds: ["cloudflare-roughtime", "int08h-roughtime", "roughtime-se"],
    ...overrides
  };
  const signature = await crypto.subtle.sign(
    { name: "Ed25519" }, keyPair.privateKey,
    new TextEncoder().encode(trustedTimeV2SigningPayload(fields))
  );
  return {
    ...fields,
    signature: btoa(String.fromCharCode(...new Uint8Array(signature)))
  };
}

test("trusted-time V2 authority requires pinned key and stores non-overlapping intervals", async () => {
  const keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pinnedPublicKey = btoa(String.fromCharCode(...new Uint8Array(
    await crypto.subtle.exportKey("raw", keyPair.publicKey)
  )));
  const env = {
    TRUSTED_TIME_V2_KEY_ID: "gateway-v2-test-key",
    TRUSTED_TIME_V2_PUBLIC_KEY: pinnedPublicKey
  };
  const { coordinator, storage } = fixture(env);
  const first = await makeTrustedTimeV2Proof(keyPair);
  const firstResponse = await coordinator.fetch(new Request("https://paper-state.internal/trusted-time/v2/advance", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(first)
  }));
  assert.equal(firstResponse.status, 200);
  const firstResult = await firstResponse.json();
  assert.equal(firstResult.version, 2);
  assert.equal(firstResult.lowerBoundMs, first.timestampMs - first.uncertaintyMs);

  const overlapping = await makeTrustedTimeV2Proof(keyPair, {
    timestampMs: first.timestampMs + 150,
    nonce: "b".repeat(64)
  });
  const overlapResponse = await coordinator.fetch(new Request("https://paper-state.internal/trusted-time/v2/advance", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(overlapping)
  }));
  assert.equal(overlapResponse.status, 200);
  assert.equal((await overlapResponse.json()).lowerBoundMs, overlapping.timestampMs - overlapping.uncertaintyMs);

  const rollback = await makeTrustedTimeV2Proof(keyPair, {
    timestampMs: first.timestampMs + 100,
    nonce: "d".repeat(64)
  });
  const rollbackResponse = await coordinator.fetch(new Request("https://paper-state.internal/trusted-time/v2/advance", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(rollback)
  }));
  assert.equal(rollbackResponse.status, 503);
  assert.match((await rollbackResponse.json()).error, /interval rollback or replay/);

  const later = await makeTrustedTimeV2Proof(keyPair, {
    timestampMs: first.timestampMs + 1000,
    nonce: "c".repeat(64)
  });
  const laterResponse = await coordinator.fetch(new Request("https://paper-state.internal/trusted-time/v2/advance", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(later)
  }));
  assert.equal(laterResponse.status, 200);
  assert.equal((await laterResponse.json()).lowerBoundMs, later.timestampMs - later.uncertaintyMs);
  assert.ok(storage.values.has("trusted-time-v2-interval-watermark"));
});

test("trusted-time V2 authority rejects missing or mismatched pinned key configuration", async () => {
  const keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const proof = await makeTrustedTimeV2Proof(keyPair);
  const { coordinator } = fixture({ TRUSTED_TIME_V2_KEY_ID: "another-key" });
  const result = await coordinator.fetch(new Request("https://paper-state.internal/trusted-time/v2/advance", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(proof)
  }));
  assert.equal(result.status, 400);
  assert.match((await result.json()).error, /key ID is not pinned or does not match/);
});


test("trusted-time V2 coordinator rejects duplicate or unsorted third operator IDs", async () => {
  const keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pinnedPublicKey = btoa(String.fromCharCode(...new Uint8Array(
    await crypto.subtle.exportKey("raw", keyPair.publicKey)
  )));
  const { coordinator } = fixture({
    TRUSTED_TIME_V2_KEY_ID: "gateway-v2-test-key",
    TRUSTED_TIME_V2_PUBLIC_KEY: pinnedPublicKey
  });

  for (const sourceOperatorIds of [
    ["alpha-roughtime", "charlie-roughtime", "bravo-roughtime"],
    ["alpha-roughtime", "bravo-roughtime", "bravo-roughtime"]
  ]) {
    const fields = {
      keyId: "gateway-v2-test-key",
      nonce: crypto.randomUUID().replaceAll("-", "").padEnd(64, "0").slice(0, 64),
      timestampMs: 1_800_000_000_000,
      uncertaintyMs: 100,
      sourceOperatorIds
    };
    // Sign the raw malformed payload deliberately; the public helper rejects
    // these values before signing, so this exercises the coordinator boundary.
    const payload = [
      "solana-smart-bot-trusted-time-v2",
      fields.keyId,
      fields.nonce,
      String(fields.timestampMs),
      String(fields.uncertaintyMs),
      ...sourceOperatorIds
    ].join("\\n");
    const signature = await crypto.subtle.sign(
      { name: "Ed25519" }, keyPair.privateKey, new TextEncoder().encode(payload)
    );
    const proof = {
      ...fields,
      signature: btoa(String.fromCharCode(...new Uint8Array(signature)))
    };
    const response = await coordinator.fetch(new Request("https://paper-state.internal/trusted-time/v2/advance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(proof)
    }));
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /proof fields are invalid/);
  }
});
