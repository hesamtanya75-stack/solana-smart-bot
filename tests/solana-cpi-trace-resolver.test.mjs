import test from "node:test";
import assert from "node:assert/strict";
import {
  AddressLookupTableAccount,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction
} from "@solana/web3.js";
import { resolveCpiTraceAccountKeys } from "../solana-cpi-trace-resolver.js";

const payer = new PublicKey("SysvarC1ock11111111111111111111111111111111");
const recipient = new PublicKey("SysvarRent111111111111111111111111111111111");
const blockhash = "11111111111111111111111111111111";

function buildFixture({ useLookupTable = false } = {}) {
  const lookupKey = new PublicKey("AddressLookupTab1e1111111111111111111111111");
  const lookupTable = new AddressLookupTableAccount({
    key: lookupKey,
    state: {
      deactivationSlot: BigInt("18446744073709551615"),
      lastExtendedSlot: 0,
      lastExtendedSlotStartIndex: 0,
      authority: undefined,
      addresses: useLookupTable ? [recipient] : []
    }
  });
  const instruction = SystemProgram.transfer({
    fromPubkey: payer,
    toPubkey: recipient,
    lamports: 1
  });
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: [instruction]
  }).compileToV0Message(useLookupTable ? [lookupTable] : []);
  const transaction = new VersionedTransaction(message);
  const programIdIndex = message.staticAccountKeys.findIndex(key =>
    key.equals(SystemProgram.programId));
  const recipientIndex = useLookupTable
    ? message.staticAccountKeys.length
    : message.staticAccountKeys.findIndex(key => key.equals(recipient));
  return {
    transaction,
    transactionBase64: Buffer.from(transaction.serialize()).toString("base64"),
    lookupTable,
    lookupTableAccounts: useLookupTable ? [lookupTable] : [],
    programIdIndex,
    recipientIndex
  };
}

test("resolves CPI program and account indexes against the compiled v0 static keys", () => {
  const fixture = buildFixture();
  const result = resolveCpiTraceAccountKeys({
    transactionBase64: fixture.transactionBase64,
    innerInstructions: [{
      index: 0,
      instructions: [{
        programIdIndex: fixture.programIdIndex,
        accounts: [fixture.recipientIndex],
        data: "3Bxs",
        stackHeight: 2
      }]
    }]
  });

  assert.equal(result.ok, true);
  assert.equal(result.accountIndexesResolved, true);
  assert.equal(result.lookupTableCount, 0);
  assert.equal(result.resolvedGroups[0].topLevelInstructionIndex, 0);
  assert.equal(result.resolvedGroups[0].topLevelProgramId, SystemProgram.programId.toBase58());
  assert.equal(result.resolvedGroups[0].instructions[0].programId, SystemProgram.programId.toBase58());
  assert.deepEqual(result.resolvedGroups[0].instructions[0].accounts, [recipient.toBase58()]);
  assert.equal(result.cpiSemanticsVerified, false);
  assert.equal(result.authorization, false);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});

test("resolves CPI indexes that point into the v0 loaded address segment", () => {
  const fixture = buildFixture({ useLookupTable: true });
  assert.equal(fixture.transaction.message.addressTableLookups.length, 1);
  assert.ok(fixture.recipientIndex >= fixture.transaction.message.staticAccountKeys.length);

  const result = resolveCpiTraceAccountKeys({
    transactionBase64: fixture.transactionBase64,
    innerInstructions: [{
      index: 0,
      instructions: [{
        programIdIndex: fixture.programIdIndex,
        accounts: [fixture.recipientIndex],
        data: "",
        stackHeight: 2
      }]
    }],
    lookupTableAccounts: fixture.lookupTableAccounts
  });

  assert.equal(result.ok, true);
  assert.equal(result.lookupTableCount, 1);
  assert.deepEqual(result.lookupTableKeys, [fixture.lookupTable.key.toBase58()]);
  assert.equal(result.totalAccountKeyCount, fixture.transaction.message.staticAccountKeys.length + 1);
  assert.deepEqual(result.resolvedGroups[0].instructions[0].accounts, [recipient.toBase58()]);
  assert.equal(result.lookupTableFreshnessVerified, false);
  assert.equal(result.cpiSemanticsVerified, false);
  assert.equal(result.authorization, false);
});

test("fails closed when lookup table accounts are missing, extra, or mismatched", () => {
  const fixture = buildFixture({ useLookupTable: true });
  const trace = [{
    index: 0,
    instructions: [{
      programIdIndex: fixture.programIdIndex,
      accounts: [fixture.recipientIndex],
      data: "",
      stackHeight: 2
    }]
  }];

  for (const lookupTableAccounts of [[], [new AddressLookupTableAccount({
    key: new PublicKey("SysvarRent111111111111111111111111111111111"),
    state: {
      deactivationSlot: BigInt("18446744073709551615"),
      lastExtendedSlot: 0,
      lastExtendedSlotStartIndex: 0,
      authority: undefined,
      addresses: [recipient]
    }
  })]]) {
    const result = resolveCpiTraceAccountKeys({
      transactionBase64: fixture.transactionBase64,
      innerInstructions: trace,
      lookupTableAccounts
    });
    assert.equal(result.ok, false);
    assert.equal(result.authorization, false);
    assert.equal(result.signed, false);
    assert.equal(result.submitted, false);
  }
});

test("rejects top-level instruction indexes and inner account indexes outside the compiled message", () => {
  const fixture = buildFixture();
  const invalid = [
    [{ index: 1, instructions: [] }],
    [{ index: 0, instructions: [{ programIdIndex: 255, accounts: [], data: "" }] }],
    [{ index: 0, instructions: [{ programIdIndex: fixture.programIdIndex, accounts: [255], data: "" }] }],
    [{ index: 0, instructions: [{ programIdIndex: fixture.programIdIndex, accounts: [], data: "", stackHeight: 65 }] }],
    [{ index: 0, instructions: [] }, { index: 0, instructions: [] }],
    [{ index: 0, instructions: [{ programIdIndex: fixture.programIdIndex, accounts: [], data: "0" }] }]
  ];

  for (const innerInstructions of invalid) {
    const result = resolveCpiTraceAccountKeys({
      transactionBase64: fixture.transactionBase64,
      innerInstructions
    });
    assert.equal(result.ok, false);
    assert.equal(result.execution, "not-authorized");
    assert.equal(result.semanticVerification, false);
  }
});

test("rejects impossible CPI stack-height starts and upward jumps", () => {
  const fixture = buildFixture();
  const resolve = instructions => resolveCpiTraceAccountKeys({
    transactionBase64: fixture.transactionBase64,
    innerInstructions: [{ index: 0, instructions }]
  });
  const inner = (stackHeight) => ({
    programIdIndex: fixture.programIdIndex,
    accounts: [fixture.recipientIndex],
    data: "",
    stackHeight
  });

  assert.equal(resolve([inner(1)]).ok, false);
  assert.equal(resolve([inner(4)]).ok, false);
  assert.equal(resolve([inner(2), inner(4)]).ok, false);
  assert.equal(resolve([inner(2), inner(3), inner(2), inner(3)]).ok, true);
  assert.equal(resolve([inner(2), inner(3), inner(2)]).ok, true);
});

test("does not infer stack-height continuity across entries with missing metadata", () => {
  const fixture = buildFixture();
  const resolve = instructions => resolveCpiTraceAccountKeys({
    transactionBase64: fixture.transactionBase64,
    innerInstructions: [{ index: 0, instructions }]
  });
  const inner = stackHeight => ({
    programIdIndex: fixture.programIdIndex,
    accounts: [fixture.recipientIndex],
    data: "",
    ...(stackHeight === undefined ? {} : { stackHeight })
  });

  assert.equal(resolve([inner(undefined), inner(3)]).ok, true);
  assert.equal(resolve([inner(2), inner(undefined), inner(4)]).ok, true);
  assert.equal(resolve([inner(2), inner(undefined), inner(4), inner(6)]).ok, false);
  assert.equal(resolve([inner(undefined), inner(undefined)]).ok, true);
});

test("rejects a transaction with a nonzero signature", () => {
  const fixture = buildFixture();
  fixture.transaction.signatures[0][0] = 1;
  const result = resolveCpiTraceAccountKeys({
    transactionBase64: Buffer.from(fixture.transaction.serialize()).toString("base64"),
    innerInstructions: []
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /unsigned transaction signatures/);
});

test("rejects malformed bytes and non-v0 legacy messages", () => {
  const malformed = resolveCpiTraceAccountKeys({
    transactionBase64: "not-base64",
    innerInstructions: []
  });
  assert.equal(malformed.ok, false);

  const legacyMessage = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: [SystemProgram.transfer({ fromPubkey: payer, toPubkey: recipient, lamports: 1 })]
  }).compileToLegacyMessage();
  const legacyTransaction = new VersionedTransaction(legacyMessage);
  const legacy = resolveCpiTraceAccountKeys({
    transactionBase64: Buffer.from(legacyTransaction.serialize()).toString("base64"),
    innerInstructions: []
  });
  assert.equal(legacy.ok, false);
  assert.match(legacy.reason, /v0 compiled messages/);
});
