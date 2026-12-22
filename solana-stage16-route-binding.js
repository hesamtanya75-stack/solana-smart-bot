"use strict";

const { createHash } = require("node:crypto");
const stage11 = require("./solana-stage11-binding.js");
const decoder = require("./jupiter-v6-instruction-decoder.js");
const accountEvidence = require("./solana-account-evidence.js");
const cpmmEvidence = require("./raydium-cpmm-pda-evidence.js");
const verifiedRouteAccountBindings = new WeakSet();
const verifiedRouteBindings = new WeakSet();
const verifiedTransactionGuardEvidence = new WeakSet();
const verifiedRouteTokenBindings = new WeakSet();
const verifiedDestinationVaultBindings = new WeakSet();
const verifiedTokenVaultTransactionEvidence = new WeakSet();
const verifiedRaydiumCpmmPoolBindings = new WeakSet();
const verifiedRaydiumCpmmTransactionBindings = new WeakSet();

const JUPITER_V6_PROGRAM_ID = decoder.JUPITER_V6_PROGRAM_ID;
const RAYDIUM_CLMM_PROGRAM_ID = "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK";
const METEORA_DLMM_PROGRAM_ID = "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo";
const ORCA_WHIRLPOOL_PROGRAM_ID = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";
const LABELS = new Set([
  "saber", "saberadddecimalsdeposit", "saberadddecimalswithdraw", "tokenswap", "raydiumcp",
  "sencha", "step", "cropper", "raydium", "crema", "lifinity", "mercurial",
  "cykura", "serum", "marinadedeposit", "marinadeunstake", "aldrin",
  "aldrinv2", "whirlpool", "invariant", "meteora", "goosefx", "deltafi",
  "balansol", "marcopolo", "dradex", "lifinityv2", "raydiumclmm", "openbook",
  "phoenix", "symmetry", "tokenswapv2", "heliumtreasurymanagementredeemv0",
  "stakedexstakewrappedsol", "stakedexswapviastake", "goosefxv2", "perps",
  "perpsaddliquidity", "perpsremoveliquidity", "meteoradlmm"
]);

function fail(reason) {
  return {
    ok: false,
    reason: String(reason || "Stage 16 route binding rejected"),
    routeBindingVerified: false,
    executionApproval: "BLOCKED"
  };
}

function keyString(value) {
  if (typeof value === "string" && value.length > 0) return value;
  if (value && typeof value.pubkey === "string" && value.pubkey.length > 0) return value.pubkey;
  throw new Error("Stage 11 transaction account key is malformed");
}

function decimal(value, label) {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new Error(label + " must be a canonical unsigned decimal string");
  }
  const n = BigInt(value);
  if (n > 18446744073709551615n) throw new Error(label + " exceeds u64");
  return n.toString();
}

function normalizedLabel(value) {
  if (typeof value !== "string" || value.length === 0) throw new Error("route hop label is missing");
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/*
 * Stage 16 binds the Jupiter V6 on-chain route-plan encoding and quoted
 * aggregate amounts to the exact immutable transaction snapshot captured by
 * Stage 11. It deliberately does not assert AMM pool, mint, vault, or token
 * transfer binding: those require independent account/CPI/token evidence.
 */
function evaluateRouteBinding({ stage11Evidence, routeQuote } = {}) {
  try {
    if (!stage11.isVerifiedStage11Evidence(stage11Evidence)) {
      throw new Error("genuine opaque Stage 11 evidence is required");
    }
    const transaction = stage11.getVerifiedStage11Transaction(stage11Evidence);
    if (!transaction || !Object.isFrozen(transaction)) {
      throw new Error("immutable Stage 11 transaction snapshot is unavailable");
    }
    if (!routeQuote || typeof routeQuote !== "object" || Array.isArray(routeQuote)) {
      throw new Error("Jupiter route quote object is required");
    }
    if (routeQuote.router !== "metis") {
      throw new Error("only the explicitly supported Jupiter Metis V6 route is accepted");
    }
    if (typeof routeQuote.signature !== "string" ||
        routeQuote.signature !== stage11Evidence.signature ||
        !Array.isArray(transaction.transaction?.signatures) ||
        !transaction.transaction.signatures.includes(routeQuote.signature)) {
      throw new Error("route quote signature does not match the Stage 11 verified transaction");
    }
    if (!Number.isSafeInteger(transaction.slot) || transaction.slot <= 0 ||
        transaction.slot !== stage11Evidence.transactionSlot) {
      throw new Error("route transaction slot does not match Stage 11 evidence");
    }
    if (transaction.meta?.err !== null) throw new Error("Stage 11 transaction is not confirmed successful");

    const message = transaction.transaction?.message;
    if (!message || !Array.isArray(message.accountKeys) || !Array.isArray(message.instructions)) {
      throw new Error("Stage 11 transaction message is incomplete");
    }
    const staticKeys = message.accountKeys.map(keyString);
    const loaded = transaction.meta?.loadedAddresses;
    if (!loaded || !Array.isArray(loaded.writable) || !Array.isArray(loaded.readonly)) {
      throw new Error("Stage 11 loaded ALT addresses are unavailable");
    }
    const accountKeys = [
      ...staticKeys,
      ...loaded.writable.map(keyString),
      ...loaded.readonly.map(keyString)
    ];
    const innerGroups = transaction.meta?.innerInstructions;
    if (!Array.isArray(innerGroups)) throw new Error("Stage 11 verified CPI instruction groups are unavailable");
    const jupiterInstructions = message.instructions.filter(ix => {
      if (!Number.isInteger(ix?.programIdIndex) || ix.programIdIndex < 0 || ix.programIdIndex >= accountKeys.length) {
        throw new Error("compiled transaction instruction program index is invalid");
      }
      return accountKeys[ix.programIdIndex] === JUPITER_V6_PROGRAM_ID;
    });
    if (jupiterInstructions.length !== 1) {
      throw new Error("exactly one pinned Jupiter V6 instruction must exist in the Stage 11 transaction");
    }
    const ix = jupiterInstructions[0];
    const topLevelIndex = message.instructions.indexOf(ix);
    const matchingCpiGroups = innerGroups.filter(group => group && group.index === topLevelIndex);
    if (matchingCpiGroups.length !== 1 || !Array.isArray(matchingCpiGroups[0].instructions)) {
      throw new Error("exactly one verified CPI trace group must bind to the Jupiter top-level instruction index");
    }
    const cpiAccountKeys = new Set();
    const cpiInvocations = [];
    for (const innerIx of matchingCpiGroups[0].instructions) {
      if (!innerIx || !Array.isArray(innerIx.accounts)) throw new Error("Jupiter CPI account indexes are unavailable");
      if (typeof innerIx.programId !== "string" || !stage11Evidence.cpi?.observedProgramIds?.includes(innerIx.programId)) {
        throw new Error("Jupiter CPI program identity is not covered by Stage 11 verified CPI evidence");
      }
      const invocationAccounts = [];
      for (const index of innerIx.accounts) {
        if (!Number.isInteger(index) || index < 0 || index >= accountKeys.length) {
          throw new Error("Jupiter CPI account index is out of range");
        }
        const address = accountKeys[index];
        cpiAccountKeys.add(address);
        invocationAccounts.push(address);
      }
      cpiInvocations.push(Object.freeze({
        programId: innerIx.programId,
        accountKeys: Object.freeze(invocationAccounts),
        stackHeight: innerIx.stackHeight ?? null
      }));
    }
    const decoded = decoder.decodeJupiterV6CompiledInstruction({
      accountKeys,
      programIdIndex: ix.programIdIndex,
      accountIndexes: ix.accounts,
      data: ix.data,
      routerHint: routeQuote.router
    });
    if (!decoded.ok) throw new Error("on-chain Jupiter route decode failed: " + decoded.reason);
    if (decoded.instruction !== "route" && decoded.instruction !== "shared_accounts_route") {
      throw new Error("only exact-in route and shared_accounts_route layouts are supported in Stage 16");
    }
    if (decoded.inAmount === null || decoded.inAmount === undefined ||
        decoded.quotedOutAmount === null || decoded.quotedOutAmount === undefined) {
      throw new Error("decoded Jupiter instruction does not expose supported aggregate input/output amounts");
    }

    const quoteIn = decimal(routeQuote.inAmount, "route quote input amount");
    const quoteOut = decimal(routeQuote.outAmount, "route quote output amount");
    if (quoteIn !== decoded.inAmount || quoteOut !== decoded.quotedOutAmount) {
      throw new Error("Jupiter quote aggregate amounts do not match the on-chain transaction instruction");
    }
    if (typeof routeQuote.inputMint !== "string" || !routeQuote.inputMint ||
        typeof routeQuote.outputMint !== "string" || !routeQuote.outputMint ||
        routeQuote.inputMint === routeQuote.outputMint) {
      throw new Error("route quote input/output mint identities are missing or invalid");
    }
    if (!Array.isArray(routeQuote.routePlan) || routeQuote.routePlan.length !== decoded.routePlan.length ||
        routeQuote.routePlan.length < 1 || routeQuote.routePlan.length > 64) {
      throw new Error("route quote hop count does not match the on-chain route plan");
    }

    let totalPercent = 0;
    let previousOutputMint = null;
    const boundHops = [];
    for (let i = 0; i < decoded.routePlan.length; i++) {
      const onChain = decoded.routePlan[i];
      const quoted = routeQuote.routePlan[i];
      if (!quoted || typeof quoted !== "object" || !quoted.swapInfo || typeof quoted.swapInfo !== "object") {
        throw new Error("route quote hop " + i + " is malformed");
      }
      const percent = quoted.percent;
      if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
        throw new Error("route quote hop percentage is invalid");
      }
      const label = normalizedLabel(quoted.swapInfo.label);
      if (!LABELS.has(label) || label !== normalizedLabel(onChain.swap.variant)) {
        throw new Error("route quote hop " + i + " protocol label does not match the decoded on-chain swap variant");
      }
      if (percent !== onChain.percent) {
        throw new Error("route quote hop " + i + " percentage does not match the on-chain route plan");
      }
      if (typeof quoted.swapInfo.ammKey !== "string" || quoted.swapInfo.ammKey.length < 32 ||
          typeof quoted.swapInfo.inputMint !== "string" || typeof quoted.swapInfo.outputMint !== "string" ||
          !quoted.swapInfo.inputMint || !quoted.swapInfo.outputMint ||
          quoted.swapInfo.inputMint === quoted.swapInfo.outputMint) {
        throw new Error("route quote hop " + i + " pool or mint metadata is incomplete");
      }
      if (!cpiAccountKeys.has(quoted.swapInfo.ammKey)) {
        throw new Error("route quote hop " + i + " AMM pool account is absent from the verified Stage 11 CPI account trace");
      }
      const poolCpiMatches = cpiInvocations.filter(invocation =>
        invocation.accountKeys.includes(quoted.swapInfo.ammKey)
      );
      if (poolCpiMatches.length !== 1) {
        throw new Error("route quote hop " + i + " pool account must occur in exactly one CPI invocation bound to the Jupiter instruction");
      }
      if (i === 0 && quoted.swapInfo.inputMint !== routeQuote.inputMint) {
        throw new Error("first route hop input mint does not match the route quote input mint");
      }
      if (previousOutputMint !== null && quoted.swapInfo.inputMint !== previousOutputMint) {
        throw new Error("route quote hop mint path is discontinuous");
      }
      previousOutputMint = quoted.swapInfo.outputMint;
      totalPercent += percent;
      boundHops.push(Object.freeze({
        index: i,
        protocolVariant: onChain.swap.variant,
        percent,
        poolIdentityPresent: true,
        poolAccountObservedInCpi: true,
        poolCpiAssociationObserved: true,
        poolCpiAssociationVerified:
          (label === "raydiumclmm" && poolCpiMatches[0].programId === RAYDIUM_CLMM_PROGRAM_ID) ||
          (label === "meteoradlmm" && poolCpiMatches[0].programId === METEORA_DLMM_PROGRAM_ID) ||
          (label === "whirlpool" && poolCpiMatches[0].programId === ORCA_WHIRLPOOL_PROGRAM_ID),
        poolCpiProgramId: poolCpiMatches[0].programId,
        poolCpiAccountKeys: Object.freeze([...poolCpiMatches[0].accountKeys]),
        poolAddress: quoted.swapInfo.ammKey,
        poolCpiInvocationCount: poolCpiMatches.length,
        poolIdentityVerified: false,
        inputMint: quoted.swapInfo.inputMint,
        outputMint: quoted.swapInfo.outputMint,
        mintBindingVerified: false
      }));
    }
    if (totalPercent !== 100) throw new Error("route quote hop percentages must total 100");
    if (previousOutputMint !== routeQuote.outputMint) {
      throw new Error("last route hop output mint does not match the route quote output mint");
    }

    const binding = Object.freeze({
      ok: true,
      reason: "Jupiter V6 route metadata, aggregate amounts, signature, and slot are bound; pool presence in CPI is observed but AMM program-to-pool association remains unverified",
      routeBindingVerified: true,
      signature: routeQuote.signature,
      transactionSlot: transaction.slot,
      instruction: decoded.instruction,
      inAmount: decoded.inAmount,
      outAmount: decoded.quotedOutAmount,
      boundHops: Object.freeze(boundHops),
      poolAccountsObservedInCpi: true,
      poolCpiAssociationObserved: true,
      poolCpiAssociationVerified: boundHops.length > 0 && boundHops.every(hop => hop.poolCpiAssociationVerified),
      poolIdentityVerified: false,
      quoteMintPathConsistent: true,
      mintBindingVerified: false,
      tokenTransferBindingVerified: false,
      executionApproval: "BLOCKED"
    });
    verifiedRouteBindings.add(binding);
    return binding;
  } catch (error) {
    return fail(error?.message || "Stage 16 route binding rejected");
  }
}

function evaluateRouteAccountBinding({ stage11Evidence, expected } = {}) {
  try {
    if (!stage11.isVerifiedStage11Evidence(stage11Evidence)) {
      throw new Error("genuine opaque Stage 11 evidence is required");
    }
    const transaction = stage11.getVerifiedStage11Transaction(stage11Evidence);
    const message = transaction?.transaction?.message;
    const meta = transaction?.meta;
    if (!message || !Array.isArray(message.accountKeys) || !Array.isArray(message.instructions) ||
        !message.header || !meta?.loadedAddresses ||
        !Array.isArray(meta.loadedAddresses.writable) || !Array.isArray(meta.loadedAddresses.readonly)) {
      throw new Error("Stage 11 compiled message privileges or resolved ALT accounts are unavailable");
    }
    const staticAccountKeys = message.accountKeys.map(keyString);
    const jupiter = message.instructions.filter(ix => {
      if (!Number.isInteger(ix?.programIdIndex) || ix.programIdIndex < 0 ||
          ix.programIdIndex >= staticAccountKeys.length + meta.loadedAddresses.writable.length + meta.loadedAddresses.readonly.length) {
        throw new Error("compiled instruction program index is invalid");
      }
      const allKeys = staticAccountKeys.concat(
        meta.loadedAddresses.writable.map(keyString),
        meta.loadedAddresses.readonly.map(keyString)
      );
      return allKeys[ix.programIdIndex] === JUPITER_V6_PROGRAM_ID;
    });
    if (jupiter.length !== 1) throw new Error("exactly one Jupiter V6 instruction is required for route account binding");
    const ix = jupiter[0];
    const result = decoder.validateJupiterV6RouteAccountBindings({
      staticAccountKeys,
      loadedWritableAddresses: meta.loadedAddresses.writable.map(keyString),
      loadedReadonlyAddresses: meta.loadedAddresses.readonly.map(keyString),
      header: message.header,
      programIdIndex: ix.programIdIndex,
      accountIndexes: ix.accounts,
      data: ix.data,
      expected
    });
    if (!result.ok) throw new Error(result.reason);
    if (result.decodedInstruction.inAmount === null || result.decodedInstruction.quotedOutAmount === null) {
      throw new Error("route account binding requires an exact-in Jupiter route with aggregate input/output amounts");
    }
    const binding = Object.freeze({
      ok: true,
      reason: result.reason,
      signature: stage11Evidence.signature,
      transactionSlot: stage11Evidence.transactionSlot,
      routeAccountBindingVerified: true,
      accountBindingsVerified: result.accountBindingsVerified,
      signerPrivilegesVerified: result.signerPrivilegesVerified,
      writablePrivilegesVerified: result.writablePrivilegesVerified,
      resolvedAccounts: Object.freeze([...result.resolvedAccounts]),
      decodedInstruction: Object.freeze({ ...result.decodedInstruction }),
      executionApproval: "BLOCKED"
    });
    verifiedRouteAccountBindings.add(binding);
    return binding;
  } catch (error) {
    return {
      ok: false,
      reason: error?.message || "Stage 16 route account binding rejected",
      routeAccountBindingVerified: false,
      executionApproval: "BLOCKED"
    };
  }
}

function evaluateRouteTokenAccountBinding({
  routeAccountBinding, walletPublicKey, expectedInputMint, expectedOutputMint,
  sourceEvidence, userDestinationEvidence
} = {}) {
  try {
    if (!routeAccountBinding || !verifiedRouteAccountBindings.has(routeAccountBinding)) {
      throw new Error("opaque verified Stage 16 route account binding is required");
    }
    const result = accountEvidence.bindJupiterRouteWalletTokenEvidence({
      routeBinding: routeAccountBinding,
      walletPublicKey,
      expectedInputMint,
      expectedOutputMint,
      sourceEvidence,
      userDestinationEvidence
    });
    if (!result.ok || result.walletTokenEvidenceBound !== true) {
      throw new Error(result.reason || "wallet source/destination token account evidence rejected");
    }
    const binding = Object.freeze({
      ok: true,
      reason: result.reason,
      walletTokenEvidenceBound: true,
      sourceBalanceCoversInput: result.sourceBalanceCoversInput,
      sharedRpcContextSlot: result.sharedRpcContextSlot,
      inputAmount: result.inputAmount,
      wsolAccountStateVerified: result.wsolAccountStateVerified === true,
      wsolLamports: result.wsolLamports ?? null,
      wsolRentExemptReserveLamports: result.wsolRentExemptReserveLamports ?? null,
      walletPublicKey,
      inputMint: expectedInputMint,
      outputMint: expectedOutputMint,
      sourceTokenAccount: routeAccountBinding.resolvedAccounts[2],
      userDestinationTokenAccount: routeAccountBinding.resolvedAccounts[3],
      resolvedRouteAccounts: Object.freeze([...routeAccountBinding.resolvedAccounts]),
      routePlan: Object.freeze((routeAccountBinding.decodedInstruction.routePlan || []).map(step => Object.freeze({ ...step, swap: Object.freeze({ ...step.swap }) }))),
      quotedOutAmount: routeAccountBinding.decodedInstruction.quotedOutAmount,
      instruction: routeAccountBinding.decodedInstruction.instruction,
      walletTokenEvidence: result,
      executionApproval: "BLOCKED"
    });
    verifiedRouteTokenBindings.add(binding);
    return binding;
  } catch (error) {
    return { ok: false, reason: error?.message || "Stage 16 wallet token account binding rejected", executionApproval: "BLOCKED" };
  }
}


function encodeBase58Bytes(bytes) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const byte of bytes) n = (n << 8n) + BigInt(byte);
  let out = "";
  while (n > 0n) { const remainder = Number(n % 58n); n /= 58n; out = alphabet[remainder] + out; }
  let zeroes = 0;
  while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes++;
  return "1".repeat(zeroes) + out;
}
function decodeBase58Bytes(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 128) throw new Error("instruction data is not valid base58");
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const ch of value) {
    const digit = alphabet.indexOf(ch);
    if (digit < 0) throw new Error("instruction data is not valid base58");
    n = n * 58n + BigInt(digit);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? Buffer.alloc(0) : Buffer.from(hex, "hex");
  let zeroes = 0;
  while (zeroes < value.length && value[zeroes] === "1") zeroes++;
  const bytes = Buffer.concat([Buffer.alloc(zeroes), body]);
  if (encodeBase58Bytes(bytes) !== value) throw new Error("instruction data base58 encoding is non-canonical");
  return bytes;
}

function evaluateRaydiumCpmmTransactionIdentityBinding({ stage11Evidence, cpmmPdaVaultEvidence } = {}) {
  try {
    if (!stage11.isVerifiedStage11Evidence(stage11Evidence)) {
      throw new Error("opaque verified Stage 11 transaction evidence is required");
    }
    if (!cpmmEvidence.isVerifiedRaydiumCpmmPdaVaultEvidence(cpmmPdaVaultEvidence)) {
      throw new Error("opaque independently verified CPMM PDA/vault RPC evidence is required");
    }
    const transaction = stage11.getVerifiedStage11Transaction(stage11Evidence);
    if (!transaction || transaction.meta?.err !== null ||
        transaction.slot !== stage11Evidence.transactionSlot ||
        !Array.isArray(transaction.transaction?.signatures) ||
        !transaction.transaction.signatures.includes(stage11Evidence.signature)) {
      throw new Error("successful immutable Stage 11 transaction signature/slot evidence is required");
    }
    const message = transaction.transaction?.message;
    if (!message || !Array.isArray(message.accountKeys) || !Array.isArray(message.instructions)) {
      throw new Error("confirmed CPMM transaction message is incomplete");
    }
    if (stage11Evidence.source !== "solana-json-rpc" || stage11Evidence.commitment !== "confirmed") {
      throw new Error("confirmed Solana JSON-RPC Stage 11 provenance is required");
    }
    const header = message.header;
    if (!header || !Number.isInteger(header.numRequiredSignatures) ||
        !Number.isInteger(header.numReadonlySignedAccounts) ||
        header.numRequiredSignatures < 1 || header.numReadonlySignedAccounts < 0 ||
        header.numReadonlySignedAccounts >= header.numRequiredSignatures) {
      throw new Error("transaction signer privilege header is missing or invalid");
    }
    const loaded = transaction.meta?.loadedAddresses || { writable: [], readonly: [] };
    if (!Array.isArray(loaded.writable) || !Array.isArray(loaded.readonly)) {
      throw new Error("resolved transaction loaded addresses are malformed");
    }
    const accountKeys = [
      ...message.accountKeys.map(keyString),
      ...loaded.writable.map(keyString),
      ...loaded.readonly.map(keyString)
    ];
    const programIndexes = message.instructions.map((ix, index) => {
      if (!Number.isInteger(ix?.programIdIndex) || ix.programIdIndex < 0 || ix.programIdIndex >= accountKeys.length) {
        throw new Error("top-level instruction program index is invalid");
      }
      return accountKeys[ix.programIdIndex] === cpmmEvidence.PROGRAM_ID ? index : -1;
    }).filter(index => index >= 0);
    if (programIndexes.length !== 1) {
      throw new Error("exactly one top-level Raydium CPMM instruction is required for direct CPMM evidence");
    }
    const topLevelIndex = programIndexes[0];
    const ix = message.instructions[topLevelIndex];
    if (!Array.isArray(ix.accounts) || ix.accounts.length !== 13) {
      throw new Error("Raydium CPMM swap must match the pinned source/IDL 13-account layout exactly; extra accounts are unsupported and fail-closed");
    }
    const roles = ix.accounts.map(index => {
      if (!Number.isInteger(index) || index < 0 || index >= accountKeys.length) {
        throw new Error("Raydium CPMM instruction account index is out of range");
      }
      return accountKeys[index];
    });
    const signerWritableLimit = header.numRequiredSignatures - header.numReadonlySignedAccounts;
    if (ix.accounts[0] >= signerWritableLimit || roles[0] !== keyString(message.accountKeys[0])) {
      throw new Error("CPMM payer/user authority must be the transaction's writable fee-payer signer");
    }
    const pool = cpmmPdaVaultEvidence.poolFields;
    const inputMint = roles[10], outputMint = roles[11];
    const forward = inputMint === pool.token0Mint && outputMint === pool.token1Mint;
    const reverse = inputMint === pool.token1Mint && outputMint === pool.token0Mint;
    if (!forward && !reverse) throw new Error("CPMM instruction mint pair does not match the verified PoolState mint pair");
    const inputVault = inputMint === pool.token0Mint ? pool.token0Vault : pool.token1Vault;
    const outputVault = outputMint === pool.token0Mint ? pool.token0Vault : pool.token1Vault;
    const inputProgram = inputMint === pool.token0Mint ? pool.token0Program : pool.token1Program;
    const outputProgram = outputMint === pool.token0Mint ? pool.token0Program : pool.token1Program;
    if (roles[1] !== cpmmPdaVaultEvidence.authority ||
        roles[2] !== cpmmPdaVaultEvidence.ammConfigAddress ||
        roles[3] !== cpmmPdaVaultEvidence.poolAddress ||
        roles[6] !== inputVault || roles[7] !== outputVault ||
        roles[8] !== inputProgram || roles[9] !== outputProgram ||
        roles[12] !== cpmmPdaVaultEvidence.observation) {
      throw new Error("CPMM instruction authority, config, pool, vault, token-program, or observation account role mismatch");
    }
    const instructionData = decodeBase58Bytes(ix.data);
    const discriminator = createHash("sha256").update("global:swap_base_output").digest().subarray(0, 8);
    if (instructionData.length !== 24 || !instructionData.subarray(0, 8).equals(discriminator)) {
      throw new Error("CPMM instruction is not the supported swap_base_output layout");
    }
    const maxAmountIn = instructionData.readBigUInt64LE(8);
    const amountOut = instructionData.readBigUInt64LE(16);
    if (maxAmountIn <= 0n || amountOut <= 0n) throw new Error("CPMM swap_base_output amounts must be positive");

    const groups = transaction.meta?.innerInstructions;
    if (!Array.isArray(groups)) throw new Error("confirmed CPMM inner instruction trace is unavailable");
    const matchingGroups = groups.filter(group => group?.index === topLevelIndex);
    if (matchingGroups.length !== 1 || !Array.isArray(matchingGroups[0].instructions)) {
      throw new Error("exactly one inner CPI group must bind to the CPMM top-level instruction");
    }
    const transferChecked = [];
    for (const inner of matchingGroups[0].instructions) {
      if (!inner || !Array.isArray(inner.accounts) || !Number.isInteger(inner.programIdIndex) ||
          inner.programIdIndex < 0 || inner.programIdIndex >= accountKeys.length) {
        throw new Error("CPMM inner CPI instruction structure is malformed");
      }
      const programId = accountKeys[inner.programIdIndex];
      if (programId !== pool.token0Program && programId !== pool.token1Program) continue;
      const data = decodeBase58Bytes(inner.data);
      if (data.length !== 10 || data[0] !== 12 || inner.accounts.length !== 4) continue;
      const keys = inner.accounts.map(index => {
        if (!Number.isInteger(index) || index < 0 || index >= accountKeys.length) {
          throw new Error("CPMM token transfer CPI account index is out of range");
        }
        return accountKeys[index];
      });
      transferChecked.push({
        programId,
        source: keys[0],
        mint: keys[1],
        destination: keys[2],
        authority: keys[3],
        amount: data.readBigUInt64LE(1),
        decimals: data[9]
      });
    }
    const inputTransfers = transferChecked.filter(t =>
      t.programId === inputProgram && t.source === roles[4] && t.mint === inputMint &&
      t.destination === inputVault && t.authority === roles[0]
    );
    const outputTransfers = transferChecked.filter(t =>
      t.programId === outputProgram && t.source === outputVault && t.mint === outputMint &&
      t.destination === roles[5] && t.authority === cpmmPdaVaultEvidence.authority
    );
    if (inputTransfers.length !== 1 || outputTransfers.length !== 1) {
      throw new Error("CPMM CPI trace must contain exactly one matching input and output transferChecked");
    }
    const inputTransfer = inputTransfers[0], outputTransfer = outputTransfers[0];
    const inputDecimals = inputMint === pool.token0Mint
      ? cpmmPdaVaultEvidence.mints.token0.decimals : cpmmPdaVaultEvidence.mints.token1.decimals;
    const outputDecimals = outputMint === pool.token0Mint
      ? cpmmPdaVaultEvidence.mints.token0.decimals : cpmmPdaVaultEvidence.mints.token1.decimals;
    if (inputTransfer.amount <= 0n || inputTransfer.amount > maxAmountIn ||
        inputTransfer.decimals !== inputDecimals || outputTransfer.amount < amountOut ||
        outputTransfer.decimals !== outputDecimals) {
      throw new Error("CPMM CPI transfer amounts or decimals do not satisfy swap_base_output bounds");
    }
    if (!Number.isSafeInteger(cpmmPdaVaultEvidence.rpcContextSlot) ||
        cpmmPdaVaultEvidence.rpcContextSlot < transaction.slot) {
      throw new Error("confirmed CPMM account snapshot must be at or after the transaction slot");
    }
    const binding = Object.freeze({
      ok: true,
      reason: "Direct Raydium CPMM top-level swap instruction, exact account roles, PoolState PDA/vault evidence, and same-instruction token CPI transfers are bound; output transfer is gross and transaction-time pool state remains unverified",
      source: "solana-json-rpc",
      commitment: "confirmed",
      signature: stage11Evidence.signature,
      transactionSlot: transaction.slot,
      instructionIndex: topLevelIndex,
      instruction: "swap_base_output",
      poolAddress: cpmmPdaVaultEvidence.poolAddress,
      ammConfigAddress: cpmmPdaVaultEvidence.ammConfigAddress,
      authority: cpmmPdaVaultEvidence.authority,
      inputMint, outputMint, inputVault, outputVault,
      userInputTokenAccount: roles[4],
      userOutputTokenAccount: roles[5],
      maxAmountIn: maxAmountIn.toString(),
      actualInputAmount: inputTransfer.amount.toString(),
      instructionAmountOut: amountOut.toString(),
      grossOutputTransferAmount: outputTransfer.amount.toString(),
      inputDecimals, outputDecimals,
      rpcContextSlot: cpmmPdaVaultEvidence.rpcContextSlot,
      historicalPoolStateVerified: false,
      executionApproval: "BLOCKED"
    });
    verifiedRaydiumCpmmTransactionBindings.add(binding);
    return binding;
  } catch (error) {
    return { ok: false, reason: error?.message || "Direct Raydium CPMM transaction identity binding rejected", executionApproval: "BLOCKED" };
  }
}

function isVerifiedRaydiumCpmmTransactionIdentityBinding(value) {
  return !!value && typeof value === "object" && verifiedRaydiumCpmmTransactionBindings.has(value);
}

function evaluateRaydiumCpmmPoolIdentityBinding({ routeBinding, cpmmPdaVaultEvidence } = {}) {
  try {
    if (!routeBinding || !verifiedRouteBindings.has(routeBinding)) throw new Error("opaque verified Stage 16 route binding is required");
    if (!cpmmEvidence.isVerifiedRaydiumCpmmPdaVaultEvidence(cpmmPdaVaultEvidence)) throw new Error("opaque independently verified CPMM PDA/vault RPC evidence is required");
    const matchingHops = routeBinding.boundHops.filter(hop => normalizedLabel(hop.protocolVariant) === "raydiumcp");
    if (matchingHops.length !== 1) throw new Error("exactly one Raydium CPMM route hop is required for this V29 evidence binding");
    const hop = matchingHops[0], pool = cpmmPdaVaultEvidence.poolFields;
    if (hop.poolAddress !== cpmmPdaVaultEvidence.poolAddress || hop.poolCpiProgramId !== cpmmEvidence.PROGRAM_ID ||
        hop.poolCpiAssociationObserved !== true || !Array.isArray(hop.poolCpiAccountKeys) ||
        !hop.poolCpiAccountKeys.includes(cpmmPdaVaultEvidence.ammConfigAddress) ||
        !hop.poolCpiAccountKeys.includes(pool.token0Vault) || !hop.poolCpiAccountKeys.includes(pool.token1Vault) ||
        !hop.poolCpiAccountKeys.includes(pool.token0Mint) || !hop.poolCpiAccountKeys.includes(pool.token1Mint)) {
      throw new Error("Raydium CPMM pool, AmmConfig, both vaults, and both mints are not bound to the same CPI invocation");
    }
    if (!Number.isSafeInteger(cpmmPdaVaultEvidence.rpcContextSlot) ||
        cpmmPdaVaultEvidence.rpcContextSlot < routeBinding.transactionSlot) {
      throw new Error("confirmed CPMM account snapshot must be at or after the route transaction slot");
    }
    const forward = hop.inputMint === pool.token0Mint && hop.outputMint === pool.token1Mint;
    const reverse = hop.inputMint === pool.token1Mint && hop.outputMint === pool.token0Mint;
    if (!forward && !reverse) throw new Error("Raydium CPMM route hop mint pair does not match the raw PoolState mint pair");
    const binding = Object.freeze({
      ok: true, reason: "Raydium CPMM pool address, CPI program identity, mint pair, PDA derivations, and both vault account states are bound; snapshot is current-state only",
      protocol: "raydium-cpmm", poolAddress: cpmmPdaVaultEvidence.poolAddress,
      ammConfigAddress: cpmmPdaVaultEvidence.ammConfigAddress,
      token0Vault: pool.token0Vault, token1Vault: pool.token1Vault,
      token0Mint: pool.token0Mint, token1Mint: pool.token1Mint,
      rpcContextSlot: cpmmPdaVaultEvidence.rpcContextSlot,
      routeTransactionSlot: routeBinding.transactionSlot, routeSignature: routeBinding.signature,
      historicalPoolStateVerified: false, executionApproval: "BLOCKED"
    });
    verifiedRaydiumCpmmPoolBindings.add(binding);
    return binding;
  } catch (error) {
    return { ok: false, reason: error?.message || "Raydium CPMM pool identity binding rejected", executionApproval: "BLOCKED" };
  }
}

function evaluateRouteDestinationVaultBinding({
  routeAccountBinding, expectedOutputMint, expectedVaultAuthority,
  vaultEvidence, walletTokenEvidence
} = {}) {
  try {
    if (!routeAccountBinding || !verifiedRouteAccountBindings.has(routeAccountBinding)) {
      throw new Error("opaque verified Stage 16 route account binding is required");
    }
    const opaqueWalletTokenEvidence = walletTokenEvidence?.walletTokenEvidence;
    if (!opaqueWalletTokenEvidence || opaqueWalletTokenEvidence.ok !== true ||
        opaqueWalletTokenEvidence.walletTokenEvidenceBound !== true ||
        !Number.isSafeInteger(opaqueWalletTokenEvidence.sharedRpcContextSlot)) {
      throw new Error("opaque verified wallet token account binding is required before destination vault binding");
    }
    // Rebind the opaque token evidence from its source using the module's own
    // provenance check; a copied or caller-forged object is rejected there.
    const result = accountEvidence.bindJupiterRouteDestinationVaultEvidence({
      routeBinding: routeAccountBinding,
      expectedOutputMint,
      expectedVaultAuthority,
      vaultEvidence,
      walletTokenEvidence: opaqueWalletTokenEvidence
    });
    if (!result.ok || result.destinationVaultEvidenceBound !== true) {
      throw new Error(result.reason || "destination vault evidence rejected");
    }
    const binding = Object.freeze({
      ok: true,
      reason: result.reason,
      destinationVaultEvidenceBound: true,
      destinationVaultBalance: result.destinationVaultBalance,
      sharedRpcContextSlot: result.sharedRpcContextSlot,
      executionApproval: "BLOCKED"
    });
    verifiedDestinationVaultBindings.add(binding);
    return binding;
  } catch (error) {
    return { ok: false, reason: error?.message || "Stage 16 destination vault binding rejected", executionApproval: "BLOCKED" };
  }
}


function createTransactionGuardEvidence({ stage11Evidence, routeBinding, routeAccountBinding, transactionBlockTimeEvidence } = {}) {
  try {
    if (!stage11.isVerifiedStage11Evidence(stage11Evidence)) {
      throw new Error("genuine opaque Stage 11 evidence is required for Transaction Guard binding");
    }
    if (!routeBinding || !verifiedRouteBindings.has(routeBinding)) {
      throw new Error("opaque verified Stage 16 route binding is required");
    }
    if (!routeAccountBinding || !verifiedRouteAccountBindings.has(routeAccountBinding)) {
      throw new Error("opaque verified Stage 16 route account binding is required");
    }
    const signature = stage11Evidence.signature;
    const transactionSlot = stage11Evidence.transactionSlot;
    if (typeof signature !== "string" || !signature || !Number.isSafeInteger(transactionSlot) || transactionSlot <= 0 ||
        routeBinding.signature !== signature || routeBinding.transactionSlot !== transactionSlot ||
        routeAccountBinding.signature !== signature || routeAccountBinding.transactionSlot !== transactionSlot) {
      throw new Error("route and route-account evidence do not share the exact Stage 11 signature and slot");
    }
    let transactionBlockTimeMetadataBound = false;
    let transactionBlockTimeUnixSeconds = null;
    if (transactionBlockTimeEvidence !== undefined && transactionBlockTimeEvidence !== null) {
      const timeEvidence = require("./solana-transaction-time-evidence.js");
      if (!timeEvidence.isVerifiedTransactionBlockTimeEvidence(transactionBlockTimeEvidence) ||
          transactionBlockTimeEvidence.signature !== signature ||
          transactionBlockTimeEvidence.transactionSlot !== transactionSlot ||
          transactionBlockTimeEvidence.transactionBlockTimeVerified !== true) {
        throw new Error("authentic transaction blockTime evidence for the same signature and slot is required");
      }
      transactionBlockTimeMetadataBound = true;
      transactionBlockTimeUnixSeconds = transactionBlockTimeEvidence.blockTimeUnixSeconds;
    }
    const cpi = stage11Evidence.cpi;
    if (stage11Evidence.source !== "solana-json-rpc" || stage11Evidence.commitment !== "confirmed" ||
        !cpi || !Number.isInteger(cpi.innerInstructionCount) || cpi.innerInstructionCount < 1 ||
        !Array.isArray(cpi.outerInstructionIndexes) || cpi.outerInstructionIndexes.length < 1 ||
        !Array.isArray(cpi.observedProgramIds) || cpi.observedProgramIds.length < 1) {
      throw new Error("confirmed Stage 11 CPI evidence is incomplete");
    }
    const evidence = Object.freeze({
      ok: true,
      reason: "opaque Stage 11 CPI, Stage 16 route, and route-account evidence share one confirmed signature and slot",
      signature,
      transactionSlot,
      routeBindingVerified: true,
      routeAccountBindingVerified: true,
      cpiEvidenceVerified: true,
      transactionBlockTimeMetadataBound,
      transactionBlockTimeUnixSeconds,
      historicalPoolStateVerified: false,
      executionApproval: "BLOCKED"
    });
    verifiedTransactionGuardEvidence.add(evidence);
    return evidence;
  } catch (error) {
    return { ok: false, reason: error?.message || "Transaction Guard evidence binding rejected", executionApproval: "BLOCKED" };
  }
}

/*
 * V29 wallet-token evidence composition. This binds confirmed Stage 11
 * CPI/ALT, Stage 16 route/account identity, and wallet source/destination
 * classic SPL ATA balances. Raydium CPMM identity is separately bound by an
 * opaque PDA/vault proof; destination vault authority remains a blocked requirement.
 */
function createWalletTokenTransactionEvidence({
  stage11Evidence, routeBinding, routeAccountBinding, routeTokenBinding, cpmmPoolIdentityBinding
} = {}) {
  try {
    if (!stage11.isVerifiedStage11Evidence(stage11Evidence)) {
      throw new Error("genuine opaque Stage 11 CPI/ALT evidence is required");
    }
    if (!routeBinding || !verifiedRouteBindings.has(routeBinding)) {
      throw new Error("genuine opaque Stage 16 route binding is required");
    }
    if (!routeAccountBinding || !verifiedRouteAccountBindings.has(routeAccountBinding)) {
      throw new Error("genuine opaque Stage 16 route account binding is required");
    }
    if (!routeTokenBinding || !verifiedRouteTokenBindings.has(routeTokenBinding) ||
        routeTokenBinding.walletTokenEvidenceBound !== true) {
      throw new Error("genuine opaque wallet source/destination ATA and amount binding is required");
    }
    if (routeTokenBinding.inputMint === accountEvidence.WRAPPED_SOL_MINT &&
        routeTokenBinding.wsolAccountStateVerified !== true) {
      throw new Error("native WSOL account evidence is required for a wrapped SOL input route");
    }
    const hasRaydiumCpmmHop = routeBinding.boundHops.some(hop => normalizedLabel(hop.protocolVariant) === "raydiumcp");
    if (hasRaydiumCpmmHop && (!cpmmPoolIdentityBinding ||
        !verifiedRaydiumCpmmPoolBindings.has(cpmmPoolIdentityBinding) ||
        cpmmPoolIdentityBinding.ok !== true ||
        cpmmPoolIdentityBinding.routeSignature !== routeBinding.signature ||
        cpmmPoolIdentityBinding.routeTransactionSlot !== routeBinding.transactionSlot)) {
      throw new Error("opaque CPMM PDA/vault evidence bound to this exact route signature and slot is required");
    }
    const signature = stage11Evidence.signature;
    const transactionSlot = stage11Evidence.transactionSlot;
    if (routeBinding.signature !== signature || routeBinding.transactionSlot !== transactionSlot ||
        routeAccountBinding.signature !== signature || routeAccountBinding.transactionSlot !== transactionSlot) {
      throw new Error("Stage 11, route, and route-account evidence must share the exact transaction signature and slot");
    }
    if (stage11Evidence.source !== "solana-json-rpc" || stage11Evidence.commitment !== "confirmed" ||
        !stage11Evidence.cpi || stage11Evidence.cpi.innerInstructionCount < 1 ||
        !stage11Evidence.alt || stage11Evidence.alt.ok !== true ||
        !Array.isArray(stage11Evidence.alt.tableBindings) || stage11Evidence.alt.tableBindings.length < 1) {
      throw new Error("confirmed Stage 11 CPI and ALT evidence is incomplete");
    }
    if (!Number.isSafeInteger(routeTokenBinding.sharedRpcContextSlot) ||
        routeTokenBinding.sharedRpcContextSlot <= 0) {
      throw new Error("confirmed wallet ATA account evidence slot is invalid");
    }
    const decodedAmount = routeAccountBinding.decodedInstruction?.inAmount;
    if (typeof decodedAmount !== "string" || decodedAmount !== routeTokenBinding.inputAmount ||
        decodedAmount !== routeBinding.inAmount) {
      throw new Error("wallet source balance evidence amount does not match both verified Jupiter route decoders");
    }
    const poolIdentityVerified = routeBinding.poolIdentityVerified === true &&
      Array.isArray(routeBinding.boundHops) && routeBinding.boundHops.length > 0 &&
      routeBinding.boundHops.every(hop => hop.poolIdentityVerified === true && hop.mintBindingVerified === true);
    const evidence = Object.freeze({
      ok: true,
      reason: "Stage 11 CPI/ALT, Stage 16 route/accounts, wallet ATA identities, input amount, and any Raydium CPMM pool proof are bound; destination vault authority remains separate",
      signature,
      transactionSlot,
      accountEvidenceSlot: routeTokenBinding.sharedRpcContextSlot,
      cpiEvidenceVerified: true,
      altEvidenceVerified: true,
      routeBindingVerified: true,
      routeAccountBindingVerified: true,
      walletTokenEvidenceBound: true,
      wsolAccountStateVerified: routeTokenBinding.wsolAccountStateVerified === true,
      wsolLamports: routeTokenBinding.wsolLamports ?? null,
      wsolRentExemptReserveLamports: routeTokenBinding.wsolRentExemptReserveLamports ?? null,
      destinationVaultEvidenceBound: false,
      inputAmount: decodedAmount,
      quotedOutAmount: routeTokenBinding.quotedOutAmount,
      instruction: routeTokenBinding.instruction,
      walletPublicKey: routeTokenBinding.walletPublicKey,
      inputMint: routeTokenBinding.inputMint,
      outputMint: routeTokenBinding.outputMint,
      sourceTokenAccount: routeTokenBinding.sourceTokenAccount,
      userDestinationTokenAccount: routeTokenBinding.userDestinationTokenAccount,
      resolvedRouteAccounts: routeTokenBinding.resolvedRouteAccounts,
      routePlan: routeTokenBinding.routePlan,
      ammPoolIdentityVerified: poolIdentityVerified,
      cpmmPoolEvidenceBound: hasRaydiumCpmmHop && verifiedRaydiumCpmmPoolBindings.has(cpmmPoolIdentityBinding),
      cpmmPoolAddress: hasRaydiumCpmmHop ? cpmmPoolIdentityBinding.poolAddress : null,
      cpmmVaultAddresses: hasRaydiumCpmmHop ? Object.freeze([cpmmPoolIdentityBinding.token0Vault, cpmmPoolIdentityBinding.token1Vault]) : Object.freeze([]),
      cpmmAccountEvidenceSlot: hasRaydiumCpmmHop ? cpmmPoolIdentityBinding.rpcContextSlot : null,
      historicalPoolStateVerified: false,
      executionApproval: "BLOCKED"
    });
    verifiedTokenVaultTransactionEvidence.add(evidence);
    return evidence;
  } catch (error) {
    return { ok: false, reason: error?.message || "V29 wallet token transaction evidence composition rejected", executionApproval: "BLOCKED" };
  }
}

function isVerifiedWalletTokenTransactionEvidence(value) {
  return !!value && typeof value === "object" && verifiedTokenVaultTransactionEvidence.has(value);
}

function isVerifiedTransactionGuardEvidence(value) {
  return !!value && typeof value === "object" && verifiedTransactionGuardEvidence.has(value);
}

module.exports = { evaluateRouteBinding, isVerifiedRouteBinding: value => !!value && verifiedRouteBindings.has(value), evaluateRouteAccountBinding, evaluateRouteTokenAccountBinding, evaluateRouteDestinationVaultBinding, evaluateRaydiumCpmmPoolIdentityBinding, evaluateRaydiumCpmmTransactionIdentityBinding, isVerifiedRaydiumCpmmTransactionIdentityBinding, createTransactionGuardEvidence, isVerifiedTransactionGuardEvidence, createWalletTokenTransactionEvidence, isVerifiedWalletTokenTransactionEvidence };
