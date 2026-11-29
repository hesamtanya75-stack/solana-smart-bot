import test from "node:test";
import assert from "node:assert/strict";
import { decodeSplTokenVaultAccount } from "../spl-token-vault-layout.mjs";

const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const MINT = "So11111111111111111111111111111111111111112";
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

function fixture({ token2022 = false, mint = MINT, authority = AUTHORITY, state = 1 } = {}) {
  const data = new Uint8Array(token2022 ? 170 : 165);
  data.set(decodeBase58(mint), 0);
  data.set(decodeBase58(authority), 32);
  new DataView(data.buffer).setBigUint64(64, 987654321n, true);
  data[108] = state;
  if (token2022) data[165] = 2;
  return Buffer.from(data).toString("base64");
}

function decode(accountOwnerProgramId = TOKEN, dataBase64 = fixture()) {
  return decodeSplTokenVaultAccount({
    accountOwnerProgramId,
    dataBase64,
    expectedMint: MINT,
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
