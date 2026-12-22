"use strict";

/*
 * Diagnostic-only Jupiter Aggregator V6 route_v2 decoder.
 * Schema: jup-ag/rfq-v2-sdk/fill-decoder/idls/aggregator.json
 * Pinned commit: f3f30ff2af48f63c11f326a486b8b0eb9611714f
 * Pinned IDL blob SHA: 041ecf1cce7ca3326c2e925aa58e557b247a0ba9
 *
 * This module parses the direct route_v2 instruction only. It does not
 * establish deployed-program minimum-output or Token-2022 fee semantics,
 * validate transaction account privileges, or authorize execution.
 */
const JUPITER_V6_PROGRAM_ID = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const ROUTE_V2_DISCRIMINATOR = "bb64facc31c4af14";
const EVENT_AUTHORITY = "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf";
const PINNED_TYPES = {"Swap":{"kind":"enum","variants":[{"name":"Saber"},{"name":"SaberAddDecimalsDeposit"},{"name":"SaberAddDecimalsWithdraw"},{"name":"TokenSwap"},{"name":"Sencha"},{"name":"Step"},{"name":"Cropper"},{"name":"Raydium"},{"name":"Crema","fields":[{"name":"a_to_b","type":"bool"}]},{"name":"Lifinity"},{"name":"Mercurial"},{"name":"Cykura"},{"name":"Serum","fields":[{"name":"side","type":{"defined":{"name":"Side"}}}]},{"name":"MarinadeDeposit"},{"name":"MarinadeUnstake"},{"name":"Aldrin","fields":[{"name":"side","type":{"defined":{"name":"Side"}}}]},{"name":"AldrinV2","fields":[{"name":"side","type":{"defined":{"name":"Side"}}}]},{"name":"Whirlpool","fields":[{"name":"a_to_b","type":"bool"}]},{"name":"Invariant","fields":[{"name":"x_to_y","type":"bool"}]},{"name":"Meteora"},{"name":"GooseFX"},{"name":"DeltaFi","fields":[{"name":"stable","type":"bool"}]},{"name":"Balansol"},{"name":"MarcoPolo","fields":[{"name":"x_to_y","type":"bool"}]},{"name":"Dradex","fields":[{"name":"side","type":{"defined":{"name":"Side"}}}]},{"name":"LifinityV2"},{"name":"RaydiumClmm"},{"name":"Openbook","fields":[{"name":"side","type":{"defined":{"name":"Side"}}}]},{"name":"Phoenix","fields":[{"name":"side","type":{"defined":{"name":"Side"}}}]},{"name":"Symmetry","fields":[{"name":"from_token_id","type":"u64"},{"name":"to_token_id","type":"u64"}]},{"name":"TokenSwapV2"},{"name":"HeliumTreasuryManagementRedeemV0"},{"name":"StakeDexStakeWrappedSol"},{"name":"StakeDexSwapViaStake","fields":[{"name":"bridge_stake_seed","type":"u32"}]},{"name":"GooseFXV2"},{"name":"Perps"},{"name":"PerpsAddLiquidity"},{"name":"PerpsRemoveLiquidity"},{"name":"MeteoraDlmm"},{"name":"OpenBookV2","fields":[{"name":"side","type":{"defined":{"name":"Side"}}}]},{"name":"RaydiumClmmV2"},{"name":"StakeDexPrefundWithdrawStakeAndDepositStake","fields":[{"name":"bridge_stake_seed","type":"u32"}]},{"name":"Clone","fields":[{"name":"pool_index","type":"u8"},{"name":"quantity_is_input","type":"bool"},{"name":"quantity_is_collateral","type":"bool"}]},{"name":"SanctumS","fields":[{"name":"src_lst_value_calc_accs","type":"u8"},{"name":"dst_lst_value_calc_accs","type":"u8"},{"name":"src_lst_index","type":"u32"},{"name":"dst_lst_index","type":"u32"}]},{"name":"SanctumSAddLiquidity","fields":[{"name":"lst_value_calc_accs","type":"u8"},{"name":"lst_index","type":"u32"}]},{"name":"SanctumSRemoveLiquidity","fields":[{"name":"lst_value_calc_accs","type":"u8"},{"name":"lst_index","type":"u32"}]},{"name":"RaydiumCP"},{"name":"WhirlpoolSwapV2","fields":[{"name":"a_to_b","type":"bool"},{"name":"remaining_accounts_info","type":{"option":{"defined":{"name":"RemainingAccountsInfo"}}}}]},{"name":"OneIntro"},{"name":"PumpWrappedBuy"},{"name":"PumpWrappedSell"},{"name":"PerpsV2"},{"name":"PerpsV2AddLiquidity"},{"name":"PerpsV2RemoveLiquidity"},{"name":"MoonshotWrappedBuy"},{"name":"MoonshotWrappedSell"},{"name":"StabbleStableSwap"},{"name":"StabbleWeightedSwap"},{"name":"Obric","fields":[{"name":"x_to_y","type":"bool"}]},{"name":"FoxBuyFromEstimatedCost"},{"name":"FoxClaimPartial","fields":[{"name":"is_y","type":"bool"}]},{"name":"SolFi","fields":[{"name":"is_quote_to_base","type":"bool"}]},{"name":"SolayerDelegateNoInit"},{"name":"SolayerUndelegateNoInit"},{"name":"TokenMill","fields":[{"name":"side","type":{"defined":{"name":"Side"}}}]},{"name":"DaosFunBuy"},{"name":"DaosFunSell"},{"name":"ZeroFi"},{"name":"StakeDexWithdrawWrappedSol"},{"name":"VirtualsBuy"},{"name":"VirtualsSell"},{"name":"Perena","fields":[{"name":"in_index","type":"u8"},{"name":"out_index","type":"u8"}]},{"name":"PumpSwapBuy"},{"name":"PumpSwapSell"},{"name":"Gamma"},{"name":"MeteoraDlmmSwapV2","fields":[{"name":"remaining_accounts_info","type":{"defined":{"name":"RemainingAccountsInfo"}}}]},{"name":"Woofi"},{"name":"MeteoraDammV2"},{"name":"MeteoraDynamicBondingCurveSwap"},{"name":"StabbleStableSwapV2"},{"name":"StabbleWeightedSwapV2"},{"name":"RaydiumLaunchlabBuy","fields":[{"name":"share_fee_rate","type":"u64"}]},{"name":"RaydiumLaunchlabSell","fields":[{"name":"share_fee_rate","type":"u64"}]},{"name":"BoopdotfunWrappedBuy"},{"name":"BoopdotfunWrappedSell"},{"name":"Plasma","fields":[{"name":"side","type":{"defined":{"name":"Side"}}}]},{"name":"GoonFi","fields":[{"name":"is_bid","type":"bool"},{"name":"blacklist_bump","type":"u8"}]},{"name":"HumidiFi","fields":[{"name":"swap_id","type":"u64"},{"name":"is_base_to_quote","type":"bool"}]},{"name":"MeteoraDynamicBondingCurveSwapWithRemainingAccounts"},{"name":"TesseraV","fields":[{"name":"side","type":{"defined":{"name":"Side"}}}]},{"name":"PumpWrappedBuyV2"},{"name":"PumpWrappedSellV2"},{"name":"PumpSwapBuyV2"},{"name":"PumpSwapSellV2"},{"name":"Heaven","fields":[{"name":"a_to_b","type":"bool"}]},{"name":"SolFiV2","fields":[{"name":"is_quote_to_base","type":"bool"}]},{"name":"Aquifer"},{"name":"PumpWrappedBuyV3"},{"name":"PumpWrappedSellV3"},{"name":"PumpSwapBuyV3"},{"name":"PumpSwapSellV3"},{"name":"JupiterLendDeposit"},{"name":"JupiterLendRedeem"},{"name":"DefiTuna","fields":[{"name":"a_to_b","type":"bool"},{"name":"remaining_accounts_info","type":{"option":{"defined":{"name":"RemainingAccountsInfo"}}}}]},{"name":"AlphaQ","fields":[{"name":"a_to_b","type":"bool"}]},{"name":"RaydiumV2"},{"name":"SarosDlmm","fields":[{"name":"swap_for_y","type":"bool"}]},{"name":"Futarchy","fields":[{"name":"side","type":{"defined":{"name":"Side"}}}]},{"name":"MeteoraDammV2WithRemainingAccounts"},{"name":"Obsidian"},{"name":"WhaleStreet","fields":[{"name":"side","type":{"defined":{"name":"Side"}}}]},{"name":"DynamicV1","fields":[{"name":"candidate_swaps","type":{"vec":{"defined":{"name":"CandidateSwap"}}}},{"name":"best_position","type":{"option":"u8"}}]},{"name":"PumpWrappedBuyV4"},{"name":"PumpWrappedSellV4"},{"name":"CarrotIssue"},{"name":"CarrotRedeem"},{"name":"Manifest","fields":[{"name":"side","type":{"defined":{"name":"Side"}}}]},{"name":"BisonFi","fields":[{"name":"a_to_b","type":"bool"}]},{"name":"HumidiFiV2","fields":[{"name":"swap_id","type":"u64"},{"name":"is_base_to_quote","type":"bool"}]},{"name":"PerenaStar","fields":[{"name":"is_mint","type":"bool"}]},{"name":"JupiterRfqV2","fields":[{"name":"side","type":{"defined":{"name":"Side"}}},{"name":"fill_data","type":"bytes"}]},{"name":"GoonFiV2","fields":[{"name":"is_bid","type":"bool"}]},{"name":"Scorch","fields":[{"name":"swap_id","type":"u128"}]},{"name":"VaultLiquidUnstake","fields":[{"name":"lst_amounts","type":{"array":["u64",5]}},{"name":"seed","type":"u64"}]},{"name":"XOrca"},{"name":"Quantum","fields":[{"name":"side","type":{"defined":{"name":"Side"}}}]}]},"Side":{"kind":"enum","variants":[{"name":"Bid"},{"name":"Ask"}]},"RemainingAccountsInfo":{"kind":"struct","fields":[{"name":"slices","type":{"vec":{"defined":{"name":"RemainingAccountsSlice"}}}}]},"RemainingAccountsSlice":{"kind":"struct","fields":[{"name":"accounts_type","type":"u8"},{"name":"length","type":"u8"}]},"CandidateSwap":{"kind":"enum","variants":[{"name":"HumidiFi","fields":[{"name":"swap_id","type":"u64"},{"name":"is_base_to_quote","type":"bool"}]},{"name":"TesseraV","fields":[{"name":"side","type":{"defined":{"name":"Side"}}}]},{"name":"HumidiFiV2","fields":[{"name":"swap_id","type":"u64"},{"name":"is_base_to_quote","type":"bool"}]}]}};

function readBytes(bytes, state, count) {
  if (!Number.isSafeInteger(count) || count < 0 || state.offset + count > bytes.length) {
    throw new Error("truncated Jupiter route_v2 instruction data");
  }
  const out = bytes.subarray(state.offset, state.offset + count);
  state.offset += count;
  return out;
}
function readU8(bytes, state) { return readBytes(bytes, state, 1)[0]; }
function readU16(bytes, state) {
  const b = readBytes(bytes, state, 2);
  return b[0] | (b[1] << 8);
}
function readU32(bytes, state) {
  const b = readBytes(bytes, state, 4);
  return new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true);
}
function readBig(bytes, state, width) {
  const b = readBytes(bytes, state, width);
  let value = 0n;
  for (let i = width - 1; i >= 0; i--) value = (value << 8n) | BigInt(b[i]);
  return value.toString();
}
function decodeBase64(value) {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("Jupiter route_v2 data must be canonical base64");
  }
  const binary = atob(value);
  if (btoa(binary) !== value) throw new Error("Jupiter route_v2 data has non-canonical base64 padding");
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}
function readType(bytes, state, type, depth = 0) {
  if (depth > 12) throw new Error("Jupiter route_v2 nested type depth exceeded");
  if (typeof type === "string") {
    if (type === "u8") return readU8(bytes, state);
    if (type === "u16") return readU16(bytes, state);
    if (type === "u32") return readU32(bytes, state);
    if (type === "u64") return readBig(bytes, state, 8);
    if (type === "u128") return readBig(bytes, state, 16);
    if (type === "bool") {
      const value = readU8(bytes, state);
      if (value !== 0 && value !== 1) throw new Error("invalid boolean in Jupiter route_v2 payload");
      return value === 1;
    }
    if (type === "bytes") {
      const length = readU32(bytes, state);
      if (length > 4096) throw new Error("Jupiter route_v2 byte vector exceeds bound");
      return BufferlessHex(readBytes(bytes, state, length));
    }
    throw new Error("unsupported pinned Jupiter route_v2 primitive: " + type);
  }
  if (!type || typeof type !== "object") throw new Error("malformed Jupiter route_v2 type descriptor");
  if (type.defined) return readDefined(bytes, state, type.defined.name, depth + 1);
  if (type.option) {
    const tag = readU8(bytes, state);
    if (tag === 0) return null;
    if (tag !== 1) throw new Error("invalid Option tag in Jupiter route_v2 payload");
    return readType(bytes, state, type.option, depth + 1);
  }
  if (type.vec) {
    const length = readU32(bytes, state);
    if (length > 128) throw new Error("Jupiter route_v2 vector exceeds bound");
    const out = [];
    for (let i = 0; i < length; i++) out.push(readType(bytes, state, type.vec, depth + 1));
    return out;
  }
  if (Array.isArray(type.array) && type.array.length === 2) {
    const [elementType, count] = type.array;
    if (!Number.isInteger(count) || count < 0 || count > 128) throw new Error("invalid fixed array length");
    const out = [];
    for (let i = 0; i < count; i++) out.push(readType(bytes, state, elementType, depth + 1));
    return out;
  }
  throw new Error("unsupported pinned Jupiter route_v2 type descriptor");
}
function BufferlessHex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}
function readDefined(bytes, state, name, depth) {
  const definition = PINNED_TYPES[name];
  if (!definition) throw new Error("unsupported pinned Jupiter route_v2 defined type: " + name);
  if (definition.kind === "struct") {
    const out = {};
    for (const field of definition.fields || []) {
      out[field.name] = readType(bytes, state, field.type, depth + 1);
    }
    return out;
  }
  if (definition.kind === "enum") {
    const tag = readU8(bytes, state);
    const variant = definition.variants?.[tag];
    if (!variant) throw new Error("unknown " + name + " enum variant");
    const out = { variant: variant.name };
    for (const field of variant.fields || []) {
      out[field.name] = readType(bytes, state, field.type, depth + 1);
    }
    return out;
  }
  throw new Error("unsupported pinned Jupiter route_v2 defined type kind");
}
function decodeRoutePlanStepV2(bytes, state) {
  const swap = readDefined(bytes, state, "Swap", 0);
  const bps = readU16(bytes, state);
  const inputIndex = readU8(bytes, state);
  const outputIndex = readU8(bytes, state);
  if (bps < 1 || bps > 10000) throw new Error("Jupiter route_v2 step bps is outside 1..10000");
  return { swap, bps, inputIndex, outputIndex };
}
function validateJupiterV6RouteV2AccountBindings({
  programId, userTransferAuthority, accountKeys, accountIndexes, accountPrivileges
} = {}) {
  try {
    if (programId !== JUPITER_V6_PROGRAM_ID) throw new Error("compiled program identity is not pinned Jupiter V6");
    if (typeof userTransferAuthority !== "string" || !Array.isArray(accountKeys) ||
        !Array.isArray(accountIndexes) || accountIndexes.length < 10 ||
        accountIndexes.length > 256 || !Array.isArray(accountPrivileges) ||
        accountPrivileges.length !== accountKeys.length) {
      throw new Error("route_v2 compiled account and privilege evidence is incomplete");
    }
    const resolved = accountIndexes.map((index) => {
      if (!Number.isInteger(index) || index < 0 || index >= accountKeys.length) {
        throw new Error("route_v2 compiled account index is out of range");
      }
      return accountKeys[index];
    });
    const privilege = accountIndexes.map(index => accountPrivileges[index]);
    if (resolved[0] !== userTransferAuthority || !privilege[0]?.signer || privilege[0]?.writable !== false) {
      throw new Error("route_v2 user transfer authority must match account role 0 and be a read-only signer");
    }
    if (resolved[8] !== EVENT_AUTHORITY || resolved[9] !== programId) {
      throw new Error("route_v2 event authority or program account does not match the pinned IDL");
    }
    const supportedTokenPrograms = new Set([
      "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
    ]);
    if (!supportedTokenPrograms.has(resolved[5]) || !supportedTokenPrograms.has(resolved[6])) {
      throw new Error("route_v2 source or destination token program is not a supported canonical SPL Token program");
    }
    if (resolved[3] === resolved[4] || resolved[1] === resolved[2]) {
      throw new Error("route_v2 source/destination mint or token account aliases");
    }
    const expectedWritable = [false, true, true, false, false, false, false, null, false, false];
    for (let i = 0; i < 10; i++) {
      const p = privilege[i];
      if (!p || typeof p.signer !== "boolean" || typeof p.writable !== "boolean") {
        throw new Error("route_v2 base account privilege evidence is malformed");
      }
      if (i > 0 && p.signer) throw new Error("route_v2 unexpected signer privilege on base account role " + i);
      if (expectedWritable[i] === null) {
        const absent = resolved[i] === programId;
        if (p.writable !== !absent) throw new Error("route_v2 optional destination token account privilege mismatch");
      } else if (p.writable !== expectedWritable[i]) {
        throw new Error("route_v2 writable privilege mismatch on base account role " + i);
      }
    }
    for (let i = 10; i < privilege.length; i++) {
      if (!privilege[i] || privilege[i].signer !== false) {
        throw new Error("route_v2 remaining account must not carry signer privilege");
      }
    }
    return Object.freeze({
      ok: true,
      baseAccountBindingsVerified: true,
      remainingAccountSignerPrivilegesRejected: true,
      remainingAccountsBound: resolved.length === 10,
      remainingAccountsBindingStatus: resolved.length === 10 ? "no-remaining-accounts-present" : "unbound-remaining-accounts-present",
      resolvedBaseAccounts: Object.freeze(resolved.slice(0, 10)),
      remainingAccounts: Object.freeze(resolved.slice(10)),
      sourceTokenProgram: resolved[5],
      destinationTokenProgram: resolved[6],
      sourceMint: resolved[3],
      destinationMint: resolved[4],
      sourceTokenAccount: resolved[1],
      userDestinationTokenAccount: resolved[2],
      optionalDestinationTokenAccount: resolved[7] === programId ? null : resolved[7]
    });
  } catch (error) {
    return { ok: false, reason: error?.message || "Jupiter route_v2 account binding rejected" };
  }
}

function decodeJupiterV6RouteV2Instruction({ programId, compiledProgramId, data, accountCount } = {}) {
  try {
    if (programId !== JUPITER_V6_PROGRAM_ID || compiledProgramId !== programId) {
      throw new Error("compiled instruction program identity is not the pinned Jupiter V6 program");
    }
    if (!Number.isInteger(accountCount) || accountCount < 10 || accountCount > 256) {
      throw new Error("Jupiter route_v2 requires at least 10 and at most 256 compiled accounts");
    }
    const bytes = typeof data === "string" ? decodeBase64(data) :
      (data instanceof Uint8Array ? data : null);
    if (!bytes || bytes.length < 8) throw new Error("Jupiter route_v2 instruction data is missing or too short");
    const discriminator = BufferlessHex(bytes.subarray(0, 8));
    if (discriminator !== ROUTE_V2_DISCRIMINATOR) {
      throw new Error("instruction discriminator is not the pinned Jupiter route_v2 variant");
    }
    const state = { offset: 8 };
    const inAmount = readBig(bytes, state, 8);
    const quotedOutAmount = readBig(bytes, state, 8);
    const slippageBps = readU16(bytes, state);
    const platformFeeBps = readU16(bytes, state);
    const positiveSlippageBps = readU16(bytes, state);
    if (slippageBps > 10000 || platformFeeBps > 10000 || positiveSlippageBps > 10000) {
      throw new Error("Jupiter route_v2 basis-point field exceeds 10000");
    }
    const count = readU32(bytes, state);
    if (count < 1 || count > 64) throw new Error("Jupiter route_v2 route-plan step count is invalid");
    const routePlan = [];
    let totalBps = 0;
    for (let i = 0; i < count; i++) {
      const step = decodeRoutePlanStepV2(bytes, state);
      totalBps += step.bps;
      routePlan.push(step);
    }
    if (totalBps !== 10000) throw new Error("Jupiter route_v2 step bps must total 10000");
    if (state.offset !== bytes.length) throw new Error("Jupiter route_v2 data contains trailing bytes");
    return {
      ok: true,
      programId,
      compiledProgramId,
      programIdentityVerified: true,
      instruction: "route_v2",
      discriminator,
      accountCount,
      baseAccountCount: 10,
      remainingAccountCount: accountCount - 10,
      eventAuthority: EVENT_AUTHORITY,
      inAmount,
      quotedOutAmount,
      slippageBps,
      platformFeeBps,
      positiveSlippageBps,
      routePlan,
      schemaSource: "pinned-first-party-jup-ag-rfq-v2-sdk-idl",
      schemaCommit: "f3f30ff2af48f63c11f326a486b8b0eb9611714f",
      inspectionOnly: true,
      accountBindingVerified: false,
      token2022FeeSemanticsVerified: false,
      minimumOutputVerified: false,
      executionApproved: false,
      signingAllowed: false,
      submissionAllowed: false
    };
  } catch (error) {
    return {
      ok: false,
      reason: error?.message || "Jupiter route_v2 instruction rejected",
      executionApproved: false,
      signingAllowed: false,
      submissionAllowed: false
    };
  }
}

module.exports = {
  JUPITER_V6_PROGRAM_ID,
  ROUTE_V2_DISCRIMINATOR,
  decodeJupiterV6RouteV2Instruction,
  validateJupiterV6RouteV2AccountBindings
};
