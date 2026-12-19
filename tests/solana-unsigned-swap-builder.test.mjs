import test from "node:test";
import assert from "node:assert/strict";
import { AddressLookupTableAccount, PublicKey, SystemProgram } from "@solana/web3.js";
import { buildUnsignedSwapTransaction } from "../solana-unsigned-swap-builder.js";

const owner = "SysvarC1ock11111111111111111111111111111111";
const inputMint = "So11111111111111111111111111111111111111112";
const outputMint = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const recipient = "SysvarRent111111111111111111111111111111111";
const blockhash = "11111111111111111111111111111111";
const programId = SystemProgram.programId.toBase58();

function fixture(overrides = {}) {
  const instruction = {
    programId,
    accounts: [
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: recipient, isSigner: false, isWritable: true }
    ],
    data: Buffer.from([1, 2, 3]).toString("base64")
  };
  return {
    expected: {
      side: "buy",
      owner,
      inputMint,
      outputMint,
      amountAtomic: "1000",
      minimumOutputAtomic: "900",
      allowedProgramIds: [programId]
    },
    buildResponse: {
      inputMint,
      outputMint,
      inAmount: "1000",
      outAmount: "950",
      otherAmountThreshold: "910",
      taker: owner,
      computeBudgetInstructions: [],
      setupInstructions: [],
      swapInstruction: instruction,
      cleanupInstruction: null,
      otherInstructions: [],
      addressesByLookupTableAddress: {}
    },
    recentBlockhash: blockhash,
    ...overrides
  };
}

test("builds a bounded unsigned Buy transaction without authorizing execution", async () => {
  const result = await buildUnsignedSwapTransaction(fixture());
  assert.equal(result.ok, true);
  assert.equal(result.mode, "unsigned-swap-construction-only");
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.authorization, false);
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
  assert.equal(result.semanticVerification, "not-performed");
  assert.equal(result.quoteAuthenticityVerified, false);
  assert.equal(result.signerPublicKeys.length, 1);
  assert.equal(result.signerPublicKeys[0], owner);
  assert.ok(result.transactionBytes <= 1232);
  assert.match(result.transactionBase64, /^[A-Za-z0-9+/]+={0,2}$/);
});

test("supports Sell intent using the same non-authorizing transaction assembly boundary", async () => {
  const input = fixture();
  input.expected.side = "sell";
  input.expected.inputMint = outputMint;
  input.expected.outputMint = inputMint;
  input.buildResponse.inputMint = outputMint;
  input.buildResponse.outputMint = inputMint;
  const result = await buildUnsignedSwapTransaction(input);
  assert.equal(result.ok, true);
  assert.equal(result.side, "sell");
  assert.equal(result.execution, "not-authorized");
});

test("rejects a minimum threshold above the quoted output", async () => {
  const input = fixture();
  input.buildResponse.outAmount = "950";
  input.buildResponse.otherAmountThreshold = "951";
  const result = await buildUnsignedSwapTransaction(input);
  assert.equal(result.ok, false);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});

test("rejects a Jupiter taker that conflicts with the immutable wallet owner", async () => {
  const input = fixture();
  input.buildResponse.taker = recipient;
  const result = await buildUnsignedSwapTransaction(input);
  assert.equal(result.ok, false);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});

test("accepts an omitted optional Jupiter taker without weakening instruction-owner binding", async () => {
  const input = fixture();
  delete input.buildResponse.taker;
  const result = await buildUnsignedSwapTransaction(input);
  assert.equal(result.ok, true);
  assert.equal(result.owner, owner);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});

test("rejects a quoted output below the immutable minimum even when the threshold claims otherwise", async () => {
  const input = fixture();
  input.buildResponse.outAmount = "899";
  input.buildResponse.otherAmountThreshold = "900";
  const result = await buildUnsignedSwapTransaction(input);
  assert.equal(result.ok, false);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});

test("rejects mismatched owner, mints, input amount, or minimum output", async () => {
  const cases = [
    input => { input.buildResponse.swapInstruction.accounts[0].pubkey = recipient; },
    input => { input.buildResponse.inputMint = recipient; },
    input => { input.buildResponse.inAmount = "1001"; },
    input => { input.buildResponse.otherAmountThreshold = "899"; }
  ];
  for (const change of cases) {
    const input = fixture();
    change(input);
    const result = await buildUnsignedSwapTransaction(input);
    assert.equal(result.ok, false);
    assert.equal(result.execution, "not-authorized");
    assert.equal(result.signed, false);
    assert.equal(result.submitted, false);
  }
});

test("rejects extra signers and programs outside the explicit allowlist", async () => {
  const extraSigner = fixture();
  extraSigner.buildResponse.swapInstruction.accounts.push({
    pubkey: recipient, isSigner: true, isWritable: false
  });
  assert.equal((await buildUnsignedSwapTransaction(extraSigner)).ok, false);

  const disallowed = fixture();
  disallowed.buildResponse.swapInstruction.programId = recipient;
  assert.equal((await buildUnsignedSwapTransaction(disallowed)).ok, false);
});

test("rejects malformed instruction data, invalid blockhash, and oversized transactions", async () => {
  const malformed = fixture();
  malformed.buildResponse.swapInstruction.data = "not-base64";
  assert.equal((await buildUnsignedSwapTransaction(malformed)).ok, false);

  const noBlockhash = fixture({ recentBlockhash: "not-a-public-key" });
  assert.equal((await buildUnsignedSwapTransaction(noBlockhash)).ok, false);

  const tooLarge = fixture({ maxTransactionBytes: 1 });
  assert.equal((await buildUnsignedSwapTransaction(tooLarge)).ok, false);
});

test("requires exact read-only lookup table resolution when Jupiter returns lookup tables", async () => {
  const lookup = "AddressLookupTab1e1111111111111111111111111";
  const missingResolver = fixture();
  missingResolver.buildResponse.addressesByLookupTableAddress = { [lookup]: [] };
  assert.equal((await buildUnsignedSwapTransaction(missingResolver)).ok, false);

  const mismatchedResolver = fixture({
    resolveAddressLookupTables: async () => []
  });
  mismatchedResolver.buildResponse.addressesByLookupTableAddress = { [lookup]: [] };
  assert.equal((await buildUnsignedSwapTransaction(mismatchedResolver)).ok, false);
});

test("rejects malformed immutable order bindings and unsupported sides", async () => {
  const badSide = fixture();
  badSide.expected.side = "swap";
  assert.equal((await buildUnsignedSwapTransaction(badSide)).ok, false);

  const badAmount = fixture();
  badAmount.expected.amountAtomic = "1e3";
  assert.equal((await buildUnsignedSwapTransaction(badAmount)).ok, false);
});


test("rejects Jupiter tip instructions rather than silently dropping them", async () => {
  const input = fixture();
  input.buildResponse.tipInstruction = {
    programId,
    accounts: [],
    data: Buffer.from([1]).toString("base64")
  };
  assert.equal((await buildUnsignedSwapTransaction(input)).ok, false);
});


test("rejects empty, duplicate, oversized, and malformed program allowlists", async () => {
  const cases = [
    input => { input.expected.allowedProgramIds = []; },
    input => { input.expected.allowedProgramIds = [programId, programId]; },
    input => { input.expected.allowedProgramIds = Array.from({ length: 33 }, () => programId); },
    input => { input.expected.allowedProgramIds = ["not-a-public-key"]; },
    input => { delete input.expected.allowedProgramIds; }
  ];

  for (const mutate of cases) {
    const input = fixture();
    mutate(input);
    const result = await buildUnsignedSwapTransaction(input);
    assert.equal(result.ok, false);
    assert.equal(result.execution, "not-authorized");
    assert.equal(result.authorization, undefined);
    assert.equal(result.signed, false);
    assert.equal(result.submitted, false);
  }
});

test("rejects an instruction program not present in the supplied allowlist", async () => {
  const input = fixture();
  input.buildResponse.swapInstruction.programId = recipient;
  const result = await buildUnsignedSwapTransaction(input);
  assert.equal(result.ok, false);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});

test("caller-supplied program IDs remain untrusted input and never authorize execution", async () => {
  const input = fixture();
  // Deliberately substitute a different valid program and let the caller add
  // it to the supplied list. Construction may succeed, but this is not a
  // governed allowlist or semantic instruction approval.
  input.expected.allowedProgramIds = [recipient];
  input.buildResponse.swapInstruction.programId = recipient;

  const result = await buildUnsignedSwapTransaction(input);
  assert.equal(result.ok, true);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.authorization, false);
  assert.equal(result.semanticVerification, "not-performed");
  assert.equal(result.quoteAuthenticityVerified, false);
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});


test("arbitrary instruction bytes never imply semantic verification or execution authorization", async () => {
  const input = fixture();
  // This byte sequence is intentionally not tied to an approved program ABI.
  // The builder may assemble it for offline inspection, but must not claim
  // that its instruction variant, accounts, or CPI semantics were verified.
  input.buildResponse.swapInstruction.data = Buffer.from([255, 0, 127, 1]).toString("base64");

  const result = await buildUnsignedSwapTransaction(input);
  assert.equal(result.ok, true);
  assert.equal(result.semanticVerification, "not-performed");
  assert.equal(result.authorization, false);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});


test("snapshots the order binding and quote before asynchronous ALT resolution", async () => {
  const input = fixture();
  const lookup = "AddressLookupTab1e1111111111111111111111111";
  const lookupTable = new AddressLookupTableAccount({
    key: new PublicKey(lookup),
    state: {
      deactivationSlot: (1n << 64n) - 1n,
      lastExtendedSlot: 0,
      lastExtendedSlotStartIndex: 0,
      authority: undefined,
      addresses: []
    }
  });
  input.buildResponse.addressesByLookupTableAddress = { [lookup]: [] };
  input.resolveAddressLookupTables = async () => {
    // Mutating the original lookup map after the builder snapshots it must
    // not change the expected table contents used for comparison.
    input.buildResponse.addressesByLookupTableAddress[lookup].push(recipient);
    // Simulate a hostile or buggy async resolver mutating caller-owned objects.
    input.expected.owner = recipient;
    input.expected.inputMint = recipient;
    input.expected.minimumOutputAtomic = "999999";
    input.expected.allowedProgramIds.splice(0, 1, recipient);
    input.buildResponse.outAmount = "1";
    input.buildResponse.otherAmountThreshold = "1";
    return [lookupTable];
  };

  const result = await buildUnsignedSwapTransaction(input);
  assert.equal(result.ok, true);
  assert.equal(result.owner, owner);
  assert.equal(result.inputMint, inputMint);
  assert.equal(result.minimumOutputAtomic, "900");
  assert.equal(result.quotedOutputAtomic, "950");
  assert.equal(result.quotedMinimumOutputAtomic, "910");
  assert.deepEqual(result.signerPublicKeys, [owner]);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.authorization, false);
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});
