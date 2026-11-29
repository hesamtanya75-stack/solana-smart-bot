import test from "node:test";
import assert from "node:assert/strict";
import { findSolanaProgramAddress } from "../raydium-cpmm-pda.mjs";
import { verifyRaydiumCpmmSupportMintAssociated } from "../raydium-cpmm-support-mint-evidence.mjs";

const CLUSTER = "devnet";
const PROGRAM_ID = "DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const MINT = "So11111111111111111111111111111111111111112";
const DISCRIMINATOR = Uint8Array.of(0x86, 0x28, 0xb7, 0x4f, 0x0c, 0x70, 0xa2, 0x35);
const text = value => new TextEncoder().encode(value);

function decodeBase58(value) {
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

function encodeBase58(bytes) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const byte of bytes) number = (number << 8n) | BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    encoded = alphabet[Number(number % 58n)] + encoded;
    number /= 58n;
  }
  let zeroes = 0;
  while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes++;
  return "1".repeat(zeroes) + encoded;
}

async function fixture({ mint = MINT, owner = PROGRAM_ID, mintOwner = TOKEN_2022_PROGRAM_ID, mutateData, addressOverride } = {}) {
  const mintBytes = decodeBase58(mint);
  const pda = await findSolanaProgramAddress([text("support_mint"), mintBytes], PROGRAM_ID);
  const data = new Uint8Array(105);
  data.set(DISCRIMINATOR, 0);
  data[8] = pda.bump;
  data.set(mintBytes, 9);
  mutateData?.(data);
  const supportMintAssociatedAddress = addressOverride ?? pda.address;
  const mintData = new Uint8Array(166);
  mintData[45] = 1;
  mintData[165] = 1;
  return {
    input: {
      cluster: CLUSTER,
      requestedCommitment: "finalized",
      mintAddress: mint,
      supportMintAssociatedAddress,
      mintAccountResponse: {\n        jsonrpc: "2.0",\n        id: 2,\n        result: {\n          context: { slot: 123456 },\n          value: {\n            lamports: 1_000_000,\n            owner: mintOwner,\n            data: [Buffer.from(mintData).toString("base64"), "base64"],\n            executable: false,\n            rentEpoch: 0\n          }\n        }\n      },\n      response: {
        jsonrpc: "2.0",
        id: 1,
        result: {
          context: { slot: 123456 },
          value: {
            lamports: 1_000_000,
            owner,
            data: [Buffer.from(data).toString("base64"), "base64"],
            executable: false,
            rentEpoch: 0
          }
        }
      }
    },
    pda
  };
}

test("validates canonical Raydium SupportMintAssociated PDA and Anchor account layout", async () => {
  const { input, pda } = await fixture();
  const evidence = await verifyRaydiumCpmmSupportMintAssociated(input);
  assert.equal(evidence.status, "raydium-support-mint-associated-structure-consistent-unverified");
  assert.equal(evidence.contextSlot, 123456);
  assert.equal(evidence.canonicalPdaMatches, true);
  assert.equal(evidence.canonicalBumpMatches, true);
  assert.equal(evidence.storedMintMatches, true);
  assert.equal(evidence.reservedPaddingZeroed, true);
  assert.equal(evidence.mintApprovedForTrading, false);
  assert.equal(evidence.approved, false);
  assert.equal(input.supportMintAssociatedAddress, pda.address);
});

test("rejects a non-canonical SupportMintAssociated PDA address", async () => {
  const { input } = await fixture({ addressOverride: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" });
  await assert.rejects(verifyRaydiumCpmmSupportMintAssociated(input), /canonical Raydium PDA/);
});

test("rejects an account not owned by the Raydium CPMM program", async () => {
  const { input } = await fixture({ owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" });
  await assert.rejects(verifyRaydiumCpmmSupportMintAssociated(input), /owner does not match/);
});

test("rejects an invalid Anchor discriminator", async () => {
  const { input } = await fixture({ mutateData: data => { data[0] ^= 0xff; } });
  await assert.rejects(verifyRaydiumCpmmSupportMintAssociated(input), /discriminator is invalid/);
});

test("rejects a mismatched stored mint", async () => {
  const otherMint = "11111111111111111111111111111112";
  const { input } = await fixture({ mutateData: data => data.set(decodeBase58(otherMint), 9) });
  await assert.rejects(verifyRaydiumCpmmSupportMintAssociated(input), /stored mint does not match/);
});

test("rejects a non-canonical bump", async () => {
  const { input, pda } = await fixture();
  const data = Buffer.from(input.response.result.value.data[0], "base64");
  data[8] = (pda.bump + 1) & 255;
  input.response.result.value.data[0] = data.toString("base64");
  await assert.rejects(verifyRaydiumCpmmSupportMintAssociated(input), /bump does not match/);
});

test("rejects nonzero reserved padding and incorrect account length", async () => {
  const { input } = await fixture({ mutateData: data => { data[104] = 1; } });
  await assert.rejects(verifyRaydiumCpmmSupportMintAssociated(input), /padding must be zero/);

  const short = await fixture();
  short.input.response.result.value.data[0] = Buffer.from(decodeBase58(MINT).slice(0, 20)).toString("base64");
  await assert.rejects(verifyRaydiumCpmmSupportMintAssociated(short.input), /invalid exact length/);
});

test("rejects mint accounts not owned by Token-2022", async () => {
  const { input } = await fixture({
    mintOwner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
  });
  await assert.rejects(
    verifyRaydiumCpmmSupportMintAssociated(input),
    /owner does not match the explicit expected program ID/
  );
});

test("requires mint and SupportMintAssociated snapshots from the same context slot", async () => {
  const { input } = await fixture();
  input.mintAccountResponse.result.context.slot += 1;
  await assert.rejects(
    verifyRaydiumCpmmSupportMintAssociated(input),
    /must share the same RPC context slot/
  );
});

test("requires explicit finalized commitment and a supported cluster", async () => {
  const { input } = await fixture();
  await assert.rejects(
    verifyRaydiumCpmmSupportMintAssociated({ ...input, requestedCommitment: "confirmed" }),
    /requested commitment finalized/
  );
  await assert.rejects(
    verifyRaydiumCpmmSupportMintAssociated({ ...input, cluster: "testnet" }),
    /mainnet-beta or devnet/
  );
});
