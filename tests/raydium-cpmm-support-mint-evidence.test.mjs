import test from "node:test";
import assert from "node:assert/strict";
import { findSolanaProgramAddress } from "../raydium-cpmm-pda.mjs";
import { verifyRaydiumCpmmSupportMintAssociated } from "../raydium-cpmm-support-mint-evidence.mjs";

const CLUSTER = "devnet";
const PROGRAM_ID = "DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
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

async function fixture({
  mint = MINT,
  owner = PROGRAM_ID,
  mintOwner = TOKEN_2022_PROGRAM_ID,
  mutateData,
  addressOverride
} = {}) {
  const mintBytes = decodeBase58(mint);
  const pda = await findSolanaProgramAddress([text("support_mint"), mintBytes], PROGRAM_ID);
  const supportData = new Uint8Array(105);
  supportData.set(DISCRIMINATOR, 0);
  supportData[8] = pda.bump;
  supportData.set(mintBytes, 9);
  mutateData?.(supportData);

  const mintData = new Uint8Array(166);
  mintData[45] = 1;
  mintData[165] = 1;

  return {
    input: {
      cluster: CLUSTER,
      requestedCommitment: "finalized",
      mintAddress: mint,
      supportMintAssociatedAddress: addressOverride ?? pda.address,
      mintAccountRequest: {
        id: 2,
        method: "getAccountInfo",
        address: mint,
        commitment: "finalized",
        encoding: "base64"
      },
      supportMintAssociatedRequest: {
        id: 1,
        method: "getAccountInfo",
        address: addressOverride ?? pda.address,
        commitment: "finalized",
        encoding: "base64"
      },
      mintAccountResponse: {
        jsonrpc: "2.0",
        id: 2,
        result: {
          context: { slot: 123456 },
          value: {
            lamports: 1_000_000,
            owner: mintOwner,
            data: [Buffer.from(mintData).toString("base64"), "base64"],
            executable: false,
            rentEpoch: 0
          }
        }
      },
      response: {
        jsonrpc: "2.0",
        id: 1,
        result: {
          context: { slot: 123456 },
          value: {
            lamports: 1_000_000,
            owner,
            data: [Buffer.from(supportData).toString("base64"), "base64"],
            executable: false,
            rentEpoch: 0
          }
        }
      }
    },
    pda
  };
}

test("validates canonical SupportMintAssociated PDA and same-slot Token-2022 mint", async () => {
  const { input, pda } = await fixture();
  const evidence = await verifyRaydiumCpmmSupportMintAssociated(input);
  assert.equal(evidence.status, "raydium-support-mint-associated-structure-consistent-unverified");
  assert.equal(evidence.contextSlot, 123456);
  assert.equal(evidence.requestResponseIdsMatched, true);
  assert.equal(evidence.requestMetadataAuthenticated, false);
  assert.equal(evidence.canonicalPdaMatches, true);
  assert.equal(evidence.canonicalBumpMatches, true);
  assert.equal(evidence.storedMintMatches, true);
  assert.equal(evidence.reservedPaddingZeroed, true);
  assert.equal(evidence.mintTokenProgramId, TOKEN_2022_PROGRAM_ID);
  assert.equal(evidence.mintApprovedForTrading, false);
  assert.equal(evidence.approved, false);
  assert.equal(input.supportMintAssociatedAddress, pda.address);
});

test("rejects a non-canonical SupportMintAssociated PDA address", async () => {
  const { input } = await fixture({ addressOverride: TOKEN_PROGRAM_ID });
  await assert.rejects(verifyRaydiumCpmmSupportMintAssociated(input), /canonical Raydium PDA/);
});

test("rejects an account not owned by the Raydium CPMM program", async () => {
  const { input } = await fixture({ owner: TOKEN_PROGRAM_ID });
  await assert.rejects(verifyRaydiumCpmmSupportMintAssociated(input), /owner does not match/);
});

test("rejects a mint account not owned by Token-2022", async () => {
  const { input } = await fixture({ mintOwner: TOKEN_PROGRAM_ID });
  await assert.rejects(
    verifyRaydiumCpmmSupportMintAssociated(input),
    /owner does not match the explicit expected program ID/
  );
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

test("binds each JSON-RPC response ID to caller-supplied getAccountInfo request metadata", async () => {
  const wrongMintId = await fixture();
  wrongMintId.input.mintAccountResponse.id = 99;
  await assert.rejects(
    verifyRaydiumCpmmSupportMintAssociated(wrongMintId.input),
    /Mint JSON-RPC response id does not match/
  );

  const wrongSupportId = await fixture();
  wrongSupportId.input.response.id = 99;
  await assert.rejects(
    verifyRaydiumCpmmSupportMintAssociated(wrongSupportId.input),
    /SupportMintAssociated JSON-RPC response id does not match/
  );
});

test("requires request metadata to name the exact mint and SupportMintAssociated addresses", async () => {
  const wrongMintAddress = await fixture();
  wrongMintAddress.input.mintAccountRequest.address = TOKEN_PROGRAM_ID;
  await assert.rejects(
    verifyRaydiumCpmmSupportMintAssociated(wrongMintAddress.input),
    /Mint getAccountInfo request must target the expected address/
  );

  const wrongSupportAddress = await fixture();
  wrongSupportAddress.input.supportMintAssociatedRequest.address = TOKEN_PROGRAM_ID;
  await assert.rejects(
    verifyRaydiumCpmmSupportMintAssociated(wrongSupportAddress.input),
    /SupportMintAssociated getAccountInfo request must target the expected address/
  );
});

test("rejects non-finalized or non-base64 request metadata", async () => {
  const wrongCommitment = await fixture();
  wrongCommitment.input.mintAccountRequest.commitment = "confirmed";
  await assert.rejects(
    verifyRaydiumCpmmSupportMintAssociated(wrongCommitment.input),
    /finalized base64 getAccountInfo/
  );

  const wrongEncoding = await fixture();
  wrongEncoding.input.supportMintAssociatedRequest.encoding = "jsonParsed";
  await assert.rejects(
    verifyRaydiumCpmmSupportMintAssociated(wrongEncoding.input),
    /finalized base64 getAccountInfo/
  );
});

test("rejects duplicate JSON-RPC request IDs across mint and SupportMintAssociated reads", async () => {
  const duplicateNumericId = await fixture();
  duplicateNumericId.input.supportMintAssociatedRequest.id =
    duplicateNumericId.input.mintAccountRequest.id;
  duplicateNumericId.input.response.id =
    duplicateNumericId.input.mintAccountRequest.id;
  await assert.rejects(
    verifyRaydiumCpmmSupportMintAssociated(duplicateNumericId.input),
    /request IDs must be unique/
  );

  const duplicateStringId = await fixture();
  duplicateStringId.input.mintAccountRequest.id = "same-request";
  duplicateStringId.input.supportMintAssociatedRequest.id = "same-request";
  duplicateStringId.input.mintAccountResponse.id = "same-request";
  duplicateStringId.input.response.id = "same-request";
  await assert.rejects(
    verifyRaydiumCpmmSupportMintAssociated(duplicateStringId.input),
    /request IDs must be unique/
  );
});
