import test from "node:test";
import "./solana-unsigned-swap-builder.test.mjs";
import assert from "node:assert/strict";
import { simulateUnsignedSwap } from "../solana-execution-simulator.js";
import { buildUnsignedSwapTransaction } from "../solana-unsigned-swap-builder.js";
import { PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

const key = "11111111111111111111111111111111";
const mintA = "So11111111111111111111111111111111111111112";
const mintB = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const program = "ComputeBudget111111111111111111111111111111";
const expected = {
  feePayer: key, recipient: key, inputMint: mintA, outputMint: mintB,
  inputAmountAtomic: "1000000000", minimumOutputAtomic: "900000",
  allowedProgramIds: [program]
};
const decoded = {
  isSigned: false, nonZeroSignatureCount: 0, requiredSignerCount: 1,
  signerPublicKeys: [key], feePayer: key, recipient: key,
  inputMint: mintA, outputMint: mintB,
  inputAmountAtomic: "1000000000", minimumOutputAtomic: "900000",
  recentBlockhash: key, programIds: [program], instructionCount: 2,
  semanticVerification: "complete"
};
const base = {
  transactionBase64: "AQ==", expected,
  inspectUnsignedTransaction: async () => decoded,
  simulateRpc: async () => ({ value: { err: null, unitsConsumed: 12345, logs: ["simulation ok"] } })
};

test("simulates a matching unsigned transaction without authorizing execution", async () => {
  let configSeen;
  const result = await simulateUnsignedSwap({
    ...base,
    simulateRpc: async (_bytes, config) => {
      configSeen = config;
      return { value: { err: null, unitsConsumed: 12345, logs: ["ok"] } };
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.recipient, expected.recipient);
  assert.equal(configSeen.sigVerify, false);
  assert.equal(configSeen.replaceRecentBlockhash, true);
  assert.equal(configSeen.commitment, "processed");
});


test("simulates a direction-reversed unsigned SELL binding without authorizing execution", async () => {
  const sellExpected = {
    ...expected,
    inputMint: expected.outputMint,
    outputMint: expected.inputMint,
    inputAmountAtomic: "900000",
    minimumOutputAtomic: "1000000000"
  };
  const sellDecoded = {
    ...decoded,
    inputMint: sellExpected.inputMint,
    outputMint: sellExpected.outputMint,
    inputAmountAtomic: sellExpected.inputAmountAtomic,
    minimumOutputAtomic: sellExpected.minimumOutputAtomic
  };
  let rpcCalls = 0;
  const result = await simulateUnsignedSwap({
    ...base,
    expected: sellExpected,
    inspectUnsignedTransaction: async () => sellDecoded,
    simulateRpc: async (_bytes, config) => {
      rpcCalls++;
      assert.equal(config.sigVerify, false);
      assert.equal(config.commitment, "processed");
      return { value: { err: null, unitsConsumed: 23456, logs: ["sell simulation ok"] } };
    }
  });
  assert.equal(rpcCalls, 1);
  assert.equal(result.ok, true);
  assert.equal(result.inputMint, sellExpected.inputMint);
  assert.equal(result.outputMint, sellExpected.outputMint);
  assert.equal(result.inputAmountAtomic, "900000");
  assert.equal(result.minimumOutputAtomic, "1000000000");
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
  assert.equal(result.execution, "not-authorized");
});

test("rejects a transaction marked signed before RPC simulation", async () => {
  let rpcCalls = 0;
  const result = await simulateUnsignedSwap({
    ...base,
    inspectUnsignedTransaction: async () => ({ ...decoded, isSigned: true }),
    simulateRpc: async () => { rpcCalls++; return { value: { err: null } }; }
  });
  assert.equal(result.ok, false);
  assert.equal(rpcCalls, 0);
});

test("rejects non-zero signatures and unexpected signers before RPC simulation", async () => {
  for (const change of [
    { nonZeroSignatureCount: 1 },
    { signerPublicKeys: [key, mintA] },
    { requiredSignerCount: 2 }
  ]) {
    let rpcCalls = 0;
    const result = await simulateUnsignedSwap({
      ...base,
      inspectUnsignedTransaction: async () => ({ ...decoded, ...change }),
      simulateRpc: async () => { rpcCalls++; return { value: { err: null } }; }
    });
    assert.equal(result.ok, false);
    assert.equal(rpcCalls, 0);
  }
});

test("rejects recipient, order binding, and program allowlist mismatches", async () => {
  for (const change of [
    { recipient: mintA },
    { feePayer: mintA },
    { inputAmountAtomic: "1000000001" },
    { programIds: [mintA] }
  ]) {
    let rpcCalls = 0;
    const result = await simulateUnsignedSwap({
      ...base,
      inspectUnsignedTransaction: async () => ({ ...decoded, ...change }),
      simulateRpc: async () => { rpcCalls++; return { value: { err: null } }; }
    });
    assert.equal(result.ok, false);
    assert.equal(rpcCalls, 0);
  }
});

test("rejects malformed base64, oversized bytes, and malformed expected bindings", async () => {
  assert.equal((await simulateUnsignedSwap({ ...base, transactionBase64: "not base64!" })).ok, false);
  assert.equal((await simulateUnsignedSwap({ ...base, transactionBase64: "AQI=", maxTransactionBytes: 1 })).ok, false);
  assert.equal((await simulateUnsignedSwap({ ...base, expected: { ...expected, inputAmountAtomic: "1e9" } })).ok, false);
  assert.equal((await simulateUnsignedSwap({ ...base, expected: { ...expected, recipient: "not-a-public-key" } })).ok, false);
});

test("fails closed on simulation errors and malformed RPC results", async () => {
  const failed = await simulateUnsignedSwap({
    ...base, simulateRpc: async () => ({ value: { err: { InstructionError: [0, "failed"] } } })
  });
  assert.equal(failed.ok, false);
  const malformed = await simulateUnsignedSwap({
    ...base, simulateRpc: async () => ({ value: { err: null, unitsConsumed: -1 } })
  });
  assert.equal(malformed.ok, false);
});

test("requires trusted inspection and read-only RPC adapters", async () => {
  const result = await simulateUnsignedSwap({ transactionBase64: "AQ==", expected });
  assert.equal(result.ok, false);
});


test("uses finalized token-account evidence by default but refuses incomplete swap semantics before RPC", async () => {
  const feePayer = new PublicKey(key);
  const sourceAccount = new PublicKey("SysvarC1ock11111111111111111111111111111111");
  const destinationAccount = new PublicKey("SysvarRent111111111111111111111111111111111");
  const inputMint = new PublicKey(mintA);
  const transferData = Buffer.alloc(10);
  transferData[0] = 12;
  transferData.writeBigUInt64LE(BigInt(expected.inputAmountAtomic), 1);
  transferData[9] = 9;
  const message = new TransactionMessage({
    payerKey: feePayer,
    recentBlockhash: key,
    instructions: [new TransactionInstruction({
      programId: new PublicKey(mintB),
      keys: [
        { pubkey: sourceAccount, isSigner: false, isWritable: true },
        { pubkey: inputMint, isSigner: false, isWritable: false },
        { pubkey: destinationAccount, isSigner: false, isWritable: true },
        { pubkey: feePayer, isSigner: true, isWritable: false }
      ],
      data: transferData
    })]
  }).compileToLegacyMessage();
  const transactionBase64 = Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
  let resolverCalls = 0;
  let rpcCalls = 0;
  const result = await simulateUnsignedSwap({
    transactionBase64,
    expected,
    resolveTokenAccounts: async descriptors => {
      resolverCalls++;
      return descriptors.map(item => ({
        address: item.address,
        kind: item.kind,
        tokenProgram: item.tokenProgram,
        mint: item.kind === "token-account" ? inputMint.toBase58() : undefined,
        owner: feePayer.toBase58(),
        amountAtomic: item.kind === "token-account" ? expected.inputAmountAtomic : undefined,
        decimals: item.kind === "mint" ? 9 : undefined,
        initialized: item.kind === "mint" ? true : undefined,
        slot: 900
      }));
    },
    simulateRpc: async () => {
      rpcCalls++;
      return { value: { err: null } };
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /semantically incomplete/);
  assert.equal(resolverCalls, 1);
  assert.equal(rpcCalls, 0);
});


test("refuses partial or missing semantic verification before RPC simulation", async () => {
  for (const semanticVerification of ["partial", "incomplete", undefined]) {
    const inspected = { ...decoded };
    if (semanticVerification === undefined) delete inspected.semanticVerification;
    else inspected.semanticVerification = semanticVerification;
    let rpcCalls = 0;
    const result = await simulateUnsignedSwap({
      ...base,
      inspectUnsignedTransaction: async () => inspected,
      simulateRpc: async () => { rpcCalls++; return { value: { err: null } }; }
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /semantically incomplete/);
    assert.equal(rpcCalls, 0);
  }
});


test("does not treat an assembled Jupiter-style unsigned transaction as semantically verified", async () => {
  const owner = "SysvarC1ock11111111111111111111111111111111";
  const recipient = "SysvarRent111111111111111111111111111111111";
  const recentBlockhash = key;
  const programId = SystemProgram.programId.toBase58();
  const instruction = {
    programId,
    accounts: [
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: recipient, isSigner: false, isWritable: true }
    ],
    data: Buffer.from([1, 2, 3]).toString("base64")
  };
  const built = await buildUnsignedSwapTransaction({
    expected: {
      side: "buy",
      owner,
      inputMint: mintA,
      outputMint: mintB,
      amountAtomic: "1000000000",
      minimumOutputAtomic: "900000",
      maxFeeLamports: "10000",
      allowedProgramIds: [programId]
    },
    buildResponse: {
      inputMint: mintA,
      outputMint: mintB,
      inAmount: "1000000000",
      outAmount: "950000",
      otherAmountThreshold: "900000",
      computeBudgetInstructions: [],
      setupInstructions: [],
      swapInstruction: instruction,
      cleanupInstruction: null,
      otherInstructions: [],
      addressesByLookupTableAddress: {}
    },
    recentBlockhash
  });
  assert.equal(built.ok, true);
  assert.equal(built.signed, false);
  assert.equal(built.submitted, false);
  assert.equal(built.execution, "not-authorized");

  let rpcCalls = 0;
  const simulated = await simulateUnsignedSwap({
    transactionBase64: built.transactionBase64,
    expected: {
      feePayer: owner,
      recipient,
      inputMint: mintA,
      outputMint: mintB,
      inputAmountAtomic: "1000000000",
      minimumOutputAtomic: "900000",
      maxFeeLamports: "10000",
      allowedProgramIds: [programId]
    },
    simulateRpc: async () => {
      rpcCalls++;
      return { value: { err: null } };
    }
  });

  assert.equal(simulated.ok, false);
  assert.match(simulated.reason, /semantically incomplete/);
  assert.equal(simulated.execution, "not-authorized");
  assert.equal(rpcCalls, 0);
});


test("does not treat an assembled Jupiter-style unsigned SELL transaction as semantically verified", async () => {
  const owner = "SysvarC1ock11111111111111111111111111111111";
  const recipient = "SysvarRent111111111111111111111111111111111";
  const sellInputMint = mintB;
  const sellOutputMint = mintA;
  const programId = SystemProgram.programId.toBase58();
  const instruction = {
    programId,
    accounts: [
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: recipient, isSigner: false, isWritable: true }
    ],
    data: Buffer.from([1, 2, 3]).toString("base64")
  };
  const built = await buildUnsignedSwapTransaction({
    expected: {
      side: "sell",
      owner,
      inputMint: sellInputMint,
      outputMint: sellOutputMint,
      amountAtomic: "1000000",
      minimumOutputAtomic: "900000000",
      maxFeeLamports: "10000",
      allowedProgramIds: [programId]
    },
    buildResponse: {
      inputMint: sellInputMint,
      outputMint: sellOutputMint,
      inAmount: "1000000",
      outAmount: "950000000",
      otherAmountThreshold: "900000000",
      computeBudgetInstructions: [],
      setupInstructions: [],
      swapInstruction: instruction,
      cleanupInstruction: null,
      otherInstructions: [],
      addressesByLookupTableAddress: {}
    },
    recentBlockhash: key
  });
  assert.equal(built.ok, true);
  assert.equal(built.side, "sell");
  assert.equal(built.signed, false);
  assert.equal(built.submitted, false);
  assert.equal(built.execution, "not-authorized");

  let rpcCalls = 0;
  const simulated = await simulateUnsignedSwap({
    transactionBase64: built.transactionBase64,
    expected: {
      feePayer: owner,
      recipient,
      inputMint: sellInputMint,
      outputMint: sellOutputMint,
      inputAmountAtomic: "1000000",
      minimumOutputAtomic: "900000000",
      allowedProgramIds: [programId]
    },
    simulateRpc: async () => {
      rpcCalls++;
      return { value: { err: null } };
    }
  });

  assert.equal(simulated.ok, false);
  assert.match(simulated.reason, /semantically incomplete/);
  assert.equal(simulated.execution, "not-authorized");
  assert.equal(rpcCalls, 0);
});
