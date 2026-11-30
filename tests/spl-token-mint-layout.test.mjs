import test from "node:test";
import assert from "node:assert/strict";
import { decodeSplTokenMintAccount } from "../spl-token-mint-layout.mjs";

const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const AUTHORITY = "Vote111111111111111111111111111111111111111";
const OTHER = "SysvarRent111111111111111111111111111111111";

function decodeBase58(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const character of value) number = number * 58n + BigInt(alphabet.indexOf(character));
  const bytes = [];
  while (number > 0n) {
    bytes.unshift(Number(number & 255n));
    number >>= 8n;
  }
  const zeroes = value.match(/^1*/)[0].length;
  return Uint8Array.from([...new Array(zeroes).fill(0), ...bytes]);
}

function fixture({ token2022 = false, mintAuthority = null, freezeAuthority = null,
  initialized = 1, decimals = 6, extensionType = null, extensionValue = [] } = {}) {
  const data = new Uint8Array(token2022 ? 166 + (extensionType == null ? 0 : 4 + extensionValue.length) : 82);
  const view = new DataView(data.buffer);
  if (mintAuthority) {
    view.setUint32(0, 1, true);
    data.set(decodeBase58(mintAuthority), 4);
  }
  view.setBigUint64(36, 987654321n, true);
  data[44] = decimals;
  data[45] = initialized;
  if (freezeAuthority) {
    view.setUint32(46, 1, true);
    data.set(decodeBase58(freezeAuthority), 50);
  }
  if (token2022) {
    data[165] = 1;
    if (extensionType != null) {
      data[166] = extensionType & 255;
      data[167] = extensionType >>> 8;
      data[168] = extensionValue.length & 255;
      data[169] = extensionValue.length >>> 8;
      data.set(extensionValue, 170);
    }
  }
  return Buffer.from(data).toString("base64");
}

test("decodes classic SPL Mint supply, decimals, initialized flag, and optional authorities", () => {
  const result = decodeSplTokenMintAccount({
    accountOwnerProgramId: TOKEN,
    dataBase64: fixture({ mintAuthority: AUTHORITY, freezeAuthority: OTHER })
  });
  assert.equal(result.status, "spl-token-mint-layout-consistent-unverified");
  assert.equal(result.supplyAtomic, "987654321");
  assert.equal(result.decimals, 6);
  assert.equal(result.initialized, true);
  assert.equal(result.mintAuthority, AUTHORITY);
  assert.equal(result.freezeAuthority, OTHER);
  assert.equal(result.extensionsPresent, false);
  assert.equal(result.extensionsParsed, false);
  assert.equal(result.authenticatedRpcProvenance, false);
  assert.equal(result.approved, false);
});

test("accepts Token-2022 mint extension framing without claiming extension semantics", () => {
  const result = decodeSplTokenMintAccount({
    accountOwnerProgramId: TOKEN_2022,
    dataBase64: fixture({ token2022: true, extensionType: 18, extensionValue: [1, 2, 3] })
  });
  assert.equal(result.extensionsPresent, true);
  assert.deepEqual(result.extensionTypes, [18]);
  assert.equal(result.extensionsParsed, false);
  assert.equal(result.transferFeeSemanticsVerified, false);
  assert.equal(result.transferHookSemanticsVerified, false);
});

test("rejects unsupported owners, malformed base64, and classic extended accounts", () => {
  assert.throws(() => decodeSplTokenMintAccount({ accountOwnerProgramId: OTHER, dataBase64: fixture() }), /supported SPL Token program/);
  assert.throws(() => decodeSplTokenMintAccount({ accountOwnerProgramId: TOKEN, dataBase64: "%%%" }), /canonical base64/);
  assert.throws(() => decodeSplTokenMintAccount({ accountOwnerProgramId: TOKEN, dataBase64: fixture({ token2022: true }) }), /exactly 82 bytes/);
});

test("rejects invalid length, Token-2022 marker, and uninitialized mints", () => {
  assert.throws(() => decodeSplTokenMintAccount({
    accountOwnerProgramId: TOKEN, dataBase64: Buffer.from(new Uint8Array(81)).toString("base64")
  }), /shorter/);
  const badMarker = new Uint8Array(166);
  badMarker[165] = 2;
  assert.throws(() => decodeSplTokenMintAccount({
    accountOwnerProgramId: TOKEN_2022, dataBase64: Buffer.from(badMarker).toString("base64")
  }), /Mint account type marker/);
  assert.throws(() => decodeSplTokenMintAccount({
    accountOwnerProgramId: TOKEN, dataBase64: fixture({ initialized: 0 })
  }), /must be initialized/);
});

test("rejects malformed COption values and Token-2022 TLV framing", () => {
  const invalidOption = new Uint8Array(82);
  new DataView(invalidOption.buffer).setUint32(0, 2, true);
  invalidOption[45] = 1;
  assert.throws(() => decodeSplTokenMintAccount({
    accountOwnerProgramId: TOKEN, dataBase64: Buffer.from(invalidOption).toString("base64")
  }), /Mint authority COption tag/);

  const malformedTlv = new Uint8Array(170);
  malformedTlv[45] = 1;
  malformedTlv[165] = 1;
  malformedTlv.set([18, 0, 8, 0], 166);
  assert.throws(() => decodeSplTokenMintAccount({
    accountOwnerProgramId: TOKEN_2022, dataBase64: Buffer.from(malformedTlv).toString("base64")
  }), /exceeds account data bounds/);
});


test("rejects truncated Token-2022 extension padding and nonzero padding bytes", () => {
  for (const length of [83, 165]) {
    const truncated = new Uint8Array(length);
    assert.throws(() => decodeSplTokenMintAccount({
      accountOwnerProgramId: TOKEN_2022,
      dataBase64: Buffer.from(truncated).toString("base64")
    }), /padded account-type layout/);
  }
  const nonzeroPadding = new Uint8Array(166);
  nonzeroPadding[82] = 1;
  nonzeroPadding[165] = 1;
  assert.throws(() => decodeSplTokenMintAccount({
    accountOwnerProgramId: TOKEN_2022,
    dataBase64: Buffer.from(nonzeroPadding).toString("base64")
  }), /padding must be zero/);
});


test("rejects TransferFeeAmount as an account-only extension in mint data", () => {
  assert.throws(() => decodeSplTokenMintAccount({
    accountOwnerProgramId: TOKEN_2022,
    dataBase64: fixture({
      token2022: true,
      extensionType: 2,
      extensionValue: [1, 2, 3, 4, 5, 6, 7, 8]
    })
  }), /not valid for Mint data/);
});

test("rejects PausableAccount as an account-only extension in mint data", () => {
  assert.throws(() => decodeSplTokenMintAccount({
    accountOwnerProgramId: TOKEN_2022,
    dataBase64: fixture({ token2022: true, extensionType: 27, extensionValue: [1] })
  }), /not valid for Mint data/);
});

test("rejects Token-2022 account-only and unknown extension types in mint accounts", () => {
  assert.throws(() => decodeSplTokenMintAccount({
    accountOwnerProgramId: TOKEN_2022,
    dataBase64: fixture({ token2022: true, extensionType: 7, extensionValue: [1] })
  }), /not valid for Mint data/);
  assert.throws(() => decodeSplTokenMintAccount({
    accountOwnerProgramId: TOKEN_2022,
    dataBase64: fixture({ token2022: true, extensionType: 65535, extensionValue: [1] })
  }), /unknown or not valid for Mint data/);
});
