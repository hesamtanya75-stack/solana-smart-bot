import test from "node:test";
import assert from "node:assert/strict";
import {
  createSolanaProgramAddress,
  findSolanaProgramAddress,
  isSolanaEd25519CurvePoint,
  deriveRaydiumCpmmPdaEvidence
} from "../raydium-cpmm-pda.mjs";

const PROGRAM_ID = "BPFLoader1111111111111111111111111111111111";
const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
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

test("matches Solana's ZIP-215 curve decompression for x=0 with the sign bit set", () => {
  // y=1, x=0; Dalek accepts either x sign bit while Noble's strict RFC8032
  // default rejects the sign-bit-set encoding.
  const encoding = new Uint8Array(32);
  encoding[0] = 1;
  encoding[31] = 0x80;
  assert.equal(isSolanaEd25519CurvePoint(encoding), true);
  assert.throws(() => isSolanaEd25519CurvePoint(new Uint8Array(31)), /exactly 32 bytes/);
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

test("accepts the all-zero public key as the valid Solana System Program ID", async () => {
  const result = await findSolanaProgramAddress([text("seed")], SYSTEM_PROGRAM_ID);
  assert.match(result.address, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  assert.ok(Number.isInteger(result.bump) && result.bump >= 0 && result.bump <= 255);
});

test("Raydium PDA evidence uses one descriptor snapshot instead of Proxy get-trap values", async () => {
  const input = {
    cluster: "mainnet-beta",
    poolStateAddress: "So11111111111111111111111111111111111111112",
    ammConfig: "SysvarRent111111111111111111111111111111111",
    token0Mint: "11111111111111111111111111111112",
    token1Mint: "11111111111111111111111111111113",
    token0Vault: "So11111111111111111111111111111111111111112",
    token1Vault: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    lpMint: "SysvarC1ock11111111111111111111111111111111",
    observation: "SysvarRent111111111111111111111111111111111",
    authBump: 0
  };
  const baseline = await deriveRaydiumCpmmPdaEvidence(input);
  input.authBump = baseline.bumps.authority === 255 ? 254 : baseline.bumps.authority + 1;
  const proxy = new Proxy(input, {
    get(target, property, receiver) {
      if (property === "cluster") return "devnet";
      if (property === "authBump") return baseline.bumps.authority;
      return Reflect.get(target, property, receiver);
    }
  });
  const observed = await deriveRaydiumCpmmPdaEvidence(proxy);
  assert.equal(observed.cluster, baseline.cluster);
  assert.equal(observed.programId, baseline.programId);
  assert.equal(observed.authBumpMatchesDerivedAuthority, baseline.authBumpMatchesDerivedAuthority);
  assert.deepEqual(observed.bumps, baseline.bumps);
});

test("matches independent Raydium CP-Swap PDA golden vectors for signer-created and deterministic pools", async () => {
  const common = {
    cluster: "mainnet-beta",
    ammConfig: "SysvarRent111111111111111111111111111111111",
    token0Mint: "11111111111111111111111111111112",
    token1Mint: "11111111111111111111111111111113",
    authBump: 253
  };
  const signerCreated = await deriveRaydiumCpmmPdaEvidence({
    ...common,
    poolStateAddress: "So11111111111111111111111111111111111111112",
    token0Vault: "8V8iLozCND4QUKvhJLSTRv7hREDvYDBgMXypq2oE5xtC",
    token1Vault: "GnwCAyqgRLmFiZayxDtH4JtU6KLvTNYaSEn5fauWkkBj",
    lpMint: "CnXtmAN29yi5xNoc47HhtfEER7Ei3F3BBDM9KL6jen6d",
    observation: "BnM6S1L6ogyNjQUwGPm844KJCutcpcoziGyjnykHynwi"
  });
  assert.equal(signerCreated.authorityAddress, "GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL");
  assert.equal(signerCreated.expectedPoolAddress, "3dZ88U8uYbb7ssT8qCRRcesVNarHnpQJ9QXcSWQEqoDn");
  assert.equal(signerCreated.deterministicPoolAddressMatches, false);
  assert.equal(signerCreated.poolAddressMayBeSignerCreated, true);
  assert.equal(signerCreated.authBumpMatchesDerivedAuthority, true);
  assert.equal(signerCreated.token0VaultAddressMatches, true);
  assert.equal(signerCreated.token1VaultAddressMatches, true);
  assert.equal(signerCreated.lpMintAddressMatches, true);
  assert.equal(signerCreated.observationAddressMatches, true);
  assert.deepEqual(signerCreated.bumps, {
    authority: 253, deterministicPool: 255, token0Vault: 255,
    token1Vault: 254, lpMint: 255, observation: 251
  });
  assert.equal(signerCreated.approved, false);

  const deterministic = await deriveRaydiumCpmmPdaEvidence({
    ...common,
    poolStateAddress: "3dZ88U8uYbb7ssT8qCRRcesVNarHnpQJ9QXcSWQEqoDn",
    token0Vault: "7AEBnXB3c3yRGvDRTX72Qnr8Du5W4vF3iCHhzidCVV6K",
    token1Vault: "A4b2Y7qJZMcveX3zPwYvRSHHU8WWux7nGvQnbu3ouxD9",
    lpMint: "6opZpWBhAPsFW3J2dehuUE3NiSPAxB6ybq6sREK68GmC",
    observation: "EQv1Ce355emKq8DNpFtdN2GGJSpyTSHo6SbYJA3LhHzi"
  });
  assert.equal(deterministic.deterministicPoolAddressMatches, true);
  assert.equal(deterministic.token0VaultAddressMatches, true);
  assert.equal(deterministic.token1VaultAddressMatches, true);
  assert.equal(deterministic.lpMintAddressMatches, true);
  assert.equal(deterministic.observationAddressMatches, true);
  assert.deepEqual(deterministic.bumps, {
    authority: 253, deterministicPool: 255, token0Vault: 255,
    token1Vault: 255, lpMint: 254, observation: 255
  });
  assert.equal(deterministic.approved, false);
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
