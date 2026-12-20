"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPrivateKey, createPublicKey, sign: ed25519Sign } = require("node:crypto");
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

const testSeed = Buffer.alloc(32, 7);
const testPrivateKey = createPrivateKey({
  key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), testSeed]),
  format: "der",
  type: "pkcs8"
});
const testPublicKeyDer = createPublicKey(testPrivateKey).export({ format: "der", type: "spki" });
const wallet = encodeBase58(new Uint8Array(testPublicKeyDer.subarray(-32)));
const system = "11111111111111111111111111111111";

function mockSigned(payload, { mutateMessage = false, emptySignature = false, invalidSignature = false } = {}) {
  const bytes = Buffer.from(payload, "base64");
  const messageOffset = 65; // one compact-u16 signature count + one 64-byte signature
  if (!emptySignature) {
    const signature = ed25519Sign(null, bytes.subarray(messageOffset), testPrivateKey);
    signature.copy(bytes, 1);
    if (invalidSignature) bytes[1] ^= 1;
  }
  if (mutateMessage) bytes[bytes.length - 1] ^= 1;
  return bytes.toString("base64");
}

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
    guardJupiterTransaction({ transactionBase64: systemTransferTransaction(), config: { ...config, expectedSwapAccounts: [destination] } }),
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
  assert.match(result.reason, /transaction must require only/);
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
    transactionBase64: systemTransferTransaction(),
    config: { ...config, expectedSwapAccounts: [destination] },
    signer: async payload => { calls++; return mockSigned(payload); }
  });
  assert.equal(calls, 1);
  assert.equal(result.signedTransactionBase64, mockSigned(systemTransferTransaction()));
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

test("uses an immutable wallet policy snapshot across the async signer boundary", async () => {
  const mutableConfig = { ...config, expectedSwapAccounts: [destination] };
  const result = await signGuardedTransaction({
    transactionBase64: systemTransferTransaction(),
    config: mutableConfig,
    signer: async payload => {
      // Simulate caller-owned policy mutation while signing is in flight.
      mutableConfig.walletPublicKey = system;
      return mockSigned(payload);
    }
  });
  assert.equal(result.guard.ok, true);
  assert.equal(mutableConfig.walletPublicKey, system);
});

test("rejects an empty result from the injected signer", async () => {
  await assert.rejects(
    signGuardedTransaction({
      transactionBase64: systemTransferTransaction(),
      config: { ...config, expectedSwapAccounts: [destination] },
      signer: async () => ""
    }),
    /signer returned an invalid transaction payload/
  );
});

function encodeBase58(bytes) {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  let n = 0n;
  for (const byte of bytes) n = (n << 8n) + BigInt(byte);
  let encoded = "";
  while (n > 0n) {
    const digit = Number(n % 58n);
    encoded = ALPHABET[digit] + encoded;
    n /= 58n;
  }
  return "1".repeat(zeros) + encoded;
}
const destination = encodeBase58(new Uint8Array(32).fill(7));

function systemTransferTransaction({ readonlyUnsigned = 1, sourceIndex = 0 } = {}) {
  const data = Uint8Array.from([2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
  const instruction = concat(
    Uint8Array.from([2]), // System Program is static key index 2
    Uint8Array.from(shortVec(2)),
    Uint8Array.from([sourceIndex, sourceIndex === 0 ? 1 : 0]), // source, destination
    Uint8Array.from(shortVec(data.length)),
    data
  );
  const message = concat(
    Uint8Array.from([1, 0, readonlyUnsigned]), // wallet + writable destination; readonly System Program
    Uint8Array.from(shortVec(3)),
    decodeBase58(wallet),
    decodeBase58(destination),
    decodeBase58(system),
    new Uint8Array(32),
    Uint8Array.from(shortVec(1)),
    instruction
  );
  return Buffer.from(concat(Uint8Array.from([1]), new Uint8Array(64), message)).toString("base64");
}

test("requires exactly one signer for the dedicated wallet", () => {
  const result = guardJupiterTransaction({
    transactionBase64: transaction({ header: [2, 0, 1] }),
    config
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /only the dedicated writable fee-payer signature/);
});

test("rejects a System Program transfer destination not pinned in account allowlist", () => {
  const result = guardJupiterTransaction({
    transactionBase64: systemTransferTransaction(),
    config
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /outside the configured account allowlist/);
});

test("accepts a System Program transfer only when destination is pinned", () => {
  const result = guardJupiterTransaction({
    transactionBase64: systemTransferTransaction(),
    config: { ...config, expectedSwapAccounts: [destination] }
  });
  assert.deepEqual(result, { ok: true, reason: "ok" });
});

test("rejects a System Program instruction when the program is not allowlisted", () => {
  const result = guardJupiterTransaction({
    transactionBase64: systemTransferTransaction(),
    config: { ...config, allowedProgramIds: [destination], expectedSwapAccounts: [destination] }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /unknown program is not in the configured allowlist/);
});

test("rejects a transaction with no instructions", () => {
  const result = guardJupiterTransaction({ transactionBase64: transaction(), config });
  assert.equal(result.ok, false);
  assert.match(result.reason, /at least one instruction/);
});

test("never invokes the injected signer for a V0 message while V0 remains disabled", async () => {
  let calls = 0;
  const versioned = Buffer.from(concat(
    Uint8Array.from([1]),
    new Uint8Array(64),
    Uint8Array.from([0x80])
  )).toString("base64");
  await assert.rejects(
    signGuardedTransaction({
      transactionBase64: versioned,
      config,
      signer: async payload => { calls++; return payload; }
    }),
    /transaction rejected before signing: versioned transactions are disabled/
  );
  assert.equal(calls, 0);
});

test("fails closed on v0 messages until verified ALT snapshot validation exists", () => {
  const versioned = Buffer.from(concat(
    Uint8Array.from([1]),
    new Uint8Array(64),
    Uint8Array.from([0x80])
  )).toString("base64");
  const result = guardJupiterTransaction({ transactionBase64: versioned, config });
  assert.equal(result.ok, false);
  assert.match(result.reason, /disabled until verified ALT snapshot validation/);
});

test("rejects a SOL transfer whose destination is readonly", () => {
  const result = guardJupiterTransaction({
    transactionBase64: systemTransferTransaction({ readonlyUnsigned: 2 }),
    config: { ...config, expectedSwapAccounts: [destination] }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /source and destination must be writable/);
});

test("rejects a System Program transfer funded by an account other than the configured wallet", () => {
  const result = guardJupiterTransaction({
    transactionBase64: systemTransferTransaction({ sourceIndex: 1 }),
    config: { ...config, expectedSwapAccounts: [destination] }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /source must be the configured wallet/);
});

test("rejects signer output that changes the guarded transaction message", async () => {
  await assert.rejects(
    signGuardedTransaction({
      transactionBase64: systemTransferTransaction(),
      config: { ...config, expectedSwapAccounts: [destination] },
      signer: async payload => mockSigned(payload, { mutateMessage: true })
    }),
    /signer changed the transaction message/
  );
});

test("rejects signer output with an all-zero signature slot", async () => {
  await assert.rejects(
    signGuardedTransaction({
      transactionBase64: systemTransferTransaction(),
      config: { ...config, expectedSwapAccounts: [destination] },
      signer: async payload => mockSigned(payload, { emptySignature: true })
    }),
    /signer returned an empty signature/
  );
});

test("rejects an instruction program account marked writable", () => {
  const result = guardJupiterTransaction({
    transactionBase64: systemTransferTransaction({ readonlyUnsigned: 0 }),
    config: { ...config, expectedSwapAccounts: [destination] }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /instruction program account must be readonly/);
});

test("rejects non-canonical compact-u16 signature count encoding", () => {
  const valid = Buffer.from(transaction());
  const nonCanonical = Buffer.concat([Buffer.from([0x81, 0x00]), valid.subarray(1)]);
  const result = guardJupiterTransaction({
    transactionBase64: nonCanonical.toString("base64"),
    config
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /non-canonical compact length/);
});

test("Ed25519 verifier rejects non-canonical compact signature-count encoding", async () => {
  const valid = Buffer.from(mockSigned(systemTransferTransaction()), "base64");
  const overlong = Buffer.concat([
    Buffer.from([0x81, 0x00]),
    valid.subarray(1)
  ]);
  await assert.rejects(
    require("../tx-guard-signing-boundary.js").assertEd25519Signature(
      overlong.toString("base64"),
      wallet
    ),
    /non-canonical signature count/
  );
});

test("rejects a nonzero but cryptographically invalid Ed25519 signature", async () => {
  await assert.rejects(
    signGuardedTransaction({
      transactionBase64: systemTransferTransaction(),
      config: { ...config, expectedSwapAccounts: [destination] },
      signer: async payload => mockSigned(payload, { invalidSignature: true })
    }),
    /Ed25519 signature verification failed/
  );
});
