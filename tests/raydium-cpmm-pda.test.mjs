import test from "node:test";
import assert from "node:assert/strict";
import {
  createSolanaProgramAddress,
  deriveRaydiumCpmmPdaEvidence
} from "../raydium-cpmm-pda.mjs";

const PROGRAM_ID = "BPFLoader1111111111111111111111111111111111";
const text = value => new TextEncoder().encode(value);

test("matches the official Solana web3.js createProgramAddress golden vector", async () => {
  const address = await createSolanaProgramAddress(
    [text("Talking"), text("Squirrels")],
    PROGRAM_ID
  );
  assert.equal(address, "HwRVBufQ4haG5XSgpspwKtNd3PC9GM9m1196uJW36vds");
});

test("matches the official Solana issue 11950 PDA golden vector", async () => {
  const seedPublicKey = "H4snTKK9adiU15gP22ErfZYtro3aqR9BTMXiH3AwiUTQ";
  const seedBytes = decodeBase58ForTest(seedPublicKey);
  const littleEndianTwo = Uint8Array.of(2, 0, 0, 0, 0, 0, 0, 0);
  const address = await createSolanaProgramAddress(
    [seedBytes, littleEndianTwo],
    "4ckmDgGdxQoPDLUkDT3vHgSAkzA3QRdNq5ywwY4sUSJn"
  );
  assert.equal(address, "12rqwuEgBYiGhBrDJStCiqEtzQpTTiZbh7teNVLuYcFA");
});

test("rejects malformed seed lengths and invalid program IDs", async () => {
  await assert.rejects(
    createSolanaProgramAddress([new Uint8Array(33)], PROGRAM_ID),
    /at most 32 bytes/
  );
  await assert.rejects(
    createSolanaProgramAddress([text("seed")], "not-a-public-key"),
    /base58-encoded 32-byte public key/
  );
});

test("rejects all-zero default keys instead of treating them as account identities", async () => {
  await assert.rejects(
    createSolanaProgramAddress(
      [text("seed")],
      "11111111111111111111111111111111"
    ),
    /all-zero default public key/
  );
});

test("Raydium evidence rejects incomplete input before attempting derivation", async () => {
  await assert.rejects(
    deriveRaydiumCpmmPdaEvidence({ cluster: "testnet" }),
    /missing or unsupported fields/
  );
});

function decodeBase58ForTest(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const character of value) number = number * 58n + BigInt(alphabet.indexOf(character));
  const tail = [];
  while (number > 0n) {
    tail.unshift(Number(number & 255n));
    number >>= 8n;
  }
  let zeroes = 0;
  while (zeroes < value.length && value[zeroes] === "1") zeroes++;
  return Uint8Array.from([...new Array(zeroes).fill(0), ...tail]);
}
