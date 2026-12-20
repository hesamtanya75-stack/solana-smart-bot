import test from "node:test";
import assert from "node:assert/strict";
import {
  AddressLookupTableAccount,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction
} from "@solana/web3.js";
import { decodeCompiledTopLevelTokenInstructions } from "../solana-compiled-token-instruction-decoder.js";

const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const key = (n) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (n + i) & 255));
const authority = key(1);
const source = key(40);
const mint = key(80);
const destination = key(120);

function transaction({ signed = false, tag = 12 } = {}) {
  const data = Buffer.alloc(10);
  data[0] = tag;
  data.writeBigUInt64LE(123n, 1);
  data[9] = 6;
  const instruction = new TransactionInstruction({
    programId: TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false }
    ],
    data
  });
  const message = new TransactionMessage({
    payerKey: key(220),
    recentBlockhash: key(180).toBase58(),
    instructions: [instruction]
  }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  if (signed) tx.signatures[0] = new Uint8Array(64).fill(1);
  return Buffer.from(tx.serialize()).toString("base64");
}

test("decodes TransferChecked from compiled message account keys and privileges", () => {
  const result = decodeCompiledTopLevelTokenInstructions({
    transactionBase64: transaction()
  });
  assert.equal(result.ok, true);
  assert.equal(result.source, "serialized-unsigned-v0-message");
  assert.equal(result.decodedInstructions.length, 1);
  const decoded = result.decodedInstructions[0].decoded;
  assert.equal(decoded.kind, "spl-token-transfer-checked");
  assert.equal(decoded.source, source.toBase58());
  assert.equal(decoded.mint, mint.toBase58());
  assert.equal(decoded.destination, destination.toBase58());
  assert.equal(decoded.authority, authority.toBase58());
  assert.equal(decoded.amountAtomic, "123");
  assert.equal(decoded.decimals, 6);
  assert.equal(result.authorization, false);
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});

test("rejects signed transactions and malformed serialized input fail-closed", () => {
  assert.equal(
    decodeCompiledTopLevelTokenInstructions({ transactionBase64: transaction({ signed: true }) }).ok,
    false
  );
  assert.equal(
    decodeCompiledTopLevelTokenInstructions({ transactionBase64: "not-base64!" }).ok,
    false
  );
});

test("does not accept caller-supplied decoded instruction metadata", () => {
  const result = decodeCompiledTopLevelTokenInstructions({
    transactionBase64: transaction(),
    decoded: { ok: true, kind: "spl-token-transfer-checked" },
    instructions: [{ programId: TOKEN_PROGRAM_ID.toBase58() }]
  });
  assert.equal(result.ok, true);
  assert.equal(result.decodedInstructions.length, 1);
});


test("rejects unsupported Token Program instruction variants instead of silently skipping", () => {
  const result = decodeCompiledTopLevelTokenInstructions({
    transactionBase64: transaction({ tag: 3 })
  });
  assert.equal(result.ok, false);
  assert.equal(result.authorization, false);
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});


test("rejects lookup-table objects not referenced by the compiled message", () => {
  const unrelated = new AddressLookupTableAccount({
    key: new PublicKey("AddressLookupTab1e1111111111111111111111111"),
    state: {
      deactivationSlot: (1n << 64n) - 1n,
      lastExtendedSlot: 0,
      lastExtendedSlotStartIndex: 0,
      authority: undefined,
      addresses: []
    }
  });
  const result = decodeCompiledTopLevelTokenInstructions({
    transactionBase64: transaction(),
    lookupTableAccounts: [unrelated]
  });
  assert.equal(result.ok, false);
  assert.equal(result.authorization, false);
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});
