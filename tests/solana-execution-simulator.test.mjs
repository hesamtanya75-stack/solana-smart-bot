import test from "node:test";
import assert from "node:assert/strict";
import { simulateUnsignedSwap } from "../solana-execution-simulator.js";
import { PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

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


test("uses the concrete SDK inspector by default and refuses incomplete semantic evidence before RPC", async () => {
  const feePayer = new PublicKey(key);
  const message = new TransactionMessage({
    payerKey: feePayer,
    recentBlockhash: key,
    instructions: [new TransactionInstruction({
      programId: new PublicKey(program),
      keys: [{ pubkey: feePayer, isSigner: true, isWritable: false }],
      data: Buffer.alloc(0)
    })]
  }).compileToLegacyMessage();
  const transactionBase64 = Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
  let rpcCalls = 0;
  const result = await simulateUnsignedSwap({
    transactionBase64,
    expected,
    simulateRpc: async () => {
      rpcCalls++;
      return { value: { err: null } };
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /semantically incomplete/);
  assert.equal(rpcCalls, 0);
});
