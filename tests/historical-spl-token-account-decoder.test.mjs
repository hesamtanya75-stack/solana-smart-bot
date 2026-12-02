import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { decodeHistoricalSplTokenAccountState } from "../historical-spl-token-account-decoder.mjs";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
function keyBytes(seed) {
  return Uint8Array.from({ length: 32 }, (_, index) => (seed + index) & 255);
}
function accountData({ state = 1, amount = 42n, delegateTag = 0, nativeTag = 0,
  closeTag = 0, delegatedAmount = 0n } = {}) {
  const bytes = Buffer.alloc(165);
  keyBytes(1).forEach((byte, index) => { bytes[index] = byte; });
  keyBytes(70).forEach((byte, index) => { bytes[32 + index] = byte; });
  bytes.writeBigUInt64LE(amount, 64);
  bytes.writeUInt32LE(delegateTag, 72);
  if (delegateTag === 1) keyBytes(120).forEach((byte, index) => { bytes[76 + index] = byte; });
  bytes[108] = state;
  bytes.writeUInt32LE(nativeTag, 109);
  if (nativeTag === 1) bytes.writeBigUInt64LE(2039280n, 113);
  bytes.writeBigUInt64LE(delegatedAmount, 121);
  bytes.writeUInt32LE(closeTag, 129);
  if (closeTag === 1) keyBytes(180).forEach((byte, index) => { bytes[133 + index] = byte; });
  return bytes;
}
function fixture(options = {}) {
  const data = accountData(options);
  const dataHex = data.toString("hex");
  return {
    ownerProgramId: TOKEN_PROGRAM,
    lamports: 2039280,
    executable: false,
    rentEpoch: 0,
    dataHex,
    sha256: createHash("sha256").update(data).digest("hex")
  };
}
function encodeBase58(bytes) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let result = "";
  while (value > 0n) {
    result = alphabet[Number(value % 58n)] + result;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    result = "1" + result;
  }
  return result;
}

test("decodes classic SPL token account fields as explicitly unauthenticated observations", () => {
  const result = decodeHistoricalSplTokenAccountState(fixture({
    delegateTag: 1, nativeTag: 1, closeTag: 1, delegatedAmount: 7n
  }));
  assert.equal(result.status, "decoded-observation-not-authenticated");
  assert.equal(result.verified, false);
  assert.equal(result.historicalAtTransactionSlotVerified, false);
  assert.equal(result.amount, "42");
  assert.equal(result.state, "initialized");
  assert.equal(result.isNativeReserveLamports, "2039280");
  assert.equal(result.delegatedAmount, "7");
  assert.equal(result.delegate, encodeBase58(keyBytes(120)));
  assert.equal(result.closeAuthority, encodeBase58(keyBytes(180)));
  assert.ok(Object.isFrozen(result));
});

test("decodes frozen accounts and absent optional authorities", () => {
  const result = decodeHistoricalSplTokenAccountState(fixture({ state: 2 }));
  assert.equal(result.state, "frozen");
  assert.equal(result.delegate, null);
  assert.equal(result.isNativeReserveLamports, null);
  assert.equal(result.closeAuthority, null);
});

test("rejects Token-2022 and non-token account owners", () => {
  const state = fixture();
  state.ownerProgramId = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  assert.equal(decodeHistoricalSplTokenAccountState(state).status, "rejected");
});

test("rejects wrong data length, digest tampering, and uninitialized state", () => {
  const wrongLength = fixture();
  wrongLength.dataHex = wrongLength.dataHex.slice(2);
  assert.equal(decodeHistoricalSplTokenAccountState(wrongLength).status, "rejected");

  const tampered = fixture();
  tampered.dataHex = "ff" + tampered.dataHex.slice(2);
  assert.match(decodeHistoricalSplTokenAccountState(tampered).reason, /digest mismatch/);

  const uninitialized = fixture({ state: 0 });
  assert.match(decodeHistoricalSplTokenAccountState(uninitialized).reason, /not initialized/);
});

test("rejects invalid COption tags and noncanonical None payloads", () => {
  const invalidTag = fixture();
  const bytes = Buffer.from(invalidTag.dataHex, "hex");
  bytes.writeUInt32LE(2, 72);
  invalidTag.dataHex = bytes.toString("hex");
  invalidTag.sha256 = createHash("sha256").update(bytes).digest("hex");
  assert.match(decodeHistoricalSplTokenAccountState(invalidTag).reason, /delegate tag/);

  const noncanonicalNone = fixture();
  const malformed = Buffer.from(noncanonicalNone.dataHex, "hex");
  malformed[76] = 1;
  noncanonicalNone.dataHex = malformed.toString("hex");
  noncanonicalNone.sha256 = createHash("sha256").update(malformed).digest("hex");
  assert.match(decodeHistoricalSplTokenAccountState(noncanonicalNone).reason, /None payload/);
});

test("rejects accessor-backed records without executing getters", () => {
  const state = fixture();
  let invoked = false;
  Object.defineProperty(state, "dataHex", {
    enumerable: true,
    get() { invoked = true; throw new Error("getter invoked"); }
  });
  assert.equal(decodeHistoricalSplTokenAccountState(state).status, "rejected");
  assert.equal(invoked, false);
});

test("rejects malformed and proxied inputs without throwing", () => {
  assert.equal(decodeHistoricalSplTokenAccountState(null).status, "rejected");
  const hostile = new Proxy(fixture(), {
    ownKeys() { throw new Error("hostile ownKeys"); }
  });
  assert.equal(decodeHistoricalSplTokenAccountState(hostile).status, "rejected");
});
