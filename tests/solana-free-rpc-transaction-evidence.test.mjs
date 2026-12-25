import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const {
  verifyFreeRpcTransaction,
  fetchAndVerifyFreeRpcTransactionEvidence,
  isVerifiedFreeRpcTransactionEvidence
} = require("../solana-free-rpc-transaction-evidence.js");

const signature = "1111111111111111111111111111111111111111111111111111111111111111";
function fixture() {
  return {
    slot: 123,
    blockTime: 1700000000,
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: ["11111111111111111111111111111111", "Vote111111111111111111111111111111111111111"],
        instructions: [{ programIdIndex: 1, accounts: [0], data: "abc" }]
      }
    },
    meta: {
      err: null, fee: 5000,
      loadedAddresses: { writable: [], readonly: [] },
      innerInstructions: [{ index: 0, instructions: [{
        programId: "11111111111111111111111111111111", accounts: [0], data: "def", stackHeight: 2
      }]}],
      preTokenBalances: [{
        accountIndex: 0, mint: "So11111111111111111111111111111111111111112",
        owner: "11111111111111111111111111111111",
        programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
        uiTokenAmount: { amount: "10", decimals: 9 }
      }],
      postTokenBalances: []
    }
  };
}

test("free RPC evidence extracts transaction/CPI/token metadata but never claims historical account bytes", () => {
  const result = verifyFreeRpcTransaction({ transaction: fixture(), signature });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.transactionSlot, 123);
  assert.equal(result.cpiInstructionCount, 1);
  assert.equal(result.cpiInstructions[0].accounts[0], "11111111111111111111111111111111");
  assert.equal(result.preTokenBalances[0].amount, "10");
  assert.equal(result.historicalAccountBytesAvailable, false);
  assert.equal(result.transactionTimeStateVerified, false);
  assert.equal(result.executionApproved, false);
  assert.equal(isVerifiedFreeRpcTransactionEvidence(result), true);
  assert.equal(isVerifiedFreeRpcTransactionEvidence({ ...result }), false);
});

test("rejects failed transactions, mismatched signatures, and malformed token metadata", () => {
  assert.equal(verifyFreeRpcTransaction({ transaction: { ...fixture(), meta: { ...fixture().meta, err: { InstructionError: [0, 1] } } }, signature }).ok, false);
  assert.equal(verifyFreeRpcTransaction({ transaction: fixture(), signature: "1111111111111111111111111111111111111111111111111111111111111112" }).ok, false);
  const bad = fixture();
  bad.meta.preTokenBalances[0].uiTokenAmount.amount = "-1";
  assert.equal(verifyFreeRpcTransaction({ transaction: bad, signature }).ok, false);
});

test("fetches using confirmed read-only getTransaction JSON RPC and preserves fail-closed flags", async () => {
  let observed;
  const result = await fetchAndVerifyFreeRpcTransactionEvidence({
    signature,
    rpcRequest: async (method, params) => {
      observed = { method, params };
      return { result: fixture() };
    }
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(observed.method, "getTransaction");
  assert.equal(observed.params[1].commitment, "confirmed");
  assert.equal(observed.params[1].encoding, "json");
  assert.equal(result.executionApproved, false);
});

test("returns a closed result when public RPC has pruned or unavailable transaction data", async () => {
  const result = await fetchAndVerifyFreeRpcTransactionEvidence({
    signature, rpcRequest: async () => ({ result: null })
  });
  assert.equal(result.ok, false);
  assert.equal(result.historicalAccountBytesAvailable, false);
  assert.equal(result.executionApproved, false);
});

test("accepts standard RPC token balance entries when optional owner/programId fields are absent", () => {
  const tx = fixture();
  delete tx.meta.preTokenBalances[0].owner;
  delete tx.meta.preTokenBalances[0].programId;
  const result = verifyFreeRpcTransaction({ transaction: tx, signature });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.preTokenBalances[0].owner, null);
  assert.equal(result.preTokenBalances[0].programId, null);
});

test("accepts the official Solana getTransaction JSON response shape (devnet example)", () => {
  const tx = {
    slot: 423108383,
    blockTime: 1763747336,
    transaction: {
      signatures: ["4ReKprwf3WdLHRrzp4ctPWNBsQDPL3VZz3zMmoZfcGJMJCHh5Vq937mPdyxhCbw54wNnA6hZ7KfNpQdpt13yY7A9"],
      message: {
        accountKeys: [
          "9B5XszUGdMaxCZ7uSQhPzdks5ZQSmWxrmzCSvtJ6Ns6g",
          "D1UPrG5kHPhEvwAoYpFymQkHsNNzx8jWooeAvKiPfgFQ",
          "11111111111111111111111111111111"
        ],
        instructions: [{ accounts: [0, 1], data: "3Bxs3zzLZLuLQEYX", programIdIndex: 2, stackHeight: 1 }]
      }
    },
    meta: {
      err: null,
      fee: 5000,
      innerInstructions: [],
      loadedAddresses: { readonly: [], writable: [] },
      preTokenBalances: [],
      postTokenBalances: []
    }
  };
  const sig = tx.transaction.signatures[0];
  const result = verifyFreeRpcTransaction({ transaction: tx, signature: sig });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.transactionSlot, 423108383);
  assert.equal(result.topLevelInstructionCount, 1);
  assert.equal(result.cpiInstructionCount, 0);
  assert.equal(result.historicalAccountBytesAvailable, false);
  assert.equal(result.executionApproved, false);
});

test("accepts the real Solscan wallet SOL-transfer metadata as confirmed non-swap evidence", () => {
  // Read-only Solscan raw inspection of the user's transaction:
  // 2yyiSiJ54qaWy8yE8gF9KZbuPgj6LJtiFdET1JY5JuqQs5iiguLpfEeJhSCgUgUobiCdnJEywVYKbQSsk5p74pMd
  const realSignature = "2yyiSiJ54qaWy8yE8gF9KZbuPgj6LJtiFdET1JY5JuqQs5iiguLpfEeJhSCgUgUobiCdnJEywVYKbQSsk5p74pMd";
  const tx = {
    slot: 483105390,
    blockTime: 1797618911,
    transaction: {
      signatures: [realSignature],
      message: {
        accountKeys: [
          { pubkey: "5bxCaoz4XqudBR5cJoRQALYpKH8mcKiNNV9x5kUL1LYQ", signer: true, writable: true },
          { pubkey: "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy", signer: false, writable: true },
          { pubkey: "11111111111111111111111111111111", signer: false, writable: false },
          { pubkey: "ComputeBudget111111111111111111111111111111", signer: false, writable: false }
        ],
        instructions: [
          { programId: "ComputeBudget111111111111111111111111111111", accounts: [], data: "3DUGD6Fi8Ve7" },
          { programId: "ComputeBudget111111111111111111111111111111", accounts: [], data: "En7LLf" },
          {
            program: "system",
            programId: "11111111111111111111111111111111",
            parsed: {
              type: "transfer",
              info: {
                source: "5bxCaoz4XqudBR5cJoRQALYpKH8mcKiNNV9x5kUL1LYQ",
                destination: "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy",
                lamports: 98597955
              }
            }
          }
        ]
      }
    },
    meta: {
      err: null,
      fee: 11360,
      innerInstructions: [],
      preTokenBalances: [],
      postTokenBalances: []
    }
  };
  const result = verifyFreeRpcTransaction({ transaction: tx, signature: realSignature });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.transactionSlot, 483105390);
  assert.equal(result.blockTime, 1797618911);
  assert.equal(result.topLevelInstructionCount, 3);
  assert.equal(result.cpiInstructionCount, 0);
  assert.deepEqual(result.preTokenBalances, []);
  assert.deepEqual(result.postTokenBalances, []);
  assert.equal(result.historicalAccountBytesAvailable, false);
  assert.equal(result.transactionTimeStateVerified, false);
  assert.equal(result.executionApproved, false);
  assert.equal(isVerifiedFreeRpcTransactionEvidence(result), true);
});
