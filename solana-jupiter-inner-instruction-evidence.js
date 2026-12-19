/**
 * Read-only inspection of program IDs inside one finalized outer Jupiter
 * instruction's inner-instruction group.
 *
 * This is diagnostic evidence only. Program-ID presence does not bind a CPI
 * to a particular route hop, verify its instruction data/account layout, or
 * prove provider completeness. It never authorizes signing or submission.
 */
import { isValidSolanaPublicKey } from "./solana-wallet-reconciliation.js";
import ammLayouts from "./amm-idl-layouts.json" with { type: "json" };
import { isDecodedJupiterRoutePlanEvidence } from "./solana-sdk-transaction-inspector.js";
import { analyzeRuntimeCpiPrivilegeTransitions, validateAgaveRuntimeCpiTraceArtifact } from "./solana-runtime-cpi-trace-evidence.js";

const AMM_PROGRAMS = Object.freeze({
  Raydium: ["675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8"],
  RaydiumClmm: ["CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK"],
  MeteoraDlmm: ["LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo"],
  Whirlpool: ["whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc"],
  WhirlpoolSwapV2: ["whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc"]
});

const MAX_INNER_INSTRUCTIONS = 256;
const MAX_ROUTE_HOPS = 64;

// Only layouts without optional/dynamic account slots are eligible for this
// positional diagnostic. The pinned manifest is not reconciled to deployed code.
const INNER_AMM_LAYOUTS = new Map([
  ["CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK", "raydiumClmm"]
]);

function inspectPinnedAmmInstructionLayout(instruction) {
  const protocol = INNER_AMM_LAYOUTS.get(instruction.programId);
  if (!protocol) return Object.freeze({ status: "unsupported-program-layout" });
  if (!instruction.instructionData || !Array.isArray(instruction.accountPubkeys)) {
    return Object.freeze({ status: "instruction-data-or-accounts-unavailable" });
  }
  const protocolLayout = ammLayouts.protocols?.[protocol];
  if (!protocolLayout || protocolLayout.programId !== instruction.programId) {
    return Object.freeze({ status: "pinned-layout-unavailable" });
  }
  const matches = Object.entries(protocolLayout.instructions || {}).filter(([, definition]) =>
    Array.isArray(definition.discriminator) && definition.discriminator.length === 8 &&
    definition.discriminator.every((byte, index) => instruction.instructionData[index] === byte)
  );
  if (matches.length !== 1) {
    return Object.freeze({ status: matches.length === 0 ? "unknown-discriminator" : "ambiguous-discriminator" });
  }
  const [instructionName, definition] = matches[0];
  // Dynamic/optional account lists are intentionally not guessed from a flat
  // RPC account array. This initial vertical slice supports fixed layouts only.
  if (!Array.isArray(definition.accounts) ||
      definition.accounts.some(account => !Array.isArray(account) || account[3] === true)) {
    return Object.freeze({ status: "optional-or-dynamic-layout-not-supported" });
  }
  if (instruction.accountPubkeys.length !== definition.accounts.length) {
    return Object.freeze({
      status: "account-count-mismatch",
      protocol,
      instruction: instructionName,
      expectedAccountCount: definition.accounts.length,
      actualAccountCount: instruction.accountPubkeys.length
    });
  }
  return Object.freeze({
    status: "pinned-layout-positional-match-unreconciled",
    protocol,
    instruction: instructionName,
    accountRoles: Object.freeze(definition.accounts.map(([role], index) => Object.freeze({
      index,
      role,
      pubkey: instruction.accountPubkeys[index]
    }))),
    privilegeVerification: "not-available-from-provider-parsed-inner-instruction",
    onchainReconciliation: protocolLayout.source?.onchainReconciliation || "not-performed"
  });
}

function deriveInnerInstructionParents(instructions) {
  if (!instructions.every(item => Number.isSafeInteger(item?.stackHeight))) {
    return Object.freeze({
      ok: true,
      status: "unavailable-incomplete-stack-height-metadata",
      parents: Object.freeze(instructions.map(() => null))
    });
  }
  const parents = [];
  const activeAtHeight = new Map();
  let previousHeight = 1;
  for (let index = 0; index < instructions.length; index++) {
    const height = instructions[index].stackHeight;
    if (height < 2 || height > 64 ||
        (index === 0 && height !== 2) || height > previousHeight + 1) {
      return Object.freeze({
        ok: false,
        status: "invalid-inner-instruction-stack-transition",
        parents: Object.freeze([])
      });
    }
    for (const activeHeight of [...activeAtHeight.keys()]) {
      if (activeHeight >= height) activeAtHeight.delete(activeHeight);
    }
    const parentIndex = height === 2 ? null : activeAtHeight.get(height - 1);
    if (height > 2 && !Number.isSafeInteger(parentIndex)) {
      return Object.freeze({
        ok: false,
        status: "missing-parent-inner-instruction",
        parents: Object.freeze([])
      });
    }
    parents.push(Object.freeze({
      parentType: height === 2 ? "outer-instruction" : "inner-instruction",
      parentInnerInstructionIndex: height === 2 ? null : parentIndex
    }));
    activeAtHeight.set(height, index);
    previousHeight = height;
  }
  return Object.freeze({
    ok: true,
    status: "derived-from-provider-stack-height",
    parents: Object.freeze(parents)
  });
}


/**
 * Derive a sequential CPI-to-route-hop candidate mapping from direct Jupiter
 * child invocations. This is deliberately candidate-only: routeHops are
 * caller-supplied, provider completeness is not authenticated, and execution
 * authorization is never produced.
 */
function deriveSequentialRouteHopCandidates(routeHops, observed, stackTree) {
  const unavailable = status => Object.freeze({
    status,
    sourceBinding: "caller-supplied-route-hop-metadata",
    matches: Object.freeze([]),
    routeCpiVerified: false,
    providerCompletenessVerified: false
  });
  if (stackTree.status !== "derived-from-provider-stack-height") {
    return unavailable("unavailable-incomplete-stack-height-metadata");
  }
  const candidatesByHop = routeHops.map(hop => AMM_PROGRAMS[hop.amm] || []);
  if (candidatesByHop.some(candidates => candidates.length === 0)) {
    return unavailable("unsupported-route-hop-program-family");
  }
  const knownAmmProgramIds = new Set(Object.values(AMM_PROGRAMS).flat());
  const directAmmInvocations = observed.filter(item =>
    item.stackHeight === 2 && knownAmmProgramIds.has(item.programId)
  );
  if (directAmmInvocations.length !== routeHops.length) {
    return unavailable("direct-amm-invocation-count-mismatch");
  }
  const matches = [];
  for (let index = 0; index < routeHops.length; index++) {
    const invocation = directAmmInvocations[index];
    if (!candidatesByHop[index].includes(invocation.programId)) {
      return unavailable("direct-amm-invocation-order-or-program-mismatch");
    }
    matches.push(Object.freeze({
      hopIndex: routeHops[index].hopIndex,
      amm: routeHops[index].amm,
      innerInstructionIndex: invocation.innerInstructionIndex,
      programId: invocation.programId,
      status: "sequential-direct-cpi-candidate-only"
    }));
  }
  return Object.freeze({
    status: "sequential-direct-cpi-candidate-only",
    sourceBinding: "caller-supplied-route-hop-metadata",
    matches: Object.freeze(matches),
    routeCpiVerified: false,
    providerCompletenessVerified: false
  });
}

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
  const stackTree = deriveInnerInstructionParents(inner);
  if (!stackTree.ok) return fail(stackTree.status);
  const observed = [];
  for (let index = 0; index < inner.length; index++) {
    const instruction = inner[index];
    if (!instruction || typeof instruction !== "object" ||
        !isValidSolanaPublicKey(instruction.programId) ||
        (instruction.stackHeight !== undefined && instruction.stackHeight !== null &&
          (!Number.isSafeInteger(instruction.stackHeight) ||
           instruction.stackHeight < 2 || instruction.stackHeight > 64)) ||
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
    const observation = {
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
      dataInspection: instructionData ? "base58-decoded-diagnostic-only" : "unavailable",
      // Parsed getTransaction inner instructions expose account keys, not the
      // per-invocation AccountMeta signer/writable flags. Never trust similarly
      // named provider extensions or infer CPI privileges from outer-message
      // privileges, stack height, or the pinned IDL.
      accountPrivilegeEvidence: Object.freeze({
        status: "unavailable-from-provider-parsed-inner-instruction",
        source: "provider-parsed-getTransaction-inner-instruction",
        accountPrivileges: null,
        signerPrivilegesVerified: false,
        writablePrivilegesVerified: false,
        reason: "Per-CPI signer/writable privileges are not present in this evidence source"
      }),
      parentType: stackTree.parents[index]?.parentType ?? null,
      parentInnerInstructionIndex: stackTree.parents[index]?.parentInnerInstructionIndex ?? null,
      instructionData
    };
    const layoutEvidence = inspectPinnedAmmInstructionLayout(observation);
    observed.push(Object.freeze({
      ...observation,
      instructionData: undefined,
      pinnedAmmLayout: layoutEvidence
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
    // Some route variants intentionally share one deployed program ID (for
    // example Whirlpool and WhirlpoolSwapV2). A single observed CPI therefore
    // cannot be attributed to one route hop merely because it is the only
    // matching inner instruction. Report every overlapping route-hop candidate.
    const candidateRouteHopIndexes = routeHops
      .filter((otherHop, otherIndex) => {
        if (otherIndex === index || !otherHop || typeof otherHop.amm !== "string") return false;
        const otherCandidates = AMM_PROGRAMS[otherHop.amm] || [];
        return candidates.some(programId => otherCandidates.includes(programId));
      })
      .map(otherHop => otherHop.hopIndex);
    return Object.freeze({
      hopIndex: hop.hopIndex,
      amm: hop.amm,
      candidateProgramIds: Object.freeze([...candidates]),
      matchingInnerInstructionIndexes: Object.freeze(matches.map(item => item.innerInstructionIndex)),
      candidateRouteHopIndexes: Object.freeze(candidateRouteHopIndexes),
      status: candidates.length === 0 ? "unsupported-amm-family"
        : matches.length === 0 ? "program-id-not-observed"
          : candidateRouteHopIndexes.length > 0 ? "program-id-candidate-shared-across-route-hops"
            : matches.length === 1 ? "program-id-observed-hop-unbound"
              : "multiple-program-id-observations-hop-unbound"
    });
  });

  if (hopResults.some(result => result === null)) {
    return fail("Jupiter route-hop metadata is malformed or out of order");
  }

  const rawRouteHopAttribution = deriveSequentialRouteHopCandidates(routeHops, observed, stackTree);
  // Attach the pinned-layout diagnostic to the exact observed CPI selected by
  // the candidate correlation. This is not route-hop proof: the candidate
  // remains unverified and the layout snapshot is not reconciled to deployed
  // program code or effective runtime privileges.
  const observedByIndex = new Map(observed.map(item => [item.innerInstructionIndex, item]));
  const routeHopAttribution = Object.freeze({
    ...rawRouteHopAttribution,
    matches: Object.freeze(rawRouteHopAttribution.matches.map(match => {
      const invocation = observedByIndex.get(match.innerInstructionIndex);
      const layout = invocation?.pinnedAmmLayout;
      return Object.freeze({
        ...match,
        accountLayoutEvidence: Object.freeze({
          status: layout?.status ?? "unavailable",
          protocol: layout?.protocol ?? null,
          instruction: layout?.instruction ?? null,
          accountRoles: layout?.accountRoles ?? Object.freeze([]),
          onchainReconciliation: layout?.onchainReconciliation ?? "not-performed",
          privilegeVerification: layout?.privilegeVerification ?? "not-available"
        })
      });
    }))
  });
  const observedProgramIds = Object.freeze([...new Set(observed.map(item => item.programId))]);
  return Object.freeze({
    ok: true,
    mode: "finalized-jupiter-inner-instruction-program-inspection",
    evidenceClass: "provider-parsed-inner-instruction-program-id-presence",
    outerInstructionIndex,
    innerInstructionCount: observed.length,
    stackHeightTreeStatus: stackTree.status,
    observedProgramIds,
    observedInstructions: Object.freeze(observed),
    routeHops: Object.freeze(hopResults),
    routeHopAttribution,
    routeCpiVerified: false,
    hopAccountMapping: "not-performed",
    instructionDataVerified: false,
    providerCompletenessVerified: false,
    execution: "not-authorized"
  });
}


/**
 * Inspect CPI observations only against route hops minted by the SDK decoder
 * from a serialized, signed Jupiter outer instruction. The finalized RPC
 * metadata must carry the same transaction's first signature. This binds the
 * supplied route plan to the serialized transaction; it does not authenticate
 * RPC completeness, CPI privileges, or AMM execution semantics.
 */
export function inspectBoundJupiterInnerInstructionPrograms({
  transaction,
  outerInstructionIndex,
  routePlanEvidence
} = {}) {
  const fail = reason => Object.freeze({
    ok: false,
    reason,
    routePlanBinding: "unavailable",
    routeCpiVerified: false,
    providerCompletenessVerified: false,
    execution: "not-authorized"
  });
  if (!isDecodedJupiterRoutePlanEvidence(routePlanEvidence) ||
      !Number.isSafeInteger(outerInstructionIndex) ||
      routePlanEvidence.outerInstructionIndex !== outerInstructionIndex ||
      typeof routePlanEvidence.transactionSignature !== "string" ||
      !Array.isArray(routePlanEvidence.routeHops) ||
      routePlanEvidence.routeHops.length < 1 ||
      routePlanEvidence.programId !== "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4") {
    return fail("Opaque SDK-decoded Jupiter route-plan evidence is required for this exact outer instruction");
  }
  const signatures = transaction?.signatures;
  if (!Array.isArray(signatures) || signatures.length < 1 ||
      signatures[0] !== routePlanEvidence.transactionSignature) {
    return fail("Finalized transaction signature does not match the serialized Jupiter transaction evidence");
  }
  const result = inspectJupiterInnerInstructionPrograms({
    transaction,
    outerInstructionIndex,
    routeHops: routePlanEvidence.routeHops
  });
  if (!result.ok) return Object.freeze({
    ...result,
    routePlanBinding: "serialized-transaction-signature-matched-provider-metadata",
    routeCpiVerified: false,
    providerCompletenessVerified: false,
    execution: "not-authorized"
  });
  return Object.freeze({
    ...result,
    routeHopAttribution: Object.freeze({
      ...result.routeHopAttribution,
      sourceBinding: "opaque-sdk-decoded-serialized-jupiter-outer-instruction",
      transactionSignature: routePlanEvidence.transactionSignature,
      outerInstructionIndex
    }),
    routePlanBinding: "serialized-transaction-signature-matched-provider-metadata",
    routePlanInstructionDataBinding: "opaque-sdk-decoded-exact-outer-instruction",
    routeCpiVerified: false,
    providerCompletenessVerified: false,
    execution: "not-authorized"
  });
}


/**
 * Bind direct Jupiter CPI frames to the opaque decoded route plan and expose
 * pinned AMM account-role groups as untrusted candidates only. Runtime trace
 * artifacts are structurally checked and transaction-bound, but their producer
 * is not authenticated; this helper never verifies CPI privileges or execution.
 */
export function inspectBoundJupiterRuntimeCpiFrames({
  artifact,
  expected,
  routePlanEvidence
} = {}) {
  const fail = reason => Object.freeze({
    ok: false,
    status: "runtime-cpi-route-binding-unavailable",
    reason,
    routeCpiVerified: false,
    providerCompletenessVerified: false,
    signerPrivilegesVerified: false,
    writablePrivilegesVerified: false,
    producerAuthenticityVerified: false,
    hopAccountMapping: "not-performed",
    execution: "not-authorized"
  });

  if (!isDecodedJupiterRoutePlanEvidence(routePlanEvidence) ||
      !Array.isArray(routePlanEvidence.routeHops) ||
      routePlanEvidence.routeHops.length < 1 ||
      routePlanEvidence.programId !== "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4" ||
      expected?.signature !== routePlanEvidence.transactionSignature ||
      expected?.outerInstructionIndex !== routePlanEvidence.outerInstructionIndex ||
      expected?.outerInstructionProgramId !== routePlanEvidence.programId ||
      expected?.outerInstructionDataBase64 !== routePlanEvidence.instructionDataBase64) {
    return fail("Opaque route-plan evidence and exact expected outer-instruction binding are required");
  }

  const validation = validateAgaveRuntimeCpiTraceArtifact({ artifact, expected });
  if (!validation.ok) return fail("Runtime trace structure or transaction binding failed: " + validation.reason);
  const privilegeAnalysis = analyzeRuntimeCpiPrivilegeTransitions({ artifact, expected });
  if (!privilegeAnalysis.ok) return fail("Runtime CPI privilege transition analysis failed: " + privilegeAnalysis.reason);

  const frames = artifact.capture.frames;
  const root = frames.find(frame =>
    frame.stackHeight === 1 &&
    frame.topLevelInstructionIndex === routePlanEvidence.outerInstructionIndex
  );
  if (!root || root.programId !== routePlanEvidence.programId ||
      root.instructionDataBase64 !== routePlanEvidence.instructionDataBase64) {
    return fail("Runtime root does not match the opaque Jupiter outer instruction");
  }

  const knownAmmProgramIds = new Set(Object.values(AMM_PROGRAMS).flat());
  const directAmmFrames = frames.filter(frame =>
    frame.callerTraceIndex === root.traceIndex &&
    frame.stackHeight === 2 &&
    frame.topLevelInstructionIndex === routePlanEvidence.outerInstructionIndex &&
    knownAmmProgramIds.has(frame.programId)
  );
  const hops = routePlanEvidence.routeHops;
  if (directAmmFrames.length !== hops.length) {
    return fail("Direct AMM CPI frame count does not match the decoded Jupiter route-hop count");
  }

  const mapped = [];
  for (let index = 0; index < hops.length; index += 1) {
    const hop = hops[index];
    const frame = directAmmFrames[index];
    if (!hop || hop.hopIndex !== index ||
        !Array.isArray(hop.ammProgramCandidates) ||
        !hop.ammProgramCandidates.includes(frame.programId) ||
        !Array.isArray(hop.programAccountIndexes) ||
        hop.programAccountIndexes.length !== 1) {
      return fail("Route hop does not have one exact outer remaining-account program candidate");
    }
    const instructionAccountIndex = hop.programAccountIndexes[0];
    const transactionAccountIndex = expected.outerInstructionAccountIndexes[instructionAccountIndex];
    const expectedProgramId = expected.transactionAccountKeys[transactionAccountIndex];
    if (!Number.isSafeInteger(transactionAccountIndex) ||
        expectedProgramId !== frame.programId) {
      return fail("Route-hop program account does not match its direct runtime CPI frame");
    }

    let instructionData;
    try {
      if (typeof frame.instructionDataBase64 !== "string" ||
          frame.instructionDataBase64.length > 5464 ||
          frame.instructionDataBase64.length % 4 !== 0 ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(frame.instructionDataBase64)) {
        throw new Error("invalid base64");
      }
      const raw = atob(frame.instructionDataBase64);
      instructionData = Uint8Array.from(raw, character => character.charCodeAt(0));
    } catch {
      return fail("Runtime CPI instruction data is not canonical bounded base64");
    }

    const accountPubkeys = frame.accounts.map(account => account.pubkey);
    const layout = inspectPinnedAmmInstructionLayout({
      programId: frame.programId,
      instructionData,
      accountPubkeys
    });
    const accountRoles = Array.isArray(layout.accountRoles)
      ? Object.freeze(layout.accountRoles.map(role => {
          const runtimeAccount = frame.accounts[role.index];
          return Object.freeze({
            ...role,
            transactionAccountIndex: runtimeAccount.transactionAccountIndex,
            isSigner: runtimeAccount.isSigner,
            isWritable: runtimeAccount.isWritable,
            privilegeEvidence: "untrusted-runtime-observation"
          });
        }))
      : Object.freeze([]);

    mapped.push(Object.freeze({
      hopIndex: hop.hopIndex,
      amm: hop.amm,
      programId: frame.programId,
      outerProgramAccountIndex: instructionAccountIndex,
      runtimeTraceIndex: frame.traceIndex,
      callerTraceIndex: frame.callerTraceIndex,
      stackHeight: frame.stackHeight,
      privilegeTransitions: Object.freeze(privilegeAnalysis.transitions.filter(item =>
        item.traceIndex === frame.traceIndex
      )),
      status: "ordered-direct-runtime-cpi-candidate-only",
      accountGroupEvidence: Object.freeze({
        status: layout.status,
        protocol: layout.protocol ?? null,
        instruction: layout.instruction ?? null,
        accountRoles,
        onchainReconciliation: layout.onchainReconciliation ?? "not-performed",
        privilegeVerification: "untrusted-runtime-observation-not-verified"
      })
    }));
  }

  return Object.freeze({
    ok: true,
    status: "route-plan-bound-runtime-cpi-candidates-untrusted",
    routePlanBinding: "opaque-sdk-decoded-serialized-jupiter-outer-instruction",
    runtimeTraceBinding: "transaction-identity-and-outer-instruction-structure-matched",
    traceArtifactTrust: "untrusted-producer",
    cpiFrameBinding: "ordered-direct-child-candidates",
    hopAccountMapping: "pinned-layout-account-role-candidates-only",
    privilegeTransitionAnalysis: "classified-untrusted-observations",
    privilegeTransitionCount: privilegeAnalysis.accountPositionCount,
    invokeSignedCandidateCount: privilegeAnalysis.invokeSignedCandidateCount,
    matches: Object.freeze(mapped),
    routeCpiVerified: false,
    providerCompletenessVerified: false,
    signerPrivilegesVerified: false,
    writablePrivilegesVerified: false,
    producerAuthenticityVerified: false,
    historicalReplayVerified: false,
    execution: "not-authorized"
  });
}
