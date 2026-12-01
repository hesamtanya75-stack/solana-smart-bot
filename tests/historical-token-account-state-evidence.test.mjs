import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { validateHistoricalTokenAccountStateEvidence } from "../historical-token-account-state-evidence.mjs";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
function encodeBase58(bytes) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const byte of bytes) number = number * 256n + BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    encoded = alphabet[Number(number % 58n)] + encoded;
    number /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    encoded = "1" + encoded;
  }
  return encoded;
}
const SIGNATURE = "1".repeat(64);
const BLOCKHASH = encodeBase58(new Uint8Array(32).fill(5));
const ROOT_BLOCKHASH = encodeBase58(new Uint8Array(32).fill(6));
const SOURCE = encodeBase58(Uint8Array.from({ length: 32 }, (_, index) => index + 1));
const DESTINATION = encodeBase58(Uint8Array.from({ length: 32 }, (_, index) => 255 - index));

function state(dataHex, lamports = 2039280) {
  return {
    ownerProgramId: TOKEN_PROGRAM,
    lamports,
    executable: false,
    rentEpoch: 0,
    dataHex,
    sha256: createHash("sha256").update(Buffer.from(dataHex, "hex")).digest("hex")
  };
}

function fixture() {
  const unchanged = state("01020304");
  return {
    schema: "solana-historical-token-account-state-evidence/v1",
    transaction: {
      signature: SIGNATURE,
      slot: 900,
      transactionIndex: 7,
      blockhash: BLOCKHASH
    },
    capture: {
      providerId: "geyser-capture-a",
      streamId: "stream-2026-12-01",
      startupSnapshotComplete: true,
      accountUpdatesComplete: true,
      transactionNotificationsComplete: true,
      rootedSlot: 905,
      rootedBlockhash: ROOT_BLOCKHASH,
      gaps: []
    },
    accounts: [
      { pubkey: SOURCE, preState: unchanged, writes: [], postState: unchanged },
      { pubkey: DESTINATION, preState: unchanged, writes: [], postState: unchanged }
    ]
  };
}

test("historical token-account evidence accepts ordered, digest-consistent observation structure without authenticating it", () => {
  const result = validateHistoricalTokenAccountStateEvidence(fixture(), {
    signature: SIGNATURE, slot: 900, transactionIndex: 7
  });
  assert.equal(result.structuralValidation, true);
  assert.equal(result.status, "structurally-valid-unauthenticated");
  assert.equal(result.verified, false);
  assert.equal(result.accountCount, 2);
  assert.ok(result.limitations.includes("capture-attestations-are-untrusted-input"));
});

test("historical token-account evidence binds target signature, slot, and transaction index", () => {
  const evidence = fixture();
  evidence.accounts[0].writes = [{
    slot: 900,
    transactionSignature: SIGNATURE,
    transactionIndex: 7,
    writeVersion: 100,
    state: state("aabbccdd")
  }];
  evidence.accounts[0].postState = state("aabbccdd");
  const result = validateHistoricalTokenAccountStateEvidence(evidence, {
    signature: SIGNATURE, slot: 900, transactionIndex: 7
  });
  assert.equal(result.structuralValidation, true);
  assert.equal(result.verified, false);
  assert.equal(result.transactionSlot, 900);
});

test("historical token-account evidence rejects target transaction binding mismatch", () => {
  const result = validateHistoricalTokenAccountStateEvidence(fixture(), { slot: 901 });
  assert.equal(result.structuralValidation, false);
  assert.equal(result.reason, "target-transaction-binding-mismatch");
});

test("historical token-account evidence rejects capture gaps and missing startup snapshot", () => {
  const gap = fixture();
  gap.capture.gaps = [901];
  assert.equal(validateHistoricalTokenAccountStateEvidence(gap).reason,
    "capture-coverage-or-root-attestation-incomplete");
  const noSnapshot = fixture();
  noSnapshot.capture.startupSnapshotComplete = false;
  assert.equal(validateHistoricalTokenAccountStateEvidence(noSnapshot).reason,
    "capture-coverage-or-root-attestation-incomplete");
});

test("historical token-account evidence rejects out-of-order or foreign-transaction writes", () => {
  const outOfOrder = fixture();
  outOfOrder.accounts[0].writes = [
    { slot: 900, transactionSignature: SIGNATURE, transactionIndex: 7, writeVersion: 102, state: state("aabb") },
    { slot: 900, transactionSignature: SIGNATURE, transactionIndex: 7, writeVersion: 101, state: state("ccdd") }
  ];
  outOfOrder.accounts[0].postState = state("ccdd");
  assert.equal(validateHistoricalTokenAccountStateEvidence(outOfOrder).reason,
    "invalid-or-ambiguous-target-transaction-write");

  const foreign = fixture();
  foreign.accounts[0].writes = [{
    slot: 900, transactionSignature: "2".repeat(64), transactionIndex: 7,
    writeVersion: 101, state: state("aabb")
  }];
  foreign.accounts[0].postState = state("aabb");
  assert.equal(validateHistoricalTokenAccountStateEvidence(foreign).reason,
    "invalid-or-ambiguous-target-transaction-write");
});

test("historical token-account evidence rejects digest tampering, duplicate accounts, and post-state mismatch", () => {
  const tampered = fixture();
  tampered.accounts[0].preState.dataHex = "ffff";
  assert.equal(validateHistoricalTokenAccountStateEvidence(tampered).reason,
    "invalid-or-duplicate-account-state");

  const duplicate = fixture();
  duplicate.accounts[1].pubkey = SOURCE;
  assert.equal(validateHistoricalTokenAccountStateEvidence(duplicate).reason,
    "invalid-or-duplicate-account-state");

  const mismatch = fixture();
  mismatch.accounts[0].writes = [{
    slot: 900, transactionSignature: SIGNATURE, transactionIndex: 7,
    writeVersion: 101, state: state("aabb")
  }];
  assert.equal(validateHistoricalTokenAccountStateEvidence(mismatch).reason,
    "post-state-does-not-match-ordered-transaction-writes");
});

test("historical token-account evidence rejects invalid token program account owners", () => {
  const invalid = fixture();
  invalid.accounts[0].preState.ownerProgramId = "11111111111111111111111111111111";
  assert.equal(validateHistoricalTokenAccountStateEvidence(invalid).reason,
    "invalid-or-duplicate-account-state");
});

test("rejects oversized Base58 transaction identifiers before decoding", () => {
  const evidence = fixture();
  evidence.transaction.signature = "1".repeat(100_000);
  assert.equal(validateHistoricalTokenAccountStateEvidence(evidence).reason,
    "invalid-target-transaction-binding");
});

test("rejects aggregate write volume above the evidence-wide limit", () => {
  const evidence = fixture();
  const unchanged = state("01020304");
  evidence.accounts = Array.from({ length: 5 }, (_, accountIndex) => ({
    pubkey: encodeBase58(new Uint8Array(32).fill(100 + accountIndex)),
    preState: unchanged,
    writes: Array.from({ length: 128 }, (_, writeVersion) => ({
      slot: 900,
      transactionSignature: SIGNATURE,
      transactionIndex: 7,
      writeVersion,
      state: unchanged
    })),
    postState: unchanged
  }));
  assert.equal(validateHistoricalTokenAccountStateEvidence(evidence).reason,
    "account-state-write-limit-exceeded");
});

test("rejects accessor-based caller expectations without invoking getters", () => {
  const expected = {};
  Object.defineProperty(expected, "slot", {
    enumerable: true,
    get() { throw new Error("unexpected getter execution"); }
  });
  assert.equal(validateHistoricalTokenAccountStateEvidence(fixture(), expected).reason,
    "invalid-expected-transaction-binding");
});

test("rejects sparse and accessor-backed evidence arrays without invoking getters", () => {
  const sparse = fixture();
  sparse.accounts = new Array(1);
  assert.equal(validateHistoricalTokenAccountStateEvidence(sparse).reason,
    "invalid-account-state-set");

  const accessor = fixture();
  let getterCalled = false;
  Object.defineProperty(accessor.accounts, "0", {
    enumerable: true,
    configurable: true,
    get() {
      getterCalled = true;
      throw new Error("unexpected account-array getter execution");
    }
  });
  assert.equal(validateHistoricalTokenAccountStateEvidence(accessor).reason,
    "invalid-account-state-set");
  assert.equal(getterCalled, false);
});

test("rejects non-plain account state records", () => {
  const evidence = fixture();
  class AccountState {
    constructor(value) { Object.assign(this, value); }
  }
  evidence.accounts[0].preState = new AccountState(evidence.accounts[0].preState);
  assert.equal(validateHistoricalTokenAccountStateEvidence(evidence).reason,
    "invalid-or-duplicate-account-state");
});

test("rejects accessor-backed per-account write arrays without invoking getters", () => {
  const evidence = fixture();
  evidence.accounts[0].writes = new Array(1);
  let getterCalled = false;
  Object.defineProperty(evidence.accounts[0].writes, "0", {
    enumerable: true,
    configurable: true,
    get() {
      getterCalled = true;
      throw new Error("unexpected write-array getter execution");
    }
  });
  assert.equal(validateHistoricalTokenAccountStateEvidence(evidence).reason,
    "invalid-or-duplicate-account-state");
  assert.equal(getterCalled, false);
});


test("rejects Proxy descriptor inspection failures as a stable fail-closed result", () => {
  const hostileEvidence = new Proxy(fixture(), {
    getPrototypeOf() { throw new Error("hostile getPrototypeOf trap"); }
  });
  const result = validateHistoricalTokenAccountStateEvidence(hostileEvidence);
  assert.equal(result.status, "rejected");
  assert.equal(result.verified, false);
  assert.equal(result.structuralValidation, false);
  assert.equal(result.reason, "evidence-inspection-failed");
  assert.ok(Object.isFrozen(result));
});

test("rejects Proxy failures in expected transaction binding without throwing", () => {
  const hostileExpected = new Proxy({}, {
    ownKeys() { throw new Error("hostile ownKeys trap"); }
  });
  const result = validateHistoricalTokenAccountStateEvidence(fixture(), hostileExpected);
  assert.equal(result.status, "rejected");
  assert.equal(result.verified, false);
  assert.equal(result.reason, "evidence-inspection-failed");
});
