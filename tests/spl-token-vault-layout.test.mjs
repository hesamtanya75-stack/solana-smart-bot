import test from "node:test";
import assert from "node:assert/strict";
import { decodeSplTokenVaultAccount } from "../spl-token-vault-layout.mjs";

const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const MINT = "Vote111111111111111111111111111111111111111";
const NATIVE_MINT = "So11111111111111111111111111111111111111112";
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
  const leadingZeroes = value.match(/^1*/)[0].length;
  return Uint8Array.from([...new Array(leadingZeroes).fill(0), ...bytes]);
}

function fixture({ token2022 = false, mint = MINT, authority = AUTHORITY, state = 1,
  delegate = null, delegatedAmount = 0n, closeAuthority = null,
  nativeReserve = null, extensionType = null, extensionValue = [] } = {}) {
  const data = new Uint8Array(token2022 ? 170 + (extensionType == null ? 0 : 4 + extensionValue.length) : 165);
  const view = new DataView(data.buffer);
  data.set(decodeBase58(mint), 0);
  data.set(decodeBase58(authority), 32);
  view.setBigUint64(64, 987654321n, true);
  if (delegate) {
    view.setUint32(72, 1, true);
    data.set(decodeBase58(delegate), 76);
  }
  if (nativeReserve !== null) {
    view.setUint32(109, 1, true);
    view.setBigUint64(113, BigInt(nativeReserve), true);
  }
  view.setBigUint64(121, BigInt(delegatedAmount), true);
  if (closeAuthority) {
    view.setUint32(129, 1, true);
    data.set(decodeBase58(closeAuthority), 133);
  }
  data[108] = state;
  if (token2022) {
    data[165] = 2;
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

function decode(accountOwnerProgramId = TOKEN, dataBase64 = fixture(), expectedMint = MINT) {
  return decodeSplTokenVaultAccount({
    accountOwnerProgramId,
    dataBase64,
    expectedMint,
    expectedAuthority: AUTHORITY
  });
}

test("decodes classic SPL Token vault mint, authority, amount, and initialized state", () => {
  const result = decode();
  assert.equal(result.status, "token-vault-layout-consistent-unverified");
  assert.equal(result.tokenProgramId, TOKEN);
  assert.equal(result.mint, MINT);
  assert.equal(result.authority, AUTHORITY);
  assert.equal(result.amountAtomic, "987654321");
  assert.equal(result.delegateAuthority, null);
  assert.equal(result.delegatedAmount, "0");
  assert.equal(result.closeAuthority, null);
  assert.equal(result.nativeRentReserveLamports, null);
  assert.equal(result.state, "initialized");
  assert.equal(result.dataLength, 165);
  assert.equal(result.extensionsPresent, false);
  assert.equal(result.extensionsParsed, false);
  assert.equal(result.poolStateLayoutVerified, false);
  assert.equal(result.authenticatedRpcProvenance, false);
  assert.equal(result.approved, false);
  assert.equal(result.cpiVerification, false);
  assert.equal(result.semanticInstructionVerification, false);
});

test("accepts Token-2022 base layout but explicitly leaves extensions unparsed", () => {
  const result = decode(TOKEN_2022, fixture({ token2022: true }));
  assert.equal(result.tokenProgramId, TOKEN_2022);
  assert.equal(result.extensionsPresent, true);
  assert.equal(result.extensionStructureParsed, true);
  assert.deepEqual(result.extensionTypes, []);
  assert.equal(result.extensionsParsed, false);
  assert.equal(result.transferFeeVerified, false);
  assert.equal(result.transferHookVerified, false);
});

test("rejects unsupported owners, malformed base64, and non-canonical base64", () => {
  assert.throws(() => decode(OTHER), /supported SPL Token program/);
  assert.throws(() => decode(TOKEN, "%%%"), /canonical base64/);
  assert.throws(() => decode(TOKEN, "AR=="), /non-canonical base64/);
});

test("rejects truncated data and invalid Token-2022 extension account markers", () => {
  assert.throws(() => decode(TOKEN, Buffer.from(new Uint8Array(164)).toString("base64")), /shorter/);
  const badExtension = new Uint8Array(170);
  badExtension.set(decodeBase58(MINT), 0);
  badExtension.set(decodeBase58(AUTHORITY), 32);
  badExtension[108] = 1;
  badExtension[165] = 1;
  assert.throws(() => decode(TOKEN_2022, Buffer.from(badExtension).toString("base64")), /Account type marker/);
});



test("parses Token-2022 TLV framing without claiming extension semantics", () => {
  const result = decode(TOKEN_2022, fixture({
    token2022: true,
    extensionType: 7,
    extensionValue: [9, 8, 7]
  }));
  assert.deepEqual(result.extensionTypes, [7]);
  assert.equal(result.extensionStructureParsed, true);
  assert.equal(result.extensionsParsed, false);
  assert.equal(result.transferFeeVerified, false);
});

test("rejects malformed, duplicate, truncated, and nonzero-padded Token-2022 TLV entries", () => {
  const duplicate = new Uint8Array(178);
  duplicate.set(decodeBase58(MINT), 0);
  duplicate.set(decodeBase58(AUTHORITY), 32);
  duplicate[108] = 1;
  duplicate[165] = 2;
  duplicate.set([7, 0, 0, 0, 7, 0, 0, 0], 166);
  assert.throws(() => decode(TOKEN_2022, Buffer.from(duplicate).toString("base64")), /duplicated/);

  const overrun = new Uint8Array(170);
  overrun.set(decodeBase58(MINT), 0);
  overrun.set(decodeBase58(AUTHORITY), 32);
  overrun[108] = 1;
  overrun[165] = 2;
  overrun.set([7, 0, 10, 0], 166);
  assert.throws(() => decode(TOKEN_2022, Buffer.from(overrun).toString("base64")), /exceeds account data bounds/);

  const badPadding = new Uint8Array(171);
  badPadding.set(decodeBase58(MINT), 0);
  badPadding.set(decodeBase58(AUTHORITY), 32);
  badPadding[108] = 1;
  badPadding[165] = 2;
  badPadding[166] = 0;
  badPadding[170] = 1;
  assert.throws(() => decode(TOKEN_2022, Buffer.from(badPadding).toString("base64")), /padding contains nonzero/);
});

test("rejects truncated Token-2022 extension TLV headers and oversized account data", () => {
  const truncated = new Uint8Array(166);
  truncated.set(decodeBase58(MINT), 0);
  truncated.set(decodeBase58(AUTHORITY), 32);
  truncated[108] = 1;
  truncated[165] = 2;
  assert.throws(() => decode(TOKEN_2022, Buffer.from(truncated).toString("base64")), /TLV header is truncated/);

  const oversized = Buffer.from(new Uint8Array(4097)).toString("base64");
  assert.throws(() => decode(TOKEN_2022, oversized), /size limit|canonical base64/);
});

test("rejects classic accounts with trailing extension bytes", () => {
  assert.throws(() => decode(TOKEN, fixture({ token2022: true })), /exactly 165 bytes/);
});

test("rejects mismatched mint or pool authority", () => {
  assert.throws(() => decode(TOKEN, fixture({ mint: OTHER })), /mint does not match/);
  assert.throws(() => decode(TOKEN, fixture({ authority: OTHER })), /authority does not match/);
});

test("rejects uninitialized or frozen vault state and malformed COption tags", () => {
  assert.throws(() => decode(TOKEN, fixture({ state: 0 })), /initialized and not frozen/);
  assert.throws(() => decode(TOKEN, fixture({ state: 2 })), /initialized and not frozen/);
  const invalidOption = Buffer.from(fixture(), "base64");
  invalidOption[72] = 2;
  assert.throws(() => decode(TOKEN, invalidOption.toString("base64")), /Delegate COption tag/);
});


test("accepts a correctly initialized wrapped-SOL vault with its native rent reserve", () => {
  const result = decode(TOKEN, fixture({
    mint: NATIVE_MINT,
    nativeReserve: 2039280n
  }), NATIVE_MINT);
  assert.equal(result.mint, NATIVE_MINT);
  assert.equal(result.nativeRentReserveLamports, "2039280");
});

test("rejects delegated or close-authority vaults and inconsistent optional fields", () => {
  assert.throws(() => decode(TOKEN, fixture({ delegate: OTHER })), /must not have a delegate authority/);
  assert.throws(() => decode(TOKEN, fixture({ closeAuthority: OTHER })), /must not have a close authority/);
  assert.throws(() => decode(TOKEN, fixture({ delegatedAmount: 1n })), /delegated amount must be zero/);

  const badDelegateNone = Buffer.from(fixture(), "base64");
  badDelegateNone[76] = 1;
  assert.throws(() => decode(TOKEN, badDelegateNone.toString("base64")), /None COption must contain zero key bytes/);

  const badNativeNone = Buffer.from(fixture(), "base64");
  badNativeNone[113] = 1;
  assert.throws(() => decode(TOKEN, badNativeNone.toString("base64")), /None COption must contain zero value/);

  const badCloseNone = Buffer.from(fixture(), "base64");
  badCloseNone[133] = 1;
  assert.throws(() => decode(TOKEN, badCloseNone.toString("base64")), /None COption must contain zero key bytes/);
});

test("rejects native rent reserve on non-native mints and missing or invalid WSOL reserve", () => {
  assert.throws(() => decode(TOKEN, fixture({ nativeReserve: 2039280n })), /Non-native Raydium vault/);
  assert.throws(() => decode(TOKEN, fixture({ mint: NATIVE_MINT }), NATIVE_MINT), /positive native rent reserve/);
  assert.throws(() => decode(TOKEN_2022, fixture({
    token2022: true, mint: NATIVE_MINT, nativeReserve: 2039280n
  }), NATIVE_MINT), /classic token program/);
});


test("recognizes TransferFeeAmount as an account-side extension without interpreting its payload", () => {
  const result = decode(TOKEN_2022, fixture({
    token2022: true,
    extensionType: 2,
    extensionValue: [1, 2, 3, 4, 5, 6, 7, 8]
  }));
  assert.deepEqual(result.extensionTypes, [2]);
  assert.equal(result.extensionsParsed, false);
  assert.equal(result.transferFeeVerified, false);
  assert.equal(result.approved, false);
});

test("recognizes PausableAccount as an account-side extension type", () => {
  const result = decode(TOKEN_2022, fixture({
    token2022: true,
    extensionType: 27,
    extensionValue: [1]
  }));
  assert.deepEqual(result.extensionTypes, [27]);
  assert.equal(result.extensionsParsed, false);
  assert.equal(result.approved, false);
});

test("rejects Token-2022 mint-only and unknown extension types in vault accounts", () => {
  assert.throws(() => decode(TOKEN_2022, fixture({
    token2022: true, extensionType: 1, extensionValue: [1]
  })), /not valid for Account data/);
  assert.throws(() => decode(TOKEN_2022, fixture({
    token2022: true, extensionType: 65535, extensionValue: [1]
  })), /unknown or not valid for Account data/);
});
