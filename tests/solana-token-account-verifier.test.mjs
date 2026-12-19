import test from "node:test";
import assert from "node:assert/strict";
import { verifyRawTokenAccountBinding } from "../solana-token-account-verifier.js";
import { deriveAssociatedTokenAddress, ATA_SUPPORTED_TOKEN_PROGRAM_IDS } from "../solana-associated-token-address.js";

const wallet = "11111111111111111111111111111111";
const mint = "So11111111111111111111111111111111111111112";
const classic = ATA_SUPPORTED_TOKEN_PROGRAM_IDS[0];
const token2022 = ATA_SUPPORTED_TOKEN_PROGRAM_IDS[1];
const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function encodeBase58(bytes) {
  let number = 0n;
  for (const byte of bytes) number = (number << 8n) | BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    encoded = alphabet[Number(number % 58n)] + encoded;
    number /= 58n;
  }
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  return "1".repeat(zeros) + encoded;
}

function decodeBase58(value) {
  let number = 0n;
  for (const char of value) number = number * 58n + BigInt(alphabet.indexOf(char));
  const tail = [];
  while (number > 0n) { tail.push(Number(number & 255n)); number >>= 8n; }
  tail.reverse();
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros += 1;
  return Buffer.from([...new Array(zeros).fill(0), ...tail]);
}

function fixture({ tokenProgramId = classic, accountAddress, programOwner = tokenProgramId, storedMint = mint, storedOwner = wallet, state = 1, length = 165 } = {}) {
  const ata = deriveAssociatedTokenAddress({ owner: wallet, mint, tokenProgramId });
  const data = Buffer.alloc(length);
  decodeBase58(storedMint).copy(data, 0);
  decodeBase58(storedOwner).copy(data, 32);
  data.writeBigUInt64LE(987654321n, 64);
  data.writeUInt32LE(0, 72);
  data[108] = state;
  data.writeUInt32LE(0, 109);
  data.writeBigUInt64LE(0n, 121);
  data.writeUInt32LE(0, 129);
  return {
    wallet, mint, tokenProgramId,
    accountInfo: { address: accountAddress ?? ata.address, programOwner, data }
  };
}

test("verifies exact ATA address, program owner, internal mint and internal wallet owner", () => {
  const result = verifyRawTokenAccountBinding(fixture());
  assert.equal(result.ok, true);
  assert.equal(result.accountAddress, deriveAssociatedTokenAddress({ owner: wallet, mint, tokenProgramId: classic }).address);
  assert.equal(result.accountProgramOwner, classic);
  assert.equal(result.tokenAccountOwner, wallet);
  assert.equal(result.mint, mint);
  assert.equal(result.amountAtomic, "987654321");
  assert.equal(result.associatedTokenAddressVerified, true);
  assert.equal(result.programOwnerVerified, true);
  assert.equal(result.accountStateVerified, true);
  assert.equal(result.extensionStateVerified, false);
  assert.equal(result.authorization, false);
});

test("rejects a mismatched program owner even when the address and data look valid", () => {
  const input = fixture({ programOwner: wallet });
  assert.equal(verifyRawTokenAccountBinding(input).ok, false);
});

test("rejects mismatched internal mint and token-account owner", () => {
  assert.equal(verifyRawTokenAccountBinding(fixture({ storedMint: wallet })).ok, false);
  assert.equal(verifyRawTokenAccountBinding(fixture({ storedOwner: mint })).ok, false);
});

test("rejects wrong address, uninitialized and frozen accounts", () => {
  assert.equal(verifyRawTokenAccountBinding(fixture({ accountAddress: wallet })).ok, false);
  assert.equal(verifyRawTokenAccountBinding(fixture({ state: 0 })).ok, false);
  assert.equal(verifyRawTokenAccountBinding(fixture({ state: 2 })).ok, false);
});

test("rejects Token-2022 extension layouts rather than assuming the base prefix is sufficient", () => {
  const input = fixture({ tokenProgramId: token2022, length: 170 });
  assert.equal(verifyRawTokenAccountBinding(input).ok, false);
  assert.match(verifyRawTokenAccountBinding(input).reason, /extension layout/);
});

test("rejects malformed COption tags and non-byte account data", () => {
  const malformed = fixture();
  malformed.accountInfo.data.writeUInt32LE(2, 72);
  assert.equal(verifyRawTokenAccountBinding(malformed).ok, false);
  assert.equal(verifyRawTokenAccountBinding({ ...fixture(), accountInfo: { address: wallet, programOwner: classic, data: "bad" } }).ok, false);
});
