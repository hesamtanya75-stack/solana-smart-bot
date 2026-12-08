import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto, generateKeyPairSync, sign as nodeSign } from "node:crypto";
import {
  buildWalletOwnershipMessage,
  verifyWalletOwnershipProof
} from "../solana-wallet-ownership-proof.js";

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
  for (const byte of bytes) {
    if (byte !== 0) break;
    encoded = "1" + encoded;
  }
  return encoded || "1";
}
function fixture(now = Date.UTC(2026, 11, 8, 12)) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" });
  const rawPublicKey = new Uint8Array(der.subarray(der.length - 32));
  const owner = encodeBase58(rawPublicKey);
  const challenge = {
    challengeId: "123e4567-e89b-42d3-a456-426614174000",
    owner,
    sessionBinding: "a".repeat(64),
    nonce: "A".repeat(43),
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 5 * 60 * 1000).toISOString(),
    status: "pending"
  };
  const message = buildWalletOwnershipMessage({ domain: "bot.example.com", challenge });
  const signature = encodeBase58(new Uint8Array(nodeSign(null, Buffer.from(message, "utf8"), privateKey)));
  return { now, owner, challenge, message, signature };
}
const verify = input => verifyWalletOwnershipProof({
  domain: "bot.example.com", subtle: webcrypto.subtle, ...input
});

test("verifies a valid Ed25519 signature over the exact wallet challenge", async () => {
  const fx = fixture();
  const result = await verify(fx);
  assert.equal(result.ok, true);
  assert.equal(result.owner, fx.owner);
  assert.equal(result.challengeId, fx.challenge.challengeId);
  assert.equal(result.transactionAuthorization, false);
  assert.equal(result.signingOrSubmission, false);
});

test("rejects a signature from a different wallet", async () => {
  const fx = fixture();
  const other = generateKeyPairSync("ed25519");
  const signature = encodeBase58(new Uint8Array(nodeSign(null, Buffer.from(fx.message), other.privateKey)));
  const result = await verify({ ...fx, signature });
  assert.equal(result.ok, false);
  assert.match(result.reason, /invalid/);
});

test("rejects changed message, altered nonce, and altered domain", async () => {
  const fx = fixture();
  assert.equal((await verify({ ...fx, message: fx.message + "\nextra" })).ok, false);
  const altered = { ...fx.challenge, nonce: "B".repeat(43) };
  assert.equal((await verify({ ...fx, challenge: altered })).ok, false);
  assert.equal((await verify({ ...fx, domain: "evil.example.com" })).ok, false);
});

test("rejects expired, future-issued, consumed, and overlong challenges", async () => {
  const fx = fixture();
  assert.equal((await verify({ ...fx, now: Date.parse(fx.challenge.expiresAt) })).ok, false);
  const future = { ...fx.challenge, issuedAt: new Date(fx.now + 60_000).toISOString() };
  assert.equal((await verify({ ...fx, challenge: future })).ok, false);
  const consumed = { ...fx.challenge, status: "consumed" };
  assert.equal((await verify({ ...fx, challenge: consumed })).ok, false);
  const long = { ...fx.challenge, expiresAt: new Date(fx.now + 6 * 60_000).toISOString() };
  assert.equal((await verify({ ...fx, challenge: long })).ok, false);
});

test("rejects malformed public keys, signatures, challenge fields, and missing WebCrypto", async () => {
  const fx = fixture();
  assert.equal((await verify({ ...fx, owner: "not-a-wallet" })).ok, false);
  assert.equal((await verify({ ...fx, signature: "bad" })).ok, false);
  assert.equal((await verify({ ...fx, challenge: { ...fx.challenge, unexpected: true } })).ok, false);
  assert.equal((await verify({ ...fx, subtle: null })).ok, false);
});

test("challenge message explicitly disclaims transaction authorization", () => {
  const fx = fixture();
  assert.match(fx.message, /does not authorize transactions/);
});
