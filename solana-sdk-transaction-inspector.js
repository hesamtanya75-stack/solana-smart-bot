import {
  AddressLookupTableAccount,
  PublicKey,
  VersionedTransaction
} from "@solana/web3.js";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const JUPITER_PROGRAMS = new Map([
  ["JUP4Fb2cqiRUcaTHdrPC8h2gNsA2ETXiPDD33WcGuJB", "jupiter-v4"],
  ["JUP5pEAZeHdHrLxh5UCwAbpjGwYKKoquCpda2hfP4u8", "jupiter-v5"],
  ["JUP5cHjnnCx2DppVsufsLrXs8EBZeEZzGtEK9Gdz6ow", "jupiter-v5.2"],
  ["JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", "jupiter-v6"]
]);
const MAX_INSTRUCTIONS = 64;
const MAX_ACCOUNTS = 256;

const DECODED_JUPITER_ROUTE_PLAN_EVIDENCE = new WeakSet();

function encodeBase58Bytes(bytes) {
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

export function isDecodedJupiterRoutePlanEvidence(value) {
  return value !== null && typeof value === "object" &&
    DECODED_JUPITER_ROUTE_PLAN_EVIDENCE.has(value);
}

function decodeBase58(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  if (typeof value !== "string" || value.length > 128) {
    throw new Error("Invalid base58 instruction data");
  }
  if (value.length === 0) return new Uint8Array(0);
  let number = 0n;
  for (const character of value) {
    const digit = alphabet.indexOf(character);
    if (digit < 0) throw new Error("Invalid base58 instruction data");
    number = number * 58n + BigInt(digit);
  }
  const bytes = [];
  while (number > 0n) {
    bytes.unshift(Number(number & 255n));
    number >>= 8n;
  }
  let zeroes = 0;
  while (zeroes < value.length && value[zeroes] === "1") zeroes++;
  return Uint8Array.from([...new Array(zeroes).fill(0), ...bytes]);
}

// Pinned route subset from solana-idls@1.2.1 Jupiter v6 IDL; unknown discriminators fail closed.
const JUPITER_V6_ROUTE_PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const JUPITER_V6_ROUTE_INSTRUCTIONS = new Map([
  ["e517cb977ae3ad2a", { name: "route", accountCount: 9 }],
  ["96564774a75d0e68", { name: "route_with_token_ledger", accountCount: 10 }],
  ["d033ef977b2bed5c", { name: "exact_out_route", accountCount: 11 }],
  ["c1209b3341d69c81", { name: "shared_accounts_route", accountCount: 13 }],
  ["e6798f50779f6aaa", { name: "shared_accounts_route_with_token_ledger", accountCount: 14 }],
  ["b0d169a89a7d453e", { name: "shared_accounts_exact_out_route", accountCount: 13 }]
]);
// Pinned mainnet program IDs for unambiguous Jupiter v6 AMM variants.
// A match identifies the program account only; it does not verify CPI account
// ordering, pool state, or the inner instruction itself.
const JUPITER_AMM_PROGRAM_IDS = new Map([
  ["Raydium", ["675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8"]],
  ["RaydiumClmm", ["CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK"]],
  ["MeteoraDlmm", ["LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo"]],
  ["Whirlpool", ["whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc"]],
  ["WhirlpoolSwapV2", ["whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc"]]
]);
const JUPITER_SWAP_VARIANTS = [
  ["Saber"], ["SaberAddDecimalsDeposit"], ["SaberAddDecimalsWithdraw"], ["TokenSwap"],
  ["Sencha"], ["Step"], ["Cropper"], ["Raydium"], ["Crema", ["bool"]],
  ["Lifinity"], ["Mercurial"], ["Cykura"], ["Serum", ["side"]],
  ["MarinadeDeposit"], ["MarinadeUnstake"], ["Aldrin", ["side"]],
  ["AldrinV2", ["side"]], ["Whirlpool", ["bool"]], ["Invariant", ["bool"]],
  ["Meteora"], ["GooseFX"], ["DeltaFi", ["bool"]], ["Balansol"],
  ["MarcoPolo", ["bool"]], ["Dradex", ["side"]], ["LifinityV2"], ["RaydiumClmm"],
  ["Openbook", ["side"]], ["Phoenix", ["side"]], ["Symmetry", ["u64", "u64"]],
  ["TokenSwapV2"], ["HeliumTreasuryManagementRedeemV0"], ["StakeDexStakeWrappedSol"],
  ["StakeDexSwapViaStake", ["u32"]], ["GooseFXV2"], ["Perps"], ["PerpsAddLiquidity"],
  ["PerpsRemoveLiquidity"], ["MeteoraDlmm"], ["OpenBookV2", ["side"]], ["RaydiumClmmV2"],
  ["Clone", ["u8", "bool", "bool"]], ["WhirlpoolSwapV2", ["bool", "remaining"]],
  ["OneIntro"], ["PumpdotfunWrappedBuy"], ["PumpdotfunWrappedSell"], ["PerpsV2"],
  ["PerpsV2AddLiquidity"], ["PerpsV2RemoveLiquidity"], ["MoonshotWrappedBuy"],
  ["MoonshotWrappedSell"], ["StabbleStableSwap"], ["StabbleWeightedSwap"],
  ["Obric", ["bool"]], ["FoxBuyFromEstimatedCost"], ["FoxClaimPartial", ["bool"]],
  ["SolFi", ["bool"]], ["SolayerDelegateNoInit"], ["SolayerUndelegateNoInit"],
  ["TokenMill", ["side"]], ["DaosFunBuy"], ["DaosFunSell"]
];

function readU8(data, cursor) {
  if (cursor.offset + 1 > data.length) throw new Error("Truncated Jupiter route payload");
  return data[cursor.offset++];
}

function readU16(data, cursor) {
  if (cursor.offset + 2 > data.length) throw new Error("Truncated Jupiter route payload");
  const value = data[cursor.offset] | (data[cursor.offset + 1] << 8);
  cursor.offset += 2;
  return value;
}

function readU32(data, cursor) {
  if (cursor.offset + 4 > data.length) throw new Error("Truncated Jupiter route payload");
  const value = data[cursor.offset] |
    (data[cursor.offset + 1] << 8) |
    (data[cursor.offset + 2] << 16) |
    (data[cursor.offset + 3] << 24);
  cursor.offset += 4;
  return value >>> 0;
}

function readU64(data, cursor) {
  const value = readU64LE(data, cursor.offset);
  cursor.offset += 8;
  return value;
}

function skipJupiterSwapField(data, cursor, field) {
  if (field === "bool") {
    const value = readU8(data, cursor);
    if (value > 1) throw new Error("Invalid boolean in Jupiter route plan");
    return;
  }
  if (field === "side") {
    const value = readU8(data, cursor);
    if (value > 1) throw new Error("Invalid side enum in Jupiter route plan");
    return;
  }
  if (field === "u8") {
    readU8(data, cursor);
    return;
  }
  if (field === "u32") {
    readU32(data, cursor);
    return;
  }
  if (field === "u64") {
    readU64(data, cursor);
    return;
  }
  if (field === "remaining") {
    const option = readU8(data, cursor);
    if (option === 0) return Object.freeze([]);
    if (option !== 1) throw new Error("Invalid optional remaining-account tag");
    const count = readU32(data, cursor);
    if (count > 16) throw new Error("Jupiter remaining-account slice count exceeds bound");
    const slices = [];
    for (let i = 0; i < count; i++) {
      const accountType = readU8(data, cursor);
      if (accountType > 1) throw new Error("Unknown Jupiter remaining-account type");
      const length = readU8(data, cursor);
      if (length < 1) throw new Error("Jupiter remaining-account slice length must be positive");
      slices.push(Object.freeze({ accountType, length }));
    }
    return Object.freeze(slices);
  }
  throw new Error("Jupiter route plan contains an unsupported field type");
}

function decodeJupiterRoutePlan(data, cursor) {
  const count = readU32(data, cursor);
  if (count < 1 || count > 64) throw new Error("Jupiter route plan length is outside supported bounds");
  const routePlan = [];
  // Route-plan token indexes form a forward-only DAG. Token index 0 is the
  // original input; every other input index must have been produced by an
  // earlier hop. Reject orphaned/future references before exposing route data.
  const availableTokenIndexes = new Set([0]);
  for (let i = 0; i < count; i++) {
    const swapTag = readU8(data, cursor);
    const variant = JUPITER_SWAP_VARIANTS[swapTag];
    if (!variant) throw new Error("Jupiter route plan uses an unknown swap enum variant");
    let remainingAccountSlices = Object.freeze([]);
    for (const field of variant[1] || []) {
      const decoded = skipJupiterSwapField(data, cursor, field);
      if (field === "remaining") remainingAccountSlices = decoded;
    }
    const percent = readU8(data, cursor);
    const inputIndex = readU8(data, cursor);
    const outputIndex = readU8(data, cursor);
    if (percent < 1 || percent > 100 || inputIndex >= count + 1 ||
        outputIndex >= count + 1 || inputIndex >= outputIndex ||
        !availableTokenIndexes.has(inputIndex)) {
      throw new Error("Jupiter route plan step failed index, DAG availability, or percentage validation");
    }
    availableTokenIndexes.add(outputIndex);
    routePlan.push(Object.freeze({
      swap: variant[0],
      percent,
      inputIndex,
      outputIndex,
      remainingAccountSlices
    }));
  }
  const inputPercentTotals = new Map();
  for (const hop of routePlan) {
    inputPercentTotals.set(
      hop.inputIndex,
      (inputPercentTotals.get(hop.inputIndex) || 0) + hop.percent
    );
  }
  for (const [inputIndex, totalPercent] of inputPercentTotals) {
    if (totalPercent !== 100) {
      throw new Error(
        "Jupiter route plan input index " + inputIndex +
        " percentages must total exactly 100"
      );
    }
  }
  return Object.freeze(routePlan.map(hop => Object.freeze({
    ...hop,
    inputPercentTotal: inputPercentTotals.get(hop.inputIndex)
  })));
}

function decodeJupiterV6Route(data, accountKeys) {
  if (data.length < 8) throw new Error("Jupiter v6 instruction data is truncated");
  const discriminator = Buffer.from(data.subarray(0, 8)).toString("hex");
  const spec = JUPITER_V6_ROUTE_INSTRUCTIONS.get(discriminator);
  if (!spec) throw new Error("Jupiter v6 instruction discriminator is not in the pinned IDL allowlist");
  if (accountKeys.length < spec.accountCount || accountKeys.length > MAX_ACCOUNTS ||
      accountKeys[spec.accountCount - 1] !== JUPITER_V6_ROUTE_PROGRAM) {
    throw new Error("Jupiter v6 route fixed account layout or remaining-account bound does not match the pinned IDL");
  }
  const tokenProgram = accountKeys[0];
  if (tokenProgram !== TOKEN_PROGRAM && tokenProgram !== TOKEN_2022_PROGRAM) {
    throw new Error("Jupiter v6 route token program is not an approved SPL Token program");
  }

  const cursor = { offset: 8 };
  const shared = spec.name.startsWith("shared_accounts_");
  const sharedRouteId = shared ? readU8(data, cursor) : null;
  const routePlan = decodeJupiterRoutePlan(data, cursor);
  const args = {
    instruction: spec.name,
    sharedRouteId,
    routePlan,
    inAmountAtomic: null,
    quotedOutAmountAtomic: null,
    outAmountAtomic: null,
    quotedInAmountAtomic: null,
    slippageBps: null,
    platformFeeBps: null
  };
  if (spec.name === "route" || spec.name === "shared_accounts_route") {
    args.inAmountAtomic = readU64(data, cursor);
    args.quotedOutAmountAtomic = readU64(data, cursor);
  } else if (spec.name === "route_with_token_ledger" ||
      spec.name === "shared_accounts_route_with_token_ledger") {
    args.quotedOutAmountAtomic = readU64(data, cursor);
  } else if (spec.name === "exact_out_route" ||
      spec.name === "shared_accounts_exact_out_route") {
    args.outAmountAtomic = readU64(data, cursor);
    args.quotedInAmountAtomic = readU64(data, cursor);
  }
  args.slippageBps = readU16(data, cursor);
  args.platformFeeBps = readU8(data, cursor);
  if (cursor.offset !== data.length || args.slippageBps > 10000 ||
      args.platformFeeBps > 10000) {
    throw new Error("Jupiter v6 route payload has trailing bytes or invalid fee/slippage bounds");
  }

  const optional = index => accountKeys[index] === JUPITER_V6_ROUTE_PROGRAM ? null : accountKeys[index];
  const sharedAccountLayout = {
    programAuthority: accountKeys[1],
    authority: accountKeys[2],
    sourceTokenAccount: accountKeys[3],
    programSourceTokenAccount: accountKeys[4],
    programDestinationTokenAccount: accountKeys[5],
    destinationTokenAccount: accountKeys[6],
    sourceMint: accountKeys[7],
    destinationMint: accountKeys[8],
    platformFeeAccount: optional(9),
    token2022Program: optional(10),
    tokenLedger: spec.name === "shared_accounts_route_with_token_ledger" ? accountKeys[11] : null
  };
  const accountLayout = shared ? sharedAccountLayout : {
    authority: accountKeys[1],
    sourceTokenAccount: accountKeys[2],
    destinationTokenAccount: accountKeys[3],
    optionalDestinationTokenAccount: optional(4),
    sourceMint: spec.name === "exact_out_route" ? accountKeys[5] : null,
    destinationMint: accountKeys[spec.name === "exact_out_route" ? 6 : 5],
    platformFeeAccount: optional(spec.name === "exact_out_route" ? 7 : 6),
    token2022Program: spec.name === "exact_out_route" ? optional(8) : null,
    tokenLedger: spec.name === "route_with_token_ledger" ? accountKeys[7] : null
  };
  const fixedAccountRoles = shared
    ? (spec.name.includes("token_ledger")
      ? ["tokenProgram", "programAuthority", "authority", "sourceTokenAccount",
        "programSourceTokenAccount", "programDestinationTokenAccount",
        "destinationTokenAccount", "sourceMint", "destinationMint",
        "platformFeeAccount", "token2022Program", "tokenLedger",
        "eventAuthority", "jupiterProgram"]
      : ["tokenProgram", "programAuthority", "authority", "sourceTokenAccount",
        "programSourceTokenAccount", "programDestinationTokenAccount",
        "destinationTokenAccount", "sourceMint", "destinationMint",
        "platformFeeAccount", "token2022Program", "eventAuthority", "jupiterProgram"])
    : (spec.name === "exact_out_route"
      ? ["tokenProgram", "authority", "sourceTokenAccount", "destinationTokenAccount",
        "optionalDestinationTokenAccount", "sourceMint", "destinationMint",
        "platformFeeAccount", "token2022Program", "eventAuthority", "jupiterProgram"]
      : (spec.name === "route_with_token_ledger"
        ? ["tokenProgram", "authority", "sourceTokenAccount", "destinationTokenAccount",
          "optionalDestinationTokenAccount", "destinationMint", "platformFeeAccount",
          "tokenLedger", "eventAuthority", "jupiterProgram"]
        : ["tokenProgram", "authority", "sourceTokenAccount", "destinationTokenAccount",
          "optionalDestinationTokenAccount", "destinationMint", "platformFeeAccount",
          "eventAuthority", "jupiterProgram"]));
  const optionalIndexes = new Set(shared ? [9, 10]
    : spec.name === "exact_out_route" ? [4, 7, 8] : [4, 6]);
  const fixedAccountMap = Object.freeze(fixedAccountRoles.map((role, accountIndex) => {
    const address = optionalIndexes.has(accountIndex) &&
      accountKeys[accountIndex] === JUPITER_V6_ROUTE_PROGRAM
      ? null : accountKeys[accountIndex];
    return Object.freeze({
      accountIndex,
      role,
      address,
      optional: optionalIndexes.has(accountIndex)
    });
  }));
  const remainingAccountKeys = Object.freeze(accountKeys.slice(spec.accountCount));
  const routeHopDrafts = routePlan.map((hop, hopIndex) => {
    const ammProgramCandidates = JUPITER_AMM_PROGRAM_IDS.get(hop.swap) || [];
    const programAccountIndexes = remainingAccountKeys
      .map((address, offset) => ammProgramCandidates.includes(address)
        ? spec.accountCount + offset : null)
      .filter(index => index !== null);
    return {
      hopIndex,
      amm: hop.swap,
      inputTokenIndex: hop.inputIndex,
      outputTokenIndex: hop.outputIndex,
      percent: hop.percent,
      inputPercentTotal: hop.inputPercentTotal,
      ammProgramCandidates: Object.freeze([...ammProgramCandidates]),
      observedProgramId: programAccountIndexes.length === 1
        ? remainingAccountKeys[programAccountIndexes[0] - spec.accountCount] : null,
      programAccountIndexes: Object.freeze(programAccountIndexes),
      programAccountMapping: ammProgramCandidates.length === 0
        ? "unsupported-amm-family"
        : programAccountIndexes.length === 0 ? "program-id-not-found"
          : programAccountIndexes.length > 1 ? "ambiguous-program-id"
            : "program-id-matched",
      remainingAccountSlices: Object.freeze(hop.remainingAccountSlices.map(slice =>
        Object.freeze({
          accountType: slice.accountType,
          accountTypeName: slice.accountType === 0 ? "TransferHookA" : "TransferHookB",
          length: slice.length,
          accountKeys: null,
          mappingStatus: "declared-but-unmapped"
        })
      )),
      ammAccountIndexes: Object.freeze([]),
      mappingStatus: "amm-layout-required"
    };
  });
  // Resolve shared program IDs only after all hops have been decoded. Doing
  // this in the map callback would read routeHopDrafts in its temporal dead zone.
  routeHopDrafts.forEach(hop => {
    if (hop.programAccountIndexes.length === 1 &&
        routeHopDrafts.some(otherHop =>
          otherHop.hopIndex !== hop.hopIndex &&
          otherHop.programAccountIndexes.includes(hop.programAccountIndexes[0])
        )) {
      hop.programAccountMapping = "shared-program-id-ambiguous";
    }
  });
  const routeHops = Object.freeze(routeHopDrafts.map(hop => Object.freeze(hop)));
  const remainingAccountMap = Object.freeze(remainingAccountKeys.map((address, offset) => {
    const accountIndex = spec.accountCount + offset;
    const hopIndexes = routeHopDrafts
      .filter(hop => hop.programAccountIndexes.includes(accountIndex))
      .map(hop => hop.hopIndex);
    return Object.freeze({
      accountIndex,
      address,
      role: hopIndexes.length === 1 ? "amm-program"
        : hopIndexes.length > 1 ? "amm-program-candidate" : "amm-hop-account-unclassified",
      hopIndex: hopIndexes.length === 1 ? hopIndexes[0] : null,
      hopIndexes: Object.freeze(hopIndexes),
      mappingStatus: hopIndexes.length === 1 ? "program-id-matched"
        : hopIndexes.length > 1 ? "shared-program-id-ambiguous" : "unassigned"
    });
  }));
  return Object.freeze({
    ...args,
    tokenProgram,
    ...accountLayout,
    tokenAccountStateVerification: "required",
    // Route steps and the fixed Jupiter prefix are mapped explicitly. DEX
    // account groups remain unassigned until a pinned per-AMM IDL defines
    // their exact account boundaries; never infer those boundaries.
    routeHopVerification: "unverified",
    fixedAccountMap,
    remainingAccountKeys,
    remainingAccountMap,
    routeHops,
    accountMapping: Object.freeze({
      status: "partial",
      fixedAccountPrefix: "mapped",
      routePlanHops: "mapped",
      ammProgramIds: "allowlisted-program-id-match-only",
      ammRemainingAccounts: "unassigned-until-pinned-amm-layout"
    })
  });
}

function nonZero(bytes) {
  return bytes.some(byte => byte !== 0);
}

function readU64LE(data, offset) {
  if (data.length < offset + 8) throw new Error("Truncated token instruction amount");
  let value = 0n;
  for (let i = 7; i >= 0; i--) value = (value << 8n) | BigInt(data[offset + i]);
  return value.toString();
}

function buildJupiterAccountGroups(route, accountMetas) {
  const fixed = route.fixedAccountMap
    .filter(item => item.address !== null)
    .map(item => {
      const meta = accountMetas[item.accountIndex];
      if (!meta || meta.pubkey !== item.address) {
        throw new Error("Jupiter fixed account role does not match the compiled instruction account key");
      }
      return Object.freeze({
        accountIndex: item.accountIndex,
        role: item.role,
        ...meta
      });
    });
  const byRoles = roles => Object.freeze(fixed.filter(item => roles.includes(item.role)));
  const remaining = Object.freeze(route.remainingAccountMap.map(item => {
    const meta = accountMetas[item.accountIndex];
    if (!meta || meta.pubkey !== item.address) {
      throw new Error("Jupiter remaining account does not match the compiled instruction account key");
    }
    return Object.freeze({
      accountIndex: item.accountIndex,
      address: item.address,
      role: item.role,
      hopIndexes: item.hopIndexes,
      mappingStatus: item.mappingStatus,
      ...meta,
      cpiGroup: "unassigned-amm-account"
    });
  }));
  const routeHopProgramCandidates = Object.freeze(route.routeHops.map(hop =>
    Object.freeze({
      hopIndex: hop.hopIndex,
      amm: hop.amm,
      mappingStatus: hop.programAccountMapping,
      programAccounts: Object.freeze(hop.programAccountIndexes.map(accountIndex => {
        const meta = accountMetas[accountIndex];
        if (!meta || meta.pubkey !== route.remainingAccountKeys[accountIndex - route.fixedAccountMap.length]) {
          throw new Error("Jupiter AMM program candidate does not match its compiled account key");
        }
        return meta;
      })),
      ammAccountIndexes: Object.freeze([]),
      ammAccountGroupStatus: "unassigned-until-pinned-amm-layout"
    })
  ));
  return Object.freeze({
    status: "fixed-prefix-roles-mapped-amm-account-groups-unassigned",
    privilegeScope: "transaction-message-not-cpi-invocation",
    authorities: byRoles(["authority", "programAuthority"]),
    tokenAccounts: byRoles([
      "sourceTokenAccount", "destinationTokenAccount",
      "programSourceTokenAccount", "programDestinationTokenAccount",
      "optionalDestinationTokenAccount"
    ]),
    mints: byRoles(["sourceMint", "destinationMint"]),
    programs: byRoles(["tokenProgram", "token2022Program", "eventAuthority", "jupiterProgram"]),
    feeAccounts: byRoles(["platformFeeAccount"]),
    ledgerAccounts: byRoles(["tokenLedger"]),
    unclassifiedFixedAccounts: Object.freeze(fixed.filter(item =>
      !["authority", "programAuthority", "sourceTokenAccount", "destinationTokenAccount",
        "programSourceTokenAccount", "programDestinationTokenAccount",
        "optionalDestinationTokenAccount", "sourceMint", "destinationMint",
        "tokenProgram", "token2022Program", "eventAuthority", "jupiterProgram",
        "platformFeeAccount", "tokenLedger"].includes(item.role)
    )),
    remainingAccounts: remaining,
    routeHopProgramCandidates,
    signerPrivilegesVerified: false,
    writablePrivilegesVerified: false,
    routeCpiVerified: false
  });
}

function normalizeInstructions(message, accountKeys, signerPublicKeys, accountKeyPrivileges) {
  const isLegacy = message.version === "legacy";
  const compiled = isLegacy ? message.instructions : message.compiledInstructions;
  if (!Array.isArray(compiled) || compiled.length < 1 || compiled.length > MAX_INSTRUCTIONS) {
    throw new Error("Transaction instruction count is outside the supported bound");
  }
  return compiled.map((instruction, index) => {
    const programId = accountKeys[instruction.programIdIndex];
    const rawAccountIndexes = isLegacy ? instruction.accounts : instruction.accountKeyIndexes;
    const accountIndexes = Array.from(rawAccountIndexes ?? []);
    if (!programId || !Array.isArray(accountIndexes) ||
        accountIndexes.some(accountIndex => !Number.isSafeInteger(accountIndex) ||
          accountIndex < 0 || accountIndex >= accountKeys.length)) {
      throw new Error("Transaction contains an invalid compiled account index");
    }
    const data = instruction.data instanceof Uint8Array
      ? instruction.data
      : decodeBase58(instruction.data);
    const program = programId.toBase58();
    let classification = "other";
    let tokenTransfer = null;
    let jupiterRoute = null;
    let unsupportedReason = "Program is not in the verified instruction allowlist";

    if (program === TOKEN_PROGRAM || program === TOKEN_2022_PROGRAM) {
      classification = program === TOKEN_PROGRAM ? "spl-token" : "token-2022";
      const tag = data[0];
      if (tag === 12 && data.length === 10 && accountIndexes.length >= 4) {
        tokenTransfer = {
          kind: "transfer-checked",
          source: accountKeys[accountIndexes[0]].toBase58(),
          mint: accountKeys[accountIndexes[1]].toBase58(),
          destination: accountKeys[accountIndexes[2]].toBase58(),
          authority: accountKeys[accountIndexes[3]].toBase58(),
          amountAtomic: readU64LE(data, 1),
          decimals: data[9]
        };
        unsupportedReason = signerPublicKeys.includes(tokenTransfer.authority)
          ? "Transfer fields decoded; token-account ownership and mint-state verification are still required"
          : "Token transfer authority is not a required transaction signer";
      } else if (tag === 3 && data.length === 9 && accountIndexes.length >= 3) {
        tokenTransfer = {
          kind: "transfer",
          source: accountKeys[accountIndexes[0]].toBase58(),
          destination: accountKeys[accountIndexes[1]].toBase58(),
          authority: accountKeys[accountIndexes[2]].toBase58(),
          amountAtomic: readU64LE(data, 1),
          mint: null,
          decimals: null
        };
        unsupportedReason = "Unchecked token transfer requires independent token-account mint resolution";
      } else {
        unsupportedReason = "Token instruction variant is not in the verified decoder allowlist";
      }
    } else if (JUPITER_PROGRAMS.has(program)) {
      classification = JUPITER_PROGRAMS.get(program);
      if (program === JUPITER_V6_ROUTE_PROGRAM) {
        try {
          jupiterRoute = decodeJupiterV6Route(data, accountIndexes.map(accountIndex => accountKeys[accountIndex].toBase58()));
          if (!signerPublicKeys.includes(jupiterRoute.authority)) {
            throw new Error("Jupiter route transfer authority is not a required transaction signer");
          }
          unsupportedReason = "Jupiter route fields decoded; source/destination token-account state and recipient owner still require independent read-only verification";
        } catch (error) {
          unsupportedReason = String(error?.message || "Jupiter v6 instruction failed pinned-IDL validation");
        }
      } else {
        unsupportedReason = "Jupiter v4/v5 instruction is identified but not in the verified semantic decoder allowlist";
      }
    }

    // These metas describe message-effective privileges only. Runtime CPI
    // invocation privileges are independently captured and compared by the
    // untrusted Agave trace evidence validator; never infer CPI privileges here.
    return Object.freeze({
      index,
      programId: program,
      classification,
      accountKeys: Object.freeze(accountIndexes.map(accountIndex => accountKeys[accountIndex].toBase58())),
      accountMetas: Object.freeze(accountIndexes.map((transactionAccountIndex, instructionAccountIndex) =>
        Object.freeze({
          instructionAccountIndex,
          transactionAccountIndex,
          pubkey: accountKeys[transactionAccountIndex].toBase58(),
          isSigner: accountKeyPrivileges[transactionAccountIndex].isSigner,
          isWritable: accountKeyPrivileges[transactionAccountIndex].isWritable,
          privilegeSource: "compiled-transaction-message",
          privilegeScope: "message-effective-not-cpi-invocation"
        })
      )),
      dataBase64: Buffer.from(data).toString("base64"),
      tokenTransfer: tokenTransfer ? Object.freeze(tokenTransfer) : null,
      jupiterRoute,
      jupiterAccountGroups: jupiterRoute
        ? buildJupiterAccountGroups(jupiterRoute, accountIndexes.map((transactionAccountIndex, instructionAccountIndex) =>
            Object.freeze({
              instructionAccountIndex,
              transactionAccountIndex,
              pubkey: accountKeys[transactionAccountIndex].toBase58(),
              isSigner: accountKeyPrivileges[transactionAccountIndex].isSigner,
              isWritable: accountKeyPrivileges[transactionAccountIndex].isWritable,
              privilegeSource: "compiled-transaction-message",
              privilegeScope: "message-effective-not-cpi-invocation"
            })
          ))
        : null,
      unsupportedReason
    });
  });
}

async function verifyKnownTokenAccountState(instructions, {
  resolveTokenAccounts,
  expectedRecipient,
  expectedInputMint,
  expectedOutputMint,
  expectedInputAmountAtomic,
  expectedMinimumOutputAtomic
} = {}) {
  const relevant = instructions.filter(instruction =>
    instruction.tokenTransfer?.kind === "transfer-checked" || instruction.jupiterRoute
  );
  if (relevant.length === 0 || typeof resolveTokenAccounts !== "function") {
    return Object.freeze([]);
  }
  let recipient;
  try {
    recipient = new PublicKey(expectedRecipient).toBase58();
  } catch {
    throw new Error("Expected recipient is required for token-account ownership verification");
  }

  const descriptors = [];
  const seen = new Set();
  const add = (address, kind, tokenProgram) => {
    if (!address) return;
    const key = `${kind}:${tokenProgram}:${address}`;
    if (seen.has(key)) return;
    seen.add(key);
    descriptors.push({ address, kind, tokenProgram });
  };
  for (const instruction of relevant) {
    const program = instruction.programId;
    if (instruction.tokenTransfer) {
      const transfer = instruction.tokenTransfer;
      add(transfer.source, "token-account", program);
      add(transfer.destination, "token-account", program);
      add(transfer.mint, "mint", program);
    } else {
      const route = instruction.jupiterRoute;
      add(route.sourceTokenAccount, "token-account", route.tokenProgram);
      add(route.destinationTokenAccount, "token-account", route.tokenProgram);
      add(route.sourceMint, "mint", route.tokenProgram);
      add(route.destinationMint, "mint", route.tokenProgram);
    }
  }

  const validateStates = (requested, states) => {
    if (!Array.isArray(states) || states.length !== requested.length) {
      throw new Error("Read-only token account resolver returned incomplete state");
    }
    const result = new Map();
    states.forEach((state, index) => {
      const descriptor = requested[index];
      if (!state || state.address !== descriptor.address ||
          state.kind !== descriptor.kind || state.tokenProgram !== descriptor.tokenProgram ||
          !Number.isSafeInteger(state.slot) || state.slot < 0) {
        throw new Error("Read-only token account resolver returned mismatched state");
      }
      result.set(`${descriptor.kind}:${descriptor.tokenProgram}:${descriptor.address}`, state);
    });
    return result;
  };
  let stateByKey = validateStates(descriptors, await resolveTokenAccounts(descriptors));
  const get = (address, kind, program, map = stateByKey) =>
    map.get(`${kind}:${program}:${address}`);

  // Jupiter's ordinary route variant does not carry sourceMint in its fixed
  // account prefix. Discover it from the source token account, then re-read
  // all relevant accounts and mints together at one finalized context slot.
  const initialDescriptorCount = descriptors.length;
  for (const instruction of relevant) {
    if (!instruction.jupiterRoute) continue;
    const route = instruction.jupiterRoute;
    if (!route.sourceMint) {
      const sourceState = get(route.sourceTokenAccount, "token-account", route.tokenProgram);
      if (!sourceState?.mint) {
        throw new Error("Jupiter source token account did not resolve a mint");
      }
      add(sourceState.mint, "mint", route.tokenProgram);
    }
  }
  if (descriptors.length > initialDescriptorCount) {
    stateByKey = validateStates(descriptors, await resolveTokenAccounts(descriptors));
  }

  const evidence = [];
  for (const instruction of relevant) {
    const program = instruction.programId;
    if (instruction.tokenTransfer) {
      const transfer = instruction.tokenTransfer;
      const sourceState = get(transfer.source, "token-account", program);
      const destinationState = get(transfer.destination, "token-account", program);
      const mintState = get(transfer.mint, "mint", program);
      if (typeof expectedInputAmountAtomic !== "string" ||
          !/^[1-9][0-9]{0,39}$/.test(expectedInputAmountAtomic) ||
          transfer.amountAtomic !== expectedInputAmountAtomic ||
          typeof expectedInputMint !== "string" ||
          transfer.mint !== expectedInputMint) {
        throw new Error("Checked token transfer amount or mint does not match the immutable order binding");
      }
      if (!sourceState || !destinationState || !mintState ||
          typeof sourceState.amountAtomic !== "string" ||
          !/^(?:0|[1-9][0-9]{0,39})$/.test(sourceState.amountAtomic) ||
          typeof destinationState.amountAtomic !== "string" ||
          !/^(?:0|[1-9][0-9]{0,39})$/.test(destinationState.amountAtomic) ||
          BigInt(sourceState.amountAtomic) < BigInt(transfer.amountAtomic) ||
          sourceState.mint !== transfer.mint || destinationState.mint !== transfer.mint ||
          sourceState.owner !== transfer.authority || destinationState.owner !== recipient ||
          mintState.decimals !== transfer.decimals || mintState.initialized !== true ||
          sourceState.slot !== destinationState.slot || sourceState.slot !== mintState.slot) {
        throw new Error("Token transfer account ownership, mint, balance, decimals, or finalized-slot binding failed");
      }
      evidence.push(Object.freeze({
        instructionIndex: instruction.index,
        kind: "transfer-checked",
        sourceOwner: sourceState.owner,
        destinationOwner: destinationState.owner,
        mint: mintState.address,
        decimals: mintState.decimals,
        amountAtomic: transfer.amountAtomic,
        amountBinding: "exact-input-amount-and-mint-bound",
        finalizedSlot: sourceState.slot
      }));
      continue;
    }

    const route = instruction.jupiterRoute;
    const sourceState = get(route.sourceTokenAccount, "token-account", route.tokenProgram);
    const destinationState = get(route.destinationTokenAccount, "token-account", route.tokenProgram);
    const sourceMintAddress = route.sourceMint || sourceState?.mint;
    const destinationMintAddress = route.destinationMint || destinationState?.mint;
    const sourceMintState = get(sourceMintAddress, "mint", route.tokenProgram);
    const destinationMintState = get(destinationMintAddress, "mint", route.tokenProgram);
    if (!sourceState || !destinationState || !sourceMintState || !destinationMintState ||
        typeof sourceState.amountAtomic !== "string" ||
        !/^(?:0|[1-9][0-9]{0,39})$/.test(sourceState.amountAtomic) ||
        typeof destinationState.amountAtomic !== "string" ||
        !/^(?:0|[1-9][0-9]{0,39})$/.test(destinationState.amountAtomic) ||
        sourceState.owner !== route.authority || destinationState.owner !== recipient ||
        sourceState.mint !== sourceMintAddress || destinationState.mint !== destinationMintAddress ||
        sourceMintState.initialized !== true || destinationMintState.initialized !== true ||
        sourceState.slot !== destinationState.slot ||
        sourceState.slot !== sourceMintState.slot ||
        sourceState.slot !== destinationMintState.slot) {
      throw new Error("Jupiter source/destination ownership, mint, balance, or finalized-slot binding failed");
    }
    if ((expectedInputMint && sourceMintAddress !== expectedInputMint) ||
        (expectedOutputMint && destinationMintAddress !== expectedOutputMint)) {
      throw new Error("Jupiter source/destination mint does not match the immutable order binding");
    }
    let amountBinding = "incomplete";
    if (route.inAmountAtomic !== null && route.quotedOutAmountAtomic !== null &&
        expectedInputAmountAtomic && expectedMinimumOutputAtomic) {
      // Jupiter v6 enforces ceil(quotedOut * (10_000 - slippageBps) / 10_000),
      // not the unadjusted quoted output. Compare the enforced floor to the
      // immutable order minimum so this evidence cannot overstate protection.
      const quotedOut = BigInt(route.quotedOutAmountAtomic);
      const slippageFactor = BigInt(10000 - route.slippageBps);
      const enforcedMinimumOutput =
        (quotedOut * slippageFactor + 9999n) / 10000n;
      if (route.inAmountAtomic !== expectedInputAmountAtomic ||
          enforcedMinimumOutput < BigInt(expectedMinimumOutputAtomic)) {
        throw new Error("Jupiter exact-in amount or slippage-adjusted minimum-output binding failed");
      }
      amountBinding = "exact-in-bound";
    } else if (route.outAmountAtomic !== null && route.quotedInAmountAtomic !== null &&
        expectedInputAmountAtomic && expectedMinimumOutputAtomic) {
      if (BigInt(route.outAmountAtomic) < BigInt(expectedMinimumOutputAtomic) ||
          BigInt(route.quotedInAmountAtomic) > BigInt(expectedInputAmountAtomic)) {
        throw new Error("Jupiter exact-out amount or maximum-input binding failed");
      }
      amountBinding = "exact-out-bound";
    }
    const requiredInputAtomic = amountBinding === "exact-in-bound"
      ? route.inAmountAtomic
      : amountBinding === "exact-out-bound" ? expectedInputAmountAtomic : null;
    if (requiredInputAtomic !== null &&
        BigInt(sourceState.amountAtomic) < BigInt(requiredInputAtomic)) {
      throw new Error("Jupiter source token account balance is below the immutable input amount");
    }
    evidence.push(Object.freeze({
      instructionIndex: instruction.index,
      kind: "jupiter-route-boundary",
      sourceOwner: sourceState.owner,
      destinationOwner: destinationState.owner,
      inputMint: sourceMintAddress,
      outputMint: destinationMintAddress,
      amountBinding,
      finalizedSlot: sourceState.slot
    }));
  }
  return Object.freeze(evidence);
}

/**
 * Decode a serialized Solana legacy or v0 transaction with the official
 * web3.js v3 transaction/message decoder. No signing or RPC submission occurs.
 *
 * Versioned transactions with address-table lookups require an explicit,
 * read-only resolver. Missing or incomplete lookup data fails closed.
 */
export async function inspectSolanaTransaction({
  transactionBase64,
  resolveAddressLookupTables,
  resolveTokenAccounts,
  expectedRecipient,
  expectedInputMint,
  expectedOutputMint,
  expectedInputAmountAtomic,
  expectedMinimumOutputAtomic
} = {}) {
  if (typeof transactionBase64 !== "string" || transactionBase64.length === 0 ||
      transactionBase64.length > 90_000 ||
      transactionBase64.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(transactionBase64)) {
    throw new TypeError("Serialized transaction must be bounded canonical base64");
  }
  const bytes = Buffer.from(transactionBase64, "base64");
  if (bytes.length === 0 || bytes.length > 64 * 1024 ||
      bytes.toString("base64") !== transactionBase64) {
    throw new TypeError("Serialized transaction byte length or base64 encoding is invalid");
  }

  let transaction;
  try {
    transaction = VersionedTransaction.deserialize(bytes);
  } catch {
    throw new Error("Solana SDK could not deserialize the legacy or supported versioned transaction");
  }

  const message = transaction.message;
  const transactionVersion = transaction.version;
  const isVersioned = transactionVersion !== "legacy";
  const isV0 = transactionVersion === 0;
  if (transactionVersion !== "legacy" && transactionVersion !== 0 && transactionVersion !== 1) {
    throw new Error("Solana SDK returned an unsupported transaction version");
  }
  let accountKeys;
  if (isVersioned) {
    let lookupAccounts;
    if (isV0 && message.addressTableLookups.length > 0) {
      if (typeof resolveAddressLookupTables !== "function") {
        throw new Error("Versioned transaction address lookup tables require a trusted read-only resolver");
      }
      lookupAccounts = await resolveAddressLookupTables(
        message.addressTableLookups.map(lookup => ({
          accountKey: lookup.accountKey.toBase58(),
          writableIndexes: Array.from(lookup.writableIndexes),
          readonlyIndexes: Array.from(lookup.readonlyIndexes)
        }))
      );
      if (!Array.isArray(lookupAccounts) ||
          lookupAccounts.length !== message.addressTableLookups.length ||
          lookupAccounts.some((account, index) =>
            !(account instanceof AddressLookupTableAccount) ||
            !account.key.equals(message.addressTableLookups[index].accountKey))) {
        throw new Error("Address lookup table resolution is incomplete or mismatched");
      }
      accountKeys = message.getAccountKeys({ addressLookupTableAccounts: lookupAccounts });
    } else {
      if (isV0 && message.addressTableLookups.length > 0) {
        throw new Error("Versioned v0 address lookup tables were not fully resolved");
      }
      accountKeys = message.getAccountKeys();
    }
    accountKeys = Array.from({ length: accountKeys.length }, (_, index) => accountKeys.get(index));
  } else {
    accountKeys = message.accountKeys;
  }

  if (!Array.isArray(accountKeys) || accountKeys.length < 1 ||
      accountKeys.length > MAX_ACCOUNTS || accountKeys.some(key => !key)) {
    throw new Error("Decoded transaction account-key set is invalid");
  }

  const requiredSignerCount = message.header?.numRequiredSignatures;
  if (!Number.isSafeInteger(requiredSignerCount) || requiredSignerCount < 1 ||
      requiredSignerCount > accountKeys.length || transaction.signatures.length !== requiredSignerCount) {
    throw new Error("Decoded transaction signer header is invalid");
  }
  const accountKeyPrivileges = accountKeys.map((key, index) => {
    let isSigner;
    let isWritable;
    try {
      isSigner = message.isAccountSigner(index);
      isWritable = message.isAccountWritable(index);
    } catch {
      throw new Error("Solana SDK could not derive effective transaction-message account privileges");
    }
    if (typeof isSigner !== "boolean" || typeof isWritable !== "boolean" ||
        (isSigner && index >= requiredSignerCount)) {
      throw new Error("Solana SDK returned invalid transaction-message account privileges");
    }
    return Object.freeze({
      transactionAccountIndex: index,
      pubkey: key.toBase58(),
      isSigner,
      isWritable,
      privilegeSource: "compiled-transaction-message",
      privilegeScope: "message-effective-not-cpi-invocation"
    });
  });
  const signerPublicKeys = accountKeyPrivileges
    .filter(account => account.isSigner)
    .map(account => account.pubkey);
  if (signerPublicKeys.length !== requiredSignerCount) {
    throw new Error("Transaction message signer privileges do not match the required signer header");
  }
  const nonZeroSignatureCount = transaction.signatures.filter(nonZero).length;
  const transactionSignature = transaction.signatures.length > 0 && nonZero(transaction.signatures[0])
    ? encodeBase58Bytes(transaction.signatures[0]) : null;
  const instructions = normalizeInstructions(message, accountKeys, signerPublicKeys, accountKeyPrivileges).map(instruction => {
    if (!instruction.jupiterRoute || !transactionSignature) return instruction;
    const routePlanEvidence = Object.freeze({
      transactionSignature,
      outerInstructionIndex: instruction.index,
      programId: instruction.programId,
      instructionDataBase64: instruction.dataBase64,
      routeHops: instruction.jupiterRoute.routeHops
    });
    DECODED_JUPITER_ROUTE_PLAN_EVIDENCE.add(routePlanEvidence);
    return Object.freeze({ ...instruction, routePlanEvidence });
  });
  let tokenAccountEvidence = Object.freeze([]);
  if (typeof resolveTokenAccounts === "function") {
    tokenAccountEvidence = await verifyKnownTokenAccountState(instructions, {
      resolveTokenAccounts,
      expectedRecipient,
      expectedInputMint,
      expectedOutputMint,
      expectedInputAmountAtomic,
      expectedMinimumOutputAtomic
    });
  }
  // A checked token transfer is no longer unsupported only after the
  // independent resolver has returned matching ownership/mint evidence at
  // one finalized slot. This promotes that instruction alone; it does not
  // make the whole transaction semantically complete.
  const verifiedTransferIndexes = new Set(tokenAccountEvidence
    .filter(item => item.kind === "transfer-checked")
    .map(item => item.instructionIndex));
  const verifiedInstructions = instructions.map(instruction => {
    if (instruction.tokenTransfer?.kind !== "transfer-checked" ||
        !verifiedTransferIndexes.has(instruction.index)) {
      return instruction;
    }
    return Object.freeze({
      ...instruction,
      unsupportedReason: null,
      semanticChecks: Object.freeze({
        instructionDataDecoded: true,
        requiredAuthoritySigner: true,
        tokenAccountOwnershipVerified: true,
        mintAndDecimalsVerified: true,
        finalizedSlotConsistencyVerified: true,
        amountBindingVerified: true
      })
    });
  });
  const unsupportedInstructions = verifiedInstructions
    .filter(instruction => instruction.unsupportedReason)
    .map(instruction => Object.freeze({
      index: instruction.index,
      programId: instruction.programId,
      reason: instruction.unsupportedReason
    }));

  return Object.freeze({
    transactionVersion,
    isSigned: nonZeroSignatureCount > 0,
    nonZeroSignatureCount,
    requiredSignerCount,
    signerPublicKeys: Object.freeze(signerPublicKeys),
    feePayer: signerPublicKeys[0],
    recentBlockhash: message.recentBlockhash,
    transactionSignature,
    accountKeys: Object.freeze(accountKeys.map(key => key.toBase58())),
    accountKeyPrivileges: Object.freeze(accountKeyPrivileges),
    instructionCount: instructions.length,
    programIds: Object.freeze([...new Set(instructions.map(instruction => instruction.programId))]),
    instructions: Object.freeze(verifiedInstructions),
    tokenAccountEvidence,
    unsupportedInstructions: Object.freeze(unsupportedInstructions),
    semanticVerification: unsupportedInstructions.length === 0 ? "partial" : "incomplete"
  });
}
