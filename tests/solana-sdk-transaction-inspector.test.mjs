import test from "node:test";
import assert from "node:assert/strict";
import {
  AddressLookupTableAccount,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction
} from "@solana/web3.js";
import { inspectSolanaTransaction } from "../solana-sdk-transaction-inspector.js";

const payer = new PublicKey("11111111111111111111111111111111");
const source = new PublicKey("So11111111111111111111111111111111111111112");
const mint = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const destination = new PublicKey("SysvarRent111111111111111111111111111111111");
const authority = payer;
const blockhash = "11111111111111111111111111111111";
const tokenProgram = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const token2022Program = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const jupiterV6 = new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");

function checkedTransfer(programId) {
  const data = Buffer.alloc(10);
  data[0] = 12;
  data.writeBigUInt64LE(123456n, 1);
  data[9] = 6;
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false }
    ],
    data
  });
}

function legacyBase64(instruction) {
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: [instruction]
  }).compileToLegacyMessage();
  return Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
}

function v0Base64(instruction) {
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: [instruction]
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
}

test("SDK decodes legacy transactions and SPL Token checked transfers", async () => {
  const decoded = await inspectSolanaTransaction({
    transactionBase64: legacyBase64(checkedTransfer(tokenProgram))
  });
  assert.equal(decoded.transactionVersion, "legacy");
  assert.equal(decoded.isSigned, false);
  assert.equal(decoded.feePayer, payer.toBase58());
  assert.equal(decoded.instructionCount, 1);
  assert.equal(decoded.instructions[0].classification, "spl-token");
  assert.equal(decoded.instructions[0].tokenTransfer.mint, mint.toBase58());
  assert.equal(decoded.instructions[0].tokenTransfer.amountAtomic, "123456");
  assert.match(decoded.instructions[0].unsupportedReason, /token-account ownership/);
  assert.equal(decoded.semanticVerification, "incomplete");
});

test("SDK decodes v0 transactions and Token-2022 checked transfers", async () => {
  const decoded = await inspectSolanaTransaction({
    transactionBase64: v0Base64(checkedTransfer(token2022Program))
  });
  assert.equal(decoded.transactionVersion, 0);
  assert.equal(decoded.isSigned, false);
  assert.equal(decoded.instructions[0].classification, "token-2022");
  assert.equal(decoded.instructions[0].tokenTransfer.decimals, 6);
  assert.equal(decoded.instructions[0].tokenTransfer.amountAtomic, "123456");
  assert.match(decoded.instructions[0].unsupportedReason, /token-account ownership/);
  assert.equal(decoded.semanticVerification, "incomplete");
});

test("identifies Jupiter v6 instructions but marks their payload semantically unverified", async () => {
  const instruction = new TransactionInstruction({
    programId: jupiterV6,
    keys: [{ pubkey: payer, isSigner: true, isWritable: false }],
    data: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])
  });
  const decoded = await inspectSolanaTransaction({
    transactionBase64: v0Base64(instruction)
  });
  assert.equal(decoded.instructions[0].classification, "jupiter-v6");
  assert.match(decoded.unsupportedInstructions[0].reason, /not yet semantically decoded/);
  assert.equal(decoded.semanticVerification, "incomplete");
});

test("rejects v0 address lookup transactions without a trusted resolver", async () => {
  const lookupKey = new PublicKey("AddressLookupTab1e1111111111111111111111111");
  const lookupTable = new AddressLookupTableAccount({
    key: lookupKey,
    state: {
      deactivationSlot: BigInt("18446744073709551615"),
      lastExtendedSlot: 0n,
      lastExtendedSlotStartIndex: 0,
      authority: undefined,
      addresses: [source]
    }
  });
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: [new TransactionInstruction({
      programId: SystemProgram.programId,
      keys: [{ pubkey: source, isSigner: false, isWritable: true }],
      data: Buffer.alloc(0)
    })]
  }).compileToV0Message([lookupTable]);
  const encoded = Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
  await assert.rejects(inspectSolanaTransaction({ transactionBase64: encoded }), /read-only resolver/);
});

test("rejects malformed serialized transaction bytes", async () => {
  await assert.rejects(inspectSolanaTransaction({ transactionBase64: "AQ==" }), /SDK could not deserialize|account-key|signer/);
  await assert.rejects(inspectSolanaTransaction({ transactionBase64: "not base64" }), /canonical base64/);
});


test("SDK decodes v1 transactions without treating them as v0 lookup-table messages", async () => {
  const instruction = checkedTransfer(token2022Program);
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: [instruction]
  }).compileToV1Message({
    computeUnitLimit: 200000,
    loadedAccountsDataSizeLimit: 65536
  });
  const decoded = await inspectSolanaTransaction({
    transactionBase64: Buffer.from(new VersionedTransaction(message).serialize()).toString("base64")
  });
  assert.equal(decoded.transactionVersion, 1);
  assert.equal(decoded.instructions[0].classification, "token-2022");
});
