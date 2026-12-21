import test from "node:test";
import assert from "node:assert/strict";
import cpi from "../solana-cpi-evidence.js";

const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SIGNATURE = "1".repeat(64);
function transaction({ innerInstructions = [{ index: 0, instructions: [{ programId: TOKEN, accounts: [0], stackHeight: 2 }] }],
  err = null, loadedAddresses } = {}) {
  return {
    slot: 50,
    transaction: { signatures: [SIGNATURE], message: { accountKeys: [SYSTEM, TOKEN], instructions: [{ programId: SYSTEM }] } },
    meta: { err, innerInstructions, ...(loadedAddresses ? { loadedAddresses } : {}) }
  };
}

test("CPI verifier accepts confirmed inner instruction from reviewed allowlist", () => {
  const result = cpi.verifyCpiTrace({ transaction: transaction(), allowedProgramIds: [TOKEN], expectedProgramIds: [TOKEN] });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.innerInstructionCount, 1);
  assert.deepEqual(result.observedProgramIds, [TOKEN]);
});
test("CPI verifier rejects missing allowlist, failed transaction, and absent trace", () => {
  assert.equal(cpi.verifyCpiTrace({ transaction: transaction(), allowedProgramIds: [] }).ok, false);
  assert.equal(cpi.verifyCpiTrace({ transaction: transaction({ err: { InstructionError: [0, "x"] } }), allowedProgramIds: [TOKEN] }).ok, false);
  assert.equal(cpi.verifyCpiTrace({ transaction: transaction({ innerInstructions: [] }), allowedProgramIds: [TOKEN] }).ok, false);
});
test("CPI verifier rejects unreviewed programs and missing expected invocations", () => {
  assert.equal(cpi.verifyCpiTrace({ transaction: transaction({ innerInstructions: [{ index: 0, instructions: [{ programId: SYSTEM }] }] }), allowedProgramIds: [TOKEN] }).ok, false);
  assert.equal(cpi.verifyCpiTrace({ transaction: transaction(), allowedProgramIds: [TOKEN], expectedProgramIds: [SYSTEM] }).ok, false);
});
test("CPI verifier validates outer indexes, duplicates, account indexes, and stack height", () => {
  assert.equal(cpi.verifyCpiTrace({ transaction: transaction({ innerInstructions: [{ index: 4, instructions: [{ programId: TOKEN }] }] }), allowedProgramIds: [TOKEN] }).ok, false);
  assert.equal(cpi.verifyCpiTrace({ transaction: transaction({ innerInstructions: [{ index: 0, instructions: [{ programId: TOKEN }] }, { index: 0, instructions: [{ programId: TOKEN }] }] }), allowedProgramIds: [TOKEN] }).ok, false);
  assert.equal(cpi.verifyCpiTrace({ transaction: transaction({ innerInstructions: [{ index: 0, instructions: [{ programId: TOKEN, accounts: [99] }] }] }), allowedProgramIds: [TOKEN] }).ok, false);
  assert.equal(cpi.verifyCpiTrace({ transaction: transaction({ innerInstructions: [{ index: 0, instructions: [{ programId: TOKEN, stackHeight: 1 }] }] }), allowedProgramIds: [TOKEN] }).ok, false);
});
test("CPI verifier resolves compiled program indexes against static and loaded account keys", () => {
  const tx = transaction({ innerInstructions: [{ index: 0, instructions: [{ programIdIndex: 2, accounts: [2], stackHeight: 2 }] }],
    loadedAddresses: { writable: [TOKEN], readonly: [] } });
  const result = cpi.verifyCpiTrace({ transaction: tx, allowedProgramIds: [TOKEN] });
  assert.equal(result.ok, true, result.reason);
});
test("CPI RPC fetch requests confirmed transaction and returns source evidence", async () => {
  const result = await cpi.fetchAndVerifyCpiTrace({
    signature: SIGNATURE, allowedProgramIds: [TOKEN], expectedProgramIds: [TOKEN],
    rpcRequest: async (method, params) => {
      assert.equal(method, "getTransaction");
      assert.deepEqual(params, [SIGNATURE, { commitment: "confirmed", encoding: "json", maxSupportedTransactionVersion: 0 }]);
      return { result: transaction() };
    }
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.slot, 50);
  assert.equal(result.source, "solana-json-rpc");
});
test("CPI RPC fetch rejects invalid signature, missing transaction, and transport errors", async () => {
  assert.equal((await cpi.fetchAndVerifyCpiTrace({ signature: "bad", rpcRequest: async () => ({ result: transaction() }), allowedProgramIds: [TOKEN] })).ok, false);
  assert.equal((await cpi.fetchAndVerifyCpiTrace({ signature: SIGNATURE, rpcRequest: async () => ({ result: null }), allowedProgramIds: [TOKEN] })).ok, false);\n  assert.equal((await cpi.fetchAndVerifyCpiTrace({ signature: SIGNATURE, rpcRequest: async () => ({ result: { ...transaction(), transaction: { ...transaction().transaction, signatures: ["2".repeat(64)] } } }), allowedProgramIds: [TOKEN] })).ok, false);\n  assert.equal((await cpi.fetchAndVerifyCpiTrace({ signature: SIGNATURE, rpcRequest: async () => ({ result: { ...transaction(), slot: 0 } }), allowedProgramIds: [TOKEN] })).ok, false);
  assert.equal((await cpi.fetchAndVerifyCpiTrace({ signature: SIGNATURE, rpcRequest: async () => { throw new Error("offline"); }, allowedProgramIds: [TOKEN] })).ok, false);
});

test("CPI verifier rejects malformed allowlist public keys and missing account arrays", () => {
  assert.equal(cpi.verifyCpiTrace({ transaction: transaction(), allowedProgramIds: ["not-a-public-key"] }).ok, false);
  const malformed = transaction({ innerInstructions: [{ index: 0, instructions: [{ programId: TOKEN }] }] });
  assert.equal(cpi.verifyCpiTrace({ transaction: malformed, allowedProgramIds: [TOKEN] }).ok, false);
});
