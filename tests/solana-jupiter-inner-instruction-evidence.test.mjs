import test from "node:test";
import assert from "node:assert/strict";
import { inspectJupiterInnerInstructionPrograms } from "../solana-jupiter-inner-instruction-evidence.js";

const jupiterOuterIndex = 2;
const raydium = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8";
const tokenProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

function tx(innerInstructions, extra = {}) {
  return {
    meta: {
      innerInstructions,
      ...extra
    }
  };
}

test("inspects AMM program IDs only inside the exact outer Jupiter instruction group", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([
      { index: 1, instructions: [{ programId: tokenProgram }] },
      { index: jupiterOuterIndex, instructions: [
        { programId: tokenProgram, stackHeight: 2, accounts: [] },
        { programId: raydium, stackHeight: 2, accounts: ["11111111111111111111111111111111"] }
      ] }
    ]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "Raydium" }]
  });

  assert.equal(result.ok, true);
  assert.equal(result.innerInstructionCount, 2);
  assert.deepEqual(result.routeHops[0].matchingInnerInstructionIndexes, [1]);
  assert.equal(result.routeHops[0].status, "program-id-observed-hop-unbound");
  assert.equal(result.routeCpiVerified, false);
  assert.equal(result.hopAccountMapping, "not-performed");
  assert.equal(result.instructionDataVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("fails closed when the outer instruction group is missing or duplicated", () => {
  const missing = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{ index: 1, instructions: [{ programId: raydium }] }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "Raydium" }]
  });
  const duplicate = inspectJupiterInnerInstructionPrograms({
    transaction: tx([
      { index: jupiterOuterIndex, instructions: [{ programId: raydium }] },
      { index: jupiterOuterIndex, instructions: [{ programId: raydium }] }
    ]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "Raydium" }]
  });
  assert.equal(missing.ok, false);
  assert.equal(duplicate.ok, false);
  assert.equal(missing.routeCpiVerified, false);
});

test("keeps repeated AMM program observations unbound to individual route hops", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [
        { programId: raydium, stackHeight: 2 },
        { programId: raydium, stackHeight: 2 }
      ]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [
      { hopIndex: 0, amm: "Raydium" },
      { hopIndex: 1, amm: "Raydium" }
    ]
  });
  assert.equal(result.ok, true);
  assert.equal(result.routeHops[0].status, "multiple-program-id-observations-hop-unbound");
  assert.equal(result.routeHops[1].status, "multiple-program-id-observations-hop-unbound");
  assert.equal(result.routeCpiVerified, false);
});

test("reports unsupported AMM families without treating unrelated CPIs as proof", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [{ programId: raydium }]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "UnknownAmm" }]
  });
  assert.equal(result.ok, true);
  assert.equal(result.routeHops[0].status, "unsupported-amm-family");
  assert.equal(result.routeCpiVerified, false);
});

test("rejects an inner instruction with an impossible top-level stack height", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [{ programId: raydium, stackHeight: 1 }]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "Raydium" }]
  });
  assert.equal(result.ok, false);
  assert.equal(result.routeCpiVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("rejects malformed inner instruction keys and route-hop ordering", () => {
  const malformed = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [{ programId: "not-a-public-key" }]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "Raydium" }]
  });
  const unordered = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [{ programId: raydium }]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 1, amm: "Raydium" }]
  });
  assert.equal(malformed.ok, false);
  assert.equal(unordered.ok, false);
});


test("decodes bounded inner CPI discriminator and account keys as diagnostic evidence only", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [{
        programId: raydium,
        stackHeight: 2,
        accounts: ["11111111111111111111111111111111", tokenProgram],
        data: "11111111"
      }]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "Raydium" }]
  });
  assert.equal(result.ok, true);
  assert.equal(result.observedInstructions[0].dataLength, 8);
  assert.equal(result.observedInstructions[0].dataDiscriminatorHex, "0000000000000000");
  assert.deepEqual(result.observedInstructions[0].accountPubkeys, [
    "11111111111111111111111111111111", tokenProgram
  ]);
  assert.equal(result.observedInstructions[0].dataInspection, "base58-decoded-diagnostic-only");
  assert.equal(result.instructionDataVerified, false);
  assert.equal(result.routeCpiVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("fails closed for malformed or oversized inner CPI instruction data", () => {
  for (const data of ["0", "not-base58!", "1".repeat(8193)]) {
    const result = inspectJupiterInnerInstructionPrograms({
      transaction: tx([{
        index: jupiterOuterIndex,
        instructions: [{ programId: raydium, data }]
      }]),
      outerInstructionIndex: jupiterOuterIndex,
      routeHops: [{ hopIndex: 0, amm: "Raydium" }]
    });
    assert.equal(result.ok, false);
    assert.equal(result.routeCpiVerified, false);
  }
});
