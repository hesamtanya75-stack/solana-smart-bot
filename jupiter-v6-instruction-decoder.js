"use strict";

/*
 * Strict Jupiter Aggregator v6 instruction-data decoder.
 *
 * Schema source: jup-ag/jupiter-cpi/idl.json
 * Pinned upstream commit: 12bc5f67b94a2c3edc74d6e721a19442124a0bad
 * Program: JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4
 *
 * This is NOT a complete V2 router decoder. Jupiter Swap V2 may return
 * Metis, JupiterZ, Dflow, or OKX routes. Callers must independently prove
 * router identity and program identity. Unsupported instructions fail closed.
 * This module performs no RPC, signing, submission, or state mutation.
 */
const JUPITER_V6_PROGRAM_ID = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const JUPITER_V6_LEGACY_ROUTE_EVENT_AUTHORITY = "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf";

const ROUTES = new Map([
  ["e517cb977ae3ad2a", { name: "route", accounts: 9, layout: "route" }],
  ["96564774a75d0e68", { name: "route_with_token_ledger", accounts: 10, layout: "ledger" }],
  ["c1209b3341d69c81", { name: "shared_accounts_route", accounts: 13, layout: "shared" }],
  ["e6798f50779f6aaa", { name: "shared_accounts_route_with_token_ledger", accounts: 14, layout: "shared-ledger" }],
  ["b0d169a89a7d453e", { name: "shared_accounts_exact_out_route", accounts: 13, layout: "exact-out" }]
]);

const SWAP_VARIANTS = [
  ["Saber"], ["SaberAddDecimalsDeposit"], ["SaberAddDecimalsWithdraw"],
  ["TokenSwap"], ["Sencha"], ["Step"], ["Cropper"], ["Raydium"],
  ["Crema", "bool"], ["Lifinity"], ["Mercurial"], ["Cykura"],
  ["Serum", "side"], ["MarinadeDeposit"], ["MarinadeUnstake"],
  ["Aldrin", "side"], ["AldrinV2", "side"], ["Whirlpool", "bool"],
  ["Invariant", "bool"], ["Meteora"], ["GooseFX"], ["DeltaFi", "bool"],
  ["Balansol"], ["MarcoPolo", "bool"], ["Dradex", "side"],
  ["LifinityV2"], ["RaydiumClmm"], ["Openbook", "side"], ["Phoenix", "side"],
  ["Symmetry", "two-u64"], ["TokenSwapV2"], ["HeliumTreasuryManagementRedeemV0"],
  ["StakeDexStakeWrappedSol"], ["StakeDexSwapViaStake", "u32"],
  ["GooseFXV2"], ["Perps"], ["PerpsAddLiquidity"], ["PerpsRemoveLiquidity"],
  ["MeteoraDlmm"]
];

function readU8(bytes, state) {
  if (state.offset + 1 > bytes.length) throw new Error("truncated Jupiter instruction data");
  return bytes[state.offset++];
}
function readU16(bytes, state) {
  if (state.offset + 2 > bytes.length) throw new Error("truncated Jupiter instruction data");
  const n = bytes[state.offset] | (bytes[state.offset + 1] << 8);
  state.offset += 2;
  return n;
}
function readU32(bytes, state) {
  if (state.offset + 4 > bytes.length) throw new Error("truncated Jupiter instruction data");
  const n = new DataView(bytes.buffer, bytes.byteOffset + state.offset, 4).getUint32(0, true);
  state.offset += 4;
  return n;
}
function readU64(bytes, state) {
  if (state.offset + 8 > bytes.length) throw new Error("truncated Jupiter instruction data");
  const n = new DataView(bytes.buffer, bytes.byteOffset + state.offset, 8).getBigUint64(0, true);
  state.offset += 8;
  return n;
}
function readBytes(bytes, state, count) {
  if (!Number.isSafeInteger(count) || count < 0 || state.offset + count > bytes.length) {
    throw new Error("truncated Jupiter instruction data");
  }
  const value = bytes.subarray(state.offset, state.offset + count);
  state.offset += count;
  return value;
}
function decodeBase64(value) {
  if (typeof value !== "string" || value.length === 0 ||
      value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("Jupiter instruction data must be canonical base64");
  }
  const binary = atob(value);
  if (btoa(binary) !== value) throw new Error("Jupiter instruction data has non-canonical base64 padding");
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}
function decodeSwapVariant(bytes, state) {
  const tag = readU8(bytes, state);
  const variant = SWAP_VARIANTS[tag];
  if (!variant) throw new Error("unknown Jupiter route-plan swap variant");
  const result = { variant: variant[0] };
  if (variant[1] === "bool") {
    const value = readU8(bytes, state);
    if (value !== 0 && value !== 1) throw new Error("invalid Jupiter route-plan boolean");
    result.value = value === 1;
  } else if (variant[1] === "side") {
    const value = readU8(bytes, state);
    if (value !== 0 && value !== 1) throw new Error("invalid Jupiter route-plan side enum");
    result.side = value === 0 ? "Bid" : "Ask";
  } else if (variant[1] === "two-u64") {
    result.fromTokenId = readU64(bytes, state).toString();
    result.toTokenId = readU64(bytes, state).toString();
  } else if (variant[1] === "u32") {
    result.bridgeStakeSeed = readU32(bytes, state);
  }
  return result;
}
function decodeRoutePlan(bytes, state) {
  const count = readU32(bytes, state);
  if (count < 1 || count > 64) throw new Error("Jupiter route plan step count is invalid");
  const routePlan = [];
  let totalPercent = 0;
  for (let i = 0; i < count; i++) {
    const swap = decodeSwapVariant(bytes, state);
    const percent = readU8(bytes, state);
    const inputIndex = readU8(bytes, state);
    const outputIndex = readU8(bytes, state);
    if (percent < 1 || percent > 100) throw new Error("Jupiter route-plan percent is invalid");
    totalPercent += percent;
    routePlan.push({ swap, percent, inputIndex, outputIndex });
  }
  if (totalPercent !== 100) throw new Error("Jupiter route-plan percentages must total 100");
  return routePlan;
}
const CLASSIC_TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

function deriveCompiledMessagePrivileges({ staticAccountKeys, loadedWritableAddresses = [], loadedReadonlyAddresses = [], header } = {}) {
  try {
    if (!Array.isArray(staticAccountKeys) || staticAccountKeys.length === 0 ||
        !Array.isArray(loadedWritableAddresses) || !Array.isArray(loadedReadonlyAddresses) ||
        !header || typeof header !== "object") {
      throw new Error("compiled message static keys, loaded addresses, and header are required");
    }
    const { numRequiredSignatures, numReadonlySignedAccounts, numReadonlyUnsignedAccounts } = header;
    const counts = [numRequiredSignatures, numReadonlySignedAccounts, numReadonlyUnsignedAccounts];
    if (counts.some(n => !Number.isInteger(n) || n < 0) ||
        numRequiredSignatures > staticAccountKeys.length ||
        numReadonlySignedAccounts > numRequiredSignatures ||
        numReadonlyUnsignedAccounts > staticAccountKeys.length - numRequiredSignatures) {
      throw new Error("compiled message header privilege counts are invalid");
    }
    const accountKeys = [...staticAccountKeys, ...loadedWritableAddresses, ...loadedReadonlyAddresses];
    if (accountKeys.some(key => typeof key !== "string" || key.length === 0) ||
        new Set(accountKeys).size !== accountKeys.length) {
      throw new Error("compiled message account keys are malformed or duplicated");
    }
    const staticLength = staticAccountKeys.length;
    const accountPrivileges = accountKeys.map((_, index) => {
      if (index >= staticLength) {
        return {
          signer: false,
          writable: index < staticLength + loadedWritableAddresses.length
        };
      }
      const signer = index < numRequiredSignatures;
      const writable = signer
        ? index < numRequiredSignatures - numReadonlySignedAccounts
        : index < staticLength - numReadonlyUnsignedAccounts;
      return { signer, writable };
    });
    return { ok: true, accountKeys, accountPrivileges, privilegeSource: "compiled-message-header-and-address-table-order" };
  } catch (error) {
    return { ok: false, reason: error?.message || "compiled message privilege derivation rejected" };
  }
}

function validateJupiterV6RouteAccountBindings({ staticAccountKeys, loadedWritableAddresses = [], loadedReadonlyAddresses = [], header, programIdIndex, accountIndexes, data, expected } = {}) {
  try {
    if (!Array.isArray(accountIndexes) || !expected || typeof expected !== "object") {
      throw new Error("compiled instruction indexes and expected bindings are required");
    }
    const privilegeEvidence = deriveCompiledMessagePrivileges({
      staticAccountKeys, loadedWritableAddresses, loadedReadonlyAddresses, header
    });
    if (!privilegeEvidence.ok) throw new Error(privilegeEvidence.reason);
    const { accountKeys, accountPrivileges } = privilegeEvidence;
    const decoded = decodeJupiterV6CompiledInstruction({
      accountKeys, programIdIndex, accountIndexes, data
    });
    if (!decoded.ok || decoded.instruction !== "route") {
      throw new Error(decoded.reason || "only the pinned Jupiter V6 route instruction is supported for account binding");
    }
    if (decoded.platformFeeBps !== 0) {
      throw new Error("nonzero Jupiter platform fee is unsupported by this account binding profile");
    }
    const expectedRoles = [
      ["tokenProgramId", CLASSIC_TOKEN_PROGRAM_ID],
      ["walletPublicKey", expected.walletPublicKey],
      ["sourceTokenAccount", expected.sourceTokenAccount],
      ["userDestinationTokenAccount", expected.userDestinationTokenAccount],
      ["destinationTokenAccount", expected.destinationTokenAccount],
      ["destinationMint", expected.destinationMint],
      ["platformFeeAccount", expected.platformFeeAccount],
      ["eventAuthority", JUPITER_V6_LEGACY_ROUTE_EVENT_AUTHORITY],
      ["jupiterProgramId", JUPITER_V6_PROGRAM_ID]
    ];
    if (accountIndexes.length !== expectedRoles.length) {
      throw new Error("Jupiter route account index count does not match pinned IDL");
    }
    if (accountPrivileges.length !== accountKeys.length) {
      throw new Error("compiled account privilege table length does not match account keys");
    }
    const resolved = accountIndexes.map(index => {
      if (!Number.isInteger(index) || index < 0 || index >= accountKeys.length) {
        throw new Error("Jupiter route account index is out of range");
      }
      return accountKeys[index];
    });
    for (let i = 0; i < expectedRoles.length; i++) {
      const [role, value] = expectedRoles[i];
      if (typeof value !== "string" || value.length === 0) {
        throw new Error("trusted expected binding is missing: " + role);
      }
      if (resolved[i] !== value) {
        throw new Error("Jupiter route account binding mismatch: " + role);
      }
    }
    // Pinned IDL account mutability for the legacy "route" instruction:
    // tokenProgram=false, userTransferAuthority=false, source=false,
    // userDestination=false, destinationVault=false, destinationMint=false,
    // optional platformFeeAccount=true, eventAuthority=false, program=false.
    // Compiled-message privileges are transaction-wide, so any writable
    // escalation on a readonly role is rejected rather than silently accepted.
    const expectedSignerByRole = [false, true, false, false, false, false, false, false, false];
    const expectedWritableByRole = [false, false, false, false, false, false, true, false, false];
    for (let i = 0; i < accountIndexes.length; i++) {
      const privilege = accountPrivileges[accountIndexes[i]];
      if (!privilege || typeof privilege.signer !== "boolean" || typeof privilege.writable !== "boolean") {
        throw new Error("Jupiter route account privilege evidence is malformed");
      }
      if (privilege.signer !== expectedSignerByRole[i]) {
        throw new Error(expectedSignerByRole[i]
          ? "Jupiter user transfer authority must be the sole instruction signer"
          : "unexpected signer privilege on Jupiter route account");
      }
      if (privilege.writable !== expectedWritableByRole[i]) {
        throw new Error("Jupiter route writable privilege mismatch for account role: " + expectedRoles[i][0]);
      }
    }
    return {
      ok: true,
      reason: "Jupiter V6 route account keys and signer/writable privileges match the pinned legacy route IDL profile",
      accountBindingsVerified: true,
      signerPrivilegesVerified: true,
      messagePrivilegesDerived: true,
      privilegeSource: privilegeEvidence.privilegeSource,
      writablePrivilegesVerified: true,
      executionApproved: false,
      resolvedAccounts: resolved,
      decodedInstruction: decoded
    };
  } catch (error) {
    return { ok: false, reason: error?.message || "Jupiter route account binding rejected" };
  }
}

function verifyJupiterRoutePlanMetadataConsistency({ decodedRoutePlan, apiRoutePlan, router } = {}) {
  try {
    if (router !== "metis") throw new Error("API route metadata is not from the supported Metis router");
    if (!Array.isArray(decodedRoutePlan) || decodedRoutePlan.length < 1 ||
        !Array.isArray(apiRoutePlan) || apiRoutePlan.length !== decodedRoutePlan.length) {
      throw new Error("API and compiled Jupiter route plans have different hop counts");
    }
    for (let i = 0; i < decodedRoutePlan.length; i++) {
      const decoded = decodedRoutePlan[i];
      const api = apiRoutePlan[i];
      if (!decoded || !Number.isInteger(decoded.percent) ||
          !api || !Number.isInteger(api.percent) || decoded.percent !== api.percent) {
        throw new Error("API and compiled Jupiter route-plan percentages differ at hop " + i);
      }
    }
    return {
      ok: true,
      stepCount: decodedRoutePlan.length,
      percentagesMatch: true,
      poolIdentityVerified: false,
      mintBindingVerified: false,
      executionApproval: "BLOCKED"
    };
  } catch (error) {
    return { ok: false, reason: error?.message || "Jupiter route metadata consistency check failed" };
  }
}

function decodeJupiterV6CompiledInstruction({ accountKeys, programIdIndex, accountIndexes, data, routerHint } = {}) {
  try {
    if (!Array.isArray(accountKeys) || accountKeys.length === 0) {
      throw new Error("compiled message account keys are required");
    }
    if (!Number.isInteger(programIdIndex) || programIdIndex < 0 || programIdIndex >= accountKeys.length) {
      throw new Error("compiled Jupiter program account index is invalid");
    }
    if (!Array.isArray(accountIndexes) || accountIndexes.length === 0 ||
        accountIndexes.some(index => !Number.isInteger(index) || index < 0 || index >= accountKeys.length)) {
      throw new Error("compiled Jupiter instruction account indexes are invalid");
    }
    const compiledProgramId = accountKeys[programIdIndex];
    if (compiledProgramId !== JUPITER_V6_PROGRAM_ID) {
      throw new Error("compiled instruction program ID is not the pinned Jupiter Aggregator v6 program");
    }
    const decoded = decodeJupiterV6Instruction({
      programId: compiledProgramId,
      compiledProgramId,
      data,
      accountCount: accountIndexes.length,
      router: routerHint
    });
    if (!decoded.ok) return decoded;
    const result = {
      ...decoded,
      programIdIndex,
      accountIndexes: [...accountIndexes],
      resolvedInstructionAccounts: accountIndexes.map(index => accountKeys[index]),
      routerFamily: "unverified"
    };
    if (arguments.length && arguments[0]?.apiRoutePlan !== undefined) {
      const consistency = verifyJupiterRoutePlanMetadataConsistency({
        decodedRoutePlan: decoded.routePlan,
        apiRoutePlan: arguments[0].apiRoutePlan,
        router: routerHint
      });
      if (!consistency.ok) return consistency;
      result.routePlanMetadataConsistency = consistency;
    }
    return result;
  } catch (error) {
    return { ok: false, reason: error?.message || "compiled Jupiter instruction rejected" };
  }
}

function decodeJupiterV6Instruction({ programId, compiledProgramId, data, accountCount, router } = {}) {
  try {
    // Both values must originate from the compiled message account-key
    // resolution at the call site. API router labels are hints, never identity.
    if (typeof compiledProgramId !== "string" || compiledProgramId !== programId) {
      throw new Error("compiled instruction program identity does not match supplied program identity");
    }
    if (programId !== JUPITER_V6_PROGRAM_ID) throw new Error("instruction program ID is not Jupiter Aggregator v6");
    const bytes = typeof data === "string" ? decodeBase64(data) :
      (data instanceof Uint8Array ? data : null);
    if (!bytes || bytes.length < 8) throw new Error("Jupiter instruction data is missing or too short");
    const discriminator = Array.from(bytes.subarray(0, 8), b => b.toString(16).padStart(2, "0")).join("");
    const schema = ROUTES.get(discriminator);
    if (!schema) throw new Error("unknown or unsupported Jupiter v6 instruction discriminator");
    if (!Number.isInteger(accountCount) || accountCount !== schema.accounts) {
      throw new Error("Jupiter instruction account count does not match pinned IDL");
    }
    const state = { offset: 8 };
    const result = {
      ok: true,
      programId,
      compiledProgramId,
      programIdentityVerified: true,
      routerHint: typeof router === "string" ? router : null,
      routerFamily: "unverified",
      instruction: schema.name,
      discriminator
    };
    if (schema.layout === "shared" || schema.layout === "shared-ledger" || schema.layout === "exact-out") {
      result.id = readU8(bytes, state);
    }
    result.routePlan = decodeRoutePlan(bytes, state);
    if (schema.layout === "route" || schema.layout === "shared") {
      result.inAmount = readU64(bytes, state).toString();
      result.quotedOutAmount = readU64(bytes, state).toString();
    } else if (schema.layout === "ledger" || schema.layout === "shared-ledger") {
      result.inAmount = null;
      result.quotedOutAmount = readU64(bytes, state).toString();
    } else {
      result.outAmount = readU64(bytes, state).toString();
      result.quotedInAmount = readU64(bytes, state).toString();
    }
    result.slippageBps = readU16(bytes, state);
    result.platformFeeBps = readU8(bytes, state);
    if (result.slippageBps > 10000 || result.platformFeeBps > 100) {
      throw new Error("Jupiter slippage or platform fee basis points are invalid");
    }
    if (state.offset !== bytes.length) throw new Error("Jupiter instruction data contains trailing bytes");
    return result;
  } catch (error) {
    return { ok: false, reason: error?.message || "Jupiter instruction rejected" };
  }
}

module.exports = {
  JUPITER_V6_PROGRAM_ID,
  JUPITER_V6_LEGACY_ROUTE_EVENT_AUTHORITY,
  decodeJupiterV6Instruction,
  verifyJupiterRoutePlanMetadataConsistency,
  decodeJupiterV6CompiledInstruction,
  deriveCompiledMessagePrivileges,
  validateJupiterV6RouteAccountBindings
};
