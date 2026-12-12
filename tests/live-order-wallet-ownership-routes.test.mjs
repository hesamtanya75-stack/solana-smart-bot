import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto, generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { LiveOrderLedgerObject } from "../live-order-ledger-object.js";

const SECRET = "wallet-ownership-object-route-secret-at-least-32-bytes";
const SESSION = "c".repeat(64);
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function encodeBase58(bytes) {
  let number = 0n;
  for (const byte of bytes) number = number * 256n + BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    const digit = Number(number % 58n);
    number /= 58n;
    encoded = BASE58[digit] + encoded;
  }
  for (const byte of bytes) { if (byte !== 0) break; encoded = "1" + encoded; }
  return encoded || "1";
}
function storage() {
  const values = new Map();
  let tail = Promise.resolve();
  return {
    values,
    async transaction(fn) {
      const previous = tail;
      let unlock;
      tail = new Promise(resolve => { unlock = resolve; });
      await previous;
      const writes = new Map();
      try {
        const result = await fn({
          get: async key => writes.has(key) ? writes.get(key) : values.get(key),
          put: async (key, value) => writes.set(key, value)
        });
        for (const [key, value] of writes) values.set(key, value);
        return result;
      } finally { unlock(); }
    }
  };
}
function request(path, body, headers = {}) {
  return new Request("https://ledger.internal" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body)
  });
}
function makeObject(env = {}) {
  return new LiveOrderLedgerObject({ storage: storage() }, {
    LIVE_ORDER_EVIDENCE_HMAC_SECRET: SECRET,
    WALLET_OWNERSHIP_DOMAIN: "bot.example.com",
    ...env
  });
}

test("internal Durable Object routes issue and atomically consume wallet ownership proof", async () => {
  const pair = generateKeyPairSync("ed25519");
  const der = pair.publicKey.export({ format: "der", type: "spki" });
  const owner = encodeBase58(new Uint8Array(der.subarray(der.length - 32)));
  const object = makeObject();
  const issueResponse = await object.fetch(request("/wallet-ownership-issue", { owner, sessionBinding: SESSION }));
  const issued = await issueResponse.json();
  assert.equal(issueResponse.status, 200);
  assert.equal(issued.ok, true);
  assert.match(issued.message, /does not authorize transactions/);
  const signature = encodeBase58(new Uint8Array(nodeSign(
    null, Buffer.from(issued.message, "utf8"), pair.privateKey
  )));
  const body = {
    owner, challengeId: issued.challenge.challengeId,
    message: issued.message, signature, sessionBinding: SESSION
  };
  const verifyResponse = await object.fetch(request("/wallet-ownership-verify", body));
  const verified = await verifyResponse.json();
  assert.equal(verifyResponse.status, 200);
  assert.equal(verified.ok, true);
  assert.equal(verified.consumed, true);
  assert.equal(verified.proof.transactionAuthorization, false);
  const statusResponse = await object.fetch(request("/wallet-ownership-status", { owner, sessionBinding: SESSION }));
  const status = await statusResponse.json();
  assert.equal(statusResponse.status, 200);
  assert.equal(status.verified, true);
  const replayResponse = await object.fetch(request("/wallet-ownership-verify", body));
  assert.equal(replayResponse.status, 400);
});

test("internal wallet ownership routes reject unexpected fields and unconfigured domain", async () => {
  const object = makeObject();
  const extra = await object.fetch(request("/wallet-ownership-issue", {
    owner: "11111111111111111111111111111111", sessionBinding: SESSION, privateKey: "must-not-be-accepted"
  }));
  assert.equal(extra.status, 400);
  const unconfigured = makeObject({ WALLET_OWNERSHIP_DOMAIN: undefined });
  const failed = await unconfigured.fetch(request("/wallet-ownership-issue", {
    owner: "11111111111111111111111111111111"
  }));
  assert.equal(failed.status, 503);
});

test("internal wallet ownership routes enforce bounded JSON and content type", async () => {
  const object = makeObject();
  const wrongType = await object.fetch(request("/wallet-ownership-issue", {
    owner: "11111111111111111111111111111111"
  }, { "Content-Type": "text/plain" }));
  assert.equal(wrongType.status, 415);
  const oversized = await object.fetch(request("/wallet-ownership-issue", {
    owner: "1".repeat(300)
  }));
  assert.equal(oversized.status, 413);
});
