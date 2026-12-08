import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto, generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { WalletOwnershipChallengeLedger } from "../wallet-ownership-challenge-ledger.js";

const SECRET = "wallet-ownership-challenge-test-secret-at-least-32-bytes";
const SESSION = "a".repeat(64);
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
function mockStorage() {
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
function fixture() {
  const pair = generateKeyPairSync("ed25519");
  const der = pair.publicKey.export({ format: "der", type: "spki" });
  const owner = encodeBase58(new Uint8Array(der.subarray(der.length - 32)));
  const clock = { value: Date.UTC(2026, 11, 8, 12) };
  const storage = mockStorage();
  const ledger = new WalletOwnershipChallengeLedger(storage, {
    integritySecret: SECRET, domain: "bot.example.com",
    now: () => clock.value, cryptoImpl: webcrypto
  });
  return { pair, owner, clock, storage, ledger };
}
async function signedChallenge(ledger, owner, privateKey) {
  const issued = await ledger.issue(owner, SESSION);
  assert.equal(issued.ok, true);
  const signature = encodeBase58(new Uint8Array(nodeSign(
    null, Buffer.from(issued.message, "utf8"), privateKey
  )));
  return { issued, signature };
}

test("issues a random server challenge and consumes a valid wallet proof once", async () => {
  const fx = fixture();
  const { issued, signature } = await signedChallenge(fx.ledger, fx.owner, fx.pair.privateKey);
  assert.equal(issued.challenge.status, "pending");
  assert.equal(issued.transactionAuthorization, false);
  const wrongSession = await fx.ledger.verifyAndConsume({
    owner: fx.owner, challengeId: issued.challenge.challengeId,
    message: issued.message, signature, sessionBinding: "b".repeat(64)
  });
  assert.equal(wrongSession.ok, false);
  const result = await fx.ledger.verifyAndConsume({
    owner: fx.owner, challengeId: issued.challenge.challengeId,
    message: issued.message, signature, sessionBinding: SESSION
  });
  assert.equal(result.ok, true);
  assert.equal(result.consumed, true);
  assert.equal(result.proof.signingOrSubmission, false);
  const otherSession = await fx.ledger.getVerifiedWallet(fx.owner, "b".repeat(64));
  assert.equal(otherSession.ok, true);
  assert.equal(otherSession.verified, false);
  const status = await fx.ledger.getVerifiedWallet(fx.owner, SESSION);
  assert.equal(status.ok, true);
  assert.equal(status.verified, true);
  assert.equal(status.ownership.transactionAuthorization, false);
  fx.clock.value += 10 * 60 * 1000;
  assert.equal((await fx.ledger.getVerifiedWallet(fx.owner, "b".repeat(64))).verified, false);
  const replay = await fx.ledger.verifyAndConsume({
    owner: fx.owner, challengeId: issued.challenge.challengeId,
    message: issued.message, signature, sessionBinding: SESSION
  });
  assert.equal(replay.ok, false);
});

test("concurrent replay attempts allow exactly one successful consumption", async () => {
  const fx = fixture();
  const { issued, signature } = await signedChallenge(fx.ledger, fx.owner, fx.pair.privateKey);
  const input = {
    owner: fx.owner, challengeId: issued.challenge.challengeId,
    message: issued.message, signature, sessionBinding: SESSION
  };
  const results = await Promise.all([
    fx.ledger.verifyAndConsume(input), fx.ledger.verifyAndConsume(input)
  ]);
  assert.equal(results.filter(result => result.ok).length, 1);
});

test("rejects wrong wallet, wrong signature, changed message, and unknown challenge", async () => {
  const fx = fixture();
  const { issued, signature } = await signedChallenge(fx.ledger, fx.owner, fx.pair.privateKey);
  const wrongWallet = encodeBase58(new Uint8Array(32).fill(7));
  assert.equal((await fx.ledger.verifyAndConsume({
    owner: wrongWallet, challengeId: issued.challenge.challengeId,
    message: issued.message, signature, sessionBinding: SESSION
  })).ok, false);
  assert.equal((await fx.ledger.verifyAndConsume({
    owner: fx.owner, challengeId: issued.challenge.challengeId,
    message: issued.message + "tampered", signature, sessionBinding: SESSION
  })).ok, false);
  assert.equal((await fx.ledger.verifyAndConsume({
    owner: fx.owner, challengeId: "123e4567-e89b-42d3-a456-426614174000",
    message: issued.message, signature, sessionBinding: SESSION
  })).ok, false);
});

test("expired challenges fail closed and remain unconsumed", async () => {
  const fx = fixture();
  const { issued, signature } = await signedChallenge(fx.ledger, fx.owner, fx.pair.privateKey);
  fx.clock.value += 5 * 60 * 1000;
  const result = await fx.ledger.verifyAndConsume({
    owner: fx.owner, challengeId: issued.challenge.challengeId,
    message: issued.message, signature, sessionBinding: SESSION
  });
  assert.equal(result.ok, false);
  assert.equal(fx.storage.values.get("wallet-ownership-challenge:v1:" + issued.challenge.challengeId).status, "pending");
});

test("tampered persisted challenge fails closed without mutation", async () => {
  const fx = fixture();
  const { issued } = await signedChallenge(fx.ledger, fx.owner, fx.pair.privateKey);
  const key = "wallet-ownership-challenge:v1:" + issued.challenge.challengeId;
  const stored = fx.storage.values.get(key);
  fx.storage.values.set(key, { ...stored, owner: encodeBase58(new Uint8Array(32).fill(9)) });
  const before = fx.storage.values.get(key);
  const result = await fx.ledger.verifyAndConsume({
    owner: fx.owner, challengeId: issued.challenge.challengeId,
    message: issued.message, signature: "invalid", sessionBinding: SESSION
  });
  assert.equal(result.ok, false);
  assert.deepEqual(fx.storage.values.get(key), before);
});

test("rejects missing integrity secret, storage, and domain configuration", async () => {
  assert.throws(() => new WalletOwnershipChallengeLedger(null, { integritySecret: SECRET }));
  assert.throws(() => new WalletOwnershipChallengeLedger(mockStorage(), { integritySecret: "short" }));
  const result = await new WalletOwnershipChallengeLedger(mockStorage(), {
    integritySecret: SECRET, domain: undefined, cryptoImpl: webcrypto
  }).issue("11111111111111111111111111111111");
  assert.equal(result.ok, false);
});
