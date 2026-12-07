import test from "node:test";
import assert from "node:assert/strict";
import { PublicKey, SystemProgram, VersionedTransaction } from "@solana/web3.js";
import { createReadOnlyAddressLookupTableResolver } from "../solana-readonly-lookup-table-rpc.js";
import { buildUnsignedSwapTransaction } from "../solana-unsigned-swap-builder.js";

const owner = "SysvarC1ock11111111111111111111111111111111";
const inputMint = "So11111111111111111111111111111111111111112";
const outputMint = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const recipient = "SysvarRent111111111111111111111111111111111";
const blockhash = "11111111111111111111111111111111";
const programId = SystemProgram.programId.toBase58();
const computeBudgetProgram = "ComputeBudget111111111111111111111111111111";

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
      maxFeeLamports: "10000",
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

test("enforces the fee ceiling against bounded compute-unit price and limit instructions", async () => {
  const input = fixture();
  const limit = Buffer.alloc(5);
  limit[0] = 2;
  limit.writeUInt32LE(1_400_000, 1);
  const price = Buffer.alloc(9);
  price[0] = 3;
  price.writeBigUInt64LE(100_000n, 1);
  input.expected.allowedProgramIds.push(computeBudgetProgram);
  input.buildResponse.computeBudgetInstructions = [
    { programId: computeBudgetProgram, accounts: [], data: limit.toString("base64") },
    { programId: computeBudgetProgram, accounts: [], data: price.toString("base64") }
  ];
  const rejected = await buildUnsignedSwapTransaction(input);
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /fee ceiling/);
  assert.equal(rejected.execution, "not-authorized");

  const accepted = fixture();
  accepted.expected.allowedProgramIds.push(computeBudgetProgram);
  accepted.buildResponse.computeBudgetInstructions = [
    { programId: computeBudgetProgram, accounts: [], data: limit.toString("base64") }
  ];
  const result = await buildUnsignedSwapTransaction(accepted);
  assert.equal(result.ok, true);
  assert.equal(result.estimatedFeeLamports, "5000");
  assert.equal(result.maxFeeLamports, "10000");
});

test("rejects non-compute-budget programs and duplicate compute-budget settings", async () => {
  const wrongProgram = fixture();
  wrongProgram.buildResponse.computeBudgetInstructions = [{
    programId,
    accounts: [],
    data: Buffer.from([2, 1, 0, 0, 0]).toString("base64")
  }];
  assert.equal((await buildUnsignedSwapTransaction(wrongProgram)).ok, false);

  const duplicate = fixture();
  duplicate.expected.allowedProgramIds.push(computeBudgetProgram);
  const limit = Buffer.alloc(5);
  limit[0] = 2;
  limit.writeUInt32LE(200_000, 1);
  duplicate.buildResponse.computeBudgetInstructions = [0, 1].map(() => ({
    programId: computeBudgetProgram,
    accounts: [],
    data: limit.toString("base64")
  }));
  assert.equal((await buildUnsignedSwapTransaction(duplicate)).ok, false);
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


test("rejects duplicate addresses inside a Jupiter lookup-table address list before resolver access", async () => {
  const lookup = "AddressLookupTab1e1111111111111111111111111";
  let resolverCalled = false;
  const input = fixture({
    resolveAddressLookupTables: async () => {
      resolverCalled = true;
      return [];
    }
  });
  input.buildResponse.addressesByLookupTableAddress = {
    [lookup]: [recipient, recipient]
  };

  const result = await buildUnsignedSwapTransaction(input);
  assert.equal(result.ok, false);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
  assert.equal(resolverCalled, false);
});

test("integrates builder descriptors with the finalized read-only ALT resolver and compiled v0 indexes", async () => {
  const tableKey = new PublicKey("AddressLookupTab1e1111111111111111111111111");
  const tableAddresses = [new PublicKey(recipient), new PublicKey(inputMint)];
  const tableBytes = Buffer.alloc(56 + tableAddresses.length * 32);
  tableBytes.writeUInt32LE(1, 0);
  tableBytes.writeBigUInt64LE(0xffffffffffffffffn, 4);
  tableBytes.writeBigUInt64LE(9n, 12);
  tableBytes.writeUInt8(0, 20);
  tableBytes.writeUInt8(0, 21);
  tableAddresses.forEach((address, index) =>
    Buffer.from(address.toBytes()).copy(tableBytes, 56 + index * 32));

  let rpcRequest;
  const resolveAddressLookupTables = createReadOnlyAddressLookupTableResolver({
    rpcUrl: "https://rpc.example.invalid",
    fetchImpl: async (_url, init) => {
      rpcRequest = JSON.parse(init.body);
      return {
        ok: true,
        headers: { get: () => null },
        text: async () => JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            context: { slot: 10 },
            value: [{
              executable: false,
              owner: tableKey.toBase58(),
              data: [tableBytes.toString("base64"), "base64"]
            }]
          }
        })
      };
    }
  });

  const input = fixture({ resolveAddressLookupTables });
  input.buildResponse.swapInstruction.accounts.push({
    pubkey: inputMint, isSigner: false, isWritable: false
  });
  input.buildResponse.addressesByLookupTableAddress = {
    [tableKey.toBase58()]: tableAddresses.map(address => address.toBase58())
  };

  const result = await buildUnsignedSwapTransaction(input);
  assert.equal(result.ok, true);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
  assert.equal(rpcRequest.method, "getMultipleAccounts");
  assert.deepEqual(rpcRequest.params[0], [tableKey.toBase58()]);
  assert.deepEqual(rpcRequest.params[1], { commitment: "finalized", encoding: "base64" });

  const transaction = VersionedTransaction.deserialize(
    Buffer.from(result.transactionBase64, "base64")
  );
  assert.equal(transaction.message.addressTableLookups.length, 1);
  const compiledLookup = transaction.message.addressTableLookups[0];
  assert.equal(compiledLookup.accountKey.toBase58(), tableKey.toBase58());
  assert.deepEqual(Array.from(compiledLookup.writableIndexes), [0]);
  assert.deepEqual(Array.from(compiledLookup.readonlyIndexes), [1]);
  assert.equal(
    transaction.message.staticAccountKeys.some(key => key.toBase58() === recipient),
    false
  );
});
