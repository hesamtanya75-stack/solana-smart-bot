/**
 * Read-only inspection of program IDs inside one finalized outer Jupiter
 * instruction's inner-instruction group.
 *
 * This is diagnostic evidence only. Program-ID presence does not bind a CPI
 * to a particular route hop, verify its instruction data/account layout, or
 * prove provider completeness. It never authorizes signing or submission.
 */
import { isValidSolanaPublicKey } from "./solana-wallet-reconciliation.js";

const AMM_PROGRAMS = Object.freeze({
  Raydium: ["675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8"],
  RaydiumClmm: ["CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK"],
  MeteoraDlmm: ["LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo"],
  Whirlpool: ["whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc"],
  WhirlpoolSwapV2: ["whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc"]
});

const MAX_INNER_INSTRUCTIONS = 256;
const MAX_ROUTE_HOPS = 64;

function decodeBase58InstructionData(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 8192) {
    throw new Error("Inner-instruction data is not bounded base58");
  }
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const character of value) {
    const digit = alphabet.indexOf(character);
    if (digit < 0) throw new Error("Inner-instruction data contains invalid base58");
    number = number * 58n + BigInt(digit);
  }
  const bytes = [];
  while (number > 0n) {
    bytes.unshift(Number(number & 255n));
    number >>= 8n;
  }
  let zeroes = 0;
  while (zeroes < value.length && value[zeroes] === "1") zeroes++;
  const decoded = Uint8Array.from([...new Array(zeroes).fill(0), ...bytes]);
  if (decoded.length > 4096) throw new Error("Inner-instruction data exceeds the inspection bound");
  return decoded;
}


export function inspectJupiterInnerInstructionPrograms({
  transaction,
  outerInstructionIndex,
  routeHops
} = {}) {
  const fail = reason => Object.freeze({
    ok: false,
    reason,
    routeCpiVerified: false,
    execution: "not-authorized"
  });

  if (!transaction || typeof transaction !== "object" ||
      !Number.isSafeInteger(outerInstructionIndex) ||
      outerInstructionIndex < 0 || outerInstructionIndex >= 64 ||
      !Array.isArray(routeHops) || routeHops.length < 1 ||
      routeHops.length > MAX_ROUTE_HOPS) {
    return fail("Finalized Jupiter instruction inspection input is invalid");
  }

  const groups = transaction.meta?.innerInstructions;
  if (!Array.isArray(groups) || groups.length > 64) {
    return fail("Finalized transaction inner-instruction metadata is unavailable or malformed");
  }
  const matchingGroups = groups.filter(group =>
    group && Number.isSafeInteger(group.index) &&
    group.index === outerInstructionIndex
  );
  if (matchingGroups.length !== 1 ||
      !Array.isArray(matchingGroups[0].instructions) ||
      matchingGroups[0].instructions.length < 1 ||
      matchingGroups[0].instructions.length > MAX_INNER_INSTRUCTIONS) {
    return fail("Outer Jupiter instruction has no unique bounded inner-instruction group");
  }

  const inner = matchingGroups[0].instructions;
  const observed = [];
  for (let index = 0; index < inner.length; index++) {
    const instruction = inner[index];
    if (!instruction || typeof instruction !== "object" ||
        !isValidSolanaPublicKey(instruction.programId) ||
        (instruction.stackHeight !== undefined && instruction.stackHeight !== null &&
          (!Number.isSafeInteger(instruction.stackHeight) ||
           instruction.stackHeight < 1 || instruction.stackHeight > 64)) ||
        (instruction.accounts !== undefined &&
          (!Array.isArray(instruction.accounts) || instruction.accounts.length > 256 ||
           instruction.accounts.some(key => !isValidSolanaPublicKey(key))))) {
      return fail("Inner-instruction program or account metadata is malformed");
    }
    let instructionData = null;
    if (instruction.data !== undefined && instruction.data !== null) {
      try {
        instructionData = decodeBase58InstructionData(instruction.data);
      } catch {
        return fail("Inner-instruction data is malformed or exceeds the inspection bound");
      }
    }
    observed.push(Object.freeze({
      innerInstructionIndex: index,
      programId: instruction.programId,
      stackHeight: instruction.stackHeight ?? null,
      accountCount: Array.isArray(instruction.accounts) ? instruction.accounts.length : null,
      accountPubkeys: Array.isArray(instruction.accounts)
        ? Object.freeze([...instruction.accounts]) : null,
      dataLength: instructionData?.length ?? null,
      dataDiscriminatorHex: instructionData && instructionData.length >= 8
        ? Array.from(instructionData.subarray(0, 8), byte => byte.toString(16).padStart(2, "0")).join("")
        : null,
      dataInspection: instructionData ? "base58-decoded-diagnostic-only" : "unavailable"
    }));
  }

  const hopResults = routeHops.map((hop, index) => {
    if (!hop || typeof hop !== "object" ||
        !Number.isSafeInteger(hop.hopIndex) || hop.hopIndex !== index ||
        typeof hop.amm !== "string") {
      return null;
    }
    const candidates = AMM_PROGRAMS[hop.amm] || [];
    const matches = observed.filter(item => candidates.includes(item.programId));
    return Object.freeze({
      hopIndex: hop.hopIndex,
      amm: hop.amm,
      candidateProgramIds: Object.freeze([...candidates]),
      matchingInnerInstructionIndexes: Object.freeze(matches.map(item => item.innerInstructionIndex)),
      status: candidates.length === 0 ? "unsupported-amm-family"
        : matches.length === 0 ? "program-id-not-observed"
          : matches.length === 1 ? "program-id-observed-hop-unbound"
            : "multiple-program-id-observations-hop-unbound"
    });
  });

  if (hopResults.some(result => result === null)) {
    return fail("Jupiter route-hop metadata is malformed or out of order");
  }

  const observedProgramIds = Object.freeze([...new Set(observed.map(item => item.programId))]);
  return Object.freeze({
    ok: true,
    mode: "finalized-jupiter-inner-instruction-program-inspection",
    evidenceClass: "provider-parsed-inner-instruction-program-id-presence",
    outerInstructionIndex,
    innerInstructionCount: observed.length,
    observedProgramIds,
    observedInstructions: Object.freeze(observed),
    routeHops: Object.freeze(hopResults),
    routeCpiVerified: false,
    hopAccountMapping: "not-performed",
    instructionDataVerified: false,
    providerCompletenessVerified: false,
    execution: "not-authorized"
  });
}
