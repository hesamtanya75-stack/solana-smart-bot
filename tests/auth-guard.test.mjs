import { test } from "node:test";
import assert from "node:assert/strict";
import { AuthGuard } from "../auth-guard.mjs";

class TransactionalStorage {
  constructor() {
    this.values = new Map();
    this.tail = Promise.resolve();
  }

  async transaction(callback) {
    let release;
    const previous = this.tail;
    this.tail = new Promise(resolve => { release = resolve; });
    await previous;
    const tx = {
      get: async key => this.values.get(key),
      put: async (key, value) => { this.values.set(key, structuredClone(value)); }
    };
    try {
      return await callback(tx);
    } finally {
      release();
    }
  }
}

function makeGuard() {
  const storage = new TransactionalStorage();
  return { guard: new AuthGuard({ storage }, {}), storage };
}

test("only one concurrent request can consume a backup code", async () => {
  const { guard } = makeGuard();
  const hash = "a".repeat(64);
  await guard.provisionBackupHash(hash);
  const results = await Promise.all(Array.from({ length: 20 }, () => guard.consumeBackupCode(hash)));
  assert.equal(results.filter(Boolean).length, 1);
});

test("only one concurrent request can accept the same TOTP counter", async () => {
  const { guard } = makeGuard();
  const results = await Promise.all(Array.from({ length: 20 }, () => guard.acceptTotpCounter(123456)));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await guard.acceptTotpCounter(123455), false);
  assert.equal(await guard.acceptTotpCounter(123457), true);
});

test("authentication failures increment atomically and enforce the threshold", async () => {
  const { guard } = makeGuard();
  const results = await Promise.all(Array.from({ length: 20 }, () => guard.recordFailure("totp:ip-test", 1000)));
  assert.equal(Math.max(...results.map(item => item.count)), 5);
  assert.equal(results.filter(item => item.limited).length, 16);
  assert.equal((await guard.recordFailure("totp:ip-test", 1001)).count, 5);
  assert.equal((await guard.recordFailure("totp:ip-test", 901001)).count, 1);
});

test("authentication failure buckets are bounded and fail closed at capacity", async () => {
  const { guard } = makeGuard();
  for (let i = 0; i < 1000; i++) {
    await guard.importLegacyFailure("login:bucket-" + i, 1, 1000);
  }
  const blocked = await guard.recordFailure("login:new-bucket", 1001);
  assert.equal(blocked.limited, true);
  assert.equal(blocked.count, 5);
  await assert.rejects(() => guard.importLegacyFailure("login:overflow", 5, 1001));
  assert.equal((await guard.recordFailure("login:bucket-0", 1001)).count, 2);
  assert.equal(await guard.isRateLimited("login:unseen-scope", 1001), true);
  // Once the bounded buckets expire, a new scope can be evaluated normally.
  assert.equal(await guard.isRateLimited("login:unseen-scope", 901000), false);
});

test("backup hashes and TOTP counters reject malformed values", async () => {
  const { guard } = makeGuard();
  assert.equal(await guard.consumeBackupCode("not-a-hash"), false);
  assert.equal(await guard.acceptTotpCounter(-1), false);
  assert.equal(await guard.acceptTotpCounter(1.5), false);
  await assert.rejects(() => guard.provisionBackupHash("bad"));
});

test("failure scopes reject invalid values without touching object keys", async () => {
  const { guard } = makeGuard();
  await assert.rejects(() => guard.clearFailures("bad.scope"));
  await assert.rejects(() => guard.recordFailure("bad.scope"));
  assert.equal(await guard.clearFailures("__proto__"), true);
  const result = await guard.recordFailure("totp:valid-scope", 1000);
  assert.equal(result.count, 1);
});

test("internal endpoint rejects oversized request bodies", async () => {
  const token = "t".repeat(40);
  const guard = new AuthGuard({ storage: new TransactionalStorage() }, {
    AUTH_GUARD_INTERNAL_TOKEN: token
  });
  const request = new Request("https://internal.invalid/", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ operation: "record-failure", scope: "x", padding: "a".repeat(5000) })
  });
  const response = await guard.fetch(request);
  assert.equal(response.status, 413);
});


test("legacy auth state initializes once and cannot overwrite newer counters", async () => {
  const { guard } = makeGuard();
  const legacyHash = "b".repeat(64);
  assert.equal(await guard.initializeFromLegacy({
    backupHash: legacyHash,
    lastTotpCounter: 987654
  }), true);
  assert.equal(await guard.acceptTotpCounter(987654), false);
  assert.equal(await guard.acceptTotpCounter(987655), true);
  assert.equal(await guard.initializeFromLegacy({
    backupHash: "c".repeat(64),
    lastTotpCounter: 1
  }), false);
  assert.equal(await guard.consumeBackupCode(legacyHash), true);
  assert.equal(await guard.consumeBackupCode("c".repeat(64)), false);
});

test("legacy auth state rejects malformed migration data", async () => {
  const { guard } = makeGuard();
  await assert.rejects(() => guard.initializeFromLegacy({
    backupHash: "not-a-hash",
    lastTotpCounter: 100
  }));
  await assert.rejects(() => guard.initializeFromLegacy({
    backupHash: null,
    lastTotpCounter: -2
  }));
});


test("internal endpoint requires one exact Bearer credential", async () => {
  const token = "s".repeat(40);
  const guard = new AuthGuard({ storage: new TransactionalStorage() }, {
    AUTH_GUARD_INTERNAL_TOKEN: token
  });
  const makeRequest = authorization => new Request("https://internal.invalid/", {
    method: "POST",
    headers: { Authorization: authorization, "Content-Type": "application/json" },
    body: JSON.stringify({ operation: "record-failure", scope: "login:test" })
  });
  for (const authorization of [token, "Basic " + token, "Bearer " + token + " extra", "Bearer " + "x".repeat(40)]) {
    const response = await guard.fetch(makeRequest(authorization));
    assert.equal(response.status, 401);
  }
  const accepted = await guard.fetch(makeRequest("Bearer " + token));
  assert.equal(accepted.status, 200);
  const acceptedBody = await accepted.json();
  assert.equal(acceptedBody.count, 1);
  assert.equal(acceptedBody.limited, false);
  assert.ok(acceptedBody.resetAt > Date.now());
});


test("an MFA challenge and its TOTP counter can only be completed once", async () => {
  const { guard } = makeGuard();
  const id = "123e4567-e89b-12d3-a456-426614174000";
  await guard.initializeFromLegacy({ totpEnabled: true, totpSecret: "JBSWY3DPEHPK3PXP" });
  assert.equal(await guard.createMfaChallenge(id, 1000), true);
  const results = await Promise.all(Array.from({ length: 20 }, () =>
    guard.completeMfaChallenge({
      challengeId: id,
      now: 1001,
      totpCounter: 123456,
      failureScope: "totp:ip-test"
    })
  ));
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(results.filter(result => result.reason === "missing").length, 19);
});

test("a backup code is consumed atomically when completing an MFA challenge", async () => {
  const { guard } = makeGuard();
  const hash = "d".repeat(64);
  await guard.initializeFromLegacy({
    totpEnabled: true,
    totpSecret: "JBSWY3DPEHPK3PXP",
    backupHash: hash
  });
  const ids = Array.from({ length: 2 }, (_, i) =>
    "123e4567-e89b-12d3-a456-42661417400" + i
  );
  for (const id of ids) assert.equal(await guard.createMfaChallenge(id, 2000), true);
  const results = await Promise.all(ids.map(challengeId =>
    guard.completeMfaChallenge({
      challengeId,
      now: 2001,
      backupHash: hash,
      failureScope: "totp:backup-test"
    })
  ));
  assert.equal(results.filter(result => result.ok && result.method === "backup").length, 1);
});

test("MFA failures share one atomic IP limit across distinct challenges", async () => {
  const { guard } = makeGuard();
  await guard.initializeFromLegacy({
    totpEnabled: true,
    totpSecret: "JBSWY3DPEHPK3PXP"
  });
  const ids = Array.from({ length: 8 }, (_, index) =>
    "323e4567-e89b-12d3-a456-" + String(index).padStart(12, "0")
  );
  for (const id of ids) assert.equal(await guard.createMfaChallenge(id, 500000), true);

  const results = await Promise.all(ids.map(challengeId =>
    guard.completeMfaChallenge({
      challengeId,
      now: 500001,
      failureScope: "totp:shared-ip-limit"
    })
  ));
  assert.equal(results.filter(result => result.reason === "invalid").length, 4);
  assert.equal(results.filter(result => result.reason === "rate-limited").length, 4);
  assert.equal(await guard.isRateLimited("totp:shared-ip-limit", 500002), true);
});

test("MFA challenges expire and failed attempts are rate limited atomically", async () => {
  const { guard } = makeGuard();
  const expiredId = "123e4567-e89b-12d3-a456-426614174010";
  assert.equal(await guard.createMfaChallenge(expiredId, 1000), true);
  assert.deepEqual(await guard.completeMfaChallenge({
    challengeId: expiredId,
    now: 301001,
    failureScope: "totp:expired"
  }), { ok: false, reason: "expired" });

  const id = "123e4567-e89b-12d3-a456-426614174011";
  assert.equal(await guard.createMfaChallenge(id, 400000), true);
  const results = await Promise.all(Array.from({ length: 8 }, () =>
    guard.completeMfaChallenge({
      challengeId: id,
      now: 400001,
      failureScope: "totp:attempt-test"
    })
  ));
  assert.equal(results.filter(result => result.reason === "invalid").length, 4);
  assert.equal(results.filter(result => result.reason === "rate-limited").length, 1);
  assert.equal(results.filter(result => result.reason === "missing").length, 3);
});

test("MFA challenge creation is bounded and validates challenge identifiers", async () => {
  const { guard } = makeGuard();
  await assert.rejects(() => guard.createMfaChallenge("not-a-uuid", 1000));
  for (let i = 0; i < 100; i++) {
    const suffix = String(i).padStart(12, "0");
    const id = "123e4567-e89b-12d3-a456-" + suffix;
    assert.equal(await guard.createMfaChallenge(id, 1000), true);
  }
  assert.equal(await guard.createMfaChallenge("223e4567-e89b-12d3-a456-426614174000", 1000), false);
});


async function testTotpCode(secret, counter) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0;
  const bytes = [];
  for (const char of secret) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  const key = await crypto.subtle.importKey("raw", new Uint8Array(bytes), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const msg = new Uint8Array(8);
  let n = counter;
  for (let i = 7; i >= 0; i--) { msg[i] = n & 255; n = Math.floor(n / 256); }
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const offset = mac[mac.length - 1] & 15;
  const binary = ((mac[offset] & 127) << 24) | ((mac[offset + 1] & 255) << 16) | ((mac[offset + 2] & 255) << 8) | (mac[offset + 3] & 255);
  return String(binary % 1000000).padStart(6, "0");
}

test("legacy TOTP profile and pending enrollment state migrate exactly once", async () => {
  const { guard } = makeGuard();
  const legacy = {
    totpEnabled: true,
    totpSecret: "JBSWY3DPEHPK3PXP",
    pendingTotpSecret: null,
    pendingTotpAt: null,
    backupHash: "e".repeat(64),
    lastTotpCounter: 123
  };
  assert.equal(await guard.initializeFromLegacy(legacy), true);
  assert.deepEqual(await guard.getProfile(), {
    initialized: true,
    sessionGeneration: 0,
    totpEnabled: true,
    totpSecret: legacy.totpSecret,
    pendingTotpSecret: null,
    pendingTotpAt: null
  });
  assert.equal(await guard.initializeFromLegacy({ ...legacy, totpSecret: "A".repeat(16) }), false);
});

test("TOTP enrollment secret is stored and confirmed atomically in AuthGuard", async () => {
  const { guard } = makeGuard();
  const secret = "JBSWY3DPEHPK3PXP";
  const now = 1800000000000;
  await guard.initializeFromLegacy();
  assert.equal(await guard.beginTotpSetup(secret, now), true);
  const counter = Math.floor(now / 30000);
  const code = await testTotpCode(secret, counter);
  const backupHash = "f".repeat(64);
  const result = await guard.confirmTotpSetup({ code, backupHash, failureScope: "totp:test", now });
  assert.deepEqual(result, { ok: true, counter });
  assert.deepEqual(await guard.getProfile(), {
    initialized: true,
    sessionGeneration: 1,
    totpEnabled: true,
    totpSecret: secret,
    pendingTotpSecret: null,
    pendingTotpAt: null
  });
  assert.equal((await guard.confirmTotpSetup({ code, backupHash, failureScope: "totp:test", now })).ok, false);
});

test("TOTP setup rejects expired secrets and invalid legacy secret formats", async () => {
  const { guard } = makeGuard();
  await guard.initializeFromLegacy();
  await assert.rejects(() => guard.beginTotpSetup("not-base32", 1000));
  await assert.rejects(() => guard.initializeFromLegacy({
    totpEnabled: true,
    totpSecret: null,
    lastTotpCounter: -1
  }));
});


test("TOTP enrollment failure counter is enforced within one transaction", async () => {
  const { guard } = makeGuard();
  await guard.initializeFromLegacy();
  await guard.beginTotpSetup("JBSWY3DPEHPK3PXP", 1000);
  const validCodes = new Set(await Promise.all([-1, 0, 1].map(counter =>
    testTotpCode("JBSWY3DPEHPK3PXP", counter)
  )));
  let invalidCode = "000000";
  while (validCodes.has(invalidCode)) invalidCode = String(Number(invalidCode) + 1).padStart(6, "0");
  const attempts = await Promise.all(Array.from({ length: 8 }, () =>
    guard.confirmTotpSetup({
      code: invalidCode,
      backupHash: "a".repeat(64),
      failureScope: "totp:atomic-test",
      now: 1001
    })
  ));
  assert.equal(attempts.filter(result => result.reason === "invalid").length, 4);
  assert.equal(attempts.filter(result => result.reason === "rate-limited").length, 4);
});


test("legacy rate-limit counters migrate once without overwriting active guard state", async () => {
  const { guard } = makeGuard();
  assert.equal(await guard.importLegacyFailure("login:legacy-ip", 4, 1000), true);
  assert.equal(await guard.importLegacyFailure("login:legacy-ip", 1, 1001), false);
  assert.equal(await guard.recordFailure("login:legacy-ip", 1002).then(result => result.count), 5);
  assert.equal(await guard.isRateLimited("login:legacy-ip", 1003), true);
  assert.equal(await guard.importLegacyFailure("login:other-ip", 0, 1000).catch(() => false), false);
});


test("malformed persisted MFA attempt counters fail closed and invalidate the challenge", async () => {
  const { guard, storage } = makeGuard();
  const id = "123e4567-e89b-12d3-a456-426614174099";
  assert.equal(await guard.createMfaChallenge(id, 5000), true);
  const state = storage.values.get("auth_guard_state");
  state.challenges[id].attempts = "not-a-counter";
  storage.values.set("auth_guard_state", state);

  assert.deepEqual(await guard.completeMfaChallenge({
    challengeId: id,
    now: 5001,
    failureScope: "totp:corrupt-state"
  }), { ok: false, reason: "invalid-state" });
  assert.equal(storage.values.get("auth_guard_state").challenges[id], undefined);
});

test("AuthGuard rejects oversized supplied and configured internal bearer tokens", async () => {
  const validToken = "test-only-auth-guard-internal-token";
  const oversizedToken = "x".repeat(257);
  const request = token => new Request("https://auth-guard/", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ operation: "is-rate-limited", scope: "login:test" })
  });

  const suppliedTooLong = new AuthGuard({ storage: new TransactionalStorage() }, {
    AUTH_GUARD_INTERNAL_TOKEN: validToken
  });
  const suppliedResponse = await suppliedTooLong.fetch(request(oversizedToken));
  assert.equal(suppliedResponse.status, 401);

  const configuredTooLong = new AuthGuard({ storage: new TransactionalStorage() }, {
    AUTH_GUARD_INTERNAL_TOKEN: oversizedToken
  });
  const configuredResponse = await configuredTooLong.fetch(request(oversizedToken));
  assert.equal(configuredResponse.status, 401);
});

test("corrupted authentication failure buckets remain rate limited", async () => {
  const { guard, storage } = makeGuard();
  const now = 100000;
  const state = {
    initialized: true,
    sessionGeneration: 0,
    backupHash: null,
    lastTotpCounter: -1,
    failures: {
      "scope:login:corrupt": { count: "not-a-counter", resetAt: now + 900000 }
    },
    challenges: {},
    totpEnabled: false,
    totpSecret: null,
    pendingTotpSecret: null,
    pendingTotpAt: null
  };
  storage.values.set("auth_guard_state", state);

  assert.equal(await guard.isRateLimited("login:corrupt", now), true);
  const result = await guard.recordFailure("login:corrupt", now);
  assert.equal(result.limited, true);
  assert.equal(result.count, 5);
  assert.equal(storage.values.get("auth_guard_state").failures["scope:login:corrupt"].count, 5);
});

test("malformed authentication failure storage triggers a temporary global fail-closed limit", async () => {
  const { guard, storage } = makeGuard();
  const now = 200000;
  storage.values.set("auth_guard_state", {
    initialized: true,
    sessionGeneration: 0,
    backupHash: null,
    lastTotpCounter: -1,
    failures: [],
    challenges: {},
    totpEnabled: false,
    totpSecret: null,
    pendingTotpSecret: null,
    pendingTotpAt: null
  });

  assert.equal(await guard.isRateLimited("login:new-scope", now), true);
  const state = storage.values.get("auth_guard_state");
  assert.equal(state.failureStateInvalidUntil, now + 900000);
  assert.deepEqual(state.failures, {});
  assert.equal(await guard.isRateLimited("login:new-scope", now + 899999), true);
  assert.equal(await guard.isRateLimited("login:new-scope", now + 900000), false);
});

test("expired buckets are pruned and malformed global recovery markers fail closed", async () => {
  const { guard, storage } = makeGuard();
  const now = 300000;
  storage.values.set("auth_guard_state", {
    initialized: true,
    sessionGeneration: 0,
    backupHash: null,
    lastTotpCounter: -1,
    failures: {
      "scope:login:expired": { count: 5, resetAt: now - 1 }
    },
    failureStateInvalidUntil: "corrupt",
    challenges: {},
    totpEnabled: false,
    totpSecret: null,
    pendingTotpSecret: null,
    pendingTotpAt: null
  });

  assert.equal(await guard.isRateLimited("login:new", now), true);
  const state = storage.values.get("auth_guard_state");
  assert.equal(state.failureStateInvalidUntil, now + 900000);
  assert.equal(Object.hasOwn(state.failures, "scope:login:expired"), false);
});

test("negative global rate-limit recovery timestamps are treated as corrupted state", async () => {
  const { guard, storage } = makeGuard();
  const now = 400000;
  storage.values.set("auth_guard_state", {
    initialized: true,
    sessionGeneration: 0,
    backupHash: null,
    lastTotpCounter: -1,
    failures: {},
    failureStateInvalidUntil: -1,
    challenges: {},
    totpEnabled: false,
    totpSecret: null,
    pendingTotpSecret: null,
    pendingTotpAt: null
  });

  assert.equal(await guard.isRateLimited("login:negative-marker", now), true);
  assert.equal(
    storage.values.get("auth_guard_state").failureStateInvalidUntil,
    now + 900000
  );
});

test("AuthGuard refuses to normalize corrupted session generations to zero", async () => {
  const { guard, storage } = makeGuard();
  for (const invalidGeneration of [-1, "0", null, 1.5]) {
    storage.values.set("auth_guard_state", {
      initialized: true,
      sessionGeneration: invalidGeneration,
      backupHash: null,
      lastTotpCounter: -1,
      failures: {},
      challenges: {},
      totpEnabled: false,
      totpSecret: null,
      pendingTotpSecret: null,
      pendingTotpAt: null
    });
    await assert.rejects(
      guard.getProfile(),
      /Invalid authentication session generation/
    );
  }
});

test("MFA challenge creation fails closed when persisted challenge collection is malformed", async () => {
  const { guard, storage } = makeGuard();
  for (const malformed of [null, [], "invalid", 7]) {
    const state = {
      initialized: true,
      sessionGeneration: 0,
      backupHash: null,
      lastTotpCounter: -1,
      failures: {},
      challenges: malformed,
      totpEnabled: true,
      totpSecret: "JBSWY3DPEHPK3PXP",
      pendingTotpSecret: null,
      pendingTotpAt: null
    };
    storage.values.set("auth_guard_state", state);
    assert.equal(
      await guard.createMfaChallenge("123e4567-e89b-42d3-a456-426614174099", 1000),
      false
    );
    assert.deepEqual(storage.values.get("auth_guard_state").challenges, {});
  }
});

test("MFA challenge completion rejects malformed challenge collections without authenticating", async () => {
  const { guard, storage } = makeGuard();
  for (const malformed of [null, [], "invalid", 7]) {
    storage.values.set("auth_guard_state", {
      initialized: true,
      sessionGeneration: 0,
      backupHash: "a".repeat(64),
      lastTotpCounter: -1,
      failures: {},
      challenges: malformed,
      totpEnabled: true,
      totpSecret: "JBSWY3DPEHPK3PXP",
      pendingTotpSecret: null,
      pendingTotpAt: null
    });
    const result = await guard.completeMfaChallenge({
      challengeId: "123e4567-e89b-42d3-a456-426614174099",
      backupHash: "a".repeat(64),
      failureScope: "totp:corrupt"
    });
    assert.deepEqual(result, { ok: false, reason: "invalid-state" });
    assert.deepEqual(storage.values.get("auth_guard_state").challenges, {});
    assert.equal(storage.values.get("auth_guard_state").backupHash, "a".repeat(64));
  }
});

test("MFA enrollment cannot normalize a corrupted session generation", async () => {
  const { guard, storage } = makeGuard();
  await guard.initializeFromLegacy();
  const secret = "JBSWY3DPEHPK3PXP";
  await guard.beginTotpSetup(secret, 1000);
  const state = storage.values.get("auth_guard_state");
  state.sessionGeneration = "0";
  storage.values.set("auth_guard_state", state);

  const code = await testTotpCode(secret, 1);
  await assert.rejects(() => guard.confirmTotpSetup({
    code,
    backupHash: "a".repeat(64),
    failureScope: "totp:bad-generation",
    now: 30000
  }), /Invalid authentication session generation/);

  const after = storage.values.get("auth_guard_state");
  assert.equal(after.totpEnabled, false);
  assert.equal(after.totpSecret, null);
  assert.equal(after.pendingTotpSecret, secret);
  assert.equal(after.sessionGeneration, "0");
});

test("MFA challenge creation prunes malformed persisted challenge entries", async () => {
  const { guard, storage } = makeGuard();
  const state = {
    initialized: true,
    sessionGeneration: 0,
    backupHash: null,
    lastTotpCounter: -1,
    failures: {},
    challenges: {
      "malformed-attempts": { createdAt: 1000, attempts: "0" },
      "negative-created-at": { createdAt: -1, attempts: 0 },
      "valid-existing": { createdAt: 1000, attempts: 0 }
    },
    totpEnabled: false,
    totpSecret: null,
    pendingTotpSecret: null,
    pendingTotpAt: null
  };
  storage.values.set("auth_guard_state", state);

  assert.equal(
    await guard.createMfaChallenge("123e4567-e89b-42d3-a456-426614174099", 1001),
    true
  );
  const challenges = storage.values.get("auth_guard_state").challenges;
  assert.equal(Object.hasOwn(challenges, "malformed-attempts"), false);
  assert.equal(Object.hasOwn(challenges, "negative-created-at"), false);
  assert.equal(Object.hasOwn(challenges, "valid-existing"), true);
  assert.equal(Object.hasOwn(challenges, "123e4567-e89b-42d3-a456-426614174099"), true);
});

test("corrupted persisted TOTP replay counters fail closed for profile, counter, and MFA completion", async () => {
  const { guard, storage } = makeGuard();
  const backupHash = "b".repeat(64);
  await guard.initializeFromLegacy({
    totpEnabled: true,
    totpSecret: "JBSWY3DPEHPK3PXP",
    backupHash
  });
  const id = "123e4567-e89b-42d3-a456-426614174098";
  assert.equal(await guard.createMfaChallenge(id, 5000), true);

  for (const invalidCounter of [-2, "0", null, 1.5]) {
    const state = storage.values.get("auth_guard_state");
    state.lastTotpCounter = invalidCounter;
    storage.values.set("auth_guard_state", state);

    await assert.rejects(guard.getProfile(), /Invalid authentication TOTP counter/);
    assert.equal(await guard.acceptTotpCounter(10), false);
    assert.deepEqual(await guard.completeMfaChallenge({
      challengeId: id,
      totpCounter: 10,
      backupHash,
      failureScope: "totp:corrupt-counter"
    }), { ok: false, reason: "invalid-state" });
    assert.equal(storage.values.get("auth_guard_state").backupHash, backupHash);
  }
});

test("negative persisted authentication failure reset timestamps are treated as corrupted", async () => {
  const { guard, storage } = makeGuard();
  const now = 500000;
  storage.values.set("auth_guard_state", {
    initialized: true,
    sessionGeneration: 0,
    backupHash: null,
    lastTotpCounter: -1,
    failures: {
      "scope:login:negative-reset": { count: 1, resetAt: -1 }
    },
    challenges: {},
    totpEnabled: false,
    totpSecret: null,
    pendingTotpSecret: null,
    pendingTotpAt: null
  });

  assert.equal(await guard.isRateLimited("login:negative-reset", now), true);
  const bucket = storage.values.get("auth_guard_state").failures["scope:login:negative-reset"];
  assert.deepEqual(bucket, { count: 5, resetAt: now + 900000 });
});

test("AuthGuard rejects malformed persisted MFA profile flags and secrets", async () => {
  const { guard, storage } = makeGuard();
  const base = {
    initialized: true,
    sessionGeneration: 0,
    backupHash: null,
    lastTotpCounter: -1,
    failures: {},
    challenges: {},
    totpEnabled: false,
    totpSecret: null,
    pendingTotpSecret: null,
    pendingTotpAt: null
  };
  const malformedStates = [
    { ...base, totpEnabled: "false" },
    { ...base, totpEnabled: 0 },
    { ...base, totpEnabled: true, totpSecret: null },
    { ...base, totpEnabled: true, totpSecret: "not-base32-secret" },
    { ...base, pendingTotpSecret: "not-base32-secret" },
    { ...base, pendingTotpAt: -1 },
    { ...base, backupHash: "not-a-hash" },
    { ...base, initialized: "true" }
  ];

  for (const malformed of malformedStates) {
    storage.values.set("auth_guard_state", malformed);
    await assert.rejects(
      guard.getProfile(),
      /Invalid authentication MFA profile state/
    );
  }
});
