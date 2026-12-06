import test from "node:test";
import assert from "node:assert/strict";
import { inspectJupiterInnerInstructionPrograms } from "../solana-jupiter-inner-instruction-evidence.js";

const jupiterOuterIndex = 2;
const raydium = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8";
const tokenProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const raydiumClmm = "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK";
const raydiumClmmSwapDiscriminator = [248, 198, 158, 145, 225, 117, 135, 200];

function encodeBase58(bytes) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  let encoded = "";
  while (value > 0n) {
    const remainder = Number(value % 58n);
    value /= 58n;
    encoded = alphabet[remainder] + encoded;
  }
  let zeroes = 0;
  while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes++;
  return "1".repeat(zeroes) + encoded;
}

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
  assert.equal(result.routeHops[0].status, "program-id-candidate-shared-across-route-hops");
  assert.equal(result.routeHops[1].status, "program-id-candidate-shared-across-route-hops");
  assert.deepEqual(result.routeHops[0].candidateRouteHopIndexes, [1]);
  assert.deepEqual(result.routeHops[1].candidateRouteHopIndexes, [0]);
  assert.equal(result.routeCpiVerified, false);
});

test("marks a single CPI ambiguous when multiple route hops share its program ID", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [{ programId: raydium, stackHeight: 2 }]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [
      { hopIndex: 0, amm: "Raydium" },
      { hopIndex: 1, amm: "Raydium" }
    ]
  });
  assert.equal(result.ok, true);
  for (const hop of result.routeHops) {
    assert.deepEqual(hop.matchingInnerInstructionIndexes, [0]);
    assert.deepEqual(hop.candidateRouteHopIndexes, hop.hopIndex === 0 ? [1] : [0]);
    assert.equal(hop.status, "program-id-candidate-shared-across-route-hops");
  }
  assert.equal(result.routeCpiVerified, false);
  assert.equal(result.hopAccountMapping, "not-performed");
  assert.equal(result.execution, "not-authorized");
});

test("detects overlapping route variants that share one deployed program ID", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [{ programId: "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc", stackHeight: 2 }]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [
      { hopIndex: 0, amm: "Whirlpool" },
      { hopIndex: 1, amm: "WhirlpoolSwapV2" }
    ]
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.routeHops.map(hop => hop.candidateRouteHopIndexes), [[1], [0]]);
  assert.ok(result.routeHops.every(hop =>
    hop.status === "program-id-candidate-shared-across-route-hops"));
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
  assert.deepEqual(result.observedInstructions[0].accountPrivilegeEvidence, {
    status: "unavailable-from-provider-parsed-inner-instruction",
    source: "provider-parsed-getTransaction-inner-instruction",
    accountPrivileges: null,
    signerPrivilegesVerified: false,
    writablePrivilegesVerified: false,
    reason: "Per-CPI signer/writable privileges are not present in this evidence source"
  });
});

test("does not promote forged provider privilege fields into CPI account evidence", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [{
        programId: raydium,
        stackHeight: 2,
        accounts: ["11111111111111111111111111111111"],
        // Untrusted extensions: parsed RPC inner instructions do not provide
        // authenticated per-invocation CPI signer/writable flags.
        accountPrivileges: [{ isSigner: true, isWritable: true }],
        isSigner: true,
        isWritable: true
      }]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "Raydium" }]
  });
  assert.equal(result.ok, true);
  const evidence = result.observedInstructions[0].accountPrivilegeEvidence;
  assert.equal(evidence.status, "unavailable-from-provider-parsed-inner-instruction");
  assert.equal(evidence.accountPrivileges, null);
  assert.equal(evidence.signerPrivilegesVerified, false);
  assert.equal(evidence.writablePrivilegesVerified, false);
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

test("maps fixed Raydium CLMM inner CPI accounts by pinned discriminator and positional layout only", () => {
  const account = "11111111111111111111111111111111";
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [{
        programId: raydiumClmm,
        stackHeight: 2,
        accounts: Array(10).fill(account),
        data: encodeBase58(raydiumClmmSwapDiscriminator)
      }]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "RaydiumClmm" }]
  });
  const layout = result.observedInstructions[0].pinnedAmmLayout;
  assert.equal(result.ok, true);
  assert.equal(layout.status, "pinned-layout-positional-match-unreconciled");
  assert.equal(layout.protocol, "raydiumClmm");
  assert.equal(layout.instruction, "swap");
  assert.equal(layout.accountRoles.length, 10);
  assert.equal(layout.accountRoles[0].role, "payer");
  assert.equal(layout.accountRoles[9].role, "tick_array");
  assert.equal(layout.privilegeVerification, "not-available-from-provider-parsed-inner-instruction");
  const candidate = result.routeHopAttribution.matches[0];
  assert.equal(candidate.status, "sequential-direct-cpi-candidate-only");
  assert.equal(candidate.accountLayoutEvidence.status, "pinned-layout-positional-match-unreconciled");
  assert.equal(candidate.accountLayoutEvidence.protocol, "raydiumClmm");
  assert.equal(candidate.accountLayoutEvidence.accountRoles[0].role, "payer");
  assert.match(candidate.accountLayoutEvidence.onchainReconciliation, /^not-performed(?:;|$)/);
  assert.equal(candidate.accountLayoutEvidence.privilegeVerification, "not-available-from-provider-parsed-inner-instruction");
  assert.equal(result.routeCpiVerified, false);
  assert.equal(result.instructionDataVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("rejects Raydium CLMM CPI layout on account-count mismatch or unknown discriminator", () => {
  const account = "11111111111111111111111111111111";
  const inspect = (accounts, data) => inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [{ programId: raydiumClmm, accounts, data }]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "RaydiumClmm" }]
  });
  const wrongCount = inspect(Array(9).fill(account), encodeBase58(raydiumClmmSwapDiscriminator));
  const unknownDiscriminator = inspect(Array(10).fill(account), "11111111");
  assert.equal(wrongCount.observedInstructions[0].pinnedAmmLayout.status, "account-count-mismatch");
  assert.equal(unknownDiscriminator.observedInstructions[0].pinnedAmmLayout.status, "unknown-discriminator");
  assert.equal(wrongCount.routeCpiVerified, false);
  assert.equal(unknownDiscriminator.execution, "not-authorized");
});


test("derives nested CPI parent indexes from complete stack-height metadata", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [
        { programId: tokenProgram, stackHeight: 2 },
        { programId: raydium, stackHeight: 3 },
        { programId: tokenProgram, stackHeight: 3 },
        { programId: raydium, stackHeight: 2 },
        { programId: tokenProgram, stackHeight: 3 }
      ]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "Raydium" }]
  });
  assert.equal(result.ok, true);
  assert.equal(result.stackHeightTreeStatus, "derived-from-provider-stack-height");
  assert.equal(result.observedInstructions[0].parentType, "outer-instruction");
  assert.equal(result.observedInstructions[0].parentInnerInstructionIndex, null);
  assert.equal(result.observedInstructions[1].parentInnerInstructionIndex, 0);
  assert.equal(result.observedInstructions[2].parentInnerInstructionIndex, 0);
  assert.equal(result.observedInstructions[3].parentType, "outer-instruction");
  assert.equal(result.observedInstructions[4].parentInnerInstructionIndex, 3);
  assert.equal(result.routeCpiVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("rejects impossible nested CPI stack-height jumps and missing parents", () => {
  const inspect = instructions => inspectJupiterInnerInstructionPrograms({
    transaction: tx([{ index: jupiterOuterIndex, instructions }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "Raydium" }]
  });
  const jump = inspect([
    { programId: tokenProgram, stackHeight: 2 },
    { programId: raydium, stackHeight: 4 }
  ]);
  const missingRoot = inspect([
    { programId: raydium, stackHeight: 3 }
  ]);
  assert.equal(jump.ok, false);
  assert.equal(missingRoot.ok, false);
  assert.equal(jump.routeCpiVerified, false);
});

test("does not infer CPI parents when stack-height metadata is incomplete", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [
        { programId: tokenProgram, stackHeight: 2 },
        { programId: raydium }
      ]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "Raydium" }]
  });
  assert.equal(result.ok, true);
  assert.equal(result.stackHeightTreeStatus, "unavailable-incomplete-stack-height-metadata");
  assert.equal(result.observedInstructions[0].parentType, null);
  assert.equal(result.observedInstructions[1].parentInnerInstructionIndex, null);
  assert.equal(result.routeCpiVerified, false);
});

test("Phase 53 fails closed for malformed, fractional, or out-of-range CPI stack heights", () => {
  const invalidHeights = [0, 1, 1.5, 65, "3", Number.NaN, Number.POSITIVE_INFINITY];
  for (const stackHeight of invalidHeights) {
    const result = inspectJupiterInnerInstructionPrograms({
      transaction: tx([{
        index: jupiterOuterIndex,
        instructions: [{ programId: raydium, stackHeight }]
      }]),
      outerInstructionIndex: jupiterOuterIndex,
      routeHops: [{ hopIndex: 0, amm: "Raydium" }]
    });
    assert.equal(result.ok, false, `stackHeight ${String(stackHeight)} must fail closed`);
    assert.equal(result.routeCpiVerified, false);
    assert.equal(result.execution, "not-authorized");
  }
});

test("treats null stack-height metadata as unavailable without inferring a parent", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [
        { programId: tokenProgram, stackHeight: 2 },
        { programId: raydium, stackHeight: null }
      ]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "Raydium" }]
  });
  assert.equal(result.ok, true);
  assert.equal(result.stackHeightTreeStatus, "unavailable-incomplete-stack-height-metadata");
  assert.equal(result.observedInstructions[0].parentType, null);
  assert.equal(result.observedInstructions[1].parentType, null);
  assert.equal(result.routeCpiVerified, false);
  assert.equal(result.execution, "not-authorized");
});


test("derives candidate-only route-hop mapping from ordered direct AMM CPI children", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [
        { programId: raydium, stackHeight: 2 },
        { programId: tokenProgram, stackHeight: 3 },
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
  assert.deepEqual(result.routeHopAttribution, {
    status: "sequential-direct-cpi-candidate-only",
    sourceBinding: "caller-supplied-route-hop-metadata",
    matches: [
      {
        hopIndex: 0,
        amm: "Raydium",
        innerInstructionIndex: 0,
        programId: raydium,
        status: "sequential-direct-cpi-candidate-only",
        accountLayoutEvidence: {
          status: "unsupported-program-layout",
          protocol: null,
          instruction: null,
          accountRoles: [],
          onchainReconciliation: "not-performed",
          privilegeVerification: "not-available"
        }
      },
      {
        hopIndex: 1,
        amm: "Raydium",
        innerInstructionIndex: 2,
        programId: raydium,
        status: "sequential-direct-cpi-candidate-only",
        accountLayoutEvidence: {
          status: "unsupported-program-layout",
          protocol: null,
          instruction: null,
          accountRoles: [],
          onchainReconciliation: "not-performed",
          privilegeVerification: "not-available"
        }
      }
    ],
    routeCpiVerified: false,
    providerCompletenessVerified: false
  });
  assert.equal(result.routeCpiVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("does not use nested AMM CPIs as direct route-hop invocations", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [
        { programId: raydium, stackHeight: 2 },
        { programId: "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo", stackHeight: 3 }
      ]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "Raydium" }]
  });
  assert.equal(result.ok, true);
  assert.equal(result.routeHopAttribution.status, "sequential-direct-cpi-candidate-only");
  assert.deepEqual(result.routeHopAttribution.matches.map(item => item.innerInstructionIndex), [0]);
  assert.equal(result.routeCpiVerified, false);
});

test("fails closed when route-hop metadata cannot match direct AMM CPI order", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [{ programId: "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo", stackHeight: 2 }]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "Raydium" }]
  });
  assert.equal(result.ok, true);
  assert.equal(result.routeHopAttribution.status, "direct-amm-invocation-order-or-program-mismatch");
  assert.deepEqual(result.routeHopAttribution.matches, []);
  assert.equal(result.routeCpiVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("fails closed when direct AMM CPI count differs from route-hop count", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [
        { programId: raydium, stackHeight: 2 },
        { programId: "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo", stackHeight: 2 }
      ]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "Raydium" }]
  });
  assert.equal(result.ok, true);
  assert.equal(result.routeHopAttribution.status, "direct-amm-invocation-count-mismatch");
  assert.deepEqual(result.routeHopAttribution.matches, []);
  assert.equal(result.routeCpiVerified, false);
});

test("does not derive route-hop candidates from incomplete stack-height metadata", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [
        { programId: raydium, stackHeight: 2 },
        { programId: tokenProgram }
      ]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "Raydium" }]
  });
  assert.equal(result.ok, true);
  assert.equal(result.routeHopAttribution.status, "unavailable-incomplete-stack-height-metadata");
  assert.deepEqual(result.routeHopAttribution.matches, []);
  assert.equal(result.routeCpiVerified, false);
});

test("does not map unsupported AMM route variants to observed CPIs", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [{ programId: raydium, stackHeight: 2 }]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [{ hopIndex: 0, amm: "UnknownAmm" }]
  });
  assert.equal(result.ok, true);
  assert.equal(result.routeHopAttribution.status, "unsupported-route-hop-program-family");
  assert.deepEqual(result.routeHopAttribution.matches, []);
  assert.equal(result.routeCpiVerified, false);
});


test("rejects a reversed two-hop AMM CPI sequence instead of remapping by program presence", () => {
  const result = inspectJupiterInnerInstructionPrograms({
    transaction: tx([{
      index: jupiterOuterIndex,
      instructions: [
        { programId: raydium, stackHeight: 2 },
        { programId: "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo", stackHeight: 2 }
      ]
    }]),
    outerInstructionIndex: jupiterOuterIndex,
    routeHops: [
      { hopIndex: 0, amm: "MeteoraDlmm" },
      { hopIndex: 1, amm: "Raydium" }
    ]
  });
  assert.equal(result.ok, true);
  assert.equal(result.routeHopAttribution.status, "direct-amm-invocation-order-or-program-mismatch");
  assert.deepEqual(result.routeHopAttribution.matches, []);
  assert.equal(result.routeCpiVerified, false);
  assert.equal(result.execution, "not-authorized");
});
