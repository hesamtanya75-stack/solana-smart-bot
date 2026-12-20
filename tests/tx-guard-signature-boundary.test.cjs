"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { guardJupiterTransaction } = require("../tx-guard.js");

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function decodeBase58(value) {
  let n = 0n;
  for (const ch of value) {
    const digit = ALPHABET.indexOf(ch);
    if (digit < 0) throw new Error("bad base58 fixture");
    n = n * 58n + BigInt(digit);
  }
  const body = [];
  while (n > 0n) { body.unshift(Number(n & 255n)); n >>= 8n; }
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros++;
  return Uint8Array.from([...new Array(zeros).fill(0), ...body]);
}
function shortVec(n) {
  const out = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
}
function concat(...parts) {
  return Uint8Array.from(parts.flatMap(p => Array.from(p)));
}

const wallet = "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy";
const system = "11111111111111111111111111111111";
const config = {
  walletPublicKey: wallet,
  systemProgramId: system,
  allowedProgramIds: [system],
  expectedSwapAccounts: []
};

function transaction({ signatureByte = 0, header = [1, 0, 1] } = {}) {
  const signatures = new Uint8Array(64);
  signatures[0] = signatureByte;
  const message = concat(
    Uint8Array.from(header),
    Uint8Array.from(shortVec(2)),
    decodeBase58(wallet),
    decodeBase58(system),
    new Uint8Array(32),
    Uint8Array.from([0]) // no instructions
  );
  const bytes = concat(Uint8Array.from([1]), signatures, message);
  return Buffer.from(bytes).toString("base64");
}

test("accepts a structurally valid unsigned legacy transaction", () => {
  assert.deepEqual(
    guardJupiterTransaction({ transactionBase64: transaction(), config }),
    { ok: true, reason: "ok" }
  );
});

test("rejects a transaction with any pre-existing signature byte", () => {
  const result = guardJupiterTransaction({
    transactionBase64: transaction({ signatureByte: 1 }),
    config
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /signature slots must be empty/);
});

test("rejects a readonly fee payer", () => {
  const result = guardJupiterTransaction({
    transactionBase64: transaction({ header: [1, 1, 1] }),
    config
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /signature header is inconsistent/);
});

test("rejects an impossible readonly unsigned account count", () => {
  const result = guardJupiterTransaction({
    transactionBase64: transaction({ header: [1, 0, 2] }),
    config
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /readonly unsigned account count/);
});

const { signGuardedTransaction } = require("../tx-guard-signing-boundary.js");

test("invokes the injected signer only after the transaction passes the guard", async () => {
  let calls = 0;
  const result = await signGuardedTransaction({
    transactionBase64: transaction(),
    config,
    signer: async payload => { calls++; return payload + "signed"; }
  });
  assert.equal(calls, 1);
  assert.equal(result.signedTransactionBase64, transaction() + "signed");
  assert.equal(result.guard.ok, true);
});

test("never invokes the signer when the transaction is rejected", async () => {
  let calls = 0;
  await assert.rejects(
    signGuardedTransaction({
      transactionBase64: transaction({ signatureByte: 1 }),
      config,
      signer: async payload => { calls++; return payload; }
    }),
    /transaction rejected before signing/
  );
  assert.equal(calls, 0);
});

test("requires an explicitly injected signer", async () => {
  await assert.rejects(
    signGuardedTransaction({ transactionBase64: transaction(), config }),
    /signer function must be explicitly provided/
  );
});

test("rejects an empty result from the injected signer", async () => {
  await assert.rejects(
    signGuardedTransaction({
      transactionBase64: transaction(),
      config,
      signer: async () => ""
    }),
    /signer returned an invalid transaction payload/
  );
});
