import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { AuthGuard } from "../auth-guard.mjs";
import { PaperTradingState } from "../paper-trading-state.mjs";
import { parseRpcResponse, parseRpcBatchResponse, readBoundedJsonResponse } from "../rpc-response.mjs";
import { assessBoundedHolderConcentration } from "../holder-concentration.mjs";
import { assessCompleteHolderCensus, buildHolderCensusRpcParams } from "../holder-census.mjs";
import { parseToken2022MintExtensions } from "../token-2022-extensions.mjs";
import { parseSplMintBase, assertMintSupplyMatches } from "../spl-mint-account.mjs";

const workerSource = await readFile(new URL("../worker.js", import.meta.url), "utf8");
const executableWorkerSource = workerSource
  .replace(/^export default \{/m, "const worker = {")
  .replace(/^export \{[^}]+\} from ["'][^"']+["'];?\s*$/gm, "")
  .replace(/^export \{ autoBuy \};?\s*$/m, "")
  .replace(/^import \{ parseRpcResponse, parseRpcBatchResponse, readBoundedJsonResponse \} from ["'][^"']+["'];?\s*$/m, "")
  .replace(/^import \{ assessBoundedHolderConcentration \} from ["'][^"']+["'];?\s*$/m, "")
  .replace(/^import \{ assessCompleteHolderCensus, buildHolderCensusRpcParams \} from ["'][^"']+["'];?\s*$/m, "")
  .replace(/^import \{ parseToken2022MintExtensions \} from ["\'][^"\']+["\'];?\s*$/m, "")
  .replace(/^import \{ parseSplMintBase, assertMintSupplyMatches \} from ["\'][^"\']+["\'];?\s*$/m, "");
const workerContext = vm.createContext({
  crypto: webcrypto,
  Request,
  Response,
  URL,
  TextEncoder,
  TextDecoder,
  AbortSignal,
  fetch,
  console,
  setTimeout,
  clearTimeout,
  atob,
  btoa,
  structuredClone,
  parseRpcResponse,
  parseRpcBatchResponse,
  readBoundedJsonResponse,
  assessBoundedHolderConcentration,
  assessCompleteHolderCensus,
  buildHolderCensusRpcParams,
  parseToken2022MintExtensions,
  parseSplMintBase,
  assertMintSupplyMatches
});
vm.runInContext(executableWorkerSource + "\nglobalThis.__worker = worker;", workerContext);
const worker = workerContext.__worker;

const INTERNAL_TOKEN = "integration-test-internal-token-0123456789";
const LOGIN_PASSWORD = "integration-test-password";

class TransactionalStorage {
  constructor() {
    this.values = new Map();
    this.tail = Promise.resolve();
  }
  async get(key) { return structuredClone(this.values.get(key)); }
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

class MemoryKV {
  constructor(initial = {}) {
    this.values = new Map(Object.entries(initial).map(([key, value]) => [key, JSON.stringify(value)]));
  }
  async get(key, type) {
    const value = this.values.get(key);
    if (value === undefined) return null;
    return type === "json" ? JSON.parse(value) : value;
  }
  async put(key, value) { this.values.set(key, String(value)); }
  async delete(key) { this.values.delete(key); }
}

function makeEnvironment(profile = null) {
  const initial = profile ? { admin_profile: profile } : {};
  const storage = new TransactionalStorage();
  const kv = new MemoryKV(initial);
  const guard = new AuthGuard({ storage }, { AUTH_GUARD_INTERNAL_TOKEN: INTERNAL_TOKEN });
  const paperStorage = new TransactionalStorage();
  const paperState = new PaperTradingState({ storage: paperStorage }, { BOT_STATE: kv });
  const env = {
    BOT_LOGIN_PASSWORD: LOGIN_PASSWORD,
    BOT_STATE: kv,
    AUTH_GUARD_INTERNAL_TOKEN: INTERNAL_TOKEN,
    AUTH_GUARD: {
      idFromName: name => name,
      get: () => ({ fetch: (input, init) => guard.fetch(new Request(input, init)) })
    },
    PAPER_TRADING_STATE: {
      idFromName: name => name,
      get: () => ({ fetch: (input, init) => paperState.fetch(new Request(input, init)) })
    }
  };
  return { env, guard, paperState };
}

async function post(path, body, env, headers = {}) {
  return worker.fetch(new Request("https://bot.example" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://bot.example", "Sec-Fetch-Site": "same-origin", ...headers },
    body: JSON.stringify(body)
  }), env);
}

async function get(path, env, token) {
  return worker.fetch(new Request("https://bot.example" + path, {
    method: "GET",
    headers: token ? { Authorization: "Bearer " + token } : {}
  }), env);
}

async function put(path, body, env, token) {
  return worker.fetch(new Request("https://bot.example" + path, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token, Origin: "https://bot.example", "Sec-Fetch-Site": "same-origin" },
    body: JSON.stringify(body)
  }), env);
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function totpCode(secret, counter) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0;
  const bytes = [];
  for (const char of secret) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  const key = await crypto.subtle.importKey("raw", new Uint8Array(bytes), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const message = new Uint8Array(8);
  let n = counter;
  for (let i = 7; i >= 0; i--) { message[i] = n & 255; n = Math.floor(n / 256); }
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
  const offset = mac[mac.length - 1] & 15;
  const binary = ((mac[offset] & 127) << 24) | ((mac[offset + 1] & 255) << 16) | ((mac[offset + 2] & 255) << 8) | (mac[offset + 3] & 255);
  return String(binary % 1000000).padStart(6, "0");
}

test("Worker login migrates legacy MFA and enforces one-time TOTP and backup codes", async () => {
  const secret = "JBSWY3DPEHPK3PXP";
  const backupCode = "ABCD1234EFGH5678";
  const { env, guard } = makeEnvironment({
    email: "admin@example.test",
    phone: "",
    emailVerified: false,
    phoneVerified: false,
    totpEnabled: true,
    totpSecret: secret,
    backupHash: await sha256(backupCode),
    lastTotpCounter: -1
  });

  const login = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  assert.equal(login.status, 200);
  assert.equal(await env.BOT_STATE.get("auth_guard_migration_v1"), "complete");
  const legacyProfile = JSON.parse(await env.BOT_STATE.get("admin_profile"));
  for (const field of ["totpSecret", "pendingTotpSecret", "pendingTotpAt", "backupHash", "lastTotpCounter"]) {
    assert.equal(Object.prototype.hasOwnProperty.call(legacyProfile, field), false, `legacy MFA field ${field} must be removed from KV`);
  }
  const challenge = await login.json();
  assert.equal(challenge.mfaRequired, true);

  const code = await totpCode(secret, Math.floor(Date.now() / 30000));
  const verified = await post("/api/login/totp", {
    challengeId: challenge.challengeId,
    code
  }, env);
  assert.equal(verified.status, 200);
  const session = await verified.json();
  assert.equal(typeof session.token, "string");

  const replay = await post("/api/login/totp", {
    challengeId: challenge.challengeId,
    code
  }, env);
  assert.equal(replay.status, 401);

  const backupLogin = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  const backupChallenge = await backupLogin.json();
  const backupVerified = await post("/api/login/totp", {
    challengeId: backupChallenge.challengeId,
    code: backupCode
  }, env);
  assert.equal(backupVerified.status, 200);

  const afterBackup = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  const afterBackupChallenge = await afterBackup.json();
  const reusedBackup = await post("/api/login/totp", {
    challengeId: afterBackupChallenge.challengeId,
    code: backupCode
  }, env);
  assert.equal(reusedBackup.status, 401);
  assert.equal((await guard.getProfile()).totpEnabled, true);
});

test("Worker TOTP setup and confirmation persist MFA state in AuthGuard", async () => {
  const { env } = makeEnvironment();
  const login = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  assert.equal(login.status, 200);
  const { token } = await login.json();
  const authHeader = { Authorization: "Bearer " + token };

  const setupWithoutPassword = await post("/api/totp/setup", {}, env, authHeader);
  assert.equal(setupWithoutPassword.status, 401);
  const setupWithWrongPassword = await post("/api/totp/setup", { password: "incorrect-password" }, env, authHeader);
  assert.equal(setupWithWrongPassword.status, 401);
  const limitedSetupAttempts = await Promise.all(Array.from({ length: 5 }, () =>
    post("/api/totp/setup", { password: "wrong-password" }, env, {
      ...authHeader,
      "CF-Connecting-IP": "203.0.113.44"
    })
  ));
  assert.equal(limitedSetupAttempts.filter(response => response.status === 401).length, 4);
  assert.equal(limitedSetupAttempts.filter(response => response.status === 429).length, 1);
  const setup = await post("/api/totp/setup", { password: LOGIN_PASSWORD }, env, authHeader);
  assert.equal(setup.status, 200);
  const setupBody = await setup.json();
  assert.equal(typeof setupBody.secret, "string");

  const code = await totpCode(setupBody.secret, Math.floor(Date.now() / 30000));
  const confirm = await post("/api/totp/confirm", { code }, env, authHeader);
  assert.equal(confirm.status, 200);
  const confirmed = await confirm.json();
  assert.equal(typeof confirmed.backupCode, "string");

  // MFA enrollment increments the AuthGuard session generation; the
  // password-only session that performed setup must no longer authorize APIs.
  const staleProfile = await get("/api/profile", env, token);
  assert.equal(staleProfile.status, 401);

  const nextLogin = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  assert.equal(nextLogin.status, 200);
  const challenge = await nextLogin.json();
  assert.equal(challenge.mfaRequired, true);

  // The one-time backup code proves a fresh MFA login can establish a session
  // in the new generation without reusing the TOTP counter used for enrollment.
  const mfaLogin = await post("/api/login/totp", {
    challengeId: challenge.challengeId,
    code: confirmed.backupCode
  }, env);
  assert.equal(mfaLogin.status, 200);
  const freshSession = await mfaLogin.json();
  const profile = await get("/api/profile", env, freshSession.token);
  assert.equal(profile.status, 200);
  assert.equal((await profile.json()).totpEnabled, true);
});

test("password login racing MFA enrollment cannot issue an authorized pre-enrollment session", async () => {
  const { env } = makeEnvironment();
  const initialLogin = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  assert.equal(initialLogin.status, 200);
  const { token: setupToken } = await initialLogin.json();
  const authHeader = { Authorization: "Bearer " + setupToken };

  const setup = await post("/api/totp/setup", { password: LOGIN_PASSWORD }, env, authHeader);
  assert.equal(setup.status, 200);
  const { secret } = await setup.json();

  const originalPut = env.BOT_STATE.put.bind(env.BOT_STATE);
  let signalSessionWrite;
  let releaseSessionWrite;
  const sessionWriteReached = new Promise(resolve => { signalSessionWrite = resolve; });
  const sessionWriteRelease = new Promise(resolve => { releaseSessionWrite = resolve; });
  let pauseNextSessionWrite = true;
  env.BOT_STATE.put = async (key, value) => {
    if (pauseNextSessionWrite && key.startsWith("session:")) {
      pauseNextSessionWrite = false;
      signalSessionWrite();
      await sessionWriteRelease;
    }
    return originalPut(key, value);
  };

  const racingLoginPromise = post("/api/login", { password: LOGIN_PASSWORD }, env);
  await sessionWriteReached;

  const code = await totpCode(secret, Math.floor(Date.now() / 30000));
  const confirmation = await post("/api/totp/confirm", { code }, env, authHeader);
  assert.equal(confirmation.status, 200);

  releaseSessionWrite();
  const racingLogin = await racingLoginPromise;
  assert.equal(racingLogin.status, 200);
  const staleSession = await racingLogin.json();
  assert.equal(typeof staleSession.token, "string");
  assert.equal((await get("/api/profile", env, staleSession.token)).status, 401);
});

test("concurrent MFA completion requests cannot redeem one challenge and backup code twice", async () => {
  const { env } = makeEnvironment();
  const login = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  assert.equal(login.status, 200);
  const { token } = await login.json();
  const authHeader = { Authorization: "Bearer " + token };

  const setup = await post("/api/totp/setup", { password: LOGIN_PASSWORD }, env, authHeader);
  assert.equal(setup.status, 200);
  const setupBody = await setup.json();
  const code = await totpCode(setupBody.secret, Math.floor(Date.now() / 30000));
  const confirmation = await post("/api/totp/confirm", { code }, env, authHeader);
  assert.equal(confirmation.status, 200);
  const { backupCode } = await confirmation.json();

  const mfaStart = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  assert.equal(mfaStart.status, 200);
  const challenge = await mfaStart.json();
  assert.equal(challenge.mfaRequired, true);

  const completions = await Promise.all(Array.from({ length: 8 }, () =>
    post("/api/login/totp", { challengeId: challenge.challengeId, code: backupCode }, env)
  ));
  assert.equal(completions.filter(response => response.status === 200).length, 1);
  assert.equal(completions.filter(response => response.status === 401).length, 7);
  const successful = await completions.find(response => response.status === 200).json();
  assert.equal(typeof successful.token, "string");
  assert.equal((await get("/api/profile", env, successful.token)).status, 200);
});

test("concurrent invalid password logins enforce one atomic per-IP limit", async () => {
  const { env } = makeEnvironment();
  const responses = await Promise.all(Array.from({ length: 8 }, () =>
    post("/api/login", { password: "incorrect-password" }, env)
  ));
  const statuses = responses.map(response => response.status);
  assert.equal(statuses.filter(status => status === 401).length, 4);
  assert.equal(statuses.filter(status => status === 429).length, 4);

  const blocked = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  assert.equal(blocked.status, 429);
});

test("Worker logout revokes the bearer session immediately", async () => {
  const { env } = makeEnvironment();
  const login = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  assert.equal(login.status, 200);
  const { token } = await login.json();

  const beforeLogout = await get("/api/profile", env, token);
  assert.equal(beforeLogout.status, 200);

  const logout = await post("/api/logout", {}, env, {
    Authorization: "Bearer " + token
  });
  assert.equal(logout.status, 200);
  assert.equal(await env.BOT_STATE.get("session:" + token, "json"), null);

  const afterLogout = await get("/api/profile", env, token);
  assert.equal(afterLogout.status, 401);
});

test("concurrent successful logins create independent sessions and logout revokes only its token", async () => {
  const { env } = makeEnvironment();
  const [firstLogin, secondLogin] = await Promise.all([
    post("/api/login", { password: LOGIN_PASSWORD }, env),
    post("/api/login", { password: LOGIN_PASSWORD }, env)
  ]);
  assert.equal(firstLogin.status, 200);
  assert.equal(secondLogin.status, 200);
  const first = await firstLogin.json();
  const second = await secondLogin.json();
  assert.notEqual(first.token, second.token);

  const logout = await post("/api/logout", {}, env, {
    Authorization: "Bearer " + first.token
  });
  assert.equal(logout.status, 200);
  assert.equal((await get("/api/profile", env, first.token)).status, 401);
  assert.equal((await get("/api/profile", env, second.token)).status, 200);
});

test("concurrent logout invalidates a request paused after its initial session read", async () => {
  const { env, guard } = makeEnvironment();
  const login = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  assert.equal(login.status, 200);
  const { token } = await login.json();

  let signalAuthEntered;
  let releaseAuth;
  const authEntered = new Promise(resolve => { signalAuthEntered = resolve; });
  const authRelease = new Promise(resolve => { releaseAuth = resolve; });
  let pausedFirstCall = false;
  env.AUTH_GUARD = {
    idFromName: name => name,
    get: () => ({
      fetch: async (input, init) => {
        if (!pausedFirstCall) {
          pausedFirstCall = true;
          signalAuthEntered();
          await authRelease;
        }
        return guard.fetch(new Request(input, init));
      }
    })
  };

  // This request reads the session, then pauses during its AuthGuard round-trip.
  const inFlight = get("/api/profile", env, token);
  await authEntered;

  // A second request logs out successfully while the first request is paused.
  const logout = await post("/api/logout", {}, env, {
    Authorization: "Bearer " + token
  });
  assert.equal(logout.status, 200);
  assert.equal(await env.BOT_STATE.get("session:" + token, "json"), null);

  // The first request must re-read KV and reject the now-revoked session.
  releaseAuth();
  const staleRequest = await inFlight;
  assert.equal(staleRequest.status, 401);
});

test("Worker rejects expired bearer sessions", async () => {
  const { env } = makeEnvironment();
  const token = "123e4567-e89b-42d3-a456-426614174000";
  await env.BOT_STATE.put("session:" + token, JSON.stringify({
    expiresAt: Date.now() - 1
  }));

  const response = await get("/api/profile", env, token);
  assert.equal(response.status, 401);
});

test("Worker API responses include baseline browser security headers", async () => {
  const { env } = makeEnvironment();
  const response = await get("/api/profile", env);
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.equal(
    response.headers.get("permissions-policy"),
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
  );
});

test("Worker dashboard HTML responses use a fresh nonce-based CSP", async () => {
  const { env } = makeEnvironment();
  env.ASSETS = {
    fetch: async () => new Response("<!doctype html><script>window.first=1</script><script id='app'>window.second=2</script>", {
      headers: { "Content-Type": "text/html; charset=utf-8" }
    })
  };
  const response = await worker.fetch(new Request("https://bot.example/"), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.equal(
    response.headers.get("permissions-policy"),
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
  );
  const policy = response.headers.get("content-security-policy");
  assert.match(policy, /script-src 'nonce-([^']+)' 'strict-dynamic' 'self'/);
  assert.match(policy, /object-src 'none'/);
  assert.match(policy, /base-uri 'self'/);
  assert.match(policy, /frame-ancestors 'none'/);
  assert.match(policy, /connect-src 'self' https:\/\/solana\.drpc\.org https:\/\/api\.mainnet-beta\.solana\.com https:\/\/solana-rpc\.publicnode\.com https:\/\/api\.dexscreener\.com https:\/\/api\.rugcheck\.xyz/);
  assert.doesNotMatch(policy, /connect-src[^;]*\shttps:\s*;/);
  const nonce = policy.match(/script-src 'nonce-([^']+)'/)[1];
  const html = await response.text();
  const scriptTags = [...html.matchAll(/<script\b[^>]*>/gi)].map(match => match[0]);
  assert.equal(scriptTags.length, 2);
  assert.equal(scriptTags.filter(tag => tag.includes(`nonce="${nonce}"`)).length, 2);
  assert.notEqual(nonce, "static-nonce");
});

test("Worker rejects malformed and oversized session identifiers before authorization", async () => {
  const { env } = makeEnvironment();
  for (const token of [
    "expired-session",
    "a".repeat(1024),
    "123e4567-e89b-12d3-a456-426614174000",
    "123e4567-e89b-42d3-c456-426614174000 extra"
  ]) {
    const response = await get("/api/profile", env, token);
    assert.equal(response.status, 401);
  }
});

test("Worker requires a strict Bearer header for dashboard sessions", async () => {
  const { env } = makeEnvironment();
  const token = "123e4567-e89b-42d3-a456-426614174000";
  await env.BOT_STATE.put("session:" + token, JSON.stringify({
    expiresAt: Date.now() + 60_000,
    authGeneration: 0
  }));

  for (const authorization of [
    token,
    "Basic " + token,
    "Bearer " + token + " extra",
    "Bearer  " + token,
    "Bearer"
  ]) {
    const response = await worker.fetch(new Request("https://bot.example/api/profile", {
      headers: { Authorization: authorization }
    }), env);
    assert.equal(response.status, 401, authorization);
  }

  const valid = await worker.fetch(new Request("https://bot.example/api/profile", {
    headers: { Authorization: "Bearer " + token }
  }), env);
  assert.equal(valid.status, 200);
});

test("concurrent bad password attempts are atomically throttled by AuthGuard", async () => {
  const { env, guard } = makeEnvironment();
  const results = await Promise.all(Array.from({ length: 12 }, () =>
    post("/api/login", { password: "wrong-password" }, env, { "CF-Connecting-IP": "203.0.113.25" })
  ));
  const statuses = await Promise.all(results.map(response => response.status));
  assert.equal(statuses.filter(status => status === 401).length, 4);
  assert.equal(statuses.filter(status => status === 429).length, 8);
  const scope = "login:" + await sha256("203.0.113.25");
  assert.equal(await guard.isRateLimited(scope), true);
});


test("Worker migrates an active legacy password rate limit before checking login", async () => {
  const { env, guard } = makeEnvironment();
  const legacyKey = "login_fail:203.0.113.90";
  await env.BOT_STATE.put(legacyKey, JSON.stringify({ count: 5 }));
  const response = await post("/api/login", { password: LOGIN_PASSWORD }, env, {
    "CF-Connecting-IP": "203.0.113.90"
  });
  assert.equal(response.status, 429);
  assert.equal(await env.BOT_STATE.get(legacyKey), null);
  assert.equal(await guard.isRateLimited("login:" + await sha256("203.0.113.90")), true);
});


test("Worker preserves legacy MFA data when initialized AuthGuard state does not match it", async () => {
  const legacySecret = "JBSWY3DPEHPK3PXP";
  const { env, guard } = makeEnvironment({
    totpEnabled: true,
    totpSecret: legacySecret,
    backupHash: await sha256("ABCD1234EFGH5678"),
    lastTotpCounter: 123
  });
  await guard.initializeFromLegacy({
    totpEnabled: true,
    totpSecret: "KRUGS4ZANFZSAYJA",
    backupHash: await sha256("DIFFERENT-BACKUP-CODE"),
    lastTotpCounter: 122
  });

  const response = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  assert.equal(response.status, 503);
  assert.equal(await env.BOT_STATE.get("auth_guard_migration_v1"), null);
  const legacyProfile = await env.BOT_STATE.get("admin_profile", "json");
  assert.equal(legacyProfile.totpSecret, legacySecret);
  assert.equal(legacyProfile.lastTotpCounter, 123);
  assert.equal(legacyProfile.backupHash, await sha256("ABCD1234EFGH5678"));
});

test("Worker refuses to re-import stale KV MFA secrets if migrated Durable Object state is missing", async () => {
  const { env } = makeEnvironment({
    totpEnabled: true,
    totpSecret: "JBSWY3DPEHPK3PXP",
    backupHash: await sha256("ABCD1234EFGH5678"),
    lastTotpCounter: 123
  });
  const first = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  assert.equal(first.status, 200);
  assert.equal(await env.BOT_STATE.get("auth_guard_migration_v1"), "complete");

  const replacementGuard = new AuthGuard({ storage: new TransactionalStorage() }, {
    AUTH_GUARD_INTERNAL_TOKEN: INTERNAL_TOKEN
  });
  env.AUTH_GUARD = {
    idFromName: name => name,
    get: () => ({ fetch: (input, init) => replacementGuard.fetch(new Request(input, init)) })
  };
  const refused = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  assert.equal(refused.status, 503);
  assert.equal((await replacementGuard.getProfile()).initialized, false);
});


test("automation endpoint bounds payloads and rejects unknown or mistyped settings", async () => {
  const { env } = makeEnvironment();
  const login = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  assert.equal(login.status, 200);
  const { token } = await login.json();
  const headers = { Authorization: "Bearer " + token };

  const valid = await post("/api/automation", { enabled: true, paused: false }, env, headers);
  assert.equal(valid.status, 200);
  assert.deepEqual((await valid.json()).state.autoEnabled, true);

  const unknown = await post("/api/automation", { enabled: false, balance: 999999 }, env, headers);
  assert.equal(unknown.status, 400);

  const mistyped = await post("/api/automation", { paused: "false" }, env, headers);
  assert.equal(mistyped.status, 400);

  const oversized = await post("/api/automation", { enabled: true, padding: "x".repeat(5000) }, env, headers);
  assert.equal(oversized.status, 400);

  const state = await (await get("/api/state", env, token)).json();
  assert.equal(state.autoEnabled, true);
  assert.equal(state.balance, 100);
});


test("Worker exposes one-time paper-state migration and rejects stale repeat writes", async () => {
  const { env } = makeEnvironment();
  const login = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  assert.equal(login.status, 200);
  const { token } = await login.json();

  const initialResponse = await get("/api/state", env, token);
  assert.equal(initialResponse.status, 200);
  const initial = await initialResponse.json();
  assert.equal(initial.canMigrateLegacy, true);
  assert.equal(initial.revision, 0);

  const migration = await put("/api/state", {
    expectedRevision: initial.revision,
    balance: 82.5,
    trades: [],
    autoEnabled: false,
    paused: false,
    scannedMints: []
  }, env, token);
  assert.equal(migration.status, 200);
  const migrated = await migration.json();
  assert.equal(migrated.state.balance, 82.5);
  assert.equal(migrated.revision, 1);

  const stale = await put("/api/state", {
    expectedRevision: migrated.revision,
    balance: 999,
    trades: [],
    autoEnabled: false,
    paused: false,
    scannedMints: []
  }, env, token);
  assert.equal(stale.status, 409);

  const currentResponse = await get("/api/state", env, token);
  const current = await currentResponse.json();
  assert.equal(current.balance, 82.5);
  assert.equal(current.canMigrateLegacy, false);
});


test("scheduled scan defers transient inspection failures so later tokens are not starved", async () => {
  const { env, paperState } = makeEnvironment();
  const enabled = await paperState.fetch(new Request("https://paper-state.internal/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ operation: "automation", settings: { enabled: true } })
  }));
  assert.equal(enabled.status, 200);

  const base58Tail = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const mints = Array.from({ length: 12 }, (_, index) =>
    "1111111111111111111111111111111" + base58Tail[index]
  );
  const inspected = [];
  const originalGetDexJson = workerContext.getDexJson;
  const originalInspectMint = workerContext.inspectMint;
  workerContext.getDexJson = async url => {
    assert.ok(url.endsWith("/token-profiles/latest/v1"));
    return mints.map(tokenAddress => ({ chainId: "solana", tokenAddress }));
  };
  workerContext.inspectMint = async mint => {
    inspected.push(mint);
    if (mints.indexOf(mint) < 10) throw new Error("RPC HTTP 429");
    return { ok: true, complete: true, price: 1, reasons: [] };
  };

  async function runScheduledCycle() {
    let pending;
    worker.scheduled({}, env, { waitUntil: promise => { pending = promise; } });
    assert.ok(pending, "scheduled cycle must register its background task");
    await pending;
  }

  try {
    await runScheduledCycle();
    assert.deepEqual(inspected, mints.slice(0, 10));
    let stateResponse = await paperState.fetch(new Request("https://paper-state.internal/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "get" })
    }));
    let state = (await stateResponse.json()).state;
    assert.equal(state.deferredMints.length, 10);
    assert.equal(state.deferredMints.every(item => item.retryAt > Date.now()), true,
      "retryAt must persist: " + JSON.stringify(state.deferredMints));
    assert.equal(state.deferredMints.every(item => item.failureClass === "provider-transient"), true,
      "failureClass must persist: " + JSON.stringify(state.deferredMints));
    assert.equal(state.deferredMints.every(item =>
      Number.isInteger(item.attempts) && item.attempts >= 1 && item.attempts <= 100
    ), true, "attempt count must be persisted and bounded");
    assert.equal(state.lastScanReport.every(item => item.status === "deferred"), true);
    assert.equal(state.scannedMints.length, 0);
    assert.match(state.lastMessage, /10 deferred for retry/);
    assert.doesNotMatch(state.lastMessage, /waiting for a Solana market/);

    await runScheduledCycle();
    assert.deepEqual(inspected, [...mints.slice(0, 10), ...mints.slice(10)]);
    stateResponse = await paperState.fetch(new Request("https://paper-state.internal/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "get" })
    }));
    state = (await stateResponse.json()).state;
    assert.equal(state.trades.length, 2);
    assert.equal(state.balance, 90);
    assert.equal(state.deferredMints.length, 10);
    assert.equal(state.scannedMints.length, 2);

    // Keep these global VM mocks inside this test: the worker VM is shared by
    // this file, so separate top-level tests would race while replacing them.
    const scanGetDexJson = workerContext.getDexJson;
    const scanInspectMint = workerContext.inspectMint;
    const failureCases = [
      { message: "HTTP 429", failureClass: "provider-transient", status: "deferred", minimumDelay: 5 * 60 * 1000 },
      { message: "Holder data unavailable", failureClass: "evidence-unavailable", status: "deferred", minimumDelay: 5 * 60 * 1000 },
      { message: "Unexpected parser invariant violation", failureClass: "unexpected-inspection-error", status: "blocked-error", minimumDelay: 15 * 60 * 1000 }
    ];
    for (const scenario of failureCases) {
      const failureEnvironment = makeEnvironment();
      const failureEnabled = await failureEnvironment.paperState.fetch(new Request("https://paper-state.internal/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "automation", settings: { enabled: true } })
      }));
      assert.equal(failureEnabled.status, 200);
      let inspectCalls = 0;
      workerContext.getDexJson = async url => {
        assert.ok(url.endsWith("/token-profiles/latest/v1"));
        return [{ chainId: "solana", tokenAddress: mints[0] }];
      };
      workerContext.inspectMint = async () => {
        inspectCalls++;
        throw new Error(scenario.message);
      };
      let failurePending;
      worker.scheduled({}, failureEnvironment.env, { waitUntil: promise => { failurePending = promise; } });
      assert.ok(failurePending);
      await failurePending;
      const failureStateResponse = await failureEnvironment.paperState.fetch(new Request("https://paper-state.internal/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "get" })
      }));
      const failureState = (await failureStateResponse.json()).state;
      assert.ok(inspectCalls >= 1 && inspectCalls <= 10);
      assert.equal(failureState.trades.length, 0);
      assert.equal(failureState.scannedMints.length, 0);
      assert.equal(failureState.deferredMints.length, 1);
      assert.equal(failureState.deferredMints[0].failureClass, scenario.failureClass);
      assert.ok(Number.isInteger(failureState.deferredMints[0].attempts) && failureState.deferredMints[0].attempts >= 1 && failureState.deferredMints[0].attempts <= 100);
      assert.ok(failureState.deferredMints[0].retryAt >= Date.now() + scenario.minimumDelay - 1000);
      assert.equal(failureState.lastScanReport[0].status, scenario.status);
      workerContext.getDexJson = scanGetDexJson;
      workerContext.inspectMint = scanInspectMint;
    }

    // A resolved negative result with incomplete evidence must be deferred,
    // not permanently scanned; a later complete result must be re-inspected.
    const incompleteEnvironment = makeEnvironment();
    const incompleteEnabled = await incompleteEnvironment.paperState.fetch(new Request("https://paper-state.internal/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "automation", settings: { enabled: true } })
    }));
    assert.equal(incompleteEnabled.status, 200);
    // Legacy state may already contain a scanned marker from the old bounded
    // holder-sample implementation. Preserve it, but trust only the new
    // additive verifiedScannedMints list; no persisted state is migrated.
    const legacyStateResponse = await incompleteEnvironment.paperState.fetch(new Request("https://paper-state.internal/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "get" })
    }));
    const legacyState = (await legacyStateResponse.json()).state;
    const seededLegacyState = await incompleteEnvironment.paperState.fetch(new Request("https://paper-state.internal/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        operation: "compare-and-set",
        expectedRevision: 1,
        state: {
          ...legacyState,
          scannedMints: [mints[0]],
          lastScanReport: [{
            mint: mints[0], status: "deferred", reasons: ["legacy incomplete holder sample"],
            holderSnapshot: {
              source: "getTokenLargestAccounts", commitment: "finalized", slot: 987654320,
              sampleTokenAccounts: 20, sampledUniqueOwners: 17, complete: false
            }
          }]
        }
      })
    }));
    assert.equal(seededLegacyState.status, 200);
    workerContext.getDexJson = async url => {
      assert.ok(url.endsWith("/token-profiles/latest/v1"));
      return [{ chainId: "solana", tokenAddress: mints[0] }];
    };
    let evidenceCalls = 0;
    workerContext.inspectMint = async () => {
      evidenceCalls++;
      if (evidenceCalls === 1) {
        return {
        ok: false,
        complete: false,
        reasons: ["Holder census incomplete"],
        holderSnapshot: {
          source: "getTokenLargestAccounts",
          commitment: "finalized",
          slot: 987654321,
          sampleTokenAccounts: 20,
          sampledUniqueOwners: 17,
          complete: false
        }
      };
      }
      return {
        ok: false,
        complete: true,
        price: 1,
        reasons: ["Risk threshold rejected"],
        holderSnapshot: {
          source: "getProgramAccounts",
          commitment: "finalized",
          slot: 987654321,
          tokenAccounts: 100,
          uniqueOwners: 100,
          totalSupplyAmount: "10000",
          accountedAmount: "10000",
          largestHolderAmount: "100",
          topTenHolderAmount: "1000",
          largestHolderBps: 100,
          topTenHolderBps: 1000,
          largestOver30Percent: false,
          topTenOver50Percent: false,
          complete: true
        }
      };
    };
    async function runIncompleteCycle() {
      let pending;
      worker.scheduled({}, incompleteEnvironment.env, { waitUntil: promise => { pending = promise; } });
      assert.ok(pending);
      await pending;
    }
    await runIncompleteCycle();
    let incompleteStateResponse = await incompleteEnvironment.paperState.fetch(new Request("https://paper-state.internal/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "get" })
    }));
    let incompleteState = (await incompleteStateResponse.json()).state;
    assert.equal(evidenceCalls, 1);
    assert.equal(incompleteState.trades.length, 0);
    assert.equal(incompleteState.scannedMints.includes(mints[0]), true,
      "legacy scanned marker is preserved but incomplete evidence must not make it trusted");
    assert.equal(incompleteState.verifiedScannedMints.includes(mints[0]), false);
    assert.equal(incompleteState.deferredMints.length, 1);
    assert.equal(incompleteState.deferredMints[0].failureClass, "evidence-unavailable");
    assert.deepEqual(incompleteState.lastScanReport[0].holderSnapshot, {
      source: "getTokenLargestAccounts",
      commitment: "finalized",
      slot: 987654321,
      sampleTokenAccounts: 20,
      sampledUniqueOwners: 17,
      complete: false
    });

    const originalWorkerDate = workerContext.Date;
    let simulatedWorkerNow = Date.now();
    workerContext.Date = class extends Date {
      static now() { return simulatedWorkerNow; }
    };
    try {
      const retryAt = incompleteState.deferredMints[0].retryAt;
      simulatedWorkerNow = retryAt + 1;
      await runIncompleteCycle();
    } finally {
      if (originalWorkerDate === undefined) delete workerContext.Date;
      else workerContext.Date = originalWorkerDate;
    }
    incompleteStateResponse = await incompleteEnvironment.paperState.fetch(new Request("https://paper-state.internal/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "get" })
    }));
    incompleteState = (await incompleteStateResponse.json()).state;
    assert.equal(evidenceCalls, 2);
    assert.equal(incompleteState.trades.length, 0,
      "a complete but risk-rejected token must not create a paper trade");
    assert.equal(incompleteState.balance, 100);
    assert.equal(incompleteState.scannedMints.includes(mints[0]), true);
    assert.equal(incompleteState.verifiedScannedMints.includes(mints[0]), true,
      "only complete finalized census evidence may create a trusted scan marker");
    assert.equal(incompleteState.deferredMints.length, 0);

    // Once complete evidence is persisted, later cycles can safely skip the
    // rejected mint even after lastScanReport is replaced by an empty report.
    await runIncompleteCycle();
    assert.equal(evidenceCalls, 2);
    incompleteStateResponse = await incompleteEnvironment.paperState.fetch(new Request("https://paper-state.internal/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "get" })
    }));
    incompleteState = (await incompleteStateResponse.json()).state;
    assert.equal(incompleteState.verifiedScannedMints.includes(mints[0]), true);
  } finally {
    workerContext.getDexJson = originalGetDexJson;
    workerContext.inspectMint = originalInspectMint;
  }
});

test("Worker rejects login CSRF requests without same-origin signals", async () => {
  const { env } = makeEnvironment();
  const request = headers => worker.fetch(new Request("https://bot.example/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ password: LOGIN_PASSWORD })
  }), env);

  const missingSignals = await request({});
  assert.equal(missingSignals.status, 403);

  const crossOrigin = await request({
    Origin: "https://attacker.example",
    "Sec-Fetch-Site": "cross-site"
  });
  assert.equal(crossOrigin.status, 403);

  const conflictingFetchMetadata = await request({
    Origin: "https://bot.example",
    "Sec-Fetch-Site": "cross-site"
  });
  assert.equal(conflictingFetchMetadata.status, 403);

  const sameOrigin = await request({
    Origin: "https://bot.example",
    "Sec-Fetch-Site": "same-origin"
  });
  assert.equal(sameOrigin.status, 200);
});

test("Worker login fails closed when persisted authentication rate-limit state is malformed", async () => {
  const { env, guard } = makeEnvironment();
  guard.ctx.storage.values.set("auth_guard_state", {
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

  const response = await post("/api/login", { password: LOGIN_PASSWORD }, env, {
    "CF-Connecting-IP": "203.0.113.199"
  });
  assert.equal(response.status, 429);
  assert.match((await response.json()).error, /١٥ خولەک/);
  const state = guard.ctx.storage.values.get("auth_guard_state");
  assert.equal(state.failureStateInvalidUntil > Date.now(), true);
});

test("Worker refuses oversized configured AuthGuard credentials before internal dispatch", async () => {
  const { env } = makeEnvironment();
  env.AUTH_GUARD_INTERNAL_TOKEN = "x".repeat(257);

  const response = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: "خزمەتگوزاری چوونەژوورەوە ئامادە نییە"
  });
});

test("Worker rejects otherwise valid sessions when AuthGuard session generation is corrupted", async () => {
  const { env, guard } = makeEnvironment();
  const token = "123e4567-e89b-42d3-a456-426614174000";
  await env.BOT_STATE.put("session:" + token, JSON.stringify({
    expiresAt: Date.now() + 60_000,
    authGeneration: 0
  }));
  guard.ctx.storage.values.set("auth_guard_state", {
    initialized: true,
    sessionGeneration: "0",
    backupHash: null,
    lastTotpCounter: -1,
    failures: {},
    challenges: {},
    totpEnabled: false,
    totpSecret: null,
    pendingTotpSecret: null,
    pendingTotpAt: null
  });

  const response = await get("/api/profile", env, token);
  assert.equal(response.status, 401);
});

test("Worker does not issue password-only sessions when persisted MFA flags are malformed", async () => {
  const { env, guard } = makeEnvironment();
  guard.ctx.storage.values.set("auth_guard_state", {
    initialized: true,
    sessionGeneration: 0,
    backupHash: null,
    lastTotpCounter: -1,
    failures: {},
    challenges: {},
    totpEnabled: "false",
    totpSecret: null,
    pendingTotpSecret: null,
    pendingTotpAt: null
  });

  const response = await post("/api/login", { password: LOGIN_PASSWORD }, env);
  assert.equal(response.status, 503);
  assert.equal([...env.BOT_STATE.values.keys()].some(key => key.startsWith("session:")), false);
});


test("persists a reconciled full holder census snapshot through PaperTradingState sanitization", async () => {
  const storage = new TransactionalStorage();
  storage.values.set("paper_state_v1", {
    state: {
      balance: 100, trades: [], autoEnabled: false, paused: false,
      scannedMints: [], deferredMints: [], lastRunAt: null,
      lastMessage: "test", lastScanReport: [], updatedAt: null
    },
    revision: 0,
    migrationOpen: false,
    migrationMarkerPending: false,
    recentOperations: []
  });
  const durableObject = new PaperTradingState(
    { storage },
    { BOT_STATE: { async get() { return "complete"; }, async put() {} } }
  );
  const holderSnapshot = {
    source: "getProgramAccounts",
    commitment: "finalized",
    slot: 123456,
    tokenAccounts: 42,
    uniqueOwners: 37,
    totalSupplyAmount: "1000000",
    accountedAmount: "1000000",
    largestHolderAmount: "300001",
    topTenHolderAmount: "1000000",
    largestHolderBps: 3000,
    topTenHolderBps: 10000,
    largestOver30Percent: true,
    topTenOver50Percent: true,
    complete: true
  };
  const invalidHolderSnapshot = { ...holderSnapshot, largestOver30Percent: false };
  const update = await durableObject.fetch(new Request("https://paper-state.internal/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      operation: "compare-and-set",
      expectedRevision: 0,
      state: {
        balance: 100, trades: [], autoEnabled: false, paused: false,
        scannedMints: [], deferredMints: [], lastRunAt: null, lastMessage: "test",
        lastScanReport: [
          { mint: "mint-1", status: "verified", reasons: [], holderSnapshot },
          { mint: "mint-2", status: "verified", reasons: [], holderSnapshot: invalidHolderSnapshot }
        ],
        updatedAt: null
      }
    })
  }));
  assert.equal(update.status, 200);
  const saved = await update.json();
  assert.deepEqual(saved.state.lastScanReport[0].holderSnapshot, holderSnapshot);
  assert.equal(saved.state.lastScanReport[1].holderSnapshot, null,
    "out-of-range holder concentration metrics must be discarded");
});
