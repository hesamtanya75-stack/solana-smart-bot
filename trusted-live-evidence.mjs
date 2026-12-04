import { readBoundedJsonResponse } from "./rpc-response.mjs";
import { deriveUpgradeableProgramDataAddress } from "./solana-programdata-evidence.mjs";
import { validateFinalizedHolderCensusSnapshot } from "./finalized-holder-census.mjs";
import { decodeRaydiumCpmmSwapBaseInputInstruction, observeRaydiumCpmmSwapBaseInputTransferCheckedCpis } from "./raydium-cpmm-swap-instruction.mjs";
const SOL_MINT = "So11111111111111111111111111111111111111112";
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const EXPECTED_BOT_WALLET = "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy";
const JUPITER_BUILD_URL = "https://api.jup.ag/swap/v2/build";
const COINBASE_SPOT_URL = "https://api.coinbase.com/v2/prices/SOL-USD/spot";
const DEX_TOKEN_URL = "https://api.dexscreener.com/latest/dex/tokens/";
const RUGCHECK_URL = "https://api.rugcheck.xyz/v1/tokens/";
const DEVNET_OR_MAINNET_RPC = "https://api.mainnet-beta.solana.com";
const EXPECTED_TOKEN_PROGRAMS = new Set([TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]);

function decodeBase58(value) {
  let number = 0n;
  for (const char of value) {
    const digit = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz".indexOf(char);
    if (digit < 0) throw new Error("Invalid base58 address");
    number = number * 58n + BigInt(digit);
  }
  const bytes = [];
  while (number > 0n) { bytes.unshift(Number(number & 255n)); number >>= 8n; }
  for (let i = 0; i < value.length && value[i] === "1"; i++) bytes.unshift(0);
  return Uint8Array.from(bytes);
}

const ED25519_PRECOMPILE_PROGRAM = "Ed25519SigVerify111111111111111111111111111";
const SECP256K1_PRECOMPILE_PROGRAM = "KeccakSecp256k11111111111111111111111111111";
const SECP256R1_PRECOMPILE_PROGRAM = "Secp256r1SigVerify1111111111111111111111111";

/**
 * Counts signatures charged by Solana's top-level signature-verification
 * precompiles. A null result means at least one recognized precompile payload
 * could not be decoded with its canonical fixed-width offset layout.
 */
export function countPrecompileSignatureVerifications(outerInstructions) {
  if (!Array.isArray(outerInstructions)) return null;
  let total = 0;
  for (const instruction of outerInstructions) {
    if (!instruction || typeof instruction !== "object") return null;
    const programId = instruction.programId;
    if (![ED25519_PRECOMPILE_PROGRAM, SECP256K1_PRECOMPILE_PROGRAM,
      SECP256R1_PRECOMPILE_PROGRAM].includes(programId)) continue;
    if (typeof instruction.dataBase58 !== "string") return null;
    let data;
    try { data = decodeBase58(instruction.dataBase58); } catch { return null; }
    if (data.length === 0 || encodeBase58(data) !== instruction.dataBase58) return null;
    const count = data[0];
    if (programId === ED25519_PRECOMPILE_PROGRAM) {
      // Signature/key/message bytes may follow the offset table, or be
      // referenced from other top-level instructions. Require the full table,
      // not an exact instruction-data length.
      // Byte 1 is protocol padding/ignored data; the runtime does not
      // require it to be zero.
      if (data.length < 2 + count * 14 || (count === 0 && data.length !== 2)) return null;
    } else if (programId === SECP256K1_PRECOMPILE_PROGRAM) {
      if (data.length < 1 + count * 11 || (count === 0 && data.length !== 1)) return null;
    } else if (programId === SECP256R1_PRECOMPILE_PROGRAM) {
      // As with Ed25519, byte 1 is ignored by the precompile parser.
      if (count === 0 || count > 8 || data.length < 2 + count * 14) return null;
    }
    total += count;
    if (!Number.isSafeInteger(total)) return null;
  }
  return total;
}

function encodeBase58(bytes) {
  let number = 0n;
  for (const byte of bytes) number = number * 256n + BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    const remainder = Number(number % 58n);
    encoded = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"[remainder] + encoded;
    number /= 58n;
  }
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) encoded = "1" + encoded;
  return encoded || "1";
}

function isCanonicalPublicKey(value) {
  if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return false;
  try {
    const decoded = decodeBase58(value);
    return decoded.length === 32 && encodeBase58(decoded) === value;
  } catch {
    return false;
  }
}

/**
 * Derives a Solana create-with-seed address using SHA256(base || UTF8(seed) || owner).
 * Address derivation does not prove signer authority or transaction authorization.
 */
export async function deriveCreateWithSeedAddress({ basePubkey, seed, ownerProgramId }) {
  if (!isCanonicalPublicKey(basePubkey) || !isCanonicalPublicKey(ownerProgramId) ||
      typeof seed !== "string") {
    throw new Error("CreateWithSeed address derivation inputs are malformed");
  }
  const seedBytes = new TextEncoder().encode(seed);
  if (seedBytes.length > 32) throw new Error("CreateWithSeed seed exceeds the 32-byte limit");
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== "function") {
    throw new Error("WebCrypto SHA-256 is unavailable; CreateWithSeed address cannot be derived");
  }
  const preimage = new Uint8Array(32 + seedBytes.length + 32);
  preimage.set(decodeBase58(basePubkey), 0);
  preimage.set(seedBytes, 32);
  preimage.set(decodeBase58(ownerProgramId), 32 + seedBytes.length);
  return encodeBase58(new Uint8Array(await subtle.digest("SHA-256", preimage)));
}

export async function verifyTransferWithSeedSourceAddress({
  sourcePubkey, basePubkey, seed, sourceOwnerProgramId
}) {
  if (!isCanonicalPublicKey(sourcePubkey)) {
    throw new Error("TransferWithSeed source address is malformed");
  }
  const derivedSourcePubkey = await deriveCreateWithSeedAddress({
    basePubkey, seed, ownerProgramId: sourceOwnerProgramId
  });
  return Object.freeze({
    verified: derivedSourcePubkey === sourcePubkey,
    sourcePubkey, derivedSourcePubkey, basePubkey, seed, sourceOwnerProgramId,
    verification: "solana-create-with-seed-sha256"
  });
}

export async function verifyCreateAccountWithSeedAddress({
  newAccountPubkey, basePubkey, seed, newAccountOwnerProgramId
}) {
  if (!isCanonicalPublicKey(newAccountPubkey)) {
    throw new Error("CreateAccountWithSeed new account address is malformed");
  }
  const derivedNewAccountPubkey = await deriveCreateWithSeedAddress({
    basePubkey, seed, ownerProgramId: newAccountOwnerProgramId
  });
  return Object.freeze({
    verified: derivedNewAccountPubkey === newAccountPubkey,
    newAccountPubkey, derivedNewAccountPubkey, basePubkey, seed, newAccountOwnerProgramId,
    verification: "solana-create-with-seed-sha256"
  });
}


function isU64DecimalString(value, allowZero = false) {
  if (typeof value !== "string" || value.length > 20 ||
      !/^(?:0|[1-9]\d*)$/.test(value)) return false;
  const amount = BigInt(value);
  return (allowZero || amount > 0n) && amount <= 18446744073709551615n;
}

function validateBuildRoutePlan(routePlan, inputMint, outputMint) {
  const validated = Array.from(routePlan, (step, index) => {
    const info = step?.swapInfo;
    if (!step || typeof step !== "object" || Array.isArray(step) ||
        !Number.isInteger(step.bps) || step.bps < 1 || step.bps > 10000 ||
        (step.percent != null &&
          (!Number.isFinite(step.percent) || step.percent <= 0 || step.percent > 100 ||
           Math.abs(step.percent * 100 - step.bps) > 0.000001)) ||
        !info || typeof info !== "object" || Array.isArray(info) ||
        !isCanonicalPublicKey(info.ammKey) ||
        typeof info.label !== "string" || info.label.length === 0 || info.label.length > 128 ||
        !isCanonicalPublicKey(info.inputMint) || !isCanonicalPublicKey(info.outputMint) ||
        info.inputMint === info.outputMint ||
        !isU64DecimalString(info.inAmount) || !isU64DecimalString(info.outAmount) ||
        (info.feeAmount != null && !isU64DecimalString(info.feeAmount, true)) ||
        (info.feeMint != null && !isCanonicalPublicKey(info.feeMint)) ||
        ((info.feeAmount == null) !== (info.feeMint == null))) {
      throw new Error("Jupiter build routePlan[" + index + "] is malformed");
    }
    return Object.freeze({
      // Swap API V2 reports route allocation in bps; older V1 payloads
      // may also include percent. Derive the normalized display value when absent.
      percent: step.percent ?? step.bps / 100,
      bps: step.bps,
      swapInfo: Object.freeze({
        ammKey: info.ammKey,
        inputMint: info.inputMint,
        outputMint: info.outputMint,
        inAmount: info.inAmount,
        outAmount: info.outAmount,
        ...(info.feeAmount == null ? {} : {
          feeAmount: info.feeAmount,
          feeMint: info.feeMint
        })
      })
    });
  });
  // A routePlan is a list of swap legs, not necessarily parallel
  // input-to-output swaps: multi-hop paths repeat 100% allocations at each
  // intermediate mint. Validate allocations per input mint and reconcile
  // token flow across the route graph instead of summing every leg globally.
  const allocationByInputMint = new Map();
  const inputAmountsByMint = new Map();
  const outputAmountsByMint = new Map();
  for (const step of validated) {
    const { inputMint: stepInputMint, outputMint: stepOutputMint,
      inAmount, outAmount } = step.swapInfo;
    const allocation = allocationByInputMint.get(stepInputMint) ?? { bps: 0, percent: 0 };
    allocation.bps += step.bps;
    allocation.percent += step.percent;
    allocationByInputMint.set(stepInputMint, allocation);
    inputAmountsByMint.set(stepInputMint,
      (inputAmountsByMint.get(stepInputMint) ?? 0n) + BigInt(inAmount));
    outputAmountsByMint.set(stepOutputMint,
      (outputAmountsByMint.get(stepOutputMint) ?? 0n) + BigInt(outAmount));
  }
  if ([...allocationByInputMint.values()].some(allocation =>
      allocation.bps !== 10000 || Math.abs(allocation.percent - 100) > 0.000001)) {
    throw new Error("Jupiter build routePlan allocations are inconsistent");
  }
  // Reject balanced but disconnected swap cycles: conservation by mint alone
  // can otherwise admit route legs that are not reachable from the quoted input
  // or do not contribute to the quoted output.
  const forward = new Map();
  const reverse = new Map();
  for (const step of validated) {
    const { inputMint: from, outputMint: to } = step.swapInfo;
    if (!forward.has(from)) forward.set(from, new Set());
    if (!reverse.has(to)) reverse.set(to, new Set());
    forward.get(from).add(to);
    reverse.get(to).add(from);
  }
  const visit = (graph, start) => {
    const reached = new Set([start]);
    const pending = [start];
    while (pending.length) {
      for (const next of graph.get(pending.pop()) ?? []) {
        if (!reached.has(next)) {
          reached.add(next);
          pending.push(next);
        }
      }
    }
    return reached;
  };
  const reachableFromInput = visit(forward, inputMint);
  const canReachOutput = visit(reverse, outputMint);
  if (validated.some(step =>
      !reachableFromInput.has(step.swapInfo.inputMint) ||
      !canReachOutput.has(step.swapInfo.outputMint))) {
    throw new Error("Jupiter build routePlan contains a disconnected swap leg");
  }

  // Route plans describe forward swap flow. A cycle can be fully reachable
  // from the quoted input and still return to the quoted output, so the
  // reachability checks below alone do not reject connected cyclic routes.
  const visiting = new Set();
  const visited = new Set();
  const hasCycle = mint => {
    if (visiting.has(mint)) return true;
    if (visited.has(mint)) return false;
    visiting.add(mint);
    for (const next of forward.get(mint) ?? []) {
      if (hasCycle(next)) return true;
    }
    visiting.delete(mint);
    visited.add(mint);
    return false;
  };
  if ([...forward.keys()].some(hasCycle)) {
    throw new Error("Jupiter build routePlan contains a cyclic swap route");
  }
  const routeMints = new Set([...inputAmountsByMint.keys(), ...outputAmountsByMint.keys()]);
  for (const mint of routeMints) {
    const inputTotal = inputAmountsByMint.get(mint) ?? 0n;
    const outputTotal = outputAmountsByMint.get(mint) ?? 0n;
    if (mint === inputMint) {
      if (inputTotal <= 0n || outputTotal !== 0n) {
        throw new Error("Jupiter build routePlan input token flow is inconsistent");
      }
    } else if (mint === outputMint) {
      if (inputTotal !== 0n || outputTotal <= 0n) {
        throw new Error("Jupiter build routePlan output token flow is inconsistent");
      }
    } else if (inputTotal !== outputTotal) {
      throw new Error("Jupiter build routePlan intermediate token flow is inconsistent");
    }
  }
  return Object.freeze(validated);
}
function validateBuildInstruction(instruction, name) {
  if (!instruction || typeof instruction !== "object" ||
      !isCanonicalPublicKey(instruction.programId) ||
      !Array.isArray(instruction.accounts) || instruction.accounts.length > 256 ||
      typeof instruction.data !== "string" || instruction.data.length > 16384 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(instruction.data)) {
    throw new Error("Jupiter build " + name + " instruction is malformed");
  }
  const data = Uint8Array.from(atob(instruction.data), char => char.charCodeAt(0));
  if (btoa(String.fromCharCode(...data)) !== instruction.data) {
    throw new Error("Jupiter build " + name + " instruction data is non-canonical");
  }
  const accounts = Array.from(instruction.accounts, (account) => {
    if (!account || typeof account !== "object" ||
        !isCanonicalPublicKey(account.pubkey) ||
        typeof account.isSigner !== "boolean" ||
        typeof account.isWritable !== "boolean") {
      throw new Error("Jupiter build " + name + " instruction account is malformed");
    }
    return Object.freeze({
      pubkey: account.pubkey,
      isSigner: account.isSigner,
      isWritable: account.isWritable
    });
  });
  return Object.freeze({ programId: instruction.programId, accounts: Object.freeze(accounts), data: instruction.data });
}

/**
 * Validates the documented Jupiter Swap V2 /build response envelope only.
 * It does not decode instruction semantics or establish program trust.
 */
export function validateJupiterBuildResponse(build, expected = {}) {
  if (!build || typeof build !== "object" ||
      !isCanonicalPublicKey(build.inputMint) ||
      !isCanonicalPublicKey(build.outputMint) ||
      build.inputMint === build.outputMint ||
      (expected.inputMint && build.inputMint !== expected.inputMint) ||
      (expected.outputMint && build.outputMint !== expected.outputMint) ||
      !isU64DecimalString(build.inAmount) ||
      !isU64DecimalString(build.outAmount) ||
      !isU64DecimalString(build.otherAmountThreshold, true) ||
      BigInt(build.otherAmountThreshold) > BigInt(build.outAmount) ||
      !Number.isInteger(build.slippageBps) || build.slippageBps < 0 || build.slippageBps > 10000 ||
      !Number.isInteger(build.transactionVersion) ||
      (build.transactionVersion !== 0 && build.transactionVersion !== 1) ||
      !Array.isArray(build.routePlan) || build.routePlan.length === 0 || build.routePlan.length > 64 ||
      build.swapMode !== "ExactIn" ||
      !Array.isArray(build.computeBudgetInstructions) || build.computeBudgetInstructions.length > 64 ||
      !Array.isArray(build.setupInstructions) || build.setupInstructions.length > 64 ||
      !Array.isArray(build.otherInstructions) || build.otherInstructions.length > 64 ||
      !Object.prototype.hasOwnProperty.call(build, "cleanupInstruction") ||
      !Object.prototype.hasOwnProperty.call(build, "tipInstruction") ||
      !build.blockhashWithMetadata || typeof build.blockhashWithMetadata !== "object" ||
      Array.isArray(build.blockhashWithMetadata) ||
      !Array.isArray(build.blockhashWithMetadata.blockhash) ||
      build.blockhashWithMetadata.blockhash.length !== 32 ||
      !Array.from(build.blockhashWithMetadata.blockhash).every(byte =>
        Number.isInteger(byte) && byte >= 0 && byte <= 255) ||
      !Number.isSafeInteger(build.blockhashWithMetadata.lastValidBlockHeight) ||
      build.blockhashWithMetadata.lastValidBlockHeight <= 0) {
    throw new Error("Jupiter build response envelope is incomplete or inconsistent");
  }
  if (expected.slippageBps != null && build.slippageBps !== expected.slippageBps) {
    throw new Error("Jupiter build slippage does not match the requested value");
  }
  const version = String(build.transactionVersion);
  if (expected.transactionVersion != null &&
      build.transactionVersion !== expected.transactionVersion) {
    throw new Error("Jupiter build transaction version does not match the requested version");
  }
  const routePlan = validateBuildRoutePlan(build.routePlan, build.inputMint, build.outputMint);
  const routeInputTotal = routePlan
    .filter(step => step.swapInfo.inputMint === build.inputMint)
    .reduce((sum, step) => sum + BigInt(step.swapInfo.inAmount), 0n);
  const routeOutputTotal = routePlan
    .filter(step => step.swapInfo.outputMint === build.outputMint)
    .reduce((sum, step) => sum + BigInt(step.swapInfo.outAmount), 0n);
  if (routeInputTotal !== BigInt(build.inAmount) ||
      routeOutputTotal !== BigInt(build.outAmount)) {
    throw new Error("Jupiter build routePlan amounts do not reconcile to the aggregate quote amounts");
  }
  const validateList = (items, name) => Object.freeze(Array.from(items, (item, index) =>
    validateBuildInstruction(item, name + "[" + index + "]")));
  const computeBudgetInstructions = validateList(build.computeBudgetInstructions, "computeBudget");
  const setupInstructions = validateList(build.setupInstructions, "setup");
  const swapInstruction = validateBuildInstruction(build.swapInstruction, "swap");
  const cleanupInstruction = build.cleanupInstruction === null
    ? null : validateBuildInstruction(build.cleanupInstruction, "cleanup");
  const otherInstructions = validateList(build.otherInstructions, "other");
  const tipInstruction = build.tipInstruction === null
    ? null : validateBuildInstruction(build.tipInstruction, "tip");
  const allInstructions = [
    ...computeBudgetInstructions, ...setupInstructions, swapInstruction,
    ...(cleanupInstruction ? [cleanupInstruction] : []),
    ...otherInstructions, ...(tipInstruction ? [tipInstruction] : [])
  ];
  const totalAccountMetas = allInstructions.reduce((sum, instruction) =>
    sum + instruction.accounts.length, 0);
  const totalInstructionDataChars = allInstructions.reduce((sum, instruction) =>
    sum + instruction.data.length, 0);
  if (allInstructions.length > 256 || totalAccountMetas > 4096 ||
      totalInstructionDataChars > 262144) {
    throw new Error("Jupiter build instruction bundle exceeds aggregate resource limits");
  }
  const rawAlts = build.addressesByLookupTableAddress;
  if (rawAlts !== null && (typeof rawAlts !== "object" || Array.isArray(rawAlts))) {
    throw new Error("Jupiter build lookup-table map is malformed");
  }
  const lookupTables = {};
  const altEntries = Object.entries(rawAlts || {});
  if (altEntries.length > 64) throw new Error("Jupiter build contains too many lookup tables");
  let totalLookupAddresses = 0;
  for (const [table, addresses] of altEntries) {
    if (!isCanonicalPublicKey(table) || !Array.isArray(addresses) || addresses.length > 256 ||
        !Array.from(addresses).every(isCanonicalPublicKey) ||
        new Set(addresses).size !== addresses.length) {
      throw new Error("Jupiter build lookup-table addresses are malformed");
    }
    totalLookupAddresses += addresses.length;
    if (totalLookupAddresses > 4096) {
      throw new Error("Jupiter build lookup-table address bundle exceeds aggregate resource limits");
    }
    lookupTables[table] = Object.freeze([...addresses]);
  }
  if (version === "1" && (computeBudgetInstructions.length !== 0 ||
      Object.keys(lookupTables).length !== 0 ||
      !isU64DecimalString(build.computeUnitPrice, true))) {
    throw new Error("Jupiter v1 build response has invalid inline-account compute-budget fields");
  }
  if (expected.amount != null && String(build.inAmount) !== String(expected.amount)) {
    throw new Error("Jupiter build input amount does not match the requested amount");
  }
  return Object.freeze({
    inputMint: build.inputMint,
    outputMint: build.outputMint,
    inAmount: String(build.inAmount),
    outAmount: String(build.outAmount),
    otherAmountThreshold: String(build.otherAmountThreshold),
    slippageBps: build.slippageBps,
    swapMode: build.swapMode,
    routePlan,
    transactionVersion: Number(version),
    ...(version === "1" ? { computeUnitPrice: build.computeUnitPrice } : {}),
    computeBudgetInstructions,
    setupInstructions,
    swapInstruction,
    cleanupInstruction,
    otherInstructions,
    tipInstruction,
    addressesByLookupTableAddress: Object.freeze(lookupTables),
    blockhashWithMetadata: Object.freeze({
      blockhash: Object.freeze([...build.blockhashWithMetadata.blockhash]),
      lastValidBlockHeight: build.blockhashWithMetadata.lastValidBlockHeight
    }),
    semanticInstructionVerification: false,
    routeVerification: "build-envelope-only"
  });
}


/**
 * Compares a validated Jupiter Build instruction bundle with an independently
 * parsed, unsigned serialized transaction. Account privileges are compared at
 * message scope because Solana message compilation unions privileges across
 * every instruction; instruction-local Build flags cannot be compared directly
 * to the compiled message flags. This proves structural parity only, not CPI
 * semantics, program trust, or execution outcome.
 */
export function compareJupiterBuildInstructionsToTransaction(buildResponse, transaction, expected = {}) {
  const build = validateJupiterBuildResponse(buildResponse, expected);
  const expectedBlockhash = encodeBase58(Uint8Array.from(build.blockhashWithMetadata.blockhash));
  if (!transaction || typeof transaction !== "object" ||
      !Array.isArray(transaction.staticAccountKeys) ||
      !Array.isArray(transaction.resolvedAccountKeys) ||
      !Array.isArray(transaction.resolvedAccountMetas) ||
      !Array.isArray(transaction.compiledInstructions) ||
      !Array.isArray(transaction.addressLookups) ||
      !Array.isArray(transaction.resolvedWritableAddresses) ||
      !Array.isArray(transaction.resolvedReadonlyAddresses) ||
      transaction.requiredSignatures !== 1 ||
      transaction.staticAccountKeys.length < 1 ||
      transaction.resolvedAccountKeys.length !== transaction.resolvedAccountMetas.length ||
      transaction.resolvedAccountKeys.length > 256 ||
      transaction.staticAccountKeys.length > transaction.resolvedAccountKeys.length ||
      transaction.staticAccountKeys.some((key, index) => key !== transaction.resolvedAccountKeys[index]) ||
      transaction.resolvedAccountKeys.some(key => !isCanonicalPublicKey(key)) ||
      new Set(transaction.resolvedAccountKeys).size !== transaction.resolvedAccountKeys.length ||
      transaction.staticAccountKeys.some(key => !isCanonicalPublicKey(key)) ||
      transaction.resolvedAccountMetas[0]?.isSigner !== true ||
      transaction.resolvedAccountMetas[0]?.isWritable !== true) {
    throw new Error("Jupiter transaction evidence is incomplete or has an unsupported signer layout");
  }
  if (transaction.recentBlockhash !== expectedBlockhash) {
    throw new Error("Jupiter Build blockhash does not match the serialized transaction");
  }

  const expectedSigner = transaction.staticAccountKeys[0];
  const expectedPrivileges = new Map([[expectedSigner, { isSigner: true, isWritable: true }]]);
  const expectedKeys = new Set([expectedSigner]);
  const buildInstructions = [
    ...build.computeBudgetInstructions,
    ...build.setupInstructions,
    build.swapInstruction,
    ...(build.cleanupInstruction ? [build.cleanupInstruction] : []),
    ...build.otherInstructions,
    ...(build.tipInstruction ? [build.tipInstruction] : [])
  ];
  const mergePrivilege = (pubkey, isSigner, isWritable) => {
    expectedKeys.add(pubkey);
    const previous = expectedPrivileges.get(pubkey) || { isSigner: false, isWritable: false };
    expectedPrivileges.set(pubkey, {
      isSigner: previous.isSigner || isSigner,
      isWritable: previous.isWritable || isWritable
    });
  };
  for (const instruction of buildInstructions) {
    expectedKeys.add(instruction.programId);
    mergePrivilege(instruction.programId, false, false);
    for (const account of instruction.accounts) {
      if (account.isSigner && account.pubkey !== expectedSigner) {
        throw new Error("Jupiter Build requests an unsupported additional signer");
      }
      mergePrivilege(account.pubkey, account.isSigner, account.isWritable);
    }
  }
  if (expectedKeys.size !== transaction.resolvedAccountKeys.length ||
      transaction.resolvedAccountKeys.some(key => !expectedKeys.has(key)) ||
      new Set(transaction.resolvedAccountKeys).size !== transaction.resolvedAccountKeys.length) {
    throw new Error("Jupiter Build and serialized transaction account-key inventories differ");
  }
  for (let i = 0; i < transaction.resolvedAccountMetas.length; i++) {
    const meta = transaction.resolvedAccountMetas[i];
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
      throw new Error("Jupiter transaction account metadata is malformed");
    }
    const expectedMeta = expectedPrivileges.get(meta.pubkey);
    if (!expectedMeta ||
        meta.index !== i ||
        meta.pubkey !== transaction.resolvedAccountKeys[i] ||
        meta.isSigner !== expectedMeta.isSigner ||
        meta.isWritable !== expectedMeta.isWritable) {
      throw new Error("Jupiter Build and serialized transaction account privileges differ");
    }
  }

  if (transaction.compiledInstructions.length !== buildInstructions.length) {
    throw new Error("Jupiter Build and serialized transaction instruction counts differ");
  }
  for (let i = 0; i < buildInstructions.length; i++) {
    const expectedInstruction = buildInstructions[i];
    const actualInstruction = transaction.compiledInstructions[i];
    if (!actualInstruction ||
        actualInstruction.instructionIndex !== i ||
        actualInstruction.programId !== expectedInstruction.programId ||
        actualInstruction.programIdIndex !== transaction.resolvedAccountKeys.indexOf(expectedInstruction.programId) ||
        actualInstruction.dataBase64 !== expectedInstruction.data ||
        !Array.isArray(actualInstruction.accounts) ||
        actualInstruction.accounts.length !== expectedInstruction.accounts.length) {
      throw new Error("Jupiter Build and serialized transaction instruction " + i + " differs");
    }
    for (let j = 0; j < expectedInstruction.accounts.length; j++) {
      const expectedAccount = expectedInstruction.accounts[j];
      const actualAccount = actualInstruction.accounts[j];
      if (!actualAccount || actualAccount.pubkey !== expectedAccount.pubkey ||
          actualAccount.index !== transaction.resolvedAccountKeys.indexOf(expectedAccount.pubkey) ||
          actualAccount.isSigner !== expectedPrivileges.get(expectedAccount.pubkey).isSigner ||
          actualAccount.isWritable !== expectedPrivileges.get(expectedAccount.pubkey).isWritable) {
        throw new Error("Jupiter Build and serialized transaction account order or privileges differ at instruction " +
          i + ", account " + j);
      }
    }
  }

  // The Build response supplies full lookup-table address arrays; the message
  // supplies selected indexes. Verify every selected address against the
  // corresponding table/index instead of trusting a provider's table label.
  const lookupTables = build.addressesByLookupTableAddress;
  const lookups = transaction.addressLookups || [];
  const resolvedLookupKeys = [
    ...transaction.resolvedWritableAddresses,
    ...transaction.resolvedReadonlyAddresses
  ];
  if (transaction.resolvedAccountKeys.length !==
        transaction.staticAccountKeys.length + resolvedLookupKeys.length ||
      resolvedLookupKeys.some((key, index) =>
        transaction.resolvedAccountKeys[transaction.staticAccountKeys.length + index] !== key)) {
    throw new Error("Resolved Jupiter lookup addresses do not match the transaction account-key layout");
  }
  if (!Array.isArray(lookups) ||
      lookups.length !== (transaction.addressLookupCount || 0)) {
    throw new Error("Jupiter Build and serialized transaction lookup-table descriptors differ");
  }
  let writableOffset = 0;
  let readonlyOffset = 0;
  for (const lookup of lookups) {
    if (!lookup || typeof lookup !== "object" ||
        !isCanonicalPublicKey(lookup.accountKey) ||
        !Array.isArray(lookup.writableIndexes) ||
        !Array.isArray(lookup.readonlyIndexes) ||
        [...lookup.writableIndexes, ...lookup.readonlyIndexes].some(index =>
          !Number.isInteger(index) || index < 0 || index > 255) ||
        new Set([...lookup.writableIndexes, ...lookup.readonlyIndexes]).size !==
          lookup.writableIndexes.length + lookup.readonlyIndexes.length) {
      throw new Error("Serialized transaction lookup-table descriptor is malformed");
    }
    const addresses = lookupTables[lookup.accountKey];
    if (!Array.isArray(addresses)) {
      throw new Error("Serialized transaction references a lookup table absent from Jupiter Build");
    }
    for (const index of lookup.writableIndexes) {
      if (addresses[index] !== transaction.resolvedWritableAddresses?.[writableOffset++]) {
        throw new Error("Jupiter Build writable lookup address does not match the serialized transaction");
      }
    }
    for (const index of lookup.readonlyIndexes) {
      if (addresses[index] !== transaction.resolvedReadonlyAddresses?.[readonlyOffset++]) {
        throw new Error("Jupiter Build readonly lookup address does not match the serialized transaction");
      }
    }
  }
  if (writableOffset !== (transaction.resolvedWritableAddresses || []).length ||
      readonlyOffset !== (transaction.resolvedReadonlyAddresses || []).length) {
    throw new Error("Jupiter Build and serialized transaction resolved lookup address counts differ");
  }

  return Object.freeze({
    verified: true,
    instructionCount: buildInstructions.length,
    accountCount: expectedKeys.size,
    lookupTableCount: lookups.length,
    verification: "build-to-unsigned-transaction-structural-parity",
    semanticInstructionVerification: false,
    cpiVerification: false
  });
}


const JUPITER_V6_ROUTE_DISCRIMINATORS = Object.freeze({
  route: "e517cb977ae3ad2a",
  sharedAccountsRoute: "c1209b3341d69c81"
});
const JUPITER_V6_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const JUPITER_V6_TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const JUPITER_V6_SYSTEM_PROGRAM = "11111111111111111111111111111111";
const SOLANA_STAKE_PROGRAM = "Stake11111111111111111111111111111111111111";
const SOLANA_VOTE_PROGRAM = "Vote111111111111111111111111111111111111111";
const SOLANA_COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";

function readV6U8(bytes, cursor) {
  if (cursor.offset >= bytes.length) throw new Error("Jupiter V6 route instruction is truncated");
  return bytes[cursor.offset++];
}
function readV6U16(bytes, cursor) {
  if (cursor.offset + 2 > bytes.length) throw new Error("Jupiter V6 route instruction is truncated");
  const value = bytes[cursor.offset] | (bytes[cursor.offset + 1] << 8);
  cursor.offset += 2;
  return value;
}
function readV6U32(bytes, cursor) {
  if (cursor.offset + 4 > bytes.length) throw new Error("Jupiter V6 route instruction is truncated");
  const value = bytes[cursor.offset] + bytes[cursor.offset + 1] * 256 +
    bytes[cursor.offset + 2] * 65536 + bytes[cursor.offset + 3] * 16777216;
  cursor.offset += 4;
  return value;
}
function readV6U64(bytes, cursor) {
  if (cursor.offset + 8 > bytes.length) throw new Error("Jupiter V6 route instruction is truncated");
  let value = 0n;
  for (let i = 7; i >= 0; i--) value = (value << 8n) | BigInt(bytes[cursor.offset + i]);
  cursor.offset += 8;
  return value;
}
function readV6Bool(bytes, cursor) {
  const value = readV6U8(bytes, cursor);
  if (value !== 0 && value !== 1) throw new Error("Jupiter V6 route instruction contains an invalid boolean");
}
function skipV6SwapVariant(bytes, cursor, variant) {
  const readSide = () => {
    const side = readV6U8(bytes, cursor);
    if (side !== 0 && side !== 1) throw new Error("Jupiter V6 route instruction contains an invalid side enum");
  };
  if ([8, 17, 18, 21, 23, 58, 60, 61].includes(variant)) {
    readV6Bool(bytes, cursor);
  } else if ([12, 15, 16, 24, 27, 28, 39].includes(variant)) {
    readSide();
  } else if (variant === 29) {
    readV6U64(bytes, cursor); readV6U64(bytes, cursor);
  } else if (variant === 33 || variant === 41) {
    readV6U32(bytes, cursor);
  } else if (variant === 42) {
    readV6U8(bytes, cursor); readV6Bool(bytes, cursor); readV6Bool(bytes, cursor);
  } else if (variant === 43) {
    readV6U8(bytes, cursor); readV6U8(bytes, cursor);
    readV6U32(bytes, cursor); readV6U32(bytes, cursor);
  } else if (variant === 44 || variant === 45) {
    readV6U8(bytes, cursor); readV6U32(bytes, cursor);
  } else if (variant === 47) {
    readV6Bool(bytes, cursor);
    const option = readV6U8(bytes, cursor);
    if (option > 1) throw new Error("Jupiter V6 route instruction has invalid remaining-account option");
    if (option === 1) {
      const count = readV6U32(bytes, cursor);
      if (count > 64) throw new Error("Jupiter V6 route instruction has too many remaining-account slices");
      for (let i = 0; i < count; i++) {
        const accountType = readV6U8(bytes, cursor);
        const length = readV6U8(bytes, cursor);
        if (accountType > 1 || length === 0) {
          throw new Error("Jupiter V6 route instruction has malformed remaining-account slice");
        }
      }
    }
  } else if (![0,1,2,3,4,5,6,7,9,10,11,13,14,19,20,22,25,26,30,31,32,34,35,36,37,38,40,46,48,49,50,51,52,53,54,55,56,57,59].includes(variant)) {
    throw new Error("Jupiter V6 route instruction uses an unknown swap enum variant");
  }
}
function assertV6AccountMeta(meta, name, { signer = false, writable = false, pubkey } = {}) {
  if (!meta || meta.isSigner !== signer || meta.isWritable !== writable ||
      (pubkey && meta.pubkey !== pubkey)) {
    throw new Error("Jupiter V6 route account role mismatch: " + name);
  }
}
function validateJupiterV6RouteAccounts(instruction, name, expected) {
  const accounts = instruction.accounts;
  if (name === "route") {
    if (accounts.length !== 7) throw new Error("Jupiter V6 route account count is unsupported");
    if (![JUPITER_V6_TOKEN_PROGRAM, JUPITER_V6_TOKEN_2022_PROGRAM].includes(accounts[0].pubkey)) {
      throw new Error("Jupiter V6 route token program is unsupported");
    }
    assertV6AccountMeta(accounts[0], "tokenProgram");
    assertV6AccountMeta(accounts[1], "userTransferAuthority", { signer: true, pubkey: expected.taker });
    assertV6AccountMeta(accounts[2], "userSourceTokenAccount", { writable: true });
    assertV6AccountMeta(accounts[3], "userDestinationTokenAccount", { writable: true });
    assertV6AccountMeta(accounts[4], "destinationTokenAccount", { writable: true });
    assertV6AccountMeta(accounts[5], "destinationMint", { pubkey: expected.outputMint });
    assertV6AccountMeta(accounts[6], "platformFeeAccount", { writable: true });
    if (accounts[2].pubkey === accounts[3].pubkey) {
      throw new Error("Jupiter V6 route source and destination token accounts alias");
    }
    return Object.freeze({
      transferAuthority: accounts[1].pubkey,
      sourceTokenAccount: accounts[2].pubkey,
      destinationTokenAccount: accounts[3].pubkey,
      destinationMint: accounts[5].pubkey
    });
  }
  if (accounts.length !== 11) throw new Error("Jupiter V6 shared route account count is unsupported");
  if (![JUPITER_V6_TOKEN_PROGRAM, JUPITER_V6_TOKEN_2022_PROGRAM].includes(accounts[0].pubkey)) {
    throw new Error("Jupiter V6 shared route token program is unsupported");
  }
  assertV6AccountMeta(accounts[0], "tokenProgram");
  assertV6AccountMeta(accounts[1], "programAuthority");
  assertV6AccountMeta(accounts[2], "userTransferAuthority", { signer: true, pubkey: expected.taker });
  for (const [index, name] of [[3,"sourceTokenAccount"],[4,"programSourceTokenAccount"],
    [5,"programDestinationTokenAccount"],[6,"destinationTokenAccount"],[9,"platformFeeAccount"]]) {
    assertV6AccountMeta(accounts[index], name, { writable: true });
  }
  assertV6AccountMeta(accounts[7], "sourceMint", { pubkey: expected.inputMint });
  assertV6AccountMeta(accounts[8], "destinationMint", { pubkey: expected.outputMint });
  if (![JUPITER_V6_TOKEN_2022_PROGRAM, JUPITER_V6_SYSTEM_PROGRAM].includes(accounts[10].pubkey)) {
    throw new Error("Jupiter V6 shared route Token-2022 program slot is unsupported");
  }
  assertV6AccountMeta(accounts[10], "token2022Program");
  if (new Set([accounts[3].pubkey, accounts[4].pubkey, accounts[5].pubkey, accounts[6].pubkey]).size !== 4) {
    throw new Error("Jupiter V6 shared route token accounts alias");
  }
  return Object.freeze({
    transferAuthority: accounts[2].pubkey,
    sourceTokenAccount: accounts[3].pubkey,
    destinationTokenAccount: accounts[6].pubkey,
    sourceMint: accounts[7].pubkey,
    destinationMint: accounts[8].pubkey
  });
}

/**
 * Decodes only Jupiter V6 exact-in route / sharedAccountsRoute instructions
 * using the version-pinned public IDL. CPI programs and route execution are
 * not verified by this decoder.
 */
export function decodeJupiterV6ExactInInstruction(instruction, expected = {}) {
  if (!instruction || instruction.programId !== "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4" ||
      typeof instruction.data !== "string" || instruction.data.length > 16384 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(instruction.data) ||
      !Array.isArray(instruction.accounts) || instruction.accounts.length > 256 ||
      !Array.from(instruction.accounts).every(account =>
        account && typeof account === "object" &&
        isCanonicalPublicKey(account.pubkey) &&
        typeof account.isSigner === "boolean" &&
        typeof account.isWritable === "boolean") ||
      !isCanonicalPublicKey(expected.inputMint) ||
      !isCanonicalPublicKey(expected.outputMint) ||
      !isCanonicalPublicKey(expected.taker) ||
      !isU64DecimalString(expected.amount) ||
      !isU64DecimalString(expected.outAmount) ||
      !Number.isInteger(expected.slippageBps) || expected.slippageBps < 0 ||
      expected.slippageBps > 10000) {
    throw new Error("Jupiter V6 swap instruction or expected quote context is invalid");
  }
  const decoded = atob(instruction.data);
  if (btoa(decoded) !== instruction.data) {
    throw new Error("Jupiter V6 swap instruction data is non-canonical");
  }
  const bytes = Uint8Array.from(decoded, char => char.charCodeAt(0));
  if (bytes.length < 8) throw new Error("Jupiter V6 route instruction discriminator is truncated");
  const discriminator = Array.from(bytes.slice(0, 8), byte => byte.toString(16).padStart(2, "0")).join("");
  const name = Object.keys(JUPITER_V6_ROUTE_DISCRIMINATORS)
    .find(key => JUPITER_V6_ROUTE_DISCRIMINATORS[key] === discriminator);
  if (!name) throw new Error("Jupiter V6 swap instruction is not an allowed exact-in route variant");
  const cursor = { offset: 8 };
  if (name === "sharedAccountsRoute") readV6U8(bytes, cursor); // authority PDA seed
  const routeCount = readV6U32(bytes, cursor);
  if (routeCount !== 1) {
    throw new Error("Jupiter V6 route decoder currently permits exactly one top-level swap step");
  }
  const swapVariant = readV6U8(bytes, cursor);
  skipV6SwapVariant(bytes, cursor, swapVariant);
  const percent = readV6U8(bytes, cursor);
  const inputIndex = readV6U8(bytes, cursor);
  const outputIndex = readV6U8(bytes, cursor);
  if (percent !== 100 || inputIndex !== 0 || outputIndex !== 1) {
    throw new Error("Jupiter V6 route topology is outside the supported single-hop policy");
  }
  const inAmount = readV6U64(bytes, cursor);
  const quotedOutAmount = readV6U64(bytes, cursor);
  const slippageBps = readV6U16(bytes, cursor);
  const platformFeeBps = readV6U8(bytes, cursor);
  if (cursor.offset !== bytes.length || platformFeeBps !== 0) {
    throw new Error("Jupiter V6 route instruction has trailing data or unsupported platform fees");
  }
  if (inAmount !== BigInt(expected.amount) ||
      quotedOutAmount !== BigInt(expected.outAmount) ||
      slippageBps !== expected.slippageBps) {
    throw new Error("Jupiter V6 route instruction amounts or slippage do not match the validated quote");
  }
  const accountEvidence = validateJupiterV6RouteAccounts(instruction, name, expected);
  return Object.freeze({
    instructionName: name,
    swapVariant,
    routePlan: Object.freeze([{ swapVariant, percent, inputIndex, outputIndex }]),
    inAmount: inAmount.toString(),
    quotedOutAmount: quotedOutAmount.toString(),
    slippageBps,
    platformFeeBps,
    ...accountEvidence,
    semanticInstructionVerification: false,
    cpiVerification: false
  });
}

function readShortVector(bytes, offset) {
  let value = 0, shift = 0, cursor = offset;
  for (let i = 0; i < 3; i++) {
    if (cursor >= bytes.length) throw new Error("Jupiter transaction is truncated");
    const byte = bytes[cursor++];
    const digit = byte & 0x7f;
    if (i === 2 && (digit > 3 || (byte & 0x80) !== 0)) {
      throw new Error("Jupiter transaction compact length exceeds u16");
    }
    value += digit * (2 ** shift);
    if ((byte & 0x80) === 0) {
      if (i > 0 && digit === 0) {
        throw new Error("Jupiter transaction compact length is non-canonical");
      }
      return { value, offset: cursor };
    }
    shift += 7;
  }
  throw new Error("Jupiter transaction has an invalid compact length");
}

function validateUnsignedJupiterV1(bytes, expectedSigner) {
  // Solana v1 uses fixed-width counts, inline addresses, config values after
  // the address vector, split instruction headers/payloads, and tail signatures.
  // It has no Address Lookup Tables.
  if (bytes.length > 4096) {
    throw new Error("V1 Jupiter transaction exceeds the 4,096-byte size limit");
  }
  let cursor = 1;
  if (cursor + 3 + 4 + 32 + 2 > bytes.length) {
    throw new Error("V1 Jupiter transaction message is truncated");
  }
  const requiredSignatures = bytes[cursor++];
  const readonlySigned = bytes[cursor++];
  const readonlyUnsigned = bytes[cursor++];
  // The pinned bot wallet is the sole signer and must be writable as fee payer.
  if (requiredSignatures !== 1 || readonlySigned !== 0) {
    throw new Error("V1 Jupiter transaction signer header is inconsistent");
  }
  const configMask = (bytes[cursor] | (bytes[cursor + 1] << 8) |
    (bytes[cursor + 2] << 16) | (bytes[cursor + 3] << 24)) >>> 0;
  cursor += 4;
  if ((configMask & ~0x1f) !== 0 ||
      ((configMask & 0x3) !== 0 && (configMask & 0x3) !== 0x3)) {
    throw new Error("V1 Jupiter transaction config mask is unsupported");
  }
  // V1 transactions must explicitly request non-zero compute and loaded-data
  // budgets. Missing fields default to zero and cannot execute successfully.
  if ((configMask & 0x0c) !== 0x0c) {
    throw new Error("V1 transaction must explicitly set compute and loaded-data limits");
  }
  const recentBlockhash = encodeBase58(bytes.slice(cursor, cursor + 32));
  cursor += 32;
  const instructionCount = bytes[cursor++];
  const addressCount = bytes[cursor++];
  if (instructionCount < 1 || instructionCount > 64 ||
      addressCount < requiredSignatures || addressCount > 64 ||
      readonlyUnsigned > addressCount - requiredSignatures) {
    throw new Error("V1 Jupiter transaction instruction or address count is invalid");
  }
  const addressesStart = cursor;
  if (cursor + addressCount * 32 > bytes.length) {
    throw new Error("V1 Jupiter transaction addresses are truncated");
  }
  const expectedBytes = decodeBase58(expectedSigner);
  if (expectedBytes.length !== 32 ||
      bytes.slice(addressesStart, addressesStart + 32).some((byte, i) => byte !== expectedBytes[i])) {
    throw new Error("Jupiter transaction is not pinned to the expected bot wallet");
  }
  const uniqueAddresses = new Set();
  for (let i = 0; i < addressCount; i++) {
    const start = addressesStart + i * 32;
    const key = Array.from(bytes.subarray(start, start + 32), byte => byte.toString(16).padStart(2, "0")).join("");
    if (uniqueAddresses.has(key)) {
      throw new Error("V1 Jupiter transaction contains duplicate account addresses");
    }
    uniqueAddresses.add(key);
  }
  cursor += addressCount * 32;
  const configBytes = ((configMask & 0x3) ? 8 : 0) +
    ((configMask & 0x4) ? 4 : 0) +
    ((configMask & 0x8) ? 4 : 0) +
    ((configMask & 0x10) ? 4 : 0);
  if (cursor + configBytes > bytes.length) {
    throw new Error("V1 Jupiter transaction config values are truncated");
  }
  // Config values are encoded in ascending bit order: priority fee (u64),
  // compute-unit limit (u32), loaded-account data limit (u32), heap size (u32).
  let configOffset = cursor;
  const priorityFeeLamports = (configMask & 0x3) !== 0
    ? new DataView(bytes.buffer, bytes.byteOffset + configOffset, 8).getBigUint64(0, true)
    : 0n;
  if ((configMask & 0x3) !== 0) configOffset += 8;
  const computeUnitLimit = (configMask & 0x4) !== 0
    ? (bytes[configOffset] | (bytes[configOffset + 1] << 8) |
      (bytes[configOffset + 2] << 16) | (bytes[configOffset + 3] << 24)) >>> 0
    : null;
  if (computeUnitLimit !== null) configOffset += 4;
  const loadedAccountsDataSizeLimit = (configMask & 0x8) !== 0
    ? (bytes[configOffset] | (bytes[configOffset + 1] << 8) |
      (bytes[configOffset + 2] << 16) | (bytes[configOffset + 3] << 24)) >>> 0
    : null;
  if (loadedAccountsDataSizeLimit !== null) configOffset += 4;
  const heapSize = (configMask & 0x10) !== 0
    ? (bytes[configOffset] | (bytes[configOffset + 1] << 8) |
      (bytes[configOffset + 2] << 16) | (bytes[configOffset + 3] << 24)) >>> 0
    : null;
  if (computeUnitLimit < 1 || computeUnitLimit > 1400000) {
    throw new Error("V1 transaction compute-unit limit is outside the supported range");
  }
  if (loadedAccountsDataSizeLimit < 1 || loadedAccountsDataSizeLimit > 64 * 1024 * 1024) {
    throw new Error("V1 transaction loaded-data limit is outside the supported range");
  }
  // Solana requires a 1 KiB multiple in the inclusive 32–256 KiB range.
  if ((configMask & 0x10) !== 0) {
    const heapSize = (bytes[configOffset] |
      (bytes[configOffset + 1] << 8) |
      (bytes[configOffset + 2] << 16) |
      (bytes[configOffset + 3] << 24)) >>> 0;
    if (heapSize < 32768 || heapSize > 262144 || heapSize % 1024 !== 0) {
      throw new Error("V1 Jupiter transaction heap size is outside the valid range");
    }
  }
  cursor += configBytes;
  const headers = [];
  for (let i = 0; i < instructionCount; i++) {
    if (cursor + 4 > bytes.length) {
      throw new Error("V1 Jupiter instruction headers are truncated");
    }
    const programIdIndex = bytes[cursor++];
    const accountCount = bytes[cursor++];
    const dataLength = bytes[cursor] | (bytes[cursor + 1] << 8);
    cursor += 2;
    if (programIdIndex === 0 || programIdIndex >= addressCount ||
        accountCount > addressCount || dataLength > 4096) {
      throw new Error("V1 Jupiter instruction header is invalid");
    }
    headers.push({ programIdIndex, accountCount, dataLength });
  }
  const compiledInstructions = [];
  for (const header of headers) {
    if (cursor + header.accountCount + header.dataLength > bytes.length) {
      throw new Error("V1 Jupiter instruction payload is truncated");
    }
    const accountIndexes = [];
    for (let i = 0; i < header.accountCount; i++) {
      const accountIndex = bytes[cursor++];
      if (accountIndex >= addressCount) {
        throw new Error("V1 Jupiter instruction account index is invalid");
      }
      accountIndexes.push(accountIndex);
    }
    const data = bytes.slice(cursor, cursor + header.dataLength);
    cursor += header.dataLength;
    compiledInstructions.push(Object.freeze({
      programIdIndex: header.programIdIndex,
      accountIndexes: Object.freeze(accountIndexes),
      dataBase64: btoa(String.fromCharCode(...data))
    }));
  }
  const signaturesLength = requiredSignatures * 64;
  if (cursor + signaturesLength !== bytes.length) {
    throw new Error("V1 Jupiter transaction signature section or trailing bytes are invalid");
  }
  for (let i = cursor; i < bytes.length; i++) {
    if (bytes[i] !== 0) throw new Error("Jupiter order transaction must be unsigned");
  }
  const staticAccountKeys = Array.from({ length: addressCount }, (_, i) =>
    encodeBase58(bytes.slice(addressesStart + i * 32, addressesStart + (i + 1) * 32))
  );
  return {
    signatureCount: requiredSignatures,
    requiredSignatures,
    readonlySigned,
    readonlyUnsigned,
    staticAccountCount: addressCount,
    staticAccountKeys: Object.freeze(staticAccountKeys),
    recentBlockhash,
    instructionCount,
    compiledInstructions: Object.freeze(compiledInstructions),
    addressLookupCount: 0,
    addressLookups: Object.freeze([]),
    messageVersion: 1,
    transactionConfig: Object.freeze({
      priorityFeeLamports: priorityFeeLamports.toString(),
      computeUnitLimit,
      loadedAccountsDataSizeLimit,
      heapSize
    }),
    semanticInstructionVerification: false
  };
}

export function validateUnsignedJupiterTransaction(encoded, expectedSigner) {
  // Reject oversized transport strings before regex scanning or base64 decoding.
  // A 4,096-byte transaction needs at most 5,464 base64 characters.
  if (typeof encoded !== "string" || encoded.length === 0 || encoded.length > 5464 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    throw new Error("Jupiter transaction is empty or not canonical base64");
  }
  const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  // Bound decoded input before canonicalization; v1 has a larger protocol limit.
  if (bytes.length > 4096) {
    throw new Error("Jupiter transaction exceeds the 4,096-byte size limit");
  }
  if (btoa(String.fromCharCode(...bytes)) !== encoded) {
    throw new Error("Jupiter transaction base64 encoding is non-canonical");
  }
  if (bytes[0] === 0x81) return validateUnsignedJupiterV1(bytes, expectedSigner);
  if (bytes.length > 1232) {
    throw new Error("Legacy/v0 Jupiter transaction exceeds the 1,232-byte size limit");
  }
  const sigHeader = readShortVector(bytes, 0);
  const signatureCount = sigHeader.value;
  if (signatureCount < 1 || signatureCount > 64 ||
      sigHeader.offset + signatureCount * 64 >= bytes.length) {
    throw new Error("Jupiter transaction signature section is invalid");
  }
  const signaturesEnd = sigHeader.offset + signatureCount * 64;
  for (let i = sigHeader.offset; i < signaturesEnd; i++) {
    if (bytes[i] !== 0) throw new Error("Jupiter order transaction must be unsigned");
  }
  const messageStart = signaturesEnd;
  let cursor = messageStart;
  let messageVersion = "legacy";
  if ((bytes[cursor] & 0x80) !== 0) {
    if ((bytes[cursor] & 0x7f) !== 0) throw new Error("Unsupported Jupiter transaction message version");
    messageVersion = 0;
    cursor++;
  }
  if (cursor + 3 > bytes.length) throw new Error("Jupiter transaction message is truncated");
  const requiredSignatures = bytes[cursor++];
  const readonlySigned = bytes[cursor++];
  const readonlyUnsigned = bytes[cursor++];
  // The coordinator pins exactly one signer: the dedicated bot wallet.
  // Additional required signers are outside the reviewed authorization model.
  // The pinned bot wallet is the sole signer and must be writable as fee payer.
  if (requiredSignatures !== 1 || requiredSignatures !== signatureCount ||
      readonlySigned !== 0) {
    throw new Error("Jupiter transaction signer header is inconsistent");
  }
  const keysHeader = readShortVector(bytes, cursor);
  const keyCount = keysHeader.value;
  cursor = keysHeader.offset;
  if (keyCount < requiredSignatures || keyCount > 256 ||
      readonlyUnsigned > keyCount - requiredSignatures ||
      readonlySigned + readonlyUnsigned > keyCount ||
      cursor + keyCount * 32 + 32 > bytes.length) {
    throw new Error("Jupiter transaction account keys or blockhash are invalid");
  }
  const signerBytes = bytes.slice(cursor, cursor + 32);
  const expectedBytes = decodeBase58(expectedSigner);
  if (expectedBytes.length !== 32 || signerBytes.some((byte, i) => byte !== expectedBytes[i])) {
    throw new Error("Jupiter transaction is not pinned to the expected bot wallet");
  }
  // Solana message account keys must be unique; reject ambiguous static-key layouts.
  const uniqueKeys = new Set();
  const staticAccountKeys = [];
  for (let i = 0; i < keyCount; i++) {
    const start = cursor + i * 32;
    const keyBytes = bytes.slice(start, start + 32);
    const key = Array.from(keyBytes, byte => byte.toString(16).padStart(2, "0")).join("");
    if (uniqueKeys.has(key)) {
      throw new Error("Jupiter transaction contains duplicate static account keys");
    }
    uniqueKeys.add(key);
    staticAccountKeys.push(encodeBase58(keyBytes));
  }
  cursor += keyCount * 32;
  const recentBlockhash = encodeBase58(bytes.slice(cursor, cursor + 32));
  cursor += 32;
  const instructionHeader = readShortVector(bytes, cursor);
  const instructionCount = instructionHeader.value;
  cursor = instructionHeader.offset;
  const instructionAccountIndexes = [];
  const compiledInstructions = [];
  if (instructionCount < 1 || instructionCount > 256) {
    throw new Error("Jupiter transaction has no instructions or an invalid instruction count");
  }
  for (let i = 0; i < instructionCount; i++) {
    if (cursor >= bytes.length) throw new Error("Jupiter instruction is truncated");
    const programIdIndex = bytes[cursor++];
    // Account zero is the writable fee payer, never an executable program account.
    if (programIdIndex === 0 || programIdIndex >= keyCount) {
      throw new Error("Jupiter instruction program index is invalid");
    }
    const accountHeader = readShortVector(bytes, cursor);
    cursor = accountHeader.offset;
    if (accountHeader.value > 256 || cursor + accountHeader.value > bytes.length) {
      throw new Error("Jupiter instruction account list is invalid");
    }
    const accountIndexes = [];
    for (let j = 0; j < accountHeader.value; j++) {
      const accountIndex = bytes[cursor++];
      instructionAccountIndexes.push(accountIndex);
      accountIndexes.push(accountIndex);
    }
    const dataHeader = readShortVector(bytes, cursor);
    cursor = dataHeader.offset;
    if (dataHeader.value > 1232 || cursor + dataHeader.value > bytes.length) {
      throw new Error("Jupiter instruction data is invalid");
    }
    const data = bytes.slice(cursor, cursor + dataHeader.value);
    cursor += dataHeader.value;
    compiledInstructions.push(Object.freeze({
      programIdIndex,
      accountIndexes: Object.freeze(accountIndexes),
      dataBase64: btoa(String.fromCharCode(...data))
    }));
  }
  let addressLookupCount = 0;
  let loadedAddressCount = 0;
  const addressLookups = [];
  if (messageVersion === 0) {
    const lookupHeader = readShortVector(bytes, cursor);
    addressLookupCount = lookupHeader.value;
    cursor = lookupHeader.offset;
    if (lookupHeader.value > 64) throw new Error("Jupiter address lookup count is invalid");
    for (let i = 0; i < lookupHeader.value; i++) {
      if (cursor + 32 > bytes.length) throw new Error("Jupiter address lookup is truncated");
      const tableAddress = encodeBase58(bytes.slice(cursor, cursor + 32));
      cursor += 32;
      const writable = readShortVector(bytes, cursor);
      cursor = writable.offset;
      if (writable.value > 256 || cursor + writable.value > bytes.length) {
        throw new Error("Jupiter writable lookup indexes are truncated or invalid");
      }
      const writableIndexes = Array.from(bytes.slice(cursor, cursor + writable.value));
      loadedAddressCount += writable.value;
      cursor += writable.value;
      const readonly = readShortVector(bytes, cursor);
      cursor = readonly.offset;
      if (readonly.value > 256 || cursor + readonly.value > bytes.length) {
        throw new Error("Jupiter readonly lookup indexes are truncated or invalid");
      }
      const readonlyIndexes = Array.from(bytes.slice(cursor, cursor + readonly.value));
      loadedAddressCount += readonly.value;
      cursor += readonly.value;
      addressLookups.push({ accountKey: tableAddress, writableIndexes, readonlyIndexes });
    }
  }
  // Compiled instruction account indexes address static keys followed by
  // writable and readonly ALT-loaded keys. Validate against the complete key space.
  if (instructionAccountIndexes.some(index => index >= keyCount + loadedAddressCount)) {
    throw new Error("Jupiter instruction account index is invalid");
  }
  if (cursor !== bytes.length) throw new Error("Jupiter transaction contains trailing or unparsed bytes");
  return {
    signatureCount,
    requiredSignatures,
    readonlySigned,
    readonlyUnsigned,
    staticAccountCount: keyCount,
    staticAccountKeys: Object.freeze(staticAccountKeys),
    recentBlockhash,
    instructionCount,
    compiledInstructions: Object.freeze(compiledInstructions),
    addressLookupCount,
    addressLookups,
    messageVersion,
    // Compiled instruction bytes and account roles are evidence only; semantics stay untrusted.
    semanticInstructionVerification: false
  };
}
function positive(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new Error(label + " is missing or invalid");
  return number;
}

const MAX_EXTERNAL_RESPONSE_BYTES = 2 * 1024 * 1024;

async function fetchJson(fetchImpl, url, options = {}) {
  const response = await fetchImpl(url, {
    ...options,
    // Credentials may be embedded in upstream URLs (for example Alchemy's
    // endpoint path). Never follow redirects that could forward them elsewhere.
    redirect: "error",
    signal: options.signal || AbortSignal.timeout(10000)
  });
  if (response?.redirected === true) {
    throw new Error(new URL(url).hostname + " returned a redirected provider response");
  }
  if (!response?.ok) throw new Error(new URL(url).hostname + " returned HTTP " + response?.status);
  return readBoundedJsonResponse(response);
}

/** Fetches and timestamps the quote on the trusted server; caller timestamps are never used. */
export async function fetchTrustedSolUsdQuote(fetchImpl = fetch) {
  const fetchedAt = Date.now();
  const payload = await fetchJson(fetchImpl, COINBASE_SPOT_URL, {
    headers: { Accept: "application/json" }
  });
  const price = positive(payload?.data?.amount, "Coinbase SOL/USD price");
  if (payload?.data?.base !== "SOL" || payload?.data?.currency !== "USD") {
    throw new Error("Coinbase returned an unexpected SOL/USD quote");
  }
  return Object.freeze({
    provider: "Coinbase",
    pair: "SOL/USD",
    price,
    fetchedAt,
    quoteId: "coinbase-sol-usd-" + fetchedAt
  });
}

async function fetchCompleteMintTokenAccounts(mint, fetchImpl, alchemyApiKey) {
  if (typeof alchemyApiKey !== "string" || alchemyApiKey.length < 16) {
    throw new Error("Alchemy API key is required for complete paginated holder verification");
  }
  const endpoint = "https://solana-mainnet.g.alchemy.com/v2/" + encodeURIComponent(alchemyApiKey);
  const limit = 100;
  const accounts = [];
  const seenAccounts = new Set();
  for (let page = 1; page <= 100; page++) {
    const payload = await fetchJson(fetchImpl, endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: page,
        method: "getTokenAccounts",
        params: { mintAddress: mint, page, limit, options: { showZeroBalance: false } }
      })
    });
    if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
        payload.jsonrpc !== "2.0" || payload.id !== page || payload.error ||
        !payload.result || typeof payload.result !== "object" || Array.isArray(payload.result)) {
      throw new Error("Alchemy getTokenAccounts response envelope is invalid");
    }
    const result = payload.result;
    const rows = result?.token_accounts;
    if (!Array.isArray(rows) || rows.length > limit) {
      throw new Error("Alchemy holder page has an invalid response shape");
    }
    if (result.errors !== undefined &&
        (!Array.isArray(result.errors) || result.errors.length > 0)) {
      throw new Error("Alchemy holder page reported invalid or non-empty indexing errors");
    }
    for (const row of rows) {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        throw new Error("Alchemy holder page contains a malformed token-account row");
      }
      const rawAmount = row.amount;
      const accountAddress = row.address ?? row.pubkey;
      if (row.mint !== mint || !isCanonicalPublicKey(row.owner) ||
          !isCanonicalPublicKey(accountAddress) || seenAccounts.has(accountAddress) ||
          !isU64DecimalString(rawAmount) || BigInt(rawAmount) <= 0n) {
        throw new Error("Alchemy holder page contains incomplete, duplicate, or mismatched account data");
      }
      seenAccounts.add(accountAddress);
      accounts.push({ address: accountAddress, owner: row.owner, amount: BigInt(rawAmount) });
    }
    if (rows.length < limit) {
      if (accounts.length === 0) throw new Error("No positive-balance token accounts were found");
      return accounts;
    }
  }
  throw new Error("Holder pagination exceeded the 100-page safety limit");
}

async function fetchTrustedSellRoute(mint, priceUsd, supplyAmount, decimals, fetchImpl, jupiterApiKey) {
  if (typeof jupiterApiKey !== "string" || jupiterApiKey.trim().length < 16) {
    throw new Error("Jupiter API key is required for server-side sell-route verification");
  }
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new Error("Token decimals are unavailable for sell-route verification");
  }
  const priceText = String(priceUsd);
  const match = /^(\d+)(?:\.(\d+))?$/.exec(priceText);
  if (!match) throw new Error("Token USD price format is unsupported for sell-route verification");
  const priceScale = 24;
  const priceScaled = BigInt(match[1] + (match[2] || "").padEnd(priceScale, "0").slice(0, priceScale));
  if (priceScaled <= 0n) throw new Error("Token USD price is invalid for sell-route verification");
  const amount = (3n * (10n ** BigInt(decimals)) * (10n ** BigInt(priceScale))) / priceScaled;
  const maxProbeAmount = supplyAmount / 100n;
  if (amount <= 0n || maxProbeAmount <= 0n || amount > maxProbeAmount) {
    throw new Error("A $3 sell-route build would exceed 1% of token supply or is below token precision");
  }

  // /build returns raw, unsigned instruction components and requires a taker.
  // This is still only an envelope/structure probe: no instruction is signed,
  // submitted, or treated as semantically trusted by this risk check.
  const params = new URLSearchParams({
    inputMint: mint,
    outputMint: SOL_MINT,
    amount: amount.toString(),
    taker: EXPECTED_BOT_WALLET,
    slippageBps: "50",
    platformFeeBps: "0",
    maxAccounts: "64",
    transactionVersion: "0",
    wrapAndUnwrapSol: "true"
  });
  const buildResponse = await fetchJson(fetchImpl, JUPITER_BUILD_URL + "?" + params.toString(), {
    headers: { "x-api-key": jupiterApiKey.trim(), Accept: "application/json" }
  });
  const build = validateJupiterBuildResponse(buildResponse, {
    inputMint: mint,
    outputMint: SOL_MINT,
    amount: amount.toString(),
    slippageBps: 50,
    transactionVersion: 0
  });
  // This sell-route probe only supports the reviewed Jupiter V6 router path.
  // A structurally valid envelope from a different swap program is not a
  // trusted Jupiter route and must fail closed pending a separate review.
  if (build.swapInstruction.programId !== "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4") {
    throw new Error("Jupiter build swap instruction uses an unsupported router program");
  }
  const instructions = [
    ...build.computeBudgetInstructions,
    ...build.setupInstructions,
    build.swapInstruction,
    ...(build.cleanupInstruction ? [build.cleanupInstruction] : []),
    ...build.otherInstructions,
    ...(build.tipInstruction ? [build.tipInstruction] : [])
  ];
  return Object.freeze({
    provider: "Jupiter Swap API V2 Build",
    requestId: null,
    inputAmount: build.inAmount,
    outputLamports: build.outAmount,
    otherAmountThreshold: build.otherAmountThreshold,
    slippageBps: build.slippageBps,
    router: "metis-build",
    routePlanCount: build.routePlan.length,
    instructionCount: instructions.length,
    instructionProgramIds: Object.freeze(instructions.map(item => item.programId)),
    signatureCount: null,
    staticAccountCount: null,
    messageVersion: build.transactionVersion,
    semanticInstructionVerification: false,
    cpiVerification: false,
    routeVerification: "build-envelope-only"
  });
}

const ADDRESS_LOOKUP_TABLE_PROGRAM_ID = "AddressLookupTab1e1111111111111111111111111";
const ALT_DEACTIVATION_SLOT_NEVER = 18446744073709551615n;

/**
 * Resolves v0 lookup descriptors against finalized mainnet account state.
 * Any missing, malformed, foreign-owned, deactivated, or not-yet-warmed table
 * fails closed. This establishes address resolution only, not instruction safety.
 */
export async function resolveJupiterAddressLookupTables(lookups, fetchImpl = fetch) {
  if (!Array.isArray(lookups) || lookups.length === 0 || lookups.length > 64) {
    throw new Error("Jupiter address lookup descriptors are missing or invalid");
  }
  const keys = Array.from(lookups, item => item?.accountKey);
  if (keys.some(key => typeof key !== "string" || decodeBase58(key).length !== 32) ||
      new Set(keys).size !== keys.length) {
    throw new Error("Jupiter address lookup table keys are invalid or duplicated");
  }
  for (const table of lookups) {
    if (!Array.isArray(table?.writableIndexes) || !Array.isArray(table?.readonlyIndexes)) {
      throw new Error("Jupiter address lookup indexes are malformed");
    }
    const indexes = [...table.writableIndexes, ...table.readonlyIndexes];
    if (indexes.length > 256 ||
        indexes.some(index => !Number.isInteger(index) || index < 0 || index > 255) ||
        new Set(indexes).size !== indexes.length) {
      throw new Error("Jupiter address lookup indexes are invalid or duplicated");
    }
  }
  const result = await rpc(fetchImpl, "getMultipleAccounts", [
    keys, { commitment: "finalized", encoding: "base64" }
  ]);
  const contextSlot = result?.context?.slot;
  const accounts = result?.value;
  if (!Number.isSafeInteger(contextSlot) || contextSlot < 1 ||
      !Array.isArray(accounts) || accounts.length !== lookups.length) {
    throw new Error("Address lookup RPC response context or account count is invalid");
  }
  const resolved = [];
  for (let i = 0; i < lookups.length; i++) {
    const account = accounts[i];
    if (!account || typeof account !== "object" || Array.isArray(account) ||
        account.owner !== ADDRESS_LOOKUP_TABLE_PROGRAM_ID || account.executable !== false ||
        !Number.isSafeInteger(account.lamports) || account.lamports <= 0 ||
        !Array.isArray(account.data) || account.data.length !== 2 ||
        typeof account.data[0] !== "string" || account.data[1] !== "base64") {
      throw new Error("Address lookup table is missing, malformed, or owned by an unexpected program");
    }
    // Bound encoded account data before base64 decoding to cap RPC-controlled memory use.
    const maxLookupTableBase64Length = 4 * Math.ceil((56 + 256 * 32) / 3);
    if (account.data[0].length > maxLookupTableBase64Length) {
      throw new Error("Address lookup table account data exceeds the maximum encoded size");
    }
    const decodedLookupData = atob(account.data[0]);
    if (btoa(decodedLookupData) !== account.data[0]) {
      throw new Error("Address lookup table account data is not canonical base64");
    }
    const data = Uint8Array.from(decodedLookupData, char => char.charCodeAt(0));
    if (data.length < 56 || (data.length - 56) % 32 !== 0 ||
        data.length > 56 + 256 * 32) {
      throw new Error("Address lookup table account data length is invalid");
    }
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (view.getUint32(0, true) !== 1) {
      throw new Error("Address lookup table account state is not initialized");
    }
    const deactivationSlot = view.getBigUint64(4, true);
    const lastExtendedSlot = view.getBigUint64(12, true);
    const lastExtendedStartIndex = data[20];
    const authorityOption = data[21];
    if (authorityOption > 1 || data[54] !== 0 || data[55] !== 0 ||
        (authorityOption === 0 && data.subarray(22, 54).some(byte => byte !== 0)) ||
        lastExtendedStartIndex > (data.length - 56) / 32) {
      throw new Error("Address lookup table metadata is invalid");
    }
    if (deactivationSlot !== ALT_DEACTIVATION_SLOT_NEVER) {
      throw new Error("Deactivated address lookup tables are not trusted");
    }
    if (lastExtendedSlot > BigInt(contextSlot)) {
      throw new Error("Address lookup table extension slot is ahead of RPC context");
    }
    const addresses = [];
    for (let offset = 56; offset < data.length; offset += 32) {
      addresses.push(encodeBase58(data.slice(offset, offset + 32)));
    }
    const table = lookups[i];
    const allIndexes = [...table.writableIndexes, ...table.readonlyIndexes];
    if (allIndexes.some(index => index >= addresses.length)) {
      throw new Error("Address lookup table index is outside the resolved address range");
    }
    const usableCount = lastExtendedSlot === BigInt(contextSlot)
      ? lastExtendedStartIndex
      : addresses.length;
    if (allIndexes.some(index => index >= usableCount)) {
      throw new Error("Address lookup table contains an address that is not warmed up");
    }
    resolved.push({
      accountKey: table.accountKey,
      writable: table.writableIndexes.map(index => addresses[index]),
      readonly: table.readonlyIndexes.map(index => addresses[index])
    });
  }
  // Solana compiles loaded account keys as all writable addresses first,
  // followed by all readonly addresses, preserving table order within each set.
  const writableAddresses = resolved.flatMap(table => table.writable);
  const readonlyAddresses = resolved.flatMap(table => table.readonly);
  if (writableAddresses.length + readonlyAddresses.length > 256) {
    throw new Error("Jupiter address lookup resolution exceeds the 256-account message key limit");
  }
  // A compiled message has one canonical account-key index per address.
  // Reject duplicate ALT-loaded keys instead of accepting ambiguous layouts.
  const loadedAddresses = [...writableAddresses, ...readonlyAddresses];
  if (new Set(loadedAddresses).size !== loadedAddresses.length) {
    throw new Error("Address lookup tables resolve duplicate account addresses");
  }
  return Object.freeze({
    contextSlot,
    writableAddresses: Object.freeze(writableAddresses),
    readonlyAddresses: Object.freeze(readonlyAddresses),
    tables: Object.freeze(resolved.map(table => Object.freeze({
      ...table,
      writable: Object.freeze(table.writable),
      readonly: Object.freeze(table.readonly)
    })))
  });
}

function attachResolvedInstructionEvidence(parsed, writableAddresses, readonlyAddresses) {
  const allAccountKeys = [
    ...parsed.staticAccountKeys,
    ...writableAddresses,
    ...readonlyAddresses
  ];
  if (allAccountKeys.length !== parsed.staticAccountCount + writableAddresses.length + readonlyAddresses.length ||
      allAccountKeys.length > 256 || new Set(allAccountKeys).size !== allAccountKeys.length) {
    throw new Error("Resolved Jupiter transaction account-key layout is ambiguous");
  }
  const accountMetas = allAccountKeys.map((pubkey, index) => {
    let isSigner = false;
    let isWritable = false;
    let source = "static";
    if (index < parsed.staticAccountCount) {
      isSigner = index < parsed.requiredSignatures;
      isWritable = index < parsed.requiredSignatures
        ? index < parsed.requiredSignatures - parsed.readonlySigned
        : index < parsed.staticAccountCount - parsed.readonlyUnsigned;
    } else if (index < parsed.staticAccountCount + writableAddresses.length) {
      isWritable = true;
      source = "lookup-writable";
    } else {
      source = "lookup-readonly";
    }
    return Object.freeze({ index, pubkey, isSigner, isWritable, source });
  });
  const compiledInstructions = parsed.compiledInstructions.map((instruction, instructionIndex) => {
    const program = accountMetas[instruction.programIdIndex];
    if (!program) throw new Error("Jupiter instruction program index is outside the resolved account-key layout");
    if (program.isSigner || program.isWritable) {
      throw new Error("Jupiter instruction program account must be readonly and nonsigner");
    }
    const accounts = instruction.accountIndexes.map(index => {
      const meta = accountMetas[index];
      if (!meta) throw new Error("Jupiter instruction account index is outside the resolved account-key layout");
      return meta;
    });
    return Object.freeze({
      instructionIndex,
      programIdIndex: instruction.programIdIndex,
      programId: program.pubkey,
      accounts: Object.freeze(accounts),
      dataBase64: instruction.dataBase64
    });
  });
  return Object.freeze({
    ...parsed,
    resolvedWritableAddresses: Object.freeze([...writableAddresses]),
    resolvedReadonlyAddresses: Object.freeze([...readonlyAddresses]),
    resolvedAccountMetas: Object.freeze(accountMetas),
    resolvedAccountKeys: Object.freeze(allAccountKeys),
    compiledInstructions: Object.freeze(compiledInstructions),
    semanticInstructionVerification: false
  });
}

/**
 * Validates the unsigned message and resolves every v0 ALT against finalized
 * RPC state. The result remains structurally trusted only; instruction
 * semantics are deliberately never promoted by address resolution alone.
 */
export async function validateAndResolveUnsignedJupiterTransaction(
  encoded, expectedSigner, fetchImpl = fetch
) {
  const parsed = validateUnsignedJupiterTransaction(encoded, expectedSigner);
  if (parsed.addressLookupCount === 0) {
    return Object.freeze({
      ...attachResolvedInstructionEvidence(parsed, [], []),
      lookupTableResolution: "not-required"
    });
  }
  if (!Array.isArray(parsed.addressLookups) ||
      parsed.addressLookups.length !== parsed.addressLookupCount) {
    throw new Error("Jupiter address lookup descriptors are incomplete");
  }
  const selectedLookupAddressCount = parsed.addressLookups.reduce((sum, table) =>
    sum + table.writableIndexes.length + table.readonlyIndexes.length, 0);
  if (parsed.staticAccountCount + selectedLookupAddressCount > 256) {
    throw new Error("Jupiter transaction exceeds the 256-account message key limit");
  }
  const resolution = await resolveJupiterAddressLookupTables(parsed.addressLookups, fetchImpl);
  const allMessageKeys = [...parsed.staticAccountKeys, ...resolution.writableAddresses, ...resolution.readonlyAddresses];
  if (new Set(allMessageKeys).size !== allMessageKeys.length) {
    throw new Error("Jupiter address lookup tables duplicate a static transaction account key");
  }
  return Object.freeze({
    ...attachResolvedInstructionEvidence(parsed, resolution.writableAddresses, resolution.readonlyAddresses),
    lookupTableResolution: "finalized-resolved",
    lookupContextSlot: resolution.contextSlot
  });
}

async function rpc(fetchImpl, method, params) {
  const payload = await fetchJson(fetchImpl, DEVNET_OR_MAINNET_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    redirect: "error",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  });
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      payload.jsonrpc !== "2.0" || payload.id !== 1 ||
      payload.error || !Object.prototype.hasOwnProperty.call(payload, "result")) {
    throw new Error(method + " RPC response envelope or result is invalid");
  }
  return payload.result;
}

/**
 * Fetches one bounded finalized legacy SPL Token census and pins the mint
 * account and supply reads to the census slot. minContextSlot is only a lower
 * bound; the parser therefore still requires exact equality of all 3 slots.
 * Oversized, unsupported, incomplete, or slot-advanced responses fail closed.
 */
export async function fetchFinalizedHolderCensusSnapshot(mint, fetchImpl = fetch) {
  if (!isCanonicalPublicKey(mint) || mint === SOL_MINT) {
    throw new Error("Finalized holder census requires a canonical non-SOL mint");
  }
  const programAccountsResult = await rpc(fetchImpl, "getProgramAccounts", [
    TOKEN_PROGRAM_ID,
    {
      commitment: "finalized",
      encoding: "base64",
      withContext: true,
      filters: [{ memcmp: { offset: 0, bytes: mint } }]
    }
  ]);
  const censusSlot = programAccountsResult?.context?.slot;
  if (!Number.isSafeInteger(censusSlot) || censusSlot < 1) {
    throw new Error("Finalized holder census RPC context slot is unavailable");
  }
  const [mintAccountResult, tokenSupplyResult] = await Promise.all([
    rpc(fetchImpl, "getAccountInfo", [
      mint, { commitment: "finalized", encoding: "base64", minContextSlot: censusSlot }
    ]),
    rpc(fetchImpl, "getTokenSupply", [
      mint, { commitment: "finalized", minContextSlot: censusSlot }
    ])
  ]);
  return validateFinalizedHolderCensusSnapshot({
    mint,
    tokenProgramId: TOKEN_PROGRAM_ID,
    programAccountsResult,
    mintAccountResult,
    tokenSupplyResult
  });
}

const KNOWN_NON_DEX_CPI_PROGRAM_IDS = new Set([
  "11111111111111111111111111111111",
  "ComputeBudget111111111111111111111111111111",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"
]);
const UPGRADEABLE_BPF_LOADER_ID = "BPFLoaderUpgradeab1e11111111111111111111111";
const MAX_PROGRAM_BINARY_BYTES = 1024 * 1024;
/**
 * Reads finalized upgradeable-BPF program and ProgramData accounts and
 * hashes the complete post-metadata ProgramData payload, including any
 * reserved/trailing bytes. This is not an ELF identity or trust decision:
 * no allowlist comparison, semantic verification, or CPI approval is performed.
 *
 * This intentionally accepts only upgradeable-BPF programs. Native and legacy
 * loader programs require separate, loader-specific evidence and fail closed.
 */
export async function inspectFinalizedBpfProgramBinaryIdentities(programIds, fetchImpl = fetch) {
  let requestedProgramIds;
  try {
    if (!Array.isArray(programIds) || Object.getPrototypeOf(programIds) !== Array.prototype) {
      throw new Error("not a plain array");
    }
    const descriptors = Object.getOwnPropertyDescriptors(programIds);
    const length = descriptors.length?.value;
    const keys = Reflect.ownKeys(descriptors);
    if (!Number.isSafeInteger(length) || length < 1 || length > 16 ||
        keys.length !== length + 1 ||
        keys.some(key => key !== "length" &&
          (typeof key !== "string" || !/^(?:0|[1-9]\d*)$/.test(key) ||
           Number(key) >= length))) {
      throw new Error("not a dense bounded array");
    }
    requestedProgramIds = [];
    for (let index = 0; index < length; index++) {
      const descriptor = descriptors[String(index)];
      if (!descriptor || !Object.hasOwn(descriptor, "value") ||
          descriptor.enumerable !== true ||
          !isCanonicalPublicKey(descriptor.value)) {
        throw new Error("invalid program ID entry");
      }
      requestedProgramIds.push(descriptor.value);
    }
    if (new Set(requestedProgramIds).size !== requestedProgramIds.length) {
      throw new Error("duplicate program ID");
    }
  } catch {
    throw new Error("Program binary observation requires 1-16 unique canonical program IDs in a plain dense array");
  }

  const programResult = await rpc(fetchImpl, "getMultipleAccounts", [
    requestedProgramIds, { commitment: "finalized", encoding: "base64" }
  ]);
  const programSlot = programResult?.context?.slot;
  const programAccounts = programResult?.value;
  if (!Number.isSafeInteger(programSlot) || programSlot < 1 ||
      !Array.isArray(programAccounts) || programAccounts.length !== requestedProgramIds.length) {
    throw new Error("Finalized program-account RPC context or account count is invalid");
  }

  const programDataAddresses = [];
  for (let index = 0; index < requestedProgramIds.length; index++) {
    const account = programAccounts[index];
    if (!account || typeof account !== "object" || Array.isArray(account) ||
        account.owner !== UPGRADEABLE_BPF_LOADER_ID || account.executable !== true ||
        !Number.isSafeInteger(account.lamports) || account.lamports <= 0 ||
        !Array.isArray(account.data) || account.data.length !== 2 ||
        typeof account.data[0] !== "string" || account.data[1] !== "base64" ||
        account.data[0].length !== 48) {
      throw new Error("Program account is malformed or is not an upgradeable-BPF executable");
    }
    const encoded = account.data[0];
    const decoded = atob(encoded);
    if (btoa(decoded) !== encoded || decoded.length !== 36) {
      throw new Error("Upgradeable-BPF program account data is not canonical");
    }
    const data = Uint8Array.from(decoded, character => character.charCodeAt(0));
    if (new DataView(data.buffer).getUint32(0, true) !== 2) {
      throw new Error("Upgradeable-BPF program account state is not Program");
    }
    const programDataAddress = encodeBase58(data.slice(4, 36));
    if (!isCanonicalPublicKey(programDataAddress) || programDataAddress === requestedProgramIds[index]) {
      throw new Error("Upgradeable-BPF ProgramData address is invalid");
    }
    const expectedProgramDataAddress = (await deriveUpgradeableProgramDataAddress(requestedProgramIds[index])).address;
    if (programDataAddress !== expectedProgramDataAddress) {
      throw new Error("Program account does not reference its derived upgradeable-BPF ProgramData PDA");
    }
    programDataAddresses.push(programDataAddress);
  }
  if (new Set(programDataAddresses).size !== programDataAddresses.length) {
    throw new Error("Multiple program IDs unexpectedly reference the same ProgramData account");
  }

  const dataResult = await rpc(fetchImpl, "getMultipleAccounts", [
    programDataAddresses, { commitment: "finalized", encoding: "base64" }
  ]);
  const dataSlot = dataResult?.context?.slot;
  const dataAccounts = dataResult?.value;
  // Program and ProgramData are fetched separately. Require the same finalized
  // context slot so an upgrade between the two reads cannot mix account versions.
  if (!Number.isSafeInteger(dataSlot) || dataSlot !== programSlot ||
      !Array.isArray(dataAccounts) || dataAccounts.length !== requestedProgramIds.length) {
    throw new Error("Finalized Program and ProgramData RPC contexts must match exactly");
  }

  const observations = [];
  for (let index = 0; index < requestedProgramIds.length; index++) {
    const account = dataAccounts[index];
    if (!account || typeof account !== "object" || Array.isArray(account) ||
        account.owner !== UPGRADEABLE_BPF_LOADER_ID || account.executable !== false ||
        !Number.isSafeInteger(account.lamports) || account.lamports <= 0 ||
        !Array.isArray(account.data) || account.data.length !== 2 ||
        typeof account.data[0] !== "string" || account.data[1] !== "base64" ||
        account.data[0].length > 4 * Math.ceil((45 + MAX_PROGRAM_BINARY_BYTES) / 3)) {
      throw new Error("ProgramData account is malformed or owned by an unexpected loader");
    }
    const encoded = account.data[0];
    const decoded = atob(encoded);
    if (btoa(decoded) !== encoded) {
      throw new Error("ProgramData account data is not canonical base64");
    }
    const data = Uint8Array.from(decoded, character => character.charCodeAt(0));
    if (data.length < 14 || data.length > 45 + MAX_PROGRAM_BINARY_BYTES) {
      throw new Error("ProgramData account binary length is outside supported bounds");
    }
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (view.getUint32(0, true) !== 3) {
      throw new Error("Upgradeable-BPF ProgramData account state is invalid");
    }
    const deploymentSlot = view.getBigUint64(4, true);
    const authorityOption = data[12];
    let binaryOffset;
    let upgradeAuthority = null;
    if (data.length < 46) {
      throw new Error("ProgramData metadata is shorter than the fixed 45-byte header");
    }
    if (authorityOption === 0) {
      // Loader-v3 ignores the reserved authority bytes when the option is None.
      // Keep the fixed 45-byte metadata offset; do not interpret padding as ELF.
    } else if (authorityOption === 1) {
      upgradeAuthority = encodeBase58(data.slice(13, 45));
      if (!isCanonicalPublicKey(upgradeAuthority)) {
        throw new Error("ProgramData upgrade authority is invalid");
      }
    } else {
      throw new Error("ProgramData upgrade authority option is malformed");
    }
    // Upgradeable Loader ProgramData uses a fixed 45-byte metadata region.
    // Bytes [13,45) are ignored by the loader when authorityOption is None.
    binaryOffset = 45;
    if (deploymentSlot < 1n || deploymentSlot > BigInt(dataSlot) ||
        binaryOffset >= data.length) {
      throw new Error("ProgramData deployment slot or executable binary is invalid");
    }
    const programDataPayload = data.slice(binaryOffset);
    const digest = await crypto.subtle.digest("SHA-256", programDataPayload);
    const programDataPayloadSha256 = Array.from(new Uint8Array(digest),
      byte => byte.toString(16).padStart(2, "0")).join("");
    observations.push(Object.freeze({
      programId: requestedProgramIds[index],
      loaderOwner: UPGRADEABLE_BPF_LOADER_ID,
      programDataAddress: programDataAddresses[index],
      deploymentSlot: deploymentSlot.toString(),
      upgradeAuthority,
      programDataPayloadSha256,
      programAccountSlot: programSlot,
      programDataAccountSlot: dataSlot,
      status: "finalized-bpf-binary-observed-unreviewed",
      binaryIdentityVerified: false,
      approved: false,
      cpiVerification: false,
      semanticInstructionVerification: false
    }));
  }

  return Object.freeze({
    commitment: "finalized",
    scope: "upgradeable-bpf-program-and-binary-observation-only",
    programCount: observations.length,
    observations: Object.freeze(observations),
    binaryIdentityVerified: false,
    approved: false,
    cpiVerification: false,
    semanticInstructionVerification: false
  });
}


/**
 * Sum only RPC uiTokenAmount base units for owner-scoped token balances.
 * Token-2022 withheld transfer-fee extension amounts are not included here:
 * never add them to spendable balance or infer them from transfer instruction data.
 * A mismatch against the reserved settlement amount therefore remains fail-closed.
 */
function sumOwnedTokenBalance(rows, mint, owner, accountKeyCount) {
  if (!Array.isArray(rows)) throw new Error("Finalized transaction token balance metadata is unavailable");
  let total = 0n;
  let observedDecimals;
  const seenAccountIndexes = new Set();
  for (const row of rows) {
    // The mint is required to decide whether a row belongs in this calculation.
    // Never silently discard malformed rows whose mint cannot be identified.
    if (!row || typeof row !== "object" || !isCanonicalPublicKey(row.mint)) {
      throw new Error("Finalized transaction contains a token balance with an invalid mint");
    }
    // A transaction account index identifies one account, so it cannot
    // appear twice in the same pre- or post-balance snapshot, even under
    // conflicting mint metadata. Validate this before filtering by mint.
    if (!Number.isInteger(row.accountIndex) || row.accountIndex < 0 ||
        row.accountIndex > 255 || row.accountIndex >= accountKeyCount) {
      throw new Error("Finalized transaction contains an invalid token balance account index");
    }
    if (seenAccountIndexes.has(row.accountIndex)) {
      throw new Error("Finalized transaction contains duplicate token balance account rows");
    }
    seenAccountIndexes.add(row.accountIndex);
    if (row.mint !== mint) continue;
    // Validate every row for the requested mint before filtering by owner. An
    // omitted/malformed owner must not silently hide a potentially bot-owned
    // token account from the settlement delta calculation.
    if (!isCanonicalPublicKey(row.owner)) {
      throw new Error("Finalized transaction contains a token balance with an invalid owner");
    }
    if (![JUPITER_V6_TOKEN_PROGRAM, JUPITER_V6_TOKEN_2022_PROGRAM].includes(row.programId)) {
      throw new Error("Finalized transaction contains a token balance with an unsupported or missing token program ID");
    }
    const amount = row?.uiTokenAmount?.amount;
    const decimals = row?.uiTokenAmount?.decimals;
    // SPL token account amounts are u64 base-unit integers. Bound and canonicalize
    // the RPC value before BigInt conversion to reject oversized or alternate forms.
    if (!isU64DecimalString(amount, true) ||
        !Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
      throw new Error("Finalized transaction contains an invalid token balance amount or decimals");
    }
    // A mint has one immutable decimal precision. Conflicting RPC rows for
    // separate token accounts must not be aggregated as if they shared units.
    if (observedDecimals !== undefined && observedDecimals !== decimals) {
      throw new Error("Finalized transaction contains inconsistent token balance decimals for a mint");
    }
    observedDecimals = decimals;
    if (row.owner === owner) total += BigInt(amount);
  }
  return Object.freeze({ total, decimals: observedDecimals });
}
/**
 * Validates only the shape and index integrity of RPC-reported CPI metadata.
 * Program/pool trust and CPI value-flow semantics remain deliberately unverified.
 */
function resolveFinalizedTransactionAccountKeys(meta, message) {
  const staticKeys = message?.accountKeys;
  if (!Array.isArray(staticKeys) || staticKeys.length === 0 || staticKeys.length > 256) {
    throw new Error("Finalized transaction static account keys are unavailable or invalid");
  }
  const staticAddresses = staticKeys.map(key => typeof key === "string" ? key : key?.pubkey);
  const lookupDescriptors = message?.addressTableLookups;
  const hasLookups = Array.isArray(lookupDescriptors) && lookupDescriptors.length > 0;
  if (lookupDescriptors !== undefined && !Array.isArray(lookupDescriptors)) {
    throw new Error("Finalized transaction address lookup descriptors are malformed");
  }
  const loaded = meta?.loadedAddresses;
  if (hasLookups && !loaded) {
    throw new Error("Finalized transaction is missing loaded address metadata for its lookup tables");
  }
  const resolvedLoaded = loaded ?? { writable: [], readonly: [] };
  if (!resolvedLoaded || !Array.isArray(resolvedLoaded.writable) ||
      !Array.isArray(resolvedLoaded.readonly) ||
      resolvedLoaded.writable.length + resolvedLoaded.readonly.length + staticAddresses.length > 256) {
    throw new Error("Finalized transaction loaded address metadata is malformed");
  }
  if (!hasLookups &&
      (resolvedLoaded.writable.length !== 0 || resolvedLoaded.readonly.length !== 0)) {
    throw new Error("Finalized transaction reports loaded addresses without lookup descriptors");
  }
  if (hasLookups) {
    const seenLookupTables = new Set();
    let expectedWritable = 0;
    let expectedReadonly = 0;
    for (const table of lookupDescriptors) {
      if (!table || !isCanonicalPublicKey(table.accountKey) ||
          seenLookupTables.has(table.accountKey) ||
          !Array.isArray(table.writableIndexes) ||
          !Array.isArray(table.readonlyIndexes) ||
          table.writableIndexes.length + table.readonlyIndexes.length === 0 ||
          !Array.from(table.writableIndexes).every(index => Number.isInteger(index) && index >= 0 && index <= 255) ||
          !Array.from(table.readonlyIndexes).every(index => Number.isInteger(index) && index >= 0 && index <= 255) ||
          new Set([...table.writableIndexes, ...table.readonlyIndexes]).size !==
            table.writableIndexes.length + table.readonlyIndexes.length) {
        throw new Error("Finalized transaction contains malformed address lookup descriptors");
      }
      seenLookupTables.add(table.accountKey);
      expectedWritable += table.writableIndexes.length;
      expectedReadonly += table.readonlyIndexes.length;
    }
    if (expectedWritable !== resolvedLoaded.writable.length ||
        expectedReadonly !== resolvedLoaded.readonly.length) {
      throw new Error("Finalized transaction loaded address counts do not match lookup descriptors");
    }
  }
  const allKeys = [...staticAddresses, ...resolvedLoaded.writable, ...resolvedLoaded.readonly];
  if (!allKeys.every(isCanonicalPublicKey) || new Set(allKeys).size !== allKeys.length) {
    throw new Error("Finalized transaction account keys contain invalid or duplicate addresses");
  }
  return allKeys;
}

function inspectFinalizedMessageSigners(message, staticAddresses, signatures, expectedOwner) {
  const header = message?.header;
  if (!header || typeof header !== "object") {
    return Object.freeze({
      available: false,
      requiredSignerCount: null,
      signerPubkeys: Object.freeze([]),
      expectedOwnerIsSigner: false,
      botIsSoleRequiredSigner: false
    });
  }
  const required = header.numRequiredSignatures;
  const readonlySigned = header.numReadonlySignedAccounts;
  const readonlyUnsigned = header.numReadonlyUnsignedAccounts;
  if (!Number.isInteger(required) || required < 1 || required > staticAddresses.length ||
      !Number.isInteger(readonlySigned) || readonlySigned < 0 || readonlySigned >= required ||
      !Number.isInteger(readonlyUnsigned) || readonlyUnsigned < 0 ||
      readonlyUnsigned > staticAddresses.length - required ||
      !Array.isArray(signatures) || signatures.length !== required) {
    throw new Error("Finalized transaction signer header is inconsistent with its static keys or signatures");
  }
  const signerPubkeys = Object.freeze(staticAddresses.slice(0, required));
  return Object.freeze({
    available: true,
    requiredSignerCount: required,
    signerPubkeys,
    expectedOwnerIsSigner: signerPubkeys.includes(expectedOwner),
    botIsSoleRequiredSigner: required === 1 && signerPubkeys[0] === expectedOwner
  });
}

/**
 * Derives transaction-message privilege ceilings from the Solana message header.
 * These are not effective per-CPI privileges: CPI callers may reduce privileges,
 * and finalized getTransaction does not expose each invocation's effective metas.
 */
function inspectFinalizedAccountPrivilegeCeilings(message, meta, accountKeys) {
  const staticKeys = message?.accountKeys;
  const header = message?.header;
  const loaded = meta?.loadedAddresses ?? { writable: [], readonly: [] };
  if (!Array.isArray(staticKeys) || !header || typeof header !== "object" ||
      !Array.isArray(loaded.writable) || !Array.isArray(loaded.readonly) ||
      staticKeys.length + loaded.writable.length + loaded.readonly.length !== accountKeys.length) {
    throw new Error("Finalized transaction account privilege inputs are incomplete");
  }
  const required = header.numRequiredSignatures;
  const readonlySigned = header.numReadonlySignedAccounts;
  const readonlyUnsigned = header.numReadonlyUnsignedAccounts;
  if (!Number.isInteger(required) || required < 1 || required > staticKeys.length ||
      !Number.isInteger(readonlySigned) || readonlySigned < 0 || readonlySigned >= required ||
      !Number.isInteger(readonlyUnsigned) || readonlyUnsigned < 0 ||
      readonlyUnsigned > staticKeys.length - required) {
    throw new Error("Finalized transaction account privilege header is inconsistent");
  }
  const writableSignedEnd = required - readonlySigned;
  const writableUnsignedEnd = staticKeys.length - readonlyUnsigned;
  return Object.freeze(accountKeys.map((pubkey, accountIndex) => {
    let signerCeiling = false;
    let writableCeiling = false;
    let source = "lookup-readonly";
    if (accountIndex < staticKeys.length) {
      signerCeiling = accountIndex < required;
      writableCeiling = signerCeiling
        ? accountIndex < writableSignedEnd
        : accountIndex < writableUnsignedEnd;
      source = "static-message-header";
    } else if (accountIndex < staticKeys.length + loaded.writable.length) {
      writableCeiling = true;
      source = "lookup-writable";
    }
    return Object.freeze({
      accountIndex,
      pubkey,
      transactionSignerCeiling: signerCeiling,
      transactionWritableCeiling: writableCeiling,
      source
    });
  }));
}

function collectTokenAccountBalanceEvidence(meta, accountKeys, accountIndexes, tokenProgramId, expectedMint, expectedDecimals) {
  const collect = (entries, accountIndex) => {
    if (!Array.isArray(entries)) return [];
    return entries.filter(entry => entry && entry.accountIndex === accountIndex).map(entry => Object.freeze({
      accountIndex: entry.accountIndex,
      mint: entry.mint,
      owner: entry.owner,
      programId: entry.programId,
      amount: entry.uiTokenAmount?.amount,
      decimals: entry.uiTokenAmount?.decimals
    }));
  };
  return Object.freeze(accountIndexes.map((accountIndex, position) => {
    const preTokenBalances = collect(meta.preTokenBalances, accountIndex);
    const postTokenBalances = collect(meta.postTokenBalances, accountIndex);
    const pre = preTokenBalances.length === 1 ? preTokenBalances[0] : null;
    const post = postTokenBalances.length === 1 ? postTokenBalances[0] : null;
    const validPair = pre && post &&
      isCanonicalPublicKey(pre.mint) && pre.mint === post.mint &&
      pre.programId === tokenProgramId && post.programId === tokenProgramId &&
      isU64DecimalString(pre.amount, true) && isU64DecimalString(post.amount, true) &&
      Number.isInteger(pre.decimals) && pre.decimals === post.decimals &&
      (!Number.isInteger(expectedDecimals) || pre.decimals === expectedDecimals);
    // RPC row presence is an observation only: a missing side is not proof
    // that an account was created/closed, since metadata can be incomplete.
    const preRecordState = preTokenBalances.length === 0 ? "absent"
      : preTokenBalances.length === 1 ? "single" : "duplicate";
    const postRecordState = postTokenBalances.length === 0 ? "absent"
      : postTokenBalances.length === 1 ? "single" : "duplicate";
    const lifecycleObservation = preRecordState === "duplicate" || postRecordState === "duplicate"
      ? "ambiguous-duplicate-records"
      : preRecordState === "single" && postRecordState === "single" ? "record-on-both-sides"
      : preRecordState === "absent" && postRecordState === "single" ? "post-only-record-observed"
      : preRecordState === "single" && postRecordState === "absent" ? "pre-only-record-observed"
      : "no-record-on-either-side";
    return Object.freeze({
      position,
      pubkey: accountKeys[accountIndex],
      accountIndex,
      preTokenBalanceRecordState: preRecordState,
      postTokenBalanceRecordState: postRecordState,
      lifecycleObservation,
      preTokenBalances: Object.freeze(preTokenBalances),
      postTokenBalances: Object.freeze(postTokenBalances),
      mintMatchesInstruction: expectedMint ? Boolean(pre && post && pre.mint === expectedMint && post.mint === expectedMint) : null,
      ...(Number.isInteger(expectedDecimals) ? { decimalsMatchInstruction: Boolean(pre && post && pre.decimals === expectedDecimals && post.decimals === expectedDecimals) } : {}),
      balanceDeltaRaw: validPair ? (BigInt(post.amount) - BigInt(pre.amount)).toString() : null,
      balanceDeltaAvailable: Boolean(validPair)
    });
  }));
}

/**
 * Counts token-account participation across recognized SPL transfers,
 * including Token-2022 TransferCheckedWithFee instructions. A transaction-wide
 * pre/post delta cannot be attributed to one transfer if any recognized
 * transfer instruction reuses either endpoint, even when that other transfer
 * has no ordinary token-balance delta decoder.
 */
export function scopeObservedToken2022TransferFeeBalanceFlow(rows, accountUseCounts) {
  if (!Array.isArray(rows) || !accountUseCounts ||
      typeof accountUseCounts !== "object" || Array.isArray(accountUseCounts)) {
    throw new Error("Token-2022 fee transfer scope inputs are invalid");
  }
  return Object.freeze(rows.map(row => {
    const shared = Array.isArray(row?.tokenAccountBalanceEvidence) &&
      row.tokenAccountBalanceEvidence.some(account =>
        isCanonicalPublicKey(account?.pubkey) &&
        (accountUseCounts[account.pubkey] ?? 0) > 1
      );
    const observation = row?.balanceFlowObservation;
    if (!observation || typeof observation !== "object") {
      throw new Error("Token-2022 fee transfer balance observation is missing");
    }
    return Object.freeze({
      ...row,
      balanceFlowObservation: shared
        ? Object.freeze({
            ...observation,
            scope: "rpc-pre-post-token-balance-delta-observation-only-ambiguous-shared-account",
            matchesDeclaredTransferAndFee: false,
            verified: false,
            ambiguity: "token-account-is-used-by-multiple-observed-transfer-instructions"
          })
        : observation
    });
  }));
}

export function collectObservedTokenTransferAccountUseCounts(
  observedTokenTransferRows,
  token2022TransferFeeObservations = []
) {
  if (!Array.isArray(observedTokenTransferRows) ||
      !Array.isArray(token2022TransferFeeObservations)) {
    throw new Error("Observed token-transfer inventories must be arrays");
  }
  const counts = Object.create(null);
  const increment = pubkey => {
    if (!isCanonicalPublicKey(pubkey)) return;
    counts[pubkey] = (counts[pubkey] ?? 0) + 1;
  };
  for (const row of observedTokenTransferRows) {
    const evidence = row?.decoded?.tokenAccountBalanceEvidence;
    if (!Array.isArray(evidence)) continue;
    const keys = new Set(evidence.map(account => account?.pubkey)
      .filter(isCanonicalPublicKey));
    for (const key of keys) increment(key);
  }
  for (const row of token2022TransferFeeObservations) {
    const keys = new Set([
      row?.sourceTokenAccountPubkey,
      row?.destinationTokenAccountPubkey
    ].filter(isCanonicalPublicKey));
    for (const key of keys) increment(key);
  }
  return Object.freeze(counts);
}

/**
 * Compares a decoded SPL transfer amount with the transaction's per-account
 * pre/post token-balance deltas. This is a consistency observation only:
 * it does not establish token-account authority, CPI authorization, or
 * exclusive causation when multiple instructions affect the same accounts.
 */
function compareObservedTokenTransferBalanceFlow(decoded) {
  const unavailable = Object.freeze({
    scope: "rpc-pre-post-token-balance-delta-observation-only",
    matchesInstructionAmount: false,
    verified: false
  });
  if (!decoded || !["Transfer", "TransferChecked"].includes(decoded.instruction) ||
      decoded.accountLayout?.minimumSatisfied !== true ||
      !isU64DecimalString(decoded.amountRaw, false) ||
      !Array.isArray(decoded.tokenAccountBalanceEvidence) ||
      decoded.tokenAccountBalanceEvidence.length !== 2) {
    return unavailable;
  }
  const [source, destination] = decoded.tokenAccountBalanceEvidence;
  if (!source || !destination ||
      source.accountIndex === destination.accountIndex ||
      !isCanonicalPublicKey(source.pubkey) ||
      !isCanonicalPublicKey(destination.pubkey) ||
      source.pubkey === destination.pubkey ||
      source.balanceDeltaAvailable !== true ||
      destination.balanceDeltaAvailable !== true ||
      source.preTokenBalances?.length !== 1 ||
      source.postTokenBalances?.length !== 1 ||
      destination.preTokenBalances?.length !== 1 ||
      destination.postTokenBalances?.length !== 1) {
    return unavailable;
  }
  const sourcePre = source.preTokenBalances[0];
  const sourcePost = source.postTokenBalances[0];
  const destinationPre = destination.preTokenBalances[0];
  const destinationPost = destination.postTokenBalances[0];
  const rows = [sourcePre, sourcePost, destinationPre, destinationPost];
  if (rows.some(row => !row || !isCanonicalPublicKey(row.mint) ||
      !isCanonicalPublicKey(row.owner) ||
      !EXPECTED_TOKEN_PROGRAMS.has(row.programId) ||
      !isU64DecimalString(row.amount, true) ||
      !Number.isInteger(row.decimals) || row.decimals < 0 || row.decimals > 255)) {
    return unavailable;
  }
  const mint = sourcePre.mint;
  const programId = sourcePre.programId;
  const decimals = sourcePre.decimals;
  const stableAccountState = sourcePost.mint === mint &&
    destinationPre.mint === mint && destinationPost.mint === mint &&
    rows.every(row => row.programId === programId && row.decimals === decimals) &&
    sourcePre.owner === sourcePost.owner &&
    destinationPre.owner === destinationPost.owner;
  if (!stableAccountState ||
      (decoded.instruction === "TransferChecked" &&
        (source.mintMatchesInstruction !== true ||
          destination.mintMatchesInstruction !== true ||
          source.decimalsMatchInstruction !== true ||
          destination.decimalsMatchInstruction !== true))) {
    return unavailable;
  }
  const sourceDelta = BigInt(sourcePost.amount) - BigInt(sourcePre.amount);
  const destinationDelta = BigInt(destinationPost.amount) - BigInt(destinationPre.amount);
  const amount = BigInt(decoded.amountRaw);
  return Object.freeze({
    scope: "rpc-pre-post-token-balance-delta-observation-only",
    matchesInstructionAmount: sourceDelta === -amount && destinationDelta === amount,
    verified: false,
    mint,
    tokenProgramId: programId,
    sourceTokenAccountPubkey: source.pubkey,
    destinationTokenAccountPubkey: destination.pubkey,
    sourceOwnerStable: true,
    destinationOwnerStable: true,
    amountRaw: amount.toString(),
    sourceDeltaRaw: sourceDelta.toString(),
    destinationDeltaRaw: destinationDelta.toString()
  });
}

/**
 * Decodes the fixed-width Compute Budget wire formats used for observation.
 * Null means an unrecognized tag/layout; this is not runtime validation.
 */
export function decodeComputeBudgetInstructionData(dataBase58) {
  const data = decodeBase58(dataBase58);
  const readU32 = offset => (
    data[offset] | (data[offset + 1] << 8) |
    (data[offset + 2] << 16) | (data[offset + 3] << 24)
  ) >>> 0;
  const readU64 = offset => {
    let value = 0n;
    for (let index = 0; index < 8; index++) value |= BigInt(data[offset + index]) << BigInt(index * 8);
    return value.toString();
  };
  if (data.length === 5 && data[0] === 2) {
    return Object.freeze({ decoder: "solana-compute-budget-v1", instruction: "SetComputeUnitLimit", computeUnitLimit: readU32(1), semanticVerification: false });
  }
  if (data.length === 9 && data[0] === 3) {
    return Object.freeze({ decoder: "solana-compute-budget-v1", instruction: "SetComputeUnitPrice", microLamportsPerComputeUnit: readU64(1), semanticVerification: false });
  }
  if (data.length === 5 && data[0] === 4) {
    return Object.freeze({ decoder: "solana-compute-budget-v1", instruction: "SetLoadedAccountsDataSizeLimit", loadedAccountsDataSizeLimit: readU32(1), semanticVerification: false });
  }
  if (data.length === 5 && data[0] === 1) {
    return Object.freeze({ decoder: "solana-compute-budget-v1", instruction: "RequestHeapFrame", heapFrameBytes: readU32(1), semanticVerification: false });
  }
  return null;
}

/**
 * Decodes the fixed-width System Program CreateAccount instruction for evidence
 * inventory only. Account roles and rent semantics remain unverified.
 */
export function decodeSystemCreateAccountInstructionData(dataBase58, observedAccountCount) {
  if (!Number.isInteger(observedAccountCount) || observedAccountCount < 0 || observedAccountCount > 256) {
    throw new Error("System CreateAccount observed account count is invalid");
  }
  const data = decodeBase58(dataBase58);
  if (data.length !== 52 || data[0] !== 0 || data[1] !== 0 ||
      data[2] !== 0 || data[3] !== 0) return null;
  const readU64 = offset => {
    let value = 0n;
    for (let index = 0; index < 8; index++) value |= BigInt(data[offset + index]) << BigInt(index * 8);
    return value.toString();
  };
  return Object.freeze({
    decoder: "solana-system-create-account-v1",
    instruction: "CreateAccount",
    lamports: readU64(4),
    spaceBytes: readU64(12),
    newAccountOwnerProgramId: encodeBase58(data.slice(20, 52)),
    accountLayout: Object.freeze({
      observedAccountCount,
      minimumAccountCount: 2,
      minimumSatisfied: observedAccountCount >= 2
    }),
    semanticVerification: false
  });
}

/**
 * Decode Vote Program Withdraw (variant 3) for observation only.
 * Bincode payload: u32 enum tag + u64 lamports. Account metas are
 * [vote account, recipient, authorized withdrawer]. This does not verify
 * vote-account state, withdraw authority, or the runtime's reserve rules.
 */
export function decodeVoteWithdrawalInstructionData(dataBase58, observedAccountCount) {
  if (!Number.isInteger(observedAccountCount) || observedAccountCount < 0 || observedAccountCount > 256) {
    throw new Error("Vote withdrawal observed account count is invalid");
  }
  const data = decodeBase58(dataBase58);
  if (data.length !== 12 || data[0] !== 3 || data[1] !== 0 ||
      data[2] !== 0 || data[3] !== 0) return null;
  if (observedAccountCount > 3) {
    throw new Error("Vote withdrawal observed account count is invalid");
  }
  let lamports = 0n;
  for (let index = 0; index < 8; index++) {
    lamports |= BigInt(data[4 + index]) << BigInt(index * 8);
  }
  return Object.freeze({
    decoder: "solana-vote-withdraw-v1",
    instruction: "WithdrawVote",
    lamports: lamports.toString(),
    accountLayout: Object.freeze({
      observedAccountCount,
      minimumAccountCount: 3,
      minimumSatisfied: observedAccountCount >= 3
    }),
    semanticVerification: false
  });
}

/**
 * Decode Stake Program Split (variant 3) for observation only. The fixed
 * bincode payload is a u32 enum tag followed by a u64 lamport amount. The
 * ordered metas are source stake account, destination stake account, and
 * stake authority. This records the encoded movement only; it does not verify
 * stake state, authority, rent reserve treatment, or semantic value flow.
 */
export function decodeStakeSplitInstructionData(dataBase58, observedAccountCount) {
  if (!Number.isInteger(observedAccountCount) || observedAccountCount < 0 || observedAccountCount > 256) {
    throw new Error("Stake split observed account count is invalid");
  }
  const data = decodeBase58(dataBase58);
  if (data.length !== 12 || data[0] !== 3 || data[1] !== 0 ||
      data[2] !== 0 || data[3] !== 0) return null;
  if (observedAccountCount > 3) {
    throw new Error("Stake split observed account count is invalid");
  }
  let lamports = 0n;
  for (let index = 0; index < 8; index++) {
    lamports |= BigInt(data[4 + index]) << BigInt(index * 8);
  }
  return Object.freeze({
    decoder: "solana-stake-split-v1",
    instruction: "Split",
    lamports: lamports.toString(),
    accountLayout: Object.freeze({
      observedAccountCount,
      minimumAccountCount: 3,
      minimumSatisfied: observedAccountCount >= 3
    }),
    semanticVerification: false
  });
}

/**
 * Decode Stake Program Withdraw (variant 4) for observation only. The fixed
 * bincode payload is a u32 enum tag followed by a u64 lamport amount. The
 * Supports the current compact metas (stake, recipient, withdraw authority,
 * optional lockup authority) and the legacy Clock/StakeHistory-prefixed metas.
 * This does not verify stake state, authority, lockup authorization, or rent.
 */
export function decodeStakeWithdrawalInstructionData(dataBase58, observedAccountCount) {
  if (!Number.isInteger(observedAccountCount) || observedAccountCount < 0 || observedAccountCount > 256) {
    throw new Error("Stake withdrawal observed account count is invalid");
  }
  const data = decodeBase58(dataBase58);
  if (data.length !== 12 || data[0] !== 4 || data[1] !== 0 ||
      data[2] !== 0 || data[3] !== 0) return null;
  if (observedAccountCount > 6) {
    throw new Error("Stake withdrawal observed account count is invalid");
  }
  let lamports = 0n;
  for (let index = 0; index < 8; index++) {
    lamports |= BigInt(data[4 + index]) << BigInt(index * 8);
  }
  return Object.freeze({
    decoder: "solana-stake-withdraw-v1",
    instruction: "Withdraw",
    lamports: lamports.toString(),
    accountLayout: Object.freeze({
      observedAccountCount,
      layoutVariant: observedAccountCount >= 5 ? "legacy-sysvars" : "compact",
      minimumAccountCount: observedAccountCount >= 5 ? 5 : 3,
      minimumSatisfied: observedAccountCount >= 5
        ? observedAccountCount >= 5
        : observedAccountCount >= 3
    }),
    semanticVerification: false
  });
}

/**
 * Decode Stake Program Merge (variant 7). Merge has no amount field: the
 * source stake account is drained into the destination. Current compact and
 * legacy Clock/StakeHistory account layouts are observed separately; actual
 * lamports are inferred only from a complete finalized source-account drain.
 */
export function decodeStakeMergeInstructionData(dataBase58, observedAccountCount) {
  if (!Number.isInteger(observedAccountCount) || observedAccountCount < 0 || observedAccountCount > 256) {
    throw new Error("Stake merge observed account count is invalid");
  }
  const data = decodeBase58(dataBase58);
  if (data.length !== 4 || data[0] !== 7 || data[1] !== 0 ||
      data[2] !== 0 || data[3] !== 0) return null;
  if (observedAccountCount > 5) {
    throw new Error("Stake merge observed account count is invalid");
  }
  const legacy = observedAccountCount >= 4;
  return Object.freeze({
    decoder: "solana-stake-merge-v1",
    instruction: "Merge",
    amountEncoding: "source-account-full-drain",
    accountLayout: Object.freeze({
      observedAccountCount,
      layoutVariant: legacy ? "legacy-sysvars" : "compact",
      minimumAccountCount: legacy ? 5 : 3,
      minimumSatisfied: legacy ? observedAccountCount >= 5 : observedAccountCount >= 3
    }),
    semanticVerification: false
  });
}

/**
 * Decode Stake Program MoveStake (variant 16) for observation only.
 * The fixed bincode payload is a u32 enum tag followed by a u64 stake amount.
 * Accounts are [source stake, destination stake, stake authority]. The Stake
 * processor relocates the same lamport amount between those accounts while
 * updating delegation state; this decoder does not verify that state or authority.
 */
export function decodeStakeMoveStakeInstructionData(dataBase58, observedAccountCount) {
  if (!Number.isInteger(observedAccountCount) || observedAccountCount < 0 || observedAccountCount > 256) {
    throw new Error("Stake MoveStake observed account count is invalid");
  }
  const data = decodeBase58(dataBase58);
  if (data.length !== 12 || data[0] !== 16 || data[1] !== 0 ||
      data[2] !== 0 || data[3] !== 0) return null;
  if (observedAccountCount > 3) {
    throw new Error("Stake MoveStake observed account count is invalid");
  }
  let lamports = 0n;
  for (let index = 0; index < 8; index++) {
    lamports |= BigInt(data[4 + index]) << BigInt(index * 8);
  }
  return Object.freeze({
    decoder: "solana-stake-move-stake-v1",
    instruction: "MoveStake",
    lamports: lamports.toString(),
    accountLayout: Object.freeze({
      observedAccountCount,
      minimumAccountCount: 3,
      minimumSatisfied: observedAccountCount >= 3
    }),
    semanticVerification: false
  });
}

/**
 * Decode Stake Program MoveLamports (variant 17) for observation only.
 * The instruction carries a u64 amount and uses [source stake, destination
 * stake, stake authority] account metas. It moves only available unstaked
 * lamports; this decoder does not verify stake state or authority semantics.
 */
export function decodeStakeMoveLamportsInstructionData(dataBase58, observedAccountCount) {
  if (!Number.isInteger(observedAccountCount) || observedAccountCount < 0 || observedAccountCount > 256) {
    throw new Error("Stake MoveLamports observed account count is invalid");
  }
  const data = decodeBase58(dataBase58);
  if (data.length !== 12 || data[0] !== 17 || data[1] !== 0 ||
      data[2] !== 0 || data[3] !== 0) return null;
  if (observedAccountCount > 3) {
    throw new Error("Stake MoveLamports observed account count is invalid");
  }
  let lamports = 0n;
  for (let index = 0; index < 8; index++) {
    lamports |= BigInt(data[4 + index]) << BigInt(index * 8);
  }
  return Object.freeze({
    decoder: "solana-stake-move-lamports-v1",
    instruction: "MoveLamports",
    lamports: lamports.toString(),
    accountLayout: Object.freeze({
      observedAccountCount,
      minimumAccountCount: 3,
      minimumSatisfied: observedAccountCount >= 3
    }),
    semanticVerification: false
  });
}

/**
 * Decode System Program WithdrawNonceAccount (variant 5) for observation only.
 * Bincode layout is the u32 enum tag followed by the u64 lamport amount.
 * Accounts are nonce, destination, recent-blockhashes sysvar, rent sysvar,
 * and nonce authority. This does not verify nonce state or authority.
 */
export function decodeSystemNonceWithdrawalInstructionData(dataBase58, observedAccountCount) {
  if (!Number.isInteger(observedAccountCount) || observedAccountCount < 0 || observedAccountCount > 256) {
    throw new Error("System nonce withdrawal observed account count is invalid");
  }
  const data = decodeBase58(dataBase58);
  if (data.length !== 12 || data[0] !== 5 || data[1] !== 0 ||
      data[2] !== 0 || data[3] !== 0) return null;
  if (observedAccountCount > 5) {
    throw new Error("System nonce withdrawal observed account count is invalid");
  }
  let lamports = 0n;
  for (let index = 0; index < 8; index++) {
    lamports |= BigInt(data[4 + index]) << BigInt(index * 8);
  }
  return Object.freeze({
    decoder: "solana-system-withdraw-nonce-v1",
    instruction: "WithdrawNonceAccount",
    lamports: lamports.toString(),
    accountLayout: Object.freeze({
      observedAccountCount,
      minimumAccountCount: 5,
      minimumSatisfied: observedAccountCount >= 5
    }),
    semanticVerification: false
  });
}

/**
 * Decode System Program CreateAccountWithSeed (variant 3) and
 * TransferWithSeed (variant 11) fixed bincode layouts for observation only.
 * CreateAccountWithSeed has two required metas; its optional third base meta
 * is omitted when the base is the funding account. Seed bytes are bounded to
 * Solana's 32-byte seed limit and UTF-8 is strict.
 */
export function decodeSystemSeededInstructionData(dataBase58, observedAccountCount) {
  if (!Number.isInteger(observedAccountCount) || observedAccountCount < 0 || observedAccountCount > 256) {
    throw new Error("System seeded instruction observed account count is invalid");
  }
  const data = decodeBase58(dataBase58);
  const readU32 = offset => (
    data[offset] | (data[offset + 1] << 8) |
    (data[offset + 2] << 16) | (data[offset + 3] << 24)
  ) >>> 0;
  const readU64 = offset => {
    let value = 0n;
    for (let index = 0; index < 8; index++) value |= BigInt(data[offset + index]) << BigInt(index * 8);
    return value;
  };
  const readSeed = offset => {
    if (offset + 8 > data.length) return null;
    const length = readU64(offset);
    if (length > 32n) return null;
    const size = Number(length);
    const start = offset + 8;
    const end = start + size;
    if (end > data.length) return null;
    let seed;
    try {
      seed = new TextDecoder("utf-8", { fatal: true }).decode(data.slice(start, end));
    } catch {
      return null;
    }
    return { seed, nextOffset: end };
  };
  const layout = minimumAccountCount => Object.freeze({
    observedAccountCount, minimumAccountCount,
    minimumSatisfied: observedAccountCount >= minimumAccountCount
  });
  if (data.length < 4) return null;
  const variant = readU32(0);
  if (variant === 3) {
    if (data.length < 4 + 32 + 8) return null;
    const base = encodeBase58(data.slice(4, 36));
    const seedValue = readSeed(36);
    if (!seedValue || seedValue.nextOffset + 16 + 32 !== data.length) return null;
    const lamports = readU64(seedValue.nextOffset).toString();
    const spaceBytes = readU64(seedValue.nextOffset + 8).toString();
    const newAccountOwnerProgramId = encodeBase58(data.slice(seedValue.nextOffset + 16));
    return Object.freeze({
      decoder: "solana-system-create-account-with-seed-v1",
      instruction: "CreateAccountWithSeed",
      basePubkey: base, seed: seedValue.seed, lamports, spaceBytes,
      newAccountOwnerProgramId, accountLayout: layout(2),
      semanticVerification: false
    });
  }
  if (variant === 11) {
    // TransferWithSeed bincode fields: enum tag, lamports, base, seed, owner.
    if (data.length < 4 + 8 + 32 + 8 + 32) return null;
    const lamports = readU64(4).toString();
    const basePubkey = encodeBase58(data.slice(12, 44));
    const seedValue = readSeed(44);
    if (!seedValue || seedValue.nextOffset + 32 !== data.length) return null;
    return Object.freeze({
      decoder: "solana-system-transfer-with-seed-v1",
      instruction: "TransferWithSeed",
      lamports, basePubkey, seed: seedValue.seed,
      sourceOwnerProgramId: encodeBase58(data.slice(seedValue.nextOffset)),
      accountLayout: layout(3),
      semanticVerification: false
    });
  }
  return null;
}


/**
 * Decodes Token-2022 TransferCheckedWithFee (extension tag 26, subtag 1).
 * Amount and fee are raw token units, not SOL/lamports or verified economic cost.
 */
export function decodeToken2022TransferCheckedWithFeeInstructionData(dataBase58, observedAccountCount) {
  if (!Number.isInteger(observedAccountCount) || observedAccountCount < 0 || observedAccountCount > 256) {
    throw new Error("Token-2022 transfer-fee observed account count is invalid");
  }
  const data = decodeBase58(dataBase58);
  if (data.length !== 19 || data[0] !== 26 || data[1] !== 1) return null;
  const readU64 = offset => {
    let value = 0n;
    for (let index = 0; index < 8; index++) value |= BigInt(data[offset + index]) << BigInt(index * 8);
    return value.toString();
  };
  return Object.freeze({
    decoder: "token-2022-transfer-checked-with-fee-v1",
    instruction: "TransferCheckedWithFee",
    amountRaw: readU64(2),
    decimals: data[10],
    transferFeeRaw: readU64(11),
    accountLayout: Object.freeze({
      observedAccountCount,
      minimumAccountCount: 4,
      minimumSatisfied: observedAccountCount >= 4
    }),
    semanticVerification: false
  });
}

/**
 * Compares Token-2022 TransferCheckedWithFee amount/fee declarations with
 * transaction-wide source and destination token deltas. The result is an
 * observation only: it does not prove withheld-fee extension accounting,
 * authority, or exclusive instruction causation.
 */
export function compareObservedToken2022TransferFeeBalanceFlow(decoded) {
  const unavailable = Object.freeze({
    scope: "rpc-pre-post-token-balance-delta-observation-only",
    matchesDeclaredTransferAndFee: false,
    verified: false
  });
  if (!decoded || decoded.instruction !== "TransferCheckedWithFee" ||
      !isCanonicalPublicKey(decoded.mintPubkey) ||
      !isCanonicalPublicKey(decoded.sourceTokenAccountPubkey) ||
      !isCanonicalPublicKey(decoded.destinationTokenAccountPubkey) ||
      decoded.sourceTokenAccountPubkey === decoded.destinationTokenAccountPubkey ||
      !Number.isInteger(decoded.sourceAccountIndex) || decoded.sourceAccountIndex < 0 ||
      !Number.isInteger(decoded.destinationAccountIndex) || decoded.destinationAccountIndex < 0 ||
      decoded.sourceAccountIndex === decoded.destinationAccountIndex ||
      !isU64DecimalString(decoded.amountRaw, true) ||
      !isU64DecimalString(decoded.transferFeeRaw, true) ||
      !Array.isArray(decoded.tokenAccountBalanceEvidence) ||
      decoded.tokenAccountBalanceEvidence.length !== 2) return unavailable;
  const [source, destination] = decoded.tokenAccountBalanceEvidence;
  if (!source || !destination ||
      source.accountIndex !== decoded.sourceAccountIndex ||
      destination.accountIndex !== decoded.destinationAccountIndex ||
      source.pubkey !== decoded.sourceTokenAccountPubkey ||
      destination.pubkey !== decoded.destinationTokenAccountPubkey ||
      source.accountIndex === destination.accountIndex ||
      !isCanonicalPublicKey(source.pubkey) || !isCanonicalPublicKey(destination.pubkey) ||
      source.pubkey === destination.pubkey ||
      source.balanceDeltaAvailable !== true || destination.balanceDeltaAvailable !== true ||
      source.preTokenBalances?.length !== 1 || source.postTokenBalances?.length !== 1 ||
      destination.preTokenBalances?.length !== 1 || destination.postTokenBalances?.length !== 1) {
    return unavailable;
  }
  const rows = [
    source.preTokenBalances[0], source.postTokenBalances[0],
    destination.preTokenBalances[0], destination.postTokenBalances[0]
  ];
  if (rows.some(row => !row || !isCanonicalPublicKey(row.mint) ||
      !isCanonicalPublicKey(row.owner) || row.programId !== JUPITER_V6_TOKEN_2022_PROGRAM ||
      !isU64DecimalString(row.amount, true) || !Number.isInteger(row.decimals) ||
      row.decimals !== decoded.decimals) ||
      rows.some(row => row.mint !== rows[0].mint || row.programId !== rows[0].programId) ||
      rows[0].owner !== rows[1].owner || rows[2].owner !== rows[3].owner ||
      rows.some(row => row.mint !== decoded.mintPubkey) ||
      source.mintMatchesInstruction !== true || destination.mintMatchesInstruction !== true ||
      source.decimalsMatchInstruction !== true || destination.decimalsMatchInstruction !== true) {
    return unavailable;
  }
  const sourceDelta = BigInt(rows[1].amount) - BigInt(rows[0].amount);
  const destinationDelta = BigInt(rows[3].amount) - BigInt(rows[2].amount);
  const amount = BigInt(decoded.amountRaw);
  const fee = BigInt(decoded.transferFeeRaw);
  if (fee > amount) return unavailable;
  return Object.freeze({
    scope: "rpc-pre-post-token-balance-delta-observation-only",
    matchesDeclaredTransferAndFee: sourceDelta === -amount &&
      destinationDelta === amount - fee,
    verified: false,
    mint: rows[0].mint,
    tokenProgramId: rows[0].programId,
    sourceTokenAccountPubkey: source.pubkey,
    destinationTokenAccountPubkey: destination.pubkey,
    amountRaw: amount.toString(),
    declaredTransferFeeRaw: fee.toString(),
    sourceDeltaRaw: sourceDelta.toString(),
    destinationDeltaRaw: destinationDelta.toString()
  });
}

/**
 * Collect Token-2022 TransferCheckedWithFee observations with the canonical
 * [source, mint, destination, authority, multisig signers...] account layout.
 * The encoded fee is only the declared token-unit fee; this does not prove
 * the runtime charged it, that it was withheld/credited, or that it was later
 * cleared. It is never a native SOL cost.
 */
export function collectObservedToken2022TransferFeeEvidence(outerInstructions, innerInstructions) {
  if (!Array.isArray(outerInstructions) || !Array.isArray(innerInstructions)) {
    throw new Error("Token-2022 transfer-fee evidence inputs must be arrays");
  }
  const observations = [];
  const append = (item, scope) => {
    if (item?.decoded?.decoder !== "token-2022-transfer-checked-with-fee-v1") return;
    const decoded = item.decoded;
    const layout = decoded.accountLayout;
    if (item.programId !== JUPITER_V6_TOKEN_2022_PROGRAM ||
        !Number.isInteger(item.outerInstructionIndex) ||
        item.outerInstructionIndex < 0 || item.outerInstructionIndex > 255 ||
        !Array.isArray(item.accountPubkeys) ||
        !layout || !Number.isInteger(layout.observedAccountCount) ||
        layout.observedAccountCount < 0 || layout.observedAccountCount > 256 ||
        item.accountPubkeys.length !== layout.observedAccountCount ||
        item.accountPubkeys.some(value => !isCanonicalPublicKey(value)) ||
        layout.minimumAccountCount !== 4 ||
        layout.minimumSatisfied !== (layout.observedAccountCount >= 4) ||
        !isU64DecimalString(decoded.amountRaw, true) ||
        !isU64DecimalString(decoded.transferFeeRaw, true) ||
        !Number.isInteger(decoded.decimals) || decoded.decimals < 0 || decoded.decimals > 255 ||
        (scope === "cpi" && (!Number.isInteger(item.index) || item.index < 0 ||
          !isCanonicalPublicKey(item.parentProgramId)))) {
      throw new Error("Token-2022 transfer-fee evidence is malformed or bound to an unexpected program");
    }
    const enough = layout.minimumSatisfied === true;
    observations.push(Object.freeze({
      scope,
      outerInstructionIndex: item.outerInstructionIndex,
      ...(scope === "cpi" ? { invocationIndex: item.index, parentProgramId: item.parentProgramId } : {}),
      tokenProgramId: item.programId,
      instruction: "TransferCheckedWithFee",
      sourceTokenAccountPubkey: enough ? item.accountPubkeys[0] : null,
      mintPubkey: enough ? item.accountPubkeys[1] : null,
      destinationTokenAccountPubkey: enough ? item.accountPubkeys[2] : null,
      authorityPubkey: enough ? item.accountPubkeys[3] : null,
      amountRaw: decoded.amountRaw,
      declaredTransferFeeRaw: decoded.transferFeeRaw,
      decimals: decoded.decimals,
      accountLayout: layout,
      tokenAccountBalanceEvidence: decoded.tokenAccountBalanceEvidence ?? null,
      balanceFlowObservation: compareObservedToken2022TransferFeeBalanceFlow(decoded),
      tokenAccountRolesVerified: false,
      authorityVerified: false,
      transferFeeChargedVerified: false,
      withheldFeeCreditedVerified: false,
      withheldTransferFeeClearanceVerified: false,
      nativeLamportCost: null,
      semanticVerification: false
    }));
  };
  for (const item of outerInstructions) append(item, "outer");
  for (const item of innerInstructions) append(item, "cpi");
  return Object.freeze(observations);
}

/**
 * Decode Associated Token Program Create and CreateIdempotent observations.
 * An idempotent instruction can succeed without creating or funding a new ATA.
 */
export function decodeAssociatedTokenAccountCreationInstructionData(dataBase58, observedAccountCount) {
  if (!Number.isInteger(observedAccountCount) || observedAccountCount < 0 || observedAccountCount > 256) {
    throw new Error("Associated Token account count is invalid");
  }
  const data = decodeBase58(dataBase58);
  if (data.length !== 1 || (data[0] !== 0 && data[0] !== 1)) return null;
  return Object.freeze({
    decoder: "associated-token-account-create-v1",
    instruction: data[0] === 0 ? "Create" : "CreateIdempotent",
    accountLayout: Object.freeze({
      observedAccountCount,
      minimumAccountCount: 6,
      minimumSatisfied: observedAccountCount >= 6
    }),
    creationOutcome: data[0] === 0
      ? "create-instruction-observed"
      : "idempotent-outcome-unresolved",
    semanticVerification: false
  });
}

export function collectObservedAssociatedTokenAccountCreationEvidence(outerInstructions, innerInstructions) {
  if (!Array.isArray(outerInstructions) || !Array.isArray(innerInstructions)) {
    throw new Error("Associated Token account observation inputs must be arrays");
  }
  const observations = [];
  const append = (item, scope) => {
    if (item?.decoded?.decoder !== "associated-token-account-create-v1") return;
    const layout = item.decoded.accountLayout;
    if (item.programId !== "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL" ||
        !Number.isInteger(item.outerInstructionIndex) || item.outerInstructionIndex < 0 || item.outerInstructionIndex > 255 ||
        !layout || !Number.isInteger(layout.observedAccountCount) ||
        layout.observedAccountCount < 0 || layout.observedAccountCount > 6 ||
        !Array.isArray(item.accountPubkeys) ||
        item.accountPubkeys.length !== layout.observedAccountCount ||
        item.accountPubkeys.some(value => !isCanonicalPublicKey(value)) ||
        !["Create", "CreateIdempotent"].includes(item.decoded.instruction) ||
        layout.minimumAccountCount !== 6 ||
        layout.minimumSatisfied !== (layout.observedAccountCount >= 6) ||
        (scope === "cpi" && (!Number.isInteger(item.index) || item.index < 0 ||
          !isCanonicalPublicKey(item.parentProgramId)))) {
      throw new Error("Associated Token account evidence is malformed or bound to an unexpected program");
    }
    const complete = layout.minimumSatisfied === true &&
      item.accountPubkeys.slice(0, 6).every(isCanonicalPublicKey);
    const tokenProgramId = complete ? item.accountPubkeys[5] : null;
    if (complete && (item.accountPubkeys[4] !== "11111111111111111111111111111111" ||
        ![JUPITER_V6_TOKEN_PROGRAM, JUPITER_V6_TOKEN_2022_PROGRAM].includes(tokenProgramId))) {
      throw new Error("Associated Token account evidence has an unexpected System or Token program");
    }
    observations.push(Object.freeze({
      scope,
      outerInstructionIndex: item.outerInstructionIndex,
      ...(scope === "cpi" ? { invocationIndex: item.index, parentProgramId: item.parentProgramId } : {}),
      programId: item.programId,
      instruction: item.decoded.instruction,
      funderPubkey: complete ? item.accountPubkeys[0] : null,
      associatedTokenAccountPubkey: complete ? item.accountPubkeys[1] : null,
      walletPubkey: complete ? item.accountPubkeys[2] : null,
      mintPubkey: complete ? item.accountPubkeys[3] : null,
      systemProgramId: complete ? item.accountPubkeys[4] : null,
      tokenProgramId,
      creationOutcome: item.decoded.creationOutcome,
      accountLayout: layout,
      funderRoleVerified: false,
      associatedTokenAccountVerified: false,
      creationOutcomeVerified: false,
      rentLamports: null,
      rentDebitVerified: false,
      rentRefundVerified: false
    }));
  };
  for (const item of outerInstructions) append(item, "outer");
  for (const item of innerInstructions) append(item, "cpi");
  return Object.freeze(observations);
}

/**
 * Decode SPL Token / Token-2022 SyncNative as a structural observation only.
 * It synchronizes a native token account amount to lamports above its reserve;
 * it does not prove the account is WSOL or classify the lamport movement.
 */
export function decodeSyncNativeInstructionData(dataBase58, observedAccountCount) {
  if (!Number.isInteger(observedAccountCount) || observedAccountCount < 0 || observedAccountCount > 256) {
    throw new Error("SyncNative observed account count is invalid");
  }
  const data = decodeBase58(dataBase58);
  if (data.length !== 1 || data[0] !== 17) return null;
  return Object.freeze({
    decoder: "spl-token-sync-native-v1",
    instruction: "SyncNative",
    accountLayout: Object.freeze({
      observedAccountCount,
      minimumAccountCount: 1,
      minimumSatisfied: observedAccountCount >= 1
    }),
    semanticVerification: false
  });
}

export function collectObservedSyncNativeEvidence(outerInstructions, innerInstructions) {
  if (!Array.isArray(outerInstructions) || !Array.isArray(innerInstructions)) {
    throw new Error("SyncNative observation inputs must be arrays");
  }
  const observations = [];
  const append = (item, scope) => {
    if (item?.decoded?.decoder !== "spl-token-sync-native-v1") return;
    const layout = item.decoded.accountLayout;
    if (![JUPITER_V6_TOKEN_PROGRAM, JUPITER_V6_TOKEN_2022_PROGRAM].includes(item.programId) ||
        !Number.isInteger(item.outerInstructionIndex) || item.outerInstructionIndex < 0 || item.outerInstructionIndex > 255 ||
        !Array.isArray(item.accountPubkeys) ||
        !layout || !Number.isInteger(layout.observedAccountCount) ||
        layout.observedAccountCount < 0 || layout.observedAccountCount > 1 ||
        item.accountPubkeys.length !== layout.observedAccountCount ||
        item.accountPubkeys.some(value => !isCanonicalPublicKey(value)) ||
        layout.minimumAccountCount !== 1 ||
        layout.minimumSatisfied !== (layout.observedAccountCount >= 1) ||
        (scope === "cpi" && (!Number.isInteger(item.index) || item.index < 0 ||
          !isCanonicalPublicKey(item.parentProgramId)))) {
      throw new Error("SyncNative evidence is malformed or bound to an unexpected program");
    }
    observations.push(Object.freeze({
      scope,
      outerInstructionIndex: item.outerInstructionIndex,
      ...(scope === "cpi" ? { invocationIndex: item.index, parentProgramId: item.parentProgramId } : {}),
      tokenProgramId: item.programId,
      tokenProgramKind: item.programId === JUPITER_V6_TOKEN_PROGRAM ? "spl-token" : "token-2022",
      instruction: "SyncNative",
      tokenAccountPubkey: layout.minimumSatisfied && isCanonicalPublicKey(item.accountPubkeys[0])
        ? item.accountPubkeys[0] : null,
      tokenAccountIndex: Number.isInteger(item.accountIndexes?.[0]) ? item.accountIndexes[0] : null,
      tokenAccountBalanceEvidence: item.decoded.tokenAccountBalanceEvidence ?? null,
      accountLayout: layout,
      nativeMintVerified: false,
      synchronizedLamports: null,
      wrappedSolAmountVerified: false
    }));
  };
  for (const item of outerInstructions) append(item, "outer");
  for (const item of innerInstructions) append(item, "cpi");
  return Object.freeze(observations);
}

/**
 * Decode Token-2022 transfer-fee management instructions (extension tag 26).
 * These are token-unit movements/observations, never native-lamport costs.
 */
/**
 * Compare SyncNative token-amount deltas with the same account's lamport delta.
 * The rent-exempt reserve is not independently established here, so this is
 * consistency evidence only and never proves WSOL funding or principal flow.
 */
export function compareObservedSyncNativeToBalanceDeltas(observations, nativeBalanceDeltas) {
  if (!Array.isArray(observations) || !Array.isArray(nativeBalanceDeltas)) {
    throw new Error("SyncNative balance comparison inputs must be arrays");
  }
  const nativeRows = new Map();
  const nativeIndexes = new Set();
  for (const row of nativeBalanceDeltas) {
    if (!row || !isCanonicalPublicKey(row.pubkey) ||
        !Number.isInteger(row.accountIndex) || row.accountIndex < 0 || row.accountIndex > 255 ||
        nativeIndexes.has(row.accountIndex) ||
        typeof row.deltaLamports !== "string" ||
        !/^(?:0|-?[1-9][0-9]*)$/.test(row.deltaLamports) ||
        ((row.preBalanceLamports === undefined) !== (row.postBalanceLamports === undefined)) ||
        (row.preBalanceLamports !== undefined &&
          (!isU64DecimalString(row.preBalanceLamports, true) ||
           !isU64DecimalString(row.postBalanceLamports, true) ||
           (BigInt(row.postBalanceLamports) - BigInt(row.preBalanceLamports)).toString() !== row.deltaLamports)) ||
        nativeRows.has(row.pubkey)) {
      throw new Error("SyncNative native balance inventory is malformed or duplicated");
    }
    nativeIndexes.add(row.accountIndex);
    nativeRows.set(row.pubkey, row);
  }
  return Object.freeze(observations.map(row => {
    if (!row || !["outer", "cpi"].includes(row.scope) ||
        !isCanonicalPublicKey(row.tokenAccountPubkey) ||
        !Number.isInteger(row.tokenAccountIndex) || row.tokenAccountIndex < 0 ||
        !Array.isArray(row.tokenAccountBalanceEvidence) ||
        row.tokenAccountBalanceEvidence.length !== 1) {
      throw new Error("SyncNative observation is malformed or missing account binding");
    }
    const token = row.tokenAccountBalanceEvidence[0];
    const native = nativeRows.get(row.tokenAccountPubkey) ?? null;
    const tokenDelta = token?.balanceDeltaAvailable === true &&
      typeof token.balanceDeltaRaw === "string" &&
      /^(?:0|-?[1-9][0-9]*)$/.test(token.balanceDeltaRaw)
      ? BigInt(token.balanceDeltaRaw) : null;
    const nativeDelta = native ? BigInt(native.deltaLamports) : null;
    const matches = tokenDelta !== null && nativeDelta !== null &&
      token.accountIndex === row.tokenAccountIndex &&
      native.accountIndex === row.tokenAccountIndex &&
      token.pubkey === row.tokenAccountPubkey &&
      token.mintMatchesInstruction === true &&
      token.decimalsMatchInstruction === true &&
      tokenDelta === nativeDelta;
    return Object.freeze({
      scope: "same-account-token-and-lamport-delta-observation-only",
      tokenAccountPubkey: row.tokenAccountPubkey,
      tokenAccountIndex: row.tokenAccountIndex,
      tokenAmountDeltaRaw: tokenDelta?.toString() ?? null,
      nativeLamportDelta: nativeDelta?.toString() ?? null,
      tokenAndLamportDeltasMatch: matches,
      verified: false,
      rentExemptReserveVerified: false,
      wsolPrincipalFlowVerified: false
    });
  }));
}

export function decodeToken2022TransferFeeManagementInstructionData(dataBase58, observedAccountCount) {
  if (!Number.isInteger(observedAccountCount) || observedAccountCount < 0 || observedAccountCount > 256) {
    throw new Error("Token-2022 transfer-fee management observed account count is invalid");
  }
  const data = decodeBase58(dataBase58);
  if (data[0] !== 26) return null;
  if (data[1] === 2 && data.length === 2) {
    return Object.freeze({
      decoder: "token-2022-transfer-fee-management-v1",
      instruction: "WithdrawWithheldTokensFromMint",
      declaredSourceAccountCount: null,
      accountLayout: Object.freeze({ observedAccountCount, minimumAccountCount: 3, minimumSatisfied: observedAccountCount >= 3 }),
      semanticVerification: false
    });
  }
  if (data[1] === 3 && data.length === 3) {
    const declaredSourceAccountCount = data[2];
    return Object.freeze({
      decoder: "token-2022-transfer-fee-management-v1",
      instruction: "WithdrawWithheldTokensFromAccounts",
      declaredSourceAccountCount,
      accountLayout: Object.freeze({
        observedAccountCount,
        minimumAccountCount: 3 + declaredSourceAccountCount,
        minimumSatisfied: observedAccountCount >= 3 + declaredSourceAccountCount
      }),
      semanticVerification: false
    });
  }
  if (data[1] === 4 && data.length === 2) {
    return Object.freeze({
      decoder: "token-2022-transfer-fee-management-v1",
      instruction: "HarvestWithheldTokensToMint",
      declaredSourceAccountCount: observedAccountCount > 0 ? observedAccountCount - 1 : null,
      accountLayout: Object.freeze({ observedAccountCount, minimumAccountCount: 1, minimumSatisfied: observedAccountCount >= 1 }),
      semanticVerification: false
    });
  }
  return null;
}

export function collectObservedToken2022TransferFeeManagementEvidence(outerInstructions, innerInstructions) {
  if (!Array.isArray(outerInstructions) || !Array.isArray(innerInstructions)) {
    throw new Error("Token-2022 transfer-fee management inputs must be arrays");
  }
  const observations = [];
  const append = (item, scope) => {
    if (item?.decoded?.decoder !== "token-2022-transfer-fee-management-v1") return;
    const layout = item.decoded.accountLayout;
    if (item.programId !== JUPITER_V6_TOKEN_2022_PROGRAM ||
        !Number.isInteger(item.outerInstructionIndex) || item.outerInstructionIndex < 0 || item.outerInstructionIndex > 255 ||
        !Array.isArray(item.accountPubkeys) ||
        !layout || !Number.isInteger(layout.observedAccountCount) ||
        layout.observedAccountCount < 0 || layout.observedAccountCount > 256 ||
        item.accountPubkeys.length !== layout.observedAccountCount ||
        !Number.isInteger(layout.minimumAccountCount) || layout.minimumAccountCount < 1 ||
        layout.minimumSatisfied !== (layout.observedAccountCount >= layout.minimumAccountCount) ||
        (scope === "cpi" && (!Number.isInteger(item.index) || item.index < 0 ||
          !isCanonicalPublicKey(item.parentProgramId)))) {
      throw new Error("Token-2022 transfer-fee management evidence is malformed or bound to an unexpected program");
    }
    const instruction = item.decoded.instruction;
    const sourceCount = item.decoded.declaredSourceAccountCount;
    const expectedMinimum = instruction === "WithdrawWithheldTokensFromMint" ? 3
      : instruction === "WithdrawWithheldTokensFromAccounts" &&
        Number.isInteger(sourceCount) && sourceCount >= 0 && sourceCount <= 255 ? 3 + sourceCount
      : instruction === "HarvestWithheldTokensToMint" &&
        Number.isInteger(sourceCount) && sourceCount >= 0 && sourceCount <= 255 ? 1
      : null;
    if (expectedMinimum === null || layout.minimumAccountCount !== expectedMinimum ||
        (instruction === "WithdrawWithheldTokensFromMint" && sourceCount !== null) ||
        (instruction === "HarvestWithheldTokensToMint" &&
          sourceCount !== Math.max(0, layout.observedAccountCount - 1)) ||
        item.accountPubkeys.some(value => !isCanonicalPublicKey(value))) {
      throw new Error("Token-2022 transfer-fee management instruction layout is inconsistent");
    }
    const enough = layout.minimumSatisfied === true;
    let mintPubkey = null, destinationTokenAccountPubkey = null, sourceTokenAccountPubkeys = [];
    if (enough && instruction === "WithdrawWithheldTokensFromMint") {
      mintPubkey = item.accountPubkeys[0];
      destinationTokenAccountPubkey = item.accountPubkeys[1];
    } else if (enough && instruction === "WithdrawWithheldTokensFromAccounts") {
      mintPubkey = item.accountPubkeys[0];
      destinationTokenAccountPubkey = item.accountPubkeys[1];
      sourceTokenAccountPubkeys = item.accountPubkeys.slice(item.accountPubkeys.length - sourceCount);
    } else if (enough && instruction === "HarvestWithheldTokensToMint") {
      mintPubkey = item.accountPubkeys[0];
      sourceTokenAccountPubkeys = item.accountPubkeys.slice(1);
    }
    const allKeys = [mintPubkey, destinationTokenAccountPubkey, ...sourceTokenAccountPubkeys].filter(value => value !== null);
    if (allKeys.some(value => !isCanonicalPublicKey(value))) {
      throw new Error("Token-2022 transfer-fee management account key is invalid");
    }
    observations.push(Object.freeze({
      scope,
      outerInstructionIndex: item.outerInstructionIndex,
      ...(scope === "cpi" ? { invocationIndex: item.index, parentProgramId: item.parentProgramId } : {}),
      tokenProgramId: item.programId,
      instruction,
      mintPubkey,
      destinationTokenAccountPubkey,
      sourceTokenAccountPubkeys: Object.freeze(sourceTokenAccountPubkeys),
      declaredSourceAccountCount: sourceCount,
      accountLayout: layout,
      withheldTokenAmountRaw: null,
      nativeLamportCost: null,
      authorityVerified: false,
      semanticVerification: false
    }));
  };
  for (const item of outerInstructions) append(item, "outer");
  for (const item of innerInstructions) append(item, "cpi");
  return Object.freeze(observations);
}

function decodeObservedInstructionSemantics(programId, dataBase58, accountPubkeys, meta, accountKeys, accountIndexes) {
  const data = decodeBase58(dataBase58);
  const readU64 = offset => {
    let value = 0n;
    for (let index = 0; index < 8; index++) value |= BigInt(data[offset + index]) << BigInt(index * 8);
    return value.toString();
  };
  // Decode fixed wire layouts and report only the minimum account count.
  // This does not establish account roles, ownership, mint identity, authority,
  // or economic value flow. Multisig signer accounts may extend token layouts.
  const accountLayout = minimum => Object.freeze({
    observedAccountCount: accountPubkeys.length,
    minimumAccountCount: minimum,
    minimumSatisfied: accountPubkeys.length >= minimum
  });
  const raydiumProgramId = programId === "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C" ||
    programId === "DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb";
  if (raydiumProgramId && data.length === 24 &&
      data[0] === 0x8f && data[1] === 0xbe && data[2] === 0x5a && data[3] === 0xda &&
      data[4] === 0xc4 && data[5] === 0x1e && data[6] === 0x33 && data[7] === 0xde) {
    return decodeRaydiumCpmmSwapBaseInputInstruction({
      cluster: programId === "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C"
        ? "mainnet-beta" : "devnet",
      invokedProgramId: programId,
      accountPubkeys,
      dataBase58
    });
  }
  if (programId === JUPITER_V6_TOKEN_2022_PROGRAM) {
    const transferFeeEvidence = decodeToken2022TransferCheckedWithFeeInstructionData(
      dataBase58, accountPubkeys.length
    );
    if (transferFeeEvidence) {
      return Object.freeze({
        ...transferFeeEvidence,
        mintPubkey: accountPubkeys[1],
        sourceTokenAccountPubkey: accountPubkeys[0],
        destinationTokenAccountPubkey: accountPubkeys[2],
        sourceAccountIndex: accountIndexes[0],
        destinationAccountIndex: accountIndexes[2],
        tokenAccountBalanceEvidence: collectTokenAccountBalanceEvidence(
          meta, accountKeys,
          [accountIndexes[0], accountIndexes[2]].filter(Number.isInteger),
          programId, accountPubkeys[1], transferFeeEvidence.decimals
        )
      });
    }
  }
  if (programId === JUPITER_V6_TOKEN_2022_PROGRAM) {
    const transferFeeManagementEvidence = decodeToken2022TransferFeeManagementInstructionData(
      dataBase58, accountPubkeys.length
    );
    if (transferFeeManagementEvidence) return transferFeeManagementEvidence;
  }
  if ((programId === JUPITER_V6_TOKEN_PROGRAM || programId === JUPITER_V6_TOKEN_2022_PROGRAM)) {
    const syncNativeEvidence = decodeSyncNativeInstructionData(dataBase58, accountPubkeys.length);
    if (syncNativeEvidence) {
      return Object.freeze({
        ...syncNativeEvidence,
        tokenAccountPubkey: accountPubkeys[0] ?? null,
        tokenAccountIndex: accountIndexes[0] ?? null,
        tokenAccountBalanceEvidence: Number.isInteger(accountIndexes[0])
          ? collectTokenAccountBalanceEvidence(
              meta, accountKeys, [accountIndexes[0]], programId, SOL_MINT, 9
            )
          : null
      });
    }
  }
  if ((programId === JUPITER_V6_TOKEN_PROGRAM || programId === JUPITER_V6_TOKEN_2022_PROGRAM) &&
      data.length === 1 && data[0] === 9) {
    return Object.freeze({
      decoder: "spl-token-close-account-v1",
      instruction: "CloseAccount",
      accountLayout: accountLayout(3),
      semanticVerification: false
    });
  }
  if ((programId === JUPITER_V6_TOKEN_PROGRAM || programId === JUPITER_V6_TOKEN_2022_PROGRAM) &&
      data.length === 9 && data[0] === 3) {
    return Object.freeze({ decoder: "spl-token-transfer-v1", instruction: "Transfer", amountRaw: readU64(1), accountLayout: accountLayout(3), tokenAccountBalanceEvidence: collectTokenAccountBalanceEvidence(meta, accountKeys, accountIndexes.slice(0, 2), programId, null), semanticVerification: false });
  }
  if ((programId === JUPITER_V6_TOKEN_PROGRAM || programId === JUPITER_V6_TOKEN_2022_PROGRAM) &&
      data.length === 10 && data[0] === 12) {
    return Object.freeze({ decoder: "spl-token-transfer-checked-v1", instruction: "TransferChecked", amountRaw: readU64(1), decimals: data[9], accountLayout: accountLayout(4), tokenAccountBalanceEvidence: collectTokenAccountBalanceEvidence(meta, accountKeys, [accountIndexes[0], accountIndexes[2]].filter(Number.isInteger), programId, accountPubkeys[1], data[9]), semanticVerification: false });
  }
  if (programId === SOLANA_VOTE_PROGRAM) {
    const voteWithdrawalEvidence = decodeVoteWithdrawalInstructionData(
      dataBase58, accountPubkeys.length
    );
    if (voteWithdrawalEvidence) return voteWithdrawalEvidence;
  }
  if (programId === SOLANA_STAKE_PROGRAM) {
    const stakeSplitEvidence = decodeStakeSplitInstructionData(dataBase58, accountPubkeys.length);
    if (stakeSplitEvidence) return stakeSplitEvidence;
    const stakeWithdrawalEvidence = decodeStakeWithdrawalInstructionData(
      dataBase58, accountPubkeys.length
    );
    if (stakeWithdrawalEvidence) return stakeWithdrawalEvidence;
    const stakeMergeEvidence = decodeStakeMergeInstructionData(
      dataBase58, accountPubkeys.length
    );
    if (stakeMergeEvidence) return stakeMergeEvidence;
    const stakeMoveStakeEvidence = decodeStakeMoveStakeInstructionData(
      dataBase58, accountPubkeys.length
    );
    if (stakeMoveStakeEvidence) return stakeMoveStakeEvidence;
    const stakeMoveLamportsEvidence = decodeStakeMoveLamportsInstructionData(
      dataBase58, accountPubkeys.length
    );
    if (stakeMoveLamportsEvidence) return stakeMoveLamportsEvidence;
  }
  if (programId === JUPITER_V6_SYSTEM_PROGRAM) {
    const nonceWithdrawalEvidence = decodeSystemNonceWithdrawalInstructionData(
      dataBase58, accountPubkeys.length
    );
    if (nonceWithdrawalEvidence) return nonceWithdrawalEvidence;
    const createAccountEvidence = decodeSystemCreateAccountInstructionData(
      dataBase58, accountPubkeys.length
    );
    if (createAccountEvidence) return createAccountEvidence;
    const seededEvidence = decodeSystemSeededInstructionData(
      dataBase58, accountPubkeys.length
    );
    if (seededEvidence) return seededEvidence;
  }
  if (programId === JUPITER_V6_SYSTEM_PROGRAM && data.length === 12 &&
      data[0] === 2 && data[1] === 0 && data[2] === 0 && data[3] === 0) {
    return Object.freeze({ decoder: "solana-system-transfer-v1", instruction: "Transfer", lamports: readU64(4), accountLayout: accountLayout(2), semanticVerification: false });
  }
  if (programId === "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL") {
    const associatedTokenEvidence = decodeAssociatedTokenAccountCreationInstructionData(
      dataBase58, accountPubkeys.length
    );
    if (associatedTokenEvidence) return associatedTokenEvidence;
  }
  if (programId === SOLANA_COMPUTE_BUDGET_PROGRAM) {
    const computeBudgetEvidence = decodeComputeBudgetInstructionData(dataBase58);
    if (computeBudgetEvidence) return computeBudgetEvidence;
  }
  return Object.freeze({ decoder: "unrecognized", instruction: null, semanticVerification: false });
}

/**
 * Produces an observation-only inventory of recognized System, Vote, and
 * Stake Program native SOL movements, including transfers, nonce and vote
 * withdrawals, stake splits, stake withdrawals, merges, and stake moves.
 * It deliberately does not claim completeness: other instructions,
 * program-specific CPI behavior, account ownership/state, and authority
 * need independent proof.
 */
export function collectObservedNativeTransferEvidence(outerInstructions, innerInstructions) {
  if (!Array.isArray(outerInstructions) || !Array.isArray(innerInstructions)) {
    throw new Error("Native transfer observation inputs must be arrays");
  }
  const observations = [];
  const append = (item, scope) => {
    const decoder = item?.decoded?.decoder;
    const isSeeded = decoder === "solana-system-transfer-with-seed-v1";
    const isNonceWithdrawal = decoder === "solana-system-withdraw-nonce-v1";
    const isStakeWithdrawal = decoder === "solana-stake-withdraw-v1";
    const isStakeSplit = decoder === "solana-stake-split-v1";
    const isStakeMerge = decoder === "solana-stake-merge-v1";
    const isVoteWithdrawal = decoder === "solana-vote-withdraw-v1";
    const isStakeMoveStake = decoder === "solana-stake-move-stake-v1";
    const isStakeMoveLamports = decoder === "solana-stake-move-lamports-v1";
    if (decoder !== "solana-system-transfer-v1" && !isSeeded &&
        !isNonceWithdrawal && !isVoteWithdrawal && !isStakeWithdrawal && !isStakeSplit &&
        !isStakeMerge && !isStakeMoveStake && !isStakeMoveLamports) return;
    const decoded = item.decoded;
    const layout = decoded.accountLayout;
    const minimum = isSeeded || isVoteWithdrawal || isStakeSplit || isStakeMoveStake || isStakeMoveLamports ? 3
      : isNonceWithdrawal ? 5
      : (isStakeWithdrawal || isStakeMerge)
        ? (layout?.layoutVariant === "legacy-sysvars" ? 5 : 3)
      : 2;
    const maxAccounts = isSeeded ? 256 : (isStakeWithdrawal || isStakeMerge) ? 6
      : isNonceWithdrawal ? 5 : (isVoteWithdrawal || isStakeSplit || isStakeMoveStake || isStakeMoveLamports) ? 3 : 2;
    const stakeWithdrawalMetasValid = !isStakeWithdrawal ||
      (layout?.layoutVariant === "compact"
        ? (layout.observedAccountCount < 3 ||
          (layout.observedAccountCount <= 4 &&
            item.accountPubkeys?.[2] !== "SysvarC1ock11111111111111111111111111111111"))
        : layout?.layoutVariant === "legacy-sysvars" &&
          layout.observedAccountCount >= 5 &&
          item.accountPubkeys?.[2] === "SysvarC1ock11111111111111111111111111111111" &&
          item.accountPubkeys?.[3] === "SysvarStakeHistory1111111111111111111111111");
    const stakeMergeMetasValid = !isStakeMerge ||
      (layout?.layoutVariant === "compact"
        ? (layout.observedAccountCount < 3 ||
          (layout.observedAccountCount === 3 &&
            item.accountPubkeys?.[2] !== "SysvarC1ock11111111111111111111111111111111"))
        : layout?.layoutVariant === "legacy-sysvars" &&
          layout.observedAccountCount === 5 &&
          item.accountPubkeys?.[2] === "SysvarC1ock11111111111111111111111111111111" &&
          item.accountPubkeys?.[3] === "SysvarStakeHistory1111111111111111111111111") &&
      (!isStakeMerge || item.accountPubkeys?.[0] !== item.accountPubkeys?.[1]);
    const expectedProgramId = isVoteWithdrawal ? SOLANA_VOTE_PROGRAM
      : (isStakeWithdrawal || isStakeSplit || isStakeMerge ||
        isStakeMoveStake || isStakeMoveLamports)
        ? SOLANA_STAKE_PROGRAM : JUPITER_V6_SYSTEM_PROGRAM;
    if (item.programId !== expectedProgramId ||
        !Number.isInteger(item.outerInstructionIndex) ||
        item.outerInstructionIndex < 0 || item.outerInstructionIndex > 255 ||
        (!isStakeMerge && !isU64DecimalString(decoded.lamports, true)) ||
        (isStakeMerge && (decoded.lamports !== undefined ||
          decoded.amountEncoding !== "source-account-full-drain")) ||
        (isSeeded && (typeof decoded.seed !== "string" ||
          new TextEncoder().encode(decoded.seed).length > 32 ||
          !isCanonicalPublicKey(decoded.sourceOwnerProgramId))) ||
        !layout || !Number.isInteger(layout.observedAccountCount) ||
        layout.observedAccountCount < 0 || layout.observedAccountCount > maxAccounts ||
        !Array.isArray(item.accountPubkeys) ||
        item.accountPubkeys.length !== layout.observedAccountCount ||
        item.accountPubkeys.some(value => !isCanonicalPublicKey(value)) ||
        !stakeWithdrawalMetasValid || !stakeMergeMetasValid ||
        layout.minimumAccountCount !== minimum ||
        layout.minimumSatisfied !== (layout.observedAccountCount >= minimum) ||
        (scope === "cpi" && (!Number.isInteger(item.index) || item.index < 0 ||
          !isCanonicalPublicKey(item.parentProgramId)))) {
      throw new Error("Recognized native transfer evidence is malformed or bound to an unexpected program");
    }
    const completeAccountPair = layout.minimumSatisfied === true;
    if ((isStakeMoveStake || isStakeMoveLamports) && completeAccountPair &&
        item.accountPubkeys[0] === item.accountPubkeys[1]) {
      throw new Error("Stake movement source and destination accounts must differ");
    }
    observations.push(Object.freeze({
      scope,
      outerInstructionIndex: item.outerInstructionIndex,
      ...(scope === "cpi" ? {
        invocationIndex: item.index,
        parentProgramId: item.parentProgramId
      } : {}),
      programId: item.programId,
      instruction: isSeeded ? "TransferWithSeed"
        : isNonceWithdrawal ? "WithdrawNonceAccount"
        : isVoteWithdrawal ? "WithdrawVote"
        : isStakeWithdrawal ? "Withdraw"
        : isStakeSplit ? "Split"
        : isStakeMerge ? "Merge"
        : isStakeMoveStake ? "MoveStake"
        : isStakeMoveLamports ? "MoveLamports" : "Transfer",
      ...(isSeeded ? {
        basePubkey: completeAccountPair ? item.accountPubkeys[1] : null,
        seed: decoded.seed,
        sourceOwnerProgramId: decoded.sourceOwnerProgramId
      } : {}),
      sourcePubkey: completeAccountPair
        ? item.accountPubkeys[isStakeMerge ? 1 : 0] : null,
      destinationPubkey: completeAccountPair
        ? item.accountPubkeys[isStakeMerge ? 0 : isSeeded ? 2 : 1] : null,
      lamports: isStakeMerge ? null : decoded.lamports,
      ...(isStakeMerge ? { amountSemantics: "source-account-full-drain" } : {}),
      accountLayout: layout
    }));
  };
  for (const item of outerInstructions) append(item, "outer");
  for (const item of innerInstructions) append(item, "cpi");
  return Object.freeze(observations);
}


/**
 * Compares recognized native SOL outflow flows with finalized native balance
 * deltas. Residuals are observations only: other instructions,
 * transaction fees, rent, tips, and unrelated transfers can affect the same
 * accounts, so this comparison cannot establish complete native-cost proof.
 */
export function compareObservedNativeTransfersToBalanceDeltas(observations, nativeBalanceDeltas) {
  if (!Array.isArray(observations) || !Array.isArray(nativeBalanceDeltas)) {
    throw new Error("Native transfer comparison inputs must be arrays");
  }
  const balances = new Map();
  const accountIndexes = new Set();
  for (const row of nativeBalanceDeltas) {
    if (!row || typeof row !== "object" ||
        !Number.isInteger(row.accountIndex) || row.accountIndex < 0 || row.accountIndex > 255 ||
        accountIndexes.has(row.accountIndex) ||
        !isCanonicalPublicKey(row.pubkey) ||
        !(typeof row.deltaLamports === "string" && /^(0|-?[1-9][0-9]*)$/.test(row.deltaLamports)) ||
        ((row.preBalanceLamports === undefined) !== (row.postBalanceLamports === undefined)) ||
        (row.preBalanceLamports !== undefined &&
          (!isU64DecimalString(row.preBalanceLamports, true) ||
           !isU64DecimalString(row.postBalanceLamports, true) ||
           (BigInt(row.postBalanceLamports) - BigInt(row.preBalanceLamports)).toString() !== row.deltaLamports)) ||
        balances.has(row.pubkey)) {
      throw new Error("Native balance delta inventory is malformed or contains duplicate accounts");
    }
    accountIndexes.add(row.accountIndex);
    balances.set(row.pubkey, row);
  }
  const expectedNet = new Map();
  for (const observation of observations) {
    if (!observation || typeof observation !== "object" ||
        !isCanonicalPublicKey(observation.sourcePubkey) ||
        !isCanonicalPublicKey(observation.destinationPubkey) ||
        observation.sourcePubkey === observation.destinationPubkey ||
        !balances.has(observation.sourcePubkey) ||
        !balances.has(observation.destinationPubkey)) {
      throw new Error("Observed native transfer is incomplete or absent from finalized balance keys");
    }
    let amount;
    if (observation.instruction === "Merge" &&
        observation.amountSemantics === "source-account-full-drain" &&
        observation.lamports === null) {
      const sourceBalance = balances.get(observation.sourcePubkey);
      if (sourceBalance.preBalanceLamports === undefined ||
          sourceBalance.postBalanceLamports !== "0" ||
          BigInt(sourceBalance.deltaLamports) >= 0n ||
          -BigInt(sourceBalance.deltaLamports) !== BigInt(sourceBalance.preBalanceLamports)) {
        throw new Error("Stake merge source is not proven to be a complete finalized account drain");
      }
      amount = BigInt(sourceBalance.preBalanceLamports);
      if (amount <= 0n) {
        throw new Error("Stake merge source drain amount is invalid");
      }
    } else {
      if (!isU64DecimalString(observation.lamports, true) ||
          observation.amountSemantics !== undefined) {
        throw new Error("Observed native transfer amount is malformed");
      }
      amount = BigInt(observation.lamports);
    }
    expectedNet.set(observation.sourcePubkey,
      (expectedNet.get(observation.sourcePubkey) ?? 0n) - amount);
    expectedNet.set(observation.destinationPubkey,
      (expectedNet.get(observation.destinationPubkey) ?? 0n) + amount);
  }
  return Object.freeze([...expectedNet.entries()].map(([pubkey, expected]) => {
    const balance = balances.get(pubkey);
    const actual = BigInt(balance.deltaLamports);
    return Object.freeze({
      accountIndex: balance.accountIndex,
      pubkey,
      observedTransferNetLamports: expected.toString(),
      nativeBalanceDeltaLamports: actual.toString(),
      residualLamports: (actual - expected).toString()
    });
  }));
}

/**
 * Inventory every top-level instruction program without guessing builtin status.
 * Agave's default CU calculation depends on the runtime builtin filter and
 * feature set at the transaction slot; a program ID list alone is not enough
 * to classify migrating builtins historically.
 */
export function collectObservedTopLevelInstructionProgramInventory(outerInstructions) {
  if (!Array.isArray(outerInstructions) || outerInstructions.length > 256) {
    throw new Error("Top-level instruction inventory inputs must be a bounded array");
  }
  const observations = outerInstructions.map((item, index) => {
    if (!item || typeof item !== "object" ||
        item.outerInstructionIndex !== index ||
        !isCanonicalPublicKey(item.programId)) {
      throw new Error("Top-level instruction program inventory is malformed or out of order");
    }
    return Object.freeze({
      outerInstructionIndex: index,
      programId: item.programId,
      builtinClassification: "unresolved"
    });
  });
  const counts = new Map();
  for (const row of observations) counts.set(row.programId, (counts.get(row.programId) ?? 0) + 1);
  return Object.freeze({
    instructionCount: observations.length,
    // Map insertion order preserves first appearance in the transaction.
    programCounts: Object.freeze([...counts.entries()]
      .map(([programId, count]) => Object.freeze({
        programId,
        count,
        builtinClassification: "unresolved"
      }))),
    instructions: Object.freeze(observations),
    builtinClassificationComplete: false,
    defaultComputeUnitLimitDerivable: false
  });
}

/**
 * Collects recognized Compute Budget instruction observations from outer and
 * CPI traces. Only unique, structurally valid top-level settings on legacy/v0
 * transactions are marked as configuration candidates. This does not prove
 * runtime acceptance or independently establish the transaction's fee.
 */
export function collectObservedComputeBudgetEvidence(outerInstructions, innerInstructions, transactionVersion = null) {
  if (!Array.isArray(outerInstructions) || !Array.isArray(innerInstructions)) {
    throw new Error("Compute Budget observation inputs must be arrays");
  }
  const observations = [];
  const append = (item, scope) => {
    if (item?.decoded?.decoder !== "solana-compute-budget-v1") return;
    if (item.programId !== SOLANA_COMPUTE_BUDGET_PROGRAM) {
      throw new Error("Compute Budget observation is bound to an unexpected program");
    }
    if (!Number.isInteger(item.outerInstructionIndex) ||
        item.outerInstructionIndex < 0 || item.outerInstructionIndex > 255 ||
        (scope === "cpi" && (!Number.isInteger(item.index) || item.index < 0 ||
          !isCanonicalPublicKey(item.parentProgramId)))) {
      throw new Error("Compute Budget observation instruction location is malformed");
    }
    const decoded = item.decoded;
    const allowed = {
      SetComputeUnitLimit: ["computeUnitLimit"],
      SetComputeUnitPrice: ["microLamportsPerComputeUnit"],
      SetLoadedAccountsDataSizeLimit: ["loadedAccountsDataSizeLimit"],
      RequestHeapFrame: ["heapFrameBytes"]
    }[decoded.instruction];
    if (!allowed || allowed.some(field => !(
      (field === "microLamportsPerComputeUnit"
        ? isU64DecimalString(decoded[field], true)
        : Number.isInteger(decoded[field]) && decoded[field] >= 0 && decoded[field] <= 0xffffffff)
    ))) {
      throw new Error("Compute Budget observation fields are malformed");
    }
    const configurationValueValid = decoded.instruction === "RequestHeapFrame"
      ? decoded.heapFrameBytes >= 32 * 1024 &&
        decoded.heapFrameBytes <= 256 * 1024 &&
        decoded.heapFrameBytes % 1024 === 0
      : decoded.instruction === "SetLoadedAccountsDataSizeLimit"
        ? decoded.loadedAccountsDataSizeLimit > 0
        : true;
    observations.push(Object.freeze({
      scope,
      outerInstructionIndex: item.outerInstructionIndex,
      ...(scope === "cpi" ? {
        invocationIndex: item.index,
        parentProgramId: item.parentProgramId
      } : {}),
      programId: item.programId,
      instruction: decoded.instruction,
      ...Object.fromEntries(allowed.map(field => [field, decoded[field]])),
      configurationValueValid,
      // Compute Budget configuration is transaction-level: CPI observations
      // are retained for audit but are never treated as effective settings.
      // Compute Budget instructions configure legacy/v0 transactions only.
      // Invalid values and duplicate variants cannot be effective settings.
      // In v1 they are no-ops; an unknown version is not enough to infer effect.
      effectiveTransactionConfigCandidate:
        (transactionVersion === "legacy" || transactionVersion === 0) &&
        scope === "outer" && configurationValueValid
    }));
  };
  for (const item of outerInstructions) append(item, "outer");
  for (const item of innerInstructions) append(item, "cpi");
  const topLevelCounts = new Map();
  for (const row of observations) {
    if (row.scope === "outer") {
      topLevelCounts.set(row.instruction, (topLevelCounts.get(row.instruction) ?? 0) + 1);
    }
  }
  return Object.freeze(observations.map(row => {
    const duplicateTopLevelSetting = row.scope === "outer" &&
      (topLevelCounts.get(row.instruction) ?? 0) > 1;
    return Object.freeze({
      ...row,
      duplicateTopLevelSetting,
      effectiveTransactionConfigCandidate:
        (transactionVersion === "legacy" || transactionVersion === 0) &&
        row.scope === "outer" && row.configurationValueValid && !duplicateTopLevelSetting
    });
  }));
}

/**
 * Inventory of fixed-layout System Program CreateAccount instructions.
 * The lamport amount is an observed account-creation funding value, not a
 * verified rent charge or a complete rent/refund classification.
 */
export function collectObservedNativeAccountCreationEvidence(outerInstructions, innerInstructions) {
  if (!Array.isArray(outerInstructions) || !Array.isArray(innerInstructions)) {
    throw new Error("Native account creation observation inputs must be arrays");
  }
  const observations = [];
  const append = (item, scope) => {
    if (item?.decoded?.decoder !== "solana-system-create-account-v1") return;
    const decoded = item.decoded;
    const layout = decoded.accountLayout;
    if (item.programId !== JUPITER_V6_SYSTEM_PROGRAM ||
        !Number.isInteger(item.outerInstructionIndex) || item.outerInstructionIndex < 0 || item.outerInstructionIndex > 255 ||
        !isU64DecimalString(decoded.lamports, true) ||
        !isU64DecimalString(decoded.spaceBytes, true) ||
        !isCanonicalPublicKey(decoded.newAccountOwnerProgramId) ||
        !layout || !Number.isInteger(layout.observedAccountCount) ||
        layout.observedAccountCount < 0 || layout.observedAccountCount > 256 ||
        !Array.isArray(item.accountPubkeys) ||
        item.accountPubkeys.length !== layout.observedAccountCount ||
        item.accountPubkeys.some(value => !isCanonicalPublicKey(value)) ||
        layout.minimumAccountCount !== 2 ||
        layout.minimumSatisfied !== (layout.observedAccountCount >= 2) ||
        (scope === "cpi" && (!Number.isInteger(item.index) || item.index < 0 ||
          !isCanonicalPublicKey(item.parentProgramId)))) {
      throw new Error("Native account creation evidence is malformed or bound to an unexpected program");
    }
    observations.push(Object.freeze({
      scope,
      outerInstructionIndex: item.outerInstructionIndex,
      ...(scope === "cpi" ? { invocationIndex: item.index, parentProgramId: item.parentProgramId } : {}),
      programId: item.programId,
      instruction: "CreateAccount",
      lamports: decoded.lamports,
      spaceBytes: decoded.spaceBytes,
      newAccountOwnerProgramId: decoded.newAccountOwnerProgramId,
      payerPubkey: decoded.accountLayout.minimumSatisfied === true &&
        isCanonicalPublicKey(item.accountPubkeys?.[0]) ? item.accountPubkeys[0] : null,
      newAccountPubkey: decoded.accountLayout.minimumSatisfied === true &&
        isCanonicalPublicKey(item.accountPubkeys?.[1]) ? item.accountPubkeys[1] : null,
      accountLayout: decoded.accountLayout,
      payerRoleVerified: false,
      newAccountRoleVerified: false,
      rentDebitVerified: false
    }));
  };
  for (const item of outerInstructions) append(item, "outer");
  for (const item of innerInstructions) append(item, "cpi");
  return Object.freeze(observations);
}

/**
 * Compares observed System CreateAccount funding with the created account's
 * finalized native balance delta. The residual is observation only: later
 * instructions may move lamports, and this does not prove rent exemption,
 * payer authorization, or a complete rent debit/refund classification.
 */
export function compareObservedNativeAccountCreationFundingToBalanceDeltas(observations, nativeBalanceDeltas) {
  if (!Array.isArray(observations) || !Array.isArray(nativeBalanceDeltas)) {
    throw new Error("Native account creation comparison inputs must be arrays");
  }
  const balances = new Map();
  const indexes = new Set();
  for (const row of nativeBalanceDeltas) {
    if (!row || typeof row !== "object" ||
        !Number.isInteger(row.accountIndex) || row.accountIndex < 0 || row.accountIndex > 255 ||
        indexes.has(row.accountIndex) || !isCanonicalPublicKey(row.pubkey) ||
        typeof row.deltaLamports !== "string" || !/^(?:0|-?[1-9][0-9]*)$/.test(row.deltaLamports) ||
        ((row.preBalanceLamports === undefined) !== (row.postBalanceLamports === undefined)) ||
        (row.preBalanceLamports !== undefined &&
          (!isU64DecimalString(row.preBalanceLamports, true) ||
           !isU64DecimalString(row.postBalanceLamports, true) ||
           (BigInt(row.postBalanceLamports) - BigInt(row.preBalanceLamports)).toString() !== row.deltaLamports)) ||
        balances.has(row.pubkey)) {
      throw new Error("Native account creation balance inventory is malformed or duplicated");
    }
    indexes.add(row.accountIndex);
    balances.set(row.pubkey, row);
  }
  if (observations.length > 512) {
    throw new Error("Native account creation observations exceed the bounded limit");
  }
  const creationCounts = new Map();
  for (const observation of observations) {
    if (observation && isCanonicalPublicKey(observation.newAccountPubkey)) {
      creationCounts.set(observation.newAccountPubkey,
        (creationCounts.get(observation.newAccountPubkey) ?? 0) + 1);
    }
  }
  return Object.freeze(observations.map(observation => {
    if (!observation || typeof observation !== "object" ||
        !["outer", "cpi"].includes(observation.scope) ||
        !Number.isInteger(observation.outerInstructionIndex) ||
        observation.outerInstructionIndex < 0 || observation.outerInstructionIndex > 255 ||
        (observation.scope === "cpi" &&
          (!Number.isInteger(observation.invocationIndex) || observation.invocationIndex < 0 ||
           !isCanonicalPublicKey(observation.parentProgramId))) ||
        !isU64DecimalString(observation.lamports, true) ||
        (observation.newAccountPubkey !== null &&
          !isCanonicalPublicKey(observation.newAccountPubkey))) {
      throw new Error("Native account creation observation is malformed");
    }
    const balance = observation.newAccountPubkey === null
      ? null : balances.get(observation.newAccountPubkey) ?? null;
    const observedDelta = balance ? BigInt(balance.deltaLamports) : null;
    const funding = BigInt(observation.lamports);
    const matchingCreationObservationCount = observation.newAccountPubkey === null
      ? 0 : creationCounts.get(observation.newAccountPubkey) ?? 0;
    const uniqueCreationMatch = matchingCreationObservationCount === 1;
    return Object.freeze({
      scope: observation.scope,
      outerInstructionIndex: observation.outerInstructionIndex,
      ...(observation.scope === "cpi" ? { invocationIndex: observation.invocationIndex } : {}),
      newAccountPubkey: observation.newAccountPubkey,
      observedFundingLamports: observation.lamports,
      newAccountBalanceDeltaLamports: balance?.deltaLamports ?? null,
      newAccountBalanceDeltaObserved: balance !== null,
      matchingCreationObservationCount,
      fundingCorrelationOutcome: uniqueCreationMatch
        ? "unique-created-account-observation"
        : (matchingCreationObservationCount > 1
          ? "multiple-created-account-observations-ambiguous"
          : "created-account-key-unavailable"),
      fundingResidualLamports: observedDelta === null || !uniqueCreationMatch
        ? null : (observedDelta - funding).toString(),
      rentDebitVerified: false,
      rentExemptionVerified: false
    });
  }));
}

/**
 * Correlates ATA create instructions with nested System CreateAccount calls
 * and the ATA's finalized native balance movement. CreateIdempotent is only
 * considered to have executed account creation when the matching nested
 * System CreateAccount CPI is present. This remains correlation, not rent proof.
 */
export function compareObservedAssociatedTokenAccountCreationToBalanceDeltas(
  ataObservations, nativeAccountCreationObservations, nativeBalanceDeltas
) {
  if (!Array.isArray(ataObservations) ||
      !Array.isArray(nativeAccountCreationObservations) ||
      !Array.isArray(nativeBalanceDeltas)) {
    throw new Error("Associated Token account comparison inputs must be arrays");
  }
  const balances = new Map();
  const accountIndexes = new Set();
  for (const row of nativeBalanceDeltas) {
    if (!row || typeof row !== "object" ||
        !Number.isInteger(row.accountIndex) || row.accountIndex < 0 || row.accountIndex > 255 ||
        accountIndexes.has(row.accountIndex) ||
        !isCanonicalPublicKey(row.pubkey) ||
        typeof row.deltaLamports !== "string" || !/^(?:0|-?[1-9][0-9]*)$/.test(row.deltaLamports) ||
        ((row.preBalanceLamports === undefined) !== (row.postBalanceLamports === undefined)) ||
        (row.preBalanceLamports !== undefined &&
          (!isU64DecimalString(row.preBalanceLamports, true) ||
           !isU64DecimalString(row.postBalanceLamports, true) ||
           (BigInt(row.postBalanceLamports) - BigInt(row.preBalanceLamports)).toString() !== row.deltaLamports)) ||
        balances.has(row.pubkey)) {
      throw new Error("Associated Token account balance inventory is malformed or duplicated");
    }
    accountIndexes.add(row.accountIndex);
    balances.set(row.pubkey, row);
  }
  const systemCreateCalls = nativeAccountCreationObservations.filter(row =>
    row?.scope === "cpi" &&
    row.parentProgramId === "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL" &&
    row.instruction === "CreateAccount" &&
    row.newAccountRoleVerified === false &&
    isCanonicalPublicKey(row.newAccountPubkey)
  );
  if (ataObservations.length > 512 || systemCreateCalls.length > 512) {
    throw new Error("Associated Token account observations exceed the bounded limit");
  }
  const ataObservationCounts = new Map();
  for (const ata of ataObservations) {
    if (ata && isCanonicalPublicKey(ata.associatedTokenAccountPubkey) &&
        Number.isInteger(ata.outerInstructionIndex)) {
      const key = `${ata.outerInstructionIndex}:${ata.associatedTokenAccountPubkey}`;
      ataObservationCounts.set(key, (ataObservationCounts.get(key) ?? 0) + 1);
    }
  }
  return Object.freeze(ataObservations.map(ata => {
    if (!ata || typeof ata !== "object" ||
        !["outer", "cpi"].includes(ata.scope) ||
        !Number.isInteger(ata.outerInstructionIndex) ||
        ata.outerInstructionIndex < 0 || ata.outerInstructionIndex > 255 ||
        !["Create", "CreateIdempotent"].includes(ata.instruction) ||
        (ata.associatedTokenAccountPubkey !== null &&
          !isCanonicalPublicKey(ata.associatedTokenAccountPubkey)) ||
        (ata.scope === "cpi" &&
          (!Number.isInteger(ata.invocationIndex) || ata.invocationIndex < 0 ||
           !isCanonicalPublicKey(ata.parentProgramId)))) {
      throw new Error("Associated Token account observation is malformed");
    }
    const ataCorrelationKey = ata.associatedTokenAccountPubkey === null
      ? null : `${ata.outerInstructionIndex}:${ata.associatedTokenAccountPubkey}`;
    const matchingAtaObservationCount = ataCorrelationKey === null
      ? 0 : ataObservationCounts.get(ataCorrelationKey) ?? 0;
    const matchingSystemCreates = ata.associatedTokenAccountPubkey === null ? [] :
      systemCreateCalls.filter(row =>
        row.outerInstructionIndex === ata.outerInstructionIndex &&
        row.newAccountPubkey === ata.associatedTokenAccountPubkey
      );
    const balance = ata.associatedTokenAccountPubkey === null
      ? null : balances.get(ata.associatedTokenAccountPubkey) ?? null;
    const uniqueCreationCorrelation = matchingAtaObservationCount === 1 &&
      matchingSystemCreates.length === 1;
    return Object.freeze({
      scope: ata.scope,
      outerInstructionIndex: ata.outerInstructionIndex,
      ...(ata.scope === "cpi" ? { invocationIndex: ata.invocationIndex } : {}),
      instruction: ata.instruction,
      associatedTokenAccountPubkey: ata.associatedTokenAccountPubkey,
      creationOutcome: uniqueCreationCorrelation
        ? "unique-matching-system-create-account-cpi-observed"
        : (matchingAtaObservationCount > 1 || matchingSystemCreates.length > 1
          ? "multiple-matching-create-observations-ambiguous"
          : (ata.instruction === "CreateIdempotent"
            ? "idempotent-outcome-unresolved"
            : "create-without-matching-system-create-account-cpi")),
      matchingAtaObservationCount,
      matchingSystemCreateAccountCpiCount: matchingSystemCreates.length,
      matchingSystemCreateAccountLamports: matchingSystemCreates.length === 1
        ? matchingSystemCreates[0].lamports : null,
      associatedTokenAccountBalanceDeltaLamports: balance?.deltaLamports ?? null,
      associatedTokenAccountBalanceDeltaObserved: balance !== null,
      associatedTokenAccountBalanceDeltaMatchesSingleCreateFunding:
        balance !== null && uniqueCreationCorrelation &&
        balance.preBalanceLamports === "0" &&
        balance.postBalanceLamports === matchingSystemCreates[0].lamports &&
        BigInt(balance.deltaLamports) === BigInt(matchingSystemCreates[0].lamports),
      creationOutcomeVerified: false,
      rentLamports: null,
      rentDebitVerified: false,
      rentExemptionVerified: false
    });
  }));
}

/**
 * Inventory of seeded System Program funding/transfer instructions.
 * It records instruction amounts and observed keys but does not prove authority,
 * ownership, rent treatment, or whether the source is economically the payer.
 */
export function collectObservedSeededNativeEvidence(outerInstructions, innerInstructions) {
  if (!Array.isArray(outerInstructions) || !Array.isArray(innerInstructions)) {
    throw new Error("Seeded native observation inputs must be arrays");
  }
  const observations = [];
  const append = (item, scope) => {
    const decoder = item?.decoded?.decoder;
    if (decoder !== "solana-system-create-account-with-seed-v1" &&
        decoder !== "solana-system-transfer-with-seed-v1") return;
    const decoded = item.decoded;
    const isCreate = decoder === "solana-system-create-account-with-seed-v1";
    const minimum = isCreate ? 2 : 3;
    const layout = decoded.accountLayout;
    // The optional base meta is omitted only when base === funding account.
    const baseAccountIndex = layout?.observedAccountCount === 2 ? 0 : 2;
    if (item.programId !== JUPITER_V6_SYSTEM_PROGRAM ||
        !Number.isInteger(item.outerInstructionIndex) || item.outerInstructionIndex < 0 || item.outerInstructionIndex > 255 ||
        !isU64DecimalString(decoded.lamports, true) ||
        typeof decoded.seed !== "string" || new TextEncoder().encode(decoded.seed).length > 32 ||
        !isCanonicalPublicKey(isCreate ? decoded.basePubkey : decoded.sourceOwnerProgramId) ||
        (isCreate && (!isU64DecimalString(decoded.spaceBytes, true) ||
          !isCanonicalPublicKey(decoded.newAccountOwnerProgramId))) ||
        !layout || !Number.isInteger(layout.observedAccountCount) ||
        layout.observedAccountCount < 0 || layout.observedAccountCount > 256 ||
        !Array.isArray(item.accountPubkeys) ||
        item.accountPubkeys.length !== layout.observedAccountCount ||
        item.accountPubkeys.some(value => !isCanonicalPublicKey(value)) ||
        layout.minimumAccountCount !== minimum ||
        layout.minimumSatisfied !== (layout.observedAccountCount >= minimum) ||
        (isCreate && layout.minimumSatisfied &&
          item.accountPubkeys[baseAccountIndex] !== decoded.basePubkey) ||
        (!isCreate && layout.minimumSatisfied &&
          item.accountPubkeys[1] !== decoded.basePubkey) ||
        (scope === "cpi" && (!Number.isInteger(item.index) || item.index < 0 ||
          !isCanonicalPublicKey(item.parentProgramId)))) {
      throw new Error("Seeded native evidence is malformed or bound to an unexpected program");
    }
    const enoughAccounts = layout.minimumSatisfied === true;
    observations.push(Object.freeze({
      scope,
      outerInstructionIndex: item.outerInstructionIndex,
      ...(scope === "cpi" ? { invocationIndex: item.index, parentProgramId: item.parentProgramId } : {}),
      programId: item.programId,
      instruction: decoded.instruction,
      lamports: decoded.lamports,
      seed: decoded.seed,
      ...(isCreate ? {
        payerPubkey: enoughAccounts && isCanonicalPublicKey(item.accountPubkeys?.[0])
          ? item.accountPubkeys[0] : null,
        basePubkey: decoded.basePubkey,
        spaceBytes: decoded.spaceBytes,
        newAccountOwnerProgramId: decoded.newAccountOwnerProgramId,
        newAccountPubkey: enoughAccounts && isCanonicalPublicKey(item.accountPubkeys?.[1])
          ? item.accountPubkeys[1] : null
      } : {
        sourcePubkey: enoughAccounts && isCanonicalPublicKey(item.accountPubkeys?.[0])
          ? item.accountPubkeys[0] : null,
        basePubkey: enoughAccounts && isCanonicalPublicKey(item.accountPubkeys?.[1])
          ? item.accountPubkeys[1] : null,
        destinationPubkey: enoughAccounts && isCanonicalPublicKey(item.accountPubkeys?.[2])
          ? item.accountPubkeys[2] : null,
        sourceOwnerProgramId: decoded.sourceOwnerProgramId
      }),
      accountLayout: layout,
      ...(isCreate ? {
        payerRoleVerified: false,
        newAccountRoleVerified: false,
        rentDebitVerified: false
      } : {})
    }));
  };
  for (const item of outerInstructions) append(item, "outer");
  for (const item of innerInstructions) append(item, "cpi");
  return Object.freeze(observations);
}

/**
 * Records SPL Token and Token-2022 CloseAccount account positions only.
 * It does not infer reclaimed lamports or verified rent refunds.
 */
export function collectObservedTokenCloseAccountEvidence(outerInstructions, innerInstructions) {
  if (!Array.isArray(outerInstructions) || !Array.isArray(innerInstructions)) {
    throw new Error("Token close-account observation inputs must be arrays");
  }
  const observations = [];
  const append = (item, scope) => {
    if (item?.decoded?.decoder !== "spl-token-close-account-v1") return;
    const layout = item.decoded.accountLayout;
    if (![JUPITER_V6_TOKEN_PROGRAM, JUPITER_V6_TOKEN_2022_PROGRAM].includes(item.programId) ||
        !Number.isInteger(item.outerInstructionIndex) || item.outerInstructionIndex < 0 || item.outerInstructionIndex > 255 ||
        !layout || !Number.isInteger(layout.observedAccountCount) ||
        layout.observedAccountCount < 0 || layout.observedAccountCount > 256 ||
        !Array.isArray(item.accountPubkeys) ||
        item.accountPubkeys.length !== layout.observedAccountCount ||
        item.accountPubkeys.some(value => !isCanonicalPublicKey(value)) ||
        layout.minimumAccountCount !== 3 ||
        layout.minimumSatisfied !== (layout.observedAccountCount >= 3) ||
        (scope === "cpi" && (!Number.isInteger(item.index) || item.index < 0 ||
          !isCanonicalPublicKey(item.parentProgramId)))) {
      throw new Error("Token CloseAccount evidence is malformed or bound to an unexpected program");
    }
    const enoughAccounts = layout.minimumSatisfied === true;
    observations.push(Object.freeze({
      scope,
      outerInstructionIndex: item.outerInstructionIndex,
      ...(scope === "cpi" ? { invocationIndex: item.index, parentProgramId: item.parentProgramId } : {}),
      tokenProgramId: item.programId,
      tokenProgramKind: item.programId === JUPITER_V6_TOKEN_PROGRAM ? "spl-token" : "token-2022",
      instruction: "CloseAccount",
      closedTokenAccountPubkey: enoughAccounts && isCanonicalPublicKey(item.accountPubkeys?.[0])
        ? item.accountPubkeys[0] : null,
      lamportDestinationPubkey: enoughAccounts && isCanonicalPublicKey(item.accountPubkeys?.[1])
        ? item.accountPubkeys[1] : null,
      closeAuthorityPubkey: enoughAccounts && isCanonicalPublicKey(item.accountPubkeys?.[2])
        ? item.accountPubkeys[2] : null,
      // SPL Token CloseAccount may append multisig signer accounts after
      // the fixed [account, destination, authority] prefix.
      multisigSignerPubkeys: enoughAccounts ? Object.freeze(item.accountPubkeys.slice(3)) : Object.freeze([]),
      instructionObservedOnly: true,
      closedAccountRoleVerified: false,
      refundRecipientRoleVerified: false,
      closeAuthorityVerified: false,
      accountClosureVerified: false,
      rentRefundLamports: null,
      rentRefundVerified: false,
      withheldTransferFeeClearanceVerified: false,
      accountLayout: layout
    }));
  };
  for (const item of outerInstructions) append(item, "outer");
  for (const item of innerInstructions) append(item, "cpi");
  return Object.freeze(observations);
}


/**
 * Associates each observed CloseAccount destination with its finalized native
 * balance movement. Even a destination used by only one observed close can
 * receive lamports from other instructions, so uniqueness here means only
 * uniqueness among observed close destinations; it is not delta attribution
 * or rent-refund verification. The closed account's own balance reaching zero
 * is exposed separately as a drain observation, never as proof of closure.
 */
export function compareObservedTokenCloseDestinationsToBalanceDeltas(observations, nativeBalanceDeltas) {
  if (!Array.isArray(observations) || !Array.isArray(nativeBalanceDeltas)) {
    throw new Error("Token close destination comparison inputs must be arrays");
  }
  const balances = new Map();
  const indexes = new Set();
  for (const row of nativeBalanceDeltas) {
    if (!row || typeof row !== "object" ||
        !Number.isInteger(row.accountIndex) || row.accountIndex < 0 || row.accountIndex > 255 ||
        indexes.has(row.accountIndex) || !isCanonicalPublicKey(row.pubkey) ||
        typeof row.deltaLamports !== "string" || !/^(?:0|-?[1-9][0-9]*)$/.test(row.deltaLamports) ||
        ((row.preBalanceLamports === undefined) !== (row.postBalanceLamports === undefined)) ||
        (row.preBalanceLamports !== undefined &&
          (!isU64DecimalString(row.preBalanceLamports, true) ||
           !isU64DecimalString(row.postBalanceLamports, true) ||
           (BigInt(row.postBalanceLamports) - BigInt(row.preBalanceLamports)).toString() !== row.deltaLamports)) ||
        balances.has(row.pubkey)) {
      throw new Error("Token close destination balance inventory is malformed or duplicated");
    }
    indexes.add(row.accountIndex);
    balances.set(row.pubkey, row);
  }
  if (observations.length > 512) {
    throw new Error("Token close destination observations exceed the bounded limit");
  }
  const destinationObservationCounts = new Map();
  for (const observation of observations) {
    if (observation && isCanonicalPublicKey(observation.lamportDestinationPubkey)) {
      destinationObservationCounts.set(
        observation.lamportDestinationPubkey,
        (destinationObservationCounts.get(observation.lamportDestinationPubkey) ?? 0) + 1
      );
    }
  }
  return Object.freeze(observations.map(observation => {
    if (!observation || typeof observation !== "object" ||
        !["outer", "cpi"].includes(observation.scope) ||
        !Number.isInteger(observation.outerInstructionIndex) ||
        observation.outerInstructionIndex < 0 || observation.outerInstructionIndex > 255 ||
        (observation.scope === "cpi" &&
          (!Number.isInteger(observation.invocationIndex) || observation.invocationIndex < 0 ||
           !isCanonicalPublicKey(observation.parentProgramId))) ||
        (observation.lamportDestinationPubkey !== null &&
          !isCanonicalPublicKey(observation.lamportDestinationPubkey)) ||
        (observation.closedTokenAccountPubkey !== undefined &&
          observation.closedTokenAccountPubkey !== null &&
          !isCanonicalPublicKey(observation.closedTokenAccountPubkey))) {
      throw new Error("Token close destination observation is malformed");
    }
    const balance = observation.lamportDestinationPubkey === null
      ? null
      : balances.get(observation.lamportDestinationPubkey) ?? null;
    const closedAccountBalance = observation.closedTokenAccountPubkey == null
      ? null : balances.get(observation.closedTokenAccountPubkey) ?? null;
    const closedAccountNativeBalanceDrainedToZeroObserved =
      closedAccountBalance !== null &&
      closedAccountBalance.preBalanceLamports !== undefined &&
      BigInt(closedAccountBalance.preBalanceLamports) > 0n &&
      closedAccountBalance.postBalanceLamports === "0" &&
      BigInt(closedAccountBalance.deltaLamports) < 0n;
    const matchingCloseObservationCount = observation.lamportDestinationPubkey === null
      ? 0 : destinationObservationCounts.get(observation.lamportDestinationPubkey) ?? 0;
    return Object.freeze({
      scope: observation.scope,
      outerInstructionIndex: observation.outerInstructionIndex,
      closedTokenAccountPubkey: observation.closedTokenAccountPubkey ?? null,
      closedAccountBalanceDeltaLamports: closedAccountBalance?.deltaLamports ?? null,
      closedAccountNativeBalanceDeltaObserved: closedAccountBalance !== null,
      closedAccountNativeBalanceDrainedToZeroObserved,
      lamportDestinationPubkey: observation.lamportDestinationPubkey,
      matchingCloseObservationCount,
      destinationBalanceDeltaLamports: balance?.deltaLamports ?? null,
      destinationBalanceDeltaObserved: balance !== null,
      uniqueCloseDestinationBalanceObservation: balance !== null && matchingCloseObservationCount === 1,
      rentRefundLamports: null,
      rentRefundMatchedToBalanceDelta: false,
      rentRefundVerified: false
    });
  }));
}


/**
 * Emits candidate account-role labels for a small set of decoded SPL token
 * instructions. These are positional decoder observations only: account data,
 * owner, delegate/multisig authority, and effective CPI privileges are not verified.
 */
function collectObservedTokenInstructionAccountRoles(decoded, accountPubkeys, privilegeEvidence) {
  if (!decoded || !Array.isArray(accountPubkeys) || !Array.isArray(privilegeEvidence) ||
      accountPubkeys.length !== privilegeEvidence.length) return Object.freeze([]);
  let roles = null;
  if (decoded.decoder === "spl-token-transfer-v1") {
    roles = ["source-token-account", "destination-token-account", "authority", ...accountPubkeys.slice(3).map(() => "multisig-signer-candidate")];
  } else if (decoded.decoder === "spl-token-transfer-checked-v1") {
    roles = ["source-token-account", "mint-account", "destination-token-account", "authority", ...accountPubkeys.slice(4).map(() => "multisig-signer-candidate")];
  } else if (decoded.decoder === "spl-token-close-account-v1") {
    roles = ["closed-token-account", "lamport-destination", "close-authority", ...accountPubkeys.slice(3).map(() => "multisig-signer-candidate")];
  }
  if (!roles || roles.length !== accountPubkeys.length) return Object.freeze([]);
  return Object.freeze(roles.map((candidateRole, position) => {
    const accountIndex = privilegeEvidence[position].accountIndex;
    const tokenBalance = decoded.tokenAccountBalanceEvidence?.find(row =>
      row.accountIndex === accountIndex
    ) ?? null;
    const pre = tokenBalance?.preTokenBalances?.length === 1
      ? tokenBalance.preTokenBalances[0] : null;
    const post = tokenBalance?.postTokenBalances?.length === 1
      ? tokenBalance.postTokenBalances[0] : null;
    const stableOwnerObservation = Boolean(pre && post &&
      isCanonicalPublicKey(pre.owner) && pre.owner === post.owner);
    const stableMintObservation = Boolean(pre && post &&
      isCanonicalPublicKey(pre.mint) && pre.mint === post.mint);
    return Object.freeze({
      accountIndex,
      pubkey: accountPubkeys[position],
      candidateRole,
      transactionSignerCeiling: privilegeEvidence[position].transactionSignerCeiling,
      transactionWritableCeiling: privilegeEvidence[position].transactionWritableCeiling,
      tokenBalanceMetadataObservation: tokenBalance ? Object.freeze({
        preRecordState: tokenBalance.preTokenBalanceRecordState,
        postRecordState: tokenBalance.postTokenBalanceRecordState,
        preOwner: pre?.owner ?? null,
        postOwner: post?.owner ?? null,
        ownerStableAcrossSnapshotsObserved: stableOwnerObservation,
        preMint: pre?.mint ?? null,
        postMint: post?.mint ?? null,
        mintStableAcrossSnapshotsObserved: stableMintObservation,
        tokenProgramId: pre?.programId === post?.programId ? pre?.programId ?? null : null,
        preAmountRaw: pre?.amount ?? null,
        postAmountRaw: post?.amount ?? null,
        balanceDeltaRaw: tokenBalance.balanceDeltaRaw,
        metadataComplete: tokenBalance.balanceDeltaAvailable === true
      }) : null,
      roleVerified: false,
      accountOwnerVerified: false,
      authorityVerified: false,
      effectiveCpiPrivilegeVerified: false
    });
  }));
}

function inspectFinalizedInnerInstructions(meta, message, accountKeys, expectedSettlement, transactionVersion) {
  const topLevel = message?.instructions;
  const groups = meta?.innerInstructions;
  if (!Array.isArray(topLevel) || topLevel.length === 0 ||
      !Array.isArray(groups) || groups.length === 0) {
    throw new Error("Finalized CPI trace is unavailable; inner instructions are required");
  }
  const accountPrivilegeCeilings = inspectFinalizedAccountPrivilegeCeilings(message, meta, accountKeys);
  const privilegeEvidenceFor = accountIndexes => Object.freeze(accountIndexes.map(accountIndex => {
    const evidence = accountPrivilegeCeilings[accountIndex];
    if (!evidence) throw new Error("Finalized instruction references an account without privilege evidence");
    return evidence;
  }));
  const seenOuterIndexes = new Set();
  const programIds = new Set();
  // Validate every compiled outer instruction before identifying the Jupiter
  // route. Otherwise a malformed extra instruction could evade route counting.
  for (const instruction of topLevel) {
    if (!instruction || !Number.isInteger(instruction.programIdIndex) ||
        instruction.programIdIndex < 0 || instruction.programIdIndex >= accountKeys.length ||
        !Array.isArray(instruction.accounts) || instruction.accounts.length > 256 ||
        !instruction.accounts.every(index =>
          Number.isInteger(index) && index >= 0 && index < accountKeys.length) ||
        typeof instruction.data !== "string" || instruction.data.length > 16384 ||
        !/^(?:[1-9A-HJ-NP-Za-km-z]+)$/.test(instruction.data) ||
        encodeBase58(decodeBase58(instruction.data)) !== instruction.data) {
      throw new Error("Finalized transaction contains a malformed outer instruction");
    }
  }
  const jupiterOuterIndexes = topLevel.flatMap((instruction, index) =>
    accountKeys[instruction.programIdIndex] === "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"
      ? [index]
      : []
  );
  let instructionCount = 0;
  let jupiterRouteGroupCount = 0;
  let previousOuterIndex = -1;
  const programInvocations = [];
  const instructionEvidence = [];
  let evidenceDataBytes = 0;
  // Keep the raw compiled instruction inputs needed for a later independent
  // semantic decoder. This inventory is evidence only, never an approval.
  const outerInstructionEvidence = topLevel.map((instruction, index) => {
    const programId = accountKeys[instruction.programIdIndex];
    evidenceDataBytes += instruction.data.length;
    if (evidenceDataBytes > 262144) {
      throw new Error("Finalized instruction evidence exceeds the bounded data limit");
    }
    return Object.freeze({
      outerInstructionIndex: index,
      programId,
      accountIndexes: Object.freeze([...instruction.accounts]),
      accountPubkeys: Object.freeze(instruction.accounts.map(accountIndex => accountKeys[accountIndex])),
      transactionAccountPrivilegeCeilings: privilegeEvidenceFor(instruction.accounts),
      observedTokenAccountRoles: collectObservedTokenInstructionAccountRoles(
        decodeObservedInstructionSemantics(programId, instruction.data,
          instruction.accounts.map(accountIndex => accountKeys[accountIndex]), meta, accountKeys, instruction.accounts),
        instruction.accounts.map(accountIndex => accountKeys[accountIndex]),
        privilegeEvidenceFor(instruction.accounts)
      ),
      dataBase58: instruction.data,
      decoded: decodeObservedInstructionSemantics(programId, instruction.data, instruction.accounts.map(accountIndex => accountKeys[accountIndex]), meta, accountKeys, instruction.accounts)
    });
  });
  for (const group of groups) {
    if (!group || !Number.isInteger(group.index) ||
        group.index < 0 || group.index >= topLevel.length ||
        group.index <= previousOuterIndex ||
        seenOuterIndexes.has(group.index) ||
        !Array.isArray(group.instructions) || group.instructions.length === 0) {
      throw new Error("Finalized CPI trace contains an invalid, duplicate, or out-of-order instruction group");
    }
    previousOuterIndex = group.index;
    seenOuterIndexes.add(group.index);
    const outer = topLevel[group.index];
    if (!outer || !Number.isInteger(outer.programIdIndex) ||
        outer.programIdIndex < 0 || outer.programIdIndex >= accountKeys.length ||
        !Array.isArray(outer.accounts) || outer.accounts.length > 256 ||
        !outer.accounts.every(index => Number.isInteger(index) && index >= 0 && index < accountKeys.length) ||
        typeof outer.data !== "string" || outer.data.length > 16384 ||
        !/^(?:[1-9A-HJ-NP-Za-km-z]+)$/.test(outer.data) ||
        encodeBase58(decodeBase58(outer.data)) !== outer.data) {
      throw new Error("Finalized CPI trace references a malformed outer instruction");
    }
    const outerProgramId = accountKeys[outer.programIdIndex];
    if (!isCanonicalPublicKey(outerProgramId)) {
      throw new Error("Finalized CPI trace references an invalid outer program account");
    }
    if (outerProgramId === "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4") {
      const outerData = decodeBase58(outer.data);
      const discriminator = Array.from(outerData.slice(0, 8), byte => byte.toString(16).padStart(2, "0")).join("");
      if (!["e517cb977ae3ad2a", "c1209b3341d69c81"].includes(discriminator)) {
        throw new Error("Finalized Jupiter CPI group is not a supported V6 route instruction");
      }
      // Independently decode the finalized Jupiter V6 route payload. This binds
      // the observed CPI parent to the reserved exact-in amounts and one-hop policy.
      const cursor = { offset: 8 };
      if (discriminator === "c1209b3341d69c81") readV6U8(outerData, cursor);
      const routeCount = readV6U32(outerData, cursor);
      if (routeCount !== 1) {
        throw new Error("Finalized Jupiter V6 route is outside the supported single-hop policy");
      }
      const swapVariant = readV6U8(outerData, cursor);
      skipV6SwapVariant(outerData, cursor, swapVariant);
      const percent = readV6U8(outerData, cursor);
      const inputIndex = readV6U8(outerData, cursor);
      const outputIndex = readV6U8(outerData, cursor);
      const inAmount = readV6U64(outerData, cursor);
      const outAmount = readV6U64(outerData, cursor);
      readV6U16(outerData, cursor); // slippage is decoded, but route quote policy is checked upstream.
      const platformFeeBps = readV6U8(outerData, cursor);
      if (cursor.offset !== outerData.length || percent !== 100 ||
          inputIndex !== 0 || outputIndex !== 1 || platformFeeBps !== 0 ||
          inAmount !== BigInt(expectedSettlement.inputAmount) ||
          outAmount !== BigInt(expectedSettlement.outputAmount)) {
        throw new Error("Finalized Jupiter V6 route payload does not match reserved amounts or policy");
      }
      jupiterRouteGroupCount++;
    }
    const stackHeightFields = group.instructions.map(instruction =>
      instruction && Object.hasOwn(instruction, "stackHeight")
    );
    const groupHasStackHeights = stackHeightFields.every(Boolean);
    if (stackHeightFields.some(Boolean) && !groupHasStackHeights) {
      throw new Error("Finalized CPI trace contains incomplete invocation stack metadata");
    }
    if (!groupHasStackHeights) {
      throw new Error("Finalized CPI trace is missing required invocation stack height metadata");
    }
    let previousStackHeight = 1;
    // Stack-height metadata gives a structural caller/callee tree for the
    // RPC-reported trace. This is not proof that the invoked program is safe.
    const invocationStack = new Map([[1, outerProgramId]]);
    for (const instruction of group.instructions) {
      if (!instruction || !Number.isInteger(instruction.programIdIndex) ||
          instruction.programIdIndex < 0 || instruction.programIdIndex >= accountKeys.length ||
          !Array.isArray(instruction.accounts) ||
          instruction.accounts.length > 256 ||
          !instruction.accounts.every(index => Number.isInteger(index) && index >= 0 && index < accountKeys.length) ||
          typeof instruction.data !== "string" ||
          instruction.data.length > 16384 ||
          !/^(?:[1-9A-HJ-NP-Za-km-z]+)?$/.test(instruction.data) ||
          (instruction.data !== "" &&
            encodeBase58(decodeBase58(instruction.data)) !== instruction.data)) {
        throw new Error("Finalized CPI trace contains a malformed inner instruction");
      }
      if (groupHasStackHeights) {
        if (!Number.isInteger(instruction.stackHeight) || instruction.stackHeight < 2 ||
            instruction.stackHeight > 16 || instruction.stackHeight > previousStackHeight + 1) {
          throw new Error("Finalized CPI trace contains an invalid invocation stack height");
        }
        previousStackHeight = instruction.stackHeight;
      }
      const programId = accountKeys[instruction.programIdIndex];
      if (!isCanonicalPublicKey(programId)) {
        throw new Error("Finalized CPI trace references an invalid program account");
      }
      const parentProgramId = invocationStack.get(instruction.stackHeight - 1);
      if (!parentProgramId) {
        throw new Error("Finalized CPI trace stack height has no observed parent invocation");
      }
      for (const height of invocationStack.keys()) {
        if (height >= instruction.stackHeight) invocationStack.delete(height);
      }
      invocationStack.set(instruction.stackHeight, programId);
      evidenceDataBytes += instruction.data.length;
      if (evidenceDataBytes > 262144) {
        throw new Error("Finalized instruction evidence exceeds the bounded data limit");
      }
      const invocation = Object.freeze({
        index: instructionCount,
        outerInstructionIndex: group.index,
        programId,
        parentProgramId,
        stackHeight: instruction.stackHeight
      });
      programInvocations.push(invocation);
      instructionEvidence.push(Object.freeze({
        ...invocation,
        accountIndexes: Object.freeze([...instruction.accounts]),
        accountPubkeys: Object.freeze(instruction.accounts.map(accountIndex => accountKeys[accountIndex])),
        transactionAccountPrivilegeCeilings: privilegeEvidenceFor(instruction.accounts),
        observedTokenAccountRoles: collectObservedTokenInstructionAccountRoles(
          decodeObservedInstructionSemantics(programId, instruction.data,
            instruction.accounts.map(accountIndex => accountKeys[accountIndex]), meta, accountKeys, instruction.accounts),
          instruction.accounts.map(accountIndex => accountKeys[accountIndex]),
          privilegeEvidenceFor(instruction.accounts)
        ),
        dataBase58: instruction.data,
        decoded: decodeObservedInstructionSemantics(programId, instruction.data, instruction.accounts.map(accountIndex => accountKeys[accountIndex]), meta, accountKeys, instruction.accounts)
      }));
      programIds.add(programId);
      instructionCount++;
      if (instructionCount > 1024) {
        throw new Error("Finalized CPI trace exceeds the supported instruction limit");
      }
    }
  }
  const raydiumCpmmSwapTransferObservations = instructionEvidence
    .filter(item => item.decoded?.decoder === "raydium-cpmm-swap-base-input-v1")
    .map(swap => {
      const nextSiblingIndex = instructionEvidence.find(item =>
        item.outerInstructionIndex === swap.outerInstructionIndex &&
        item.index > swap.index &&
        item.stackHeight <= swap.stackHeight
      )?.index ?? Number.POSITIVE_INFINITY;
      const directChildren = instructionEvidence.filter(item =>
        item.outerInstructionIndex === swap.outerInstructionIndex &&
        item.index > swap.index && item.index < nextSiblingIndex &&
        item.stackHeight === swap.stackHeight + 1 &&
        item.parentProgramId === swap.programId
      );
      return Object.freeze({
        outerInstructionIndex: swap.outerInstructionIndex,
        instructionIndex: swap.index,
        ...observeRaydiumCpmmSwapBaseInputTransferCheckedCpis(swap.decoded, directChildren)
      });
    });
  if (jupiterOuterIndexes.length !== 1 || jupiterRouteGroupCount !== 1 ||
      !seenOuterIndexes.has(jupiterOuterIndexes[0])) {
    throw new Error("Finalized CPI trace must include exactly one supported Jupiter V6 route invocation with its complete inner-instruction group");
  }
  const unclassifiedInvokedProgramIds = [...programIds]
    .filter(programId => !KNOWN_NON_DEX_CPI_PROGRAM_IDS.has(programId))
    .sort();
  const jupiterInvokedProgramIds = [...new Set(programInvocations
    .filter(invocation => invocation.outerInstructionIndex === jupiterOuterIndexes[0])
    .map(invocation => invocation.programId))]
    .sort();
  const unclassifiedJupiterInvokedProgramIds = jupiterInvokedProgramIds
    .filter(programId => !KNOWN_NON_DEX_CPI_PROGRAM_IDS.has(programId));
  const unclassifiedJupiterChildProgramIds = [...new Set(programInvocations
    .filter(invocation =>
      invocation.outerInstructionIndex === jupiterOuterIndexes[0] &&
      invocation.parentProgramId === "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4")
    .map(invocation => invocation.programId))]
    .filter(programId => !KNOWN_NON_DEX_CPI_PROGRAM_IDS.has(programId))
    .sort();
  const semanticInstructionBlockers = new Set([
    "program-binary-identity-not-verified",
    "account-privileges-and-authority-not-verified",
    "token-account-roles-and-authority-not-verified",
    "effective-cpi-privileges-not-exposed-by-finalized-rpc",
    "transaction-slot-account-state-not-verified",
    "pool-ownership-and-vault-mint-relationships-not-verified",
    "complete-native-and-token-value-flow-not-verified",
    "token-2022-extension-lifecycle-not-verified",
    "cpi-trace-provider-authenticity-not-independently-verified"
  ]);
  if (instructionEvidence.some(item =>
    item.decoded?.decoder === "unrecognized" ||
    item.decoded?.semanticVerification !== true
  )) {
    semanticInstructionBlockers.add("instruction-semantic-decoder-incomplete");
  }
  if (raydiumCpmmSwapTransferObservations.some(item => item.sequenceMatched !== true)) {
    semanticInstructionBlockers.add("raydium-cpmm-transfer-checked-cpi-sequence-unmatched");
  }
  if (unclassifiedInvokedProgramIds.length > 0) {
    semanticInstructionBlockers.add("unclassified-invoked-program-identity");
  }
  if (unclassifiedJupiterInvokedProgramIds.length > 0) {
    semanticInstructionBlockers.add("unclassified-jupiter-descendant-program-identity");
  }
  return Object.freeze({
    observed: true,
    instructionCount,
    evidenceDataBytes,
    semanticInstructionBlockers: Object.freeze([...semanticInstructionBlockers].sort()),
    outerInstructions: Object.freeze(outerInstructionEvidence),
    innerInstructions: Object.freeze(instructionEvidence),
    raydiumCpmmSwapTransferObservations: Object.freeze(raydiumCpmmSwapTransferObservations),
    raydiumCpmmSwapTransferObservationsComplete: false,
    outerInstructionIndexes: Object.freeze([...seenOuterIndexes].sort((a, b) => a - b)),
    programIds: Object.freeze([...programIds].sort()),
    transactionAccountPrivilegeCeilings: accountPrivilegeCeilings,
    accountPrivilegeEvidenceScope: "transaction-message-signer-and-writable-ceilings-only-not-effective-cpi-privileges",
    programInvocations: Object.freeze(programInvocations),
    // These are only invoked CPI program IDs not matched to the small known
    // core-program exclusion set. They are candidates for independent review,
    // not DEX classifications or trusted/approved identities.
    unclassifiedInvokedProgramIds: Object.freeze(unclassifiedInvokedProgramIds),
    // Every CPI descendant in the Jupiter route group is retained for review,
    // including DEXes nested behind an aggregator or shared-account program.
    jupiterInvokedProgramIds: Object.freeze(jupiterInvokedProgramIds),
    unclassifiedJupiterInvokedProgramIds: Object.freeze(unclassifiedJupiterInvokedProgramIds),
    // Direct children are kept as a narrower diagnostic subset, not approvals.
    unclassifiedJupiterChildProgramIds: Object.freeze(unclassifiedJupiterChildProgramIds),
    nativeTransferObservations: collectObservedNativeTransferEvidence(
      outerInstructionEvidence, instructionEvidence
    ),
    nativeTransferObservationScope: "recognized-system-transfer-transfer-with-seed-withdraw-nonce-vote-withdraw-and-stake-split-withdraw-merge-move-stake-move-lamports-instructions-only",
    nativeTransferObservationsComplete: false,
    nativeAccountCreationObservations: collectObservedNativeAccountCreationEvidence(
      outerInstructionEvidence, instructionEvidence
    ),
    nativeAccountCreationObservationScope: "recognized-system-create-account-instructions-only",
    nativeAccountCreationObservationsComplete: false,
    associatedTokenAccountCreationObservations: collectObservedAssociatedTokenAccountCreationEvidence(
      outerInstructionEvidence, instructionEvidence
    ),
    associatedTokenAccountCreationObservationScope: "recognized-associated-token-create-and-idempotent-instructions-only",
    associatedTokenAccountCreationObservationsComplete: false,
    token2022TransferFeeObservations: collectObservedToken2022TransferFeeEvidence(
      outerInstructionEvidence, instructionEvidence
    ),
    token2022TransferFeeObservationScope: "recognized-transfer-checked-with-fee-instructions-only",
    token2022TransferFeeObservationsComplete: false,
    token2022TransferFeeManagementObservations: collectObservedToken2022TransferFeeManagementEvidence(
      outerInstructionEvidence, instructionEvidence
    ),
    token2022TransferFeeManagementObservationScope: "recognized-token-2022-transfer-fee-withdraw-and-harvest-instructions-only",
    token2022TransferFeeManagementObservationsComplete: false,
    // Extension-specific instruction/account semantics are deliberately not
    // treated as complete: confidential transfers and scaled UI amounts are
    // outside this decoder's verified evidence scope.
    token2022ExtensionInstructionCoverageComplete: false,
    token2022ExtensionAccountBalancesVerified: false,
    // Transfer, harvest, and withdrawal instructions are only structural
    // observations; no withheld-fee amount or extension-state lifecycle is reconciled.
    token2022WithheldFeeLifecycleVerified: false,
    confidentialTransferSemanticsVerified: false,
    interestBearingUiAmountsVerified: false,
    syncNativeObservations: collectObservedSyncNativeEvidence(
      outerInstructionEvidence, instructionEvidence
    ),
    syncNativeObservationScope: "recognized-spl-token-and-token-2022-sync-native-instructions-only",
    syncNativeObservationsComplete: false,
    tokenCloseObservations: collectObservedTokenCloseAccountEvidence(
      outerInstructionEvidence, instructionEvidence
    ),
    tokenCloseObservationScope: "recognized-spl-token-and-token-2022-close-account-instructions-only",
    tokenCloseObservationsComplete: false,
    seededNativeObservations: collectObservedSeededNativeEvidence(
      outerInstructionEvidence, instructionEvidence
    ),
    seededNativeObservationScope: "recognized-system-seeded-instructions-only",
    seededNativeObservationsComplete: false,
    topLevelInstructionProgramInventory:
      collectObservedTopLevelInstructionProgramInventory(outerInstructionEvidence),
    topLevelInstructionProgramInventoryScope: "all-finalized-top-level-instructions-program-ids-only",
    computeBudgetObservations: collectObservedComputeBudgetEvidence(
      outerInstructionEvidence, instructionEvidence, transactionVersion
    ),
    computeBudgetTransactionVersion: transactionVersion ?? null,
    computeBudgetObservationScope: "recognized-compute-budget-instructions-only",
    computeBudgetObservationsComplete: false,
    jupiterRouteGroupCount,
    cpiProgramIdsVerified: false,
    dexProgramIdentityVerified: false,
    semanticInstructionVerification: false
  });
}
/**
 * Independently verifies a finalized swap using signature status and the
 * transaction's owner-scoped pre/post balances. It never trusts caller-supplied
 * success flags. All input and output mints, including wrapped SOL, are
 * verified through exact owner-scoped SPL token balance deltas.
 */
export async function verifyFinalizedJupiterSettlement({
  signature, inputMint, outputMint, inputAmount, outputAmount,
  expectedOwner = EXPECTED_BOT_WALLET
}, fetchImpl = fetch) {
  const validAddress = value => typeof value === "string" &&
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) && decodeBase58(value).length === 32;
  const validAmount = value => isU64DecimalString(value);
  if (typeof signature !== "string" || decodeBase58(signature).length !== 64 ||
      !validAddress(inputMint) || !validAddress(outputMint) || inputMint === outputMint ||
      !validAddress(expectedOwner) || expectedOwner !== EXPECTED_BOT_WALLET ||
      !validAmount(inputAmount) || !validAmount(outputAmount)) {
    throw new Error("Settlement proof request is incomplete or invalid");
  }

  const statusResult = await rpc(fetchImpl, "getSignatureStatuses", [
    [signature], { searchTransactionHistory: true }
  ]);
  if (!statusResult || typeof statusResult !== "object" ||
      !Array.isArray(statusResult.value) || statusResult.value.length !== 1) {
    throw new Error("Finalized signature status response must contain exactly one requested signature result");
  }
  const status = statusResult.value[0];
  if (!status || typeof status !== "object" || Array.isArray(status) ||
      status.err !== null || status.confirmationStatus !== "finalized") {
    throw new Error("Swap signature is not successfully finalized");
  }
  if (!Number.isSafeInteger(status.slot) || status.slot < 1) {
    throw new Error("Finalized signature status slot is missing or malformed");
  }

  const transaction = await rpc(fetchImpl, "getTransaction", [
    signature, {
      commitment: "finalized",
      encoding: "json",
      maxSupportedTransactionVersion: 1
    }
  ]);
  if (status.slot !== transaction?.slot) {
    throw new Error("Finalized signature status slot does not match the fetched transaction slot");
  }
  const meta = transaction?.meta;
  const message = transaction?.transaction?.message;
  const signatures = transaction?.transaction?.signatures;
  const accountKeys = message?.accountKeys;
  if (!transaction || !Number.isSafeInteger(transaction.slot) || transaction.slot < 1 ||
      !meta || meta.err !== null || !Array.isArray(signatures) || !signatures.includes(signature) ||
      !Array.isArray(accountKeys) || !validAddress(message?.recentBlockhash) ||
      !Array.isArray(meta.preBalances) ||
      !Array.isArray(meta.postBalances) ||
      !Number.isSafeInteger(meta.fee) || meta.fee < 0 ||
       (meta.computeUnitsConsumed != null &&
         (!Number.isSafeInteger(meta.computeUnitsConsumed) || meta.computeUnitsConsumed < 0))) {
    throw new Error("Finalized transaction metadata is incomplete or indicates failure");
  }
  // Transaction signatures are ordered by required signer account index. The bot is
  // pinned as fee payer (account key 0), so the requested signature must be first.
  if (signatures[0] !== signature) {
    throw new Error("Requested settlement signature is not the bot fee-payer signature");
  }
  if (transaction.version === 1) {
    const lookups = message.addressTableLookups;
    const loaded = meta.loadedAddresses;
    if ((lookups !== undefined && lookups !== null &&
        (!Array.isArray(lookups) || lookups.length !== 0)) ||
        (loaded && (!Array.isArray(loaded.writable) || !Array.isArray(loaded.readonly) ||
          loaded.writable.length !== 0 || loaded.readonly.length !== 0))) {
      throw new Error("Finalized V1 transaction must not use address lookup tables");
    }
  }
  const keyStrings = resolveFinalizedTransactionAccountKeys(meta, message);
  const ownerIndex = keyStrings.indexOf(expectedOwner);
  // Check the fee-payer binding before interpreting signer roles. A transaction
  // with another fee payer is never eligible to settle this bot's reservation.
  if (ownerIndex !== 0) throw new Error("Expected bot wallet is not the finalized transaction fee payer");
  const messageSignerEvidence = inspectFinalizedMessageSigners(
    message, keyStrings.slice(0, message.accountKeys.length), signatures, expectedOwner
  );
  if (!messageSignerEvidence.available || !messageSignerEvidence.expectedOwnerIsSigner ||
      !messageSignerEvidence.botIsSoleRequiredSigner) {
    throw new Error("Finalized transaction signer evidence is unavailable or does not identify the bot as the sole required signer");
  }
  // Native balance arrays index the complete transaction key list, including ALT-loaded keys.
  if (meta.preBalances.length !== keyStrings.length || meta.postBalances.length !== keyStrings.length) {
    throw new Error("Finalized transaction native balance arrays do not match the resolved account-key layout");
  }
  // JSON-RPC lamport balances are represented as JavaScript numbers. Reject
  // negative, fractional, non-finite, or unsafe integers rather than allowing
  // precision loss to contaminate any later native-outflow accounting.
  if (![...meta.preBalances, ...meta.postBalances].every(balance =>
    Number.isSafeInteger(balance) && balance >= 0)) {
    throw new Error("Finalized transaction contains an invalid or unsafe native lamport balance");
  }
  if (BigInt(meta.fee) > BigInt(meta.preBalances[ownerIndex])) {
    throw new Error("Finalized transaction fee exceeds the fee payer's pre-transaction native balance");
  }
  const cpiTrace = inspectFinalizedInnerInstructions(
    meta, message, keyStrings, { inputAmount, outputAmount }, transaction.version
  );

  // Verify seeded System Program derived addresses against the exact account
  // metas observed in the finalized transaction. This is address derivation
  // evidence only; it does not establish signer authority or CPI semantics.
  const seededNativeAddressVerifications = Object.freeze(await Promise.all(
    cpiTrace.seededNativeObservations.map(async observation => {
      if (observation.instruction === "TransferWithSeed") {
        return verifyTransferWithSeedSourceAddress({
          sourcePubkey: observation.sourcePubkey,
          basePubkey: observation.basePubkey,
          seed: observation.seed,
          sourceOwnerProgramId: observation.sourceOwnerProgramId
        });
      }
      if (observation.instruction === "CreateAccountWithSeed") {
        return verifyCreateAccountWithSeedAddress({
          newAccountPubkey: observation.newAccountPubkey,
          basePubkey: observation.basePubkey,
          seed: observation.seed,
          newAccountOwnerProgramId: observation.newAccountOwnerProgramId
        });
      }
      throw new Error("Unsupported seeded native instruction in address verification");
    })
  ));

  const preOutput = sumOwnedTokenBalance(meta.preTokenBalances, outputMint, expectedOwner, keyStrings.length);
  const postOutput = sumOwnedTokenBalance(meta.postTokenBalances, outputMint, expectedOwner, keyStrings.length);
  if (preOutput.decimals !== undefined && postOutput.decimals !== undefined &&
      preOutput.decimals !== postOutput.decimals) {
    throw new Error("Finalized output mint decimals changed between balance snapshots");
  }
  if (postOutput.total - preOutput.total !== BigInt(outputAmount)) {
    throw new Error("Finalized output token balance delta does not match the reserved amount");
  }

  // Jupiter's SOL mint is wrapped SOL (an SPL token), not the wallet's
  // native lamport balance. Verify the exact token-account delta for every
  // input mint; native lamport deltas also include fees and account rent.
  const preInput = sumOwnedTokenBalance(meta.preTokenBalances, inputMint, expectedOwner, keyStrings.length);
  const postInput = sumOwnedTokenBalance(meta.postTokenBalances, inputMint, expectedOwner, keyStrings.length);
  if (preInput.decimals !== undefined && postInput.decimals !== undefined &&
      preInput.decimals !== postInput.decimals) {
    throw new Error("Finalized input mint decimals changed between balance snapshots");
  }
  if (preInput.total - postInput.total !== BigInt(inputAmount)) {
    throw new Error("Finalized input token balance delta does not match the reserved amount");
  }

  // Report only transaction facts that the finalized RPC response proves.
  // The fee-payer delta is signed: rent refunds or incoming SOL can offset
  // debits. It is not an all-in swap cost and must not be used as one.
  const feePayerNativeDeltaLamports =
    BigInt(meta.postBalances[ownerIndex]) - BigInt(meta.preBalances[ownerIndex]);
  const transactionFeeLamports = BigInt(meta.fee);
  const precompileSignatureCount =
    countPrecompileSignatureVerifications(cpiTrace.outerInstructions);
  // The finalized transaction RPC does not expose the blockhash-specific
  // lamports-per-signature rate used by Agave. Preserve the count, but do not
  // manufacture a base-fee amount from a hard-coded 5,000-lamport assumption.
  const baseFeeSignatureCount = precompileSignatureCount === null ? null
    : signatures.length + precompileSignatureCount;
  let baseFeeLamports = null;
  // V1 stores the priority fee as an absolute lamport total in the message
  // config. It is not a micro-lamports/CU price and must never be multiplied
  // by the compute-unit limit or rounded.
  let computeBudgetConfigurationVerified = false;
  let priorityFeeLamports = null;
  let priorityFeeSource = null;
  let priorityFeeVerified = false;
  let feeBreakdownVerified = false;
  let computeUnitLimit = null;
  let computeUnitPriceMicroLamports = null;
  if (transaction.version === 1) {
    const config = message.transactionConfig;
    const priorityFeeValue = config?.priorityFee;
    const priorityFee = priorityFeeValue === null ? 0n
      : (typeof priorityFeeValue === "string" &&
          isU64DecimalString(priorityFeeValue, true) ? BigInt(priorityFeeValue)
        : (Number.isSafeInteger(priorityFeeValue) && priorityFeeValue >= 0
          ? BigInt(priorityFeeValue) : null));
    const validHeapSize = config?.heapSize === null ||
      (Number.isInteger(config?.heapSize) && config.heapSize >= 32768 &&
        config.heapSize <= 262144 && config.heapSize % 1024 === 0);
    const validV1Config = config && typeof config === "object" && !Array.isArray(config) &&
      Object.hasOwn(config, "priorityFee") &&
      Object.hasOwn(config, "computeUnitLimit") &&
      Object.hasOwn(config, "loadedAccountsDataSizeLimit") &&
      Object.hasOwn(config, "heapSize") &&
      priorityFee !== null &&
      Number.isInteger(config.computeUnitLimit) &&
      config.computeUnitLimit >= 1 && config.computeUnitLimit <= 1_400_000 &&
      Number.isInteger(config.loadedAccountsDataSizeLimit) &&
      config.loadedAccountsDataSizeLimit >= 1 &&
      config.loadedAccountsDataSizeLimit <= 64 * 1024 * 1024 &&
      validHeapSize;
    if (validV1Config) {
      computeBudgetConfigurationVerified = true;
      priorityFeeLamports = priorityFee.toString();
      priorityFeeSource = "v1-message-config";
      computeUnitLimit = config.computeUnitLimit;
      // V1 priorityFee is an absolute lamport total; no CU price exists.
      computeUnitPriceMicroLamports = null;
      // The bot is the sole transaction signer. The base fee is at least one
      // signature fee; precompile signature verification may increase it.
    }
  }
  else if (transaction.version === "legacy" || transaction.version === 0) {
    // Legacy/v0 priority fees are ceil(price-per-CU * requested-CU-limit / 1M).
    // Only derive a value when every top-level Compute Budget instruction is
    // recognized and unique; an omitted CU price has the protocol default 0.
    const computeProgramInstructions = cpiTrace.outerInstructions.filter(item =>
      item.programId === SOLANA_COMPUTE_BUDGET_PROGRAM
    );
    const topLevelComputeBudget = cpiTrace.computeBudgetObservations.filter(row =>
      row.scope === "outer"
    );
    const allComputeInstructionsRecognized =
      computeProgramInstructions.length === topLevelComputeBudget.length &&
      computeProgramInstructions.every(item =>
        item.decoded?.decoder === "solana-compute-budget-v1"
      );
    const noDuplicateSettings = topLevelComputeBudget.every(row =>
      row.duplicateTopLevelSetting === false &&
      row.effectiveTransactionConfigCandidate === true
    );
    if (allComputeInstructionsRecognized && noDuplicateSettings) {
      const priceRows = topLevelComputeBudget.filter(row =>
        row.instruction === "SetComputeUnitPrice"
      );
      const limitRows = topLevelComputeBudget.filter(row =>
        row.instruction === "SetComputeUnitLimit"
      );
      const loadedRows = topLevelComputeBudget.filter(row =>
        row.instruction === "SetLoadedAccountsDataSizeLimit"
      );
      const heapRows = topLevelComputeBudget.filter(row =>
        row.instruction === "RequestHeapFrame"
      );
      // Agave accepts the full u32 request and clamps the effective limit.
      // Keep the requested value for audit, but calculate fees from the runtime
      // effective limit (at most 1.4M CUs).
      const validLimit = limitRows.length === 1 &&
        Number.isInteger(limitRows[0].computeUnitLimit) &&
        limitRows[0].computeUnitLimit >= 0 &&
        limitRows[0].computeUnitLimit <= 0xffffffff;
      const effectiveComputeUnitLimit = validLimit
        ? Math.min(limitRows[0].computeUnitLimit, 1_400_000)
        : null;
      const validLoadedLimit = loadedRows.length === 0 ||
        (loadedRows.length === 1 &&
          Number.isInteger(loadedRows[0].loadedAccountsDataSizeLimit) &&
          loadedRows[0].loadedAccountsDataSizeLimit >= 1 &&
          loadedRows[0].loadedAccountsDataSizeLimit <= 0xffffffff);
      const validHeap = heapRows.length === 0 ||
        (heapRows.length === 1 &&
          Number.isInteger(heapRows[0].heapFrameBytes) &&
          heapRows[0].heapFrameBytes >= 32768 &&
          heapRows[0].heapFrameBytes <= 262144 &&
          heapRows[0].heapFrameBytes % 1024 === 0);
      const validPrice = priceRows.length <= 1 &&
        (priceRows.length === 0 ||
          isU64DecimalString(priceRows[0].microLamportsPerComputeUnit, true));
      computeBudgetConfigurationVerified =
        validLimit && validLoadedLimit && validHeap && validPrice;
      if (computeBudgetConfigurationVerified) {
        computeUnitLimit = effectiveComputeUnitLimit;
        computeUnitPriceMicroLamports = priceRows.length === 0
          ? "0" : priceRows[0].microLamportsPerComputeUnit;
      }
      let derivedPriorityFee = null;
      if (priceRows.length === 0) {
        derivedPriorityFee = 0n;
      } else if (priceRows.length === 1) {
        const microLamportsPerComputeUnit = BigInt(priceRows[0].microLamportsPerComputeUnit);
        if (microLamportsPerComputeUnit === 0n) {
          derivedPriorityFee = 0n;
        } else if (validLimit) {
          const microLamports = microLamportsPerComputeUnit *
            BigInt(effectiveComputeUnitLimit);
          derivedPriorityFee = (microLamports + 999_999n) / 1_000_000n;
        }
      }
      if (derivedPriorityFee !== null) {
        priorityFeeLamports = derivedPriorityFee.toString();
        priorityFeeSource = "legacy-v0-compute-budget";
      }
    }
  }
  // The finalized RPC meta.fee is the actual total charged. Once the
  // priority-fee component has been independently reconstructed from the
  // finalized message, the remaining amount is the exact observed base-fee
  // component. This does not assume a historical lamports-per-signature rate.
  if (priorityFeeLamports !== null) {
    const observedPriorityFeeLamports = BigInt(priorityFeeLamports);
    if (transactionFeeLamports > observedPriorityFeeLamports) {
      baseFeeLamports = (transactionFeeLamports - observedPriorityFeeLamports).toString();
      priorityFeeVerified = true;
      feeBreakdownVerified = true;
    }
  }
  const feePayerDeltaExcludingTransactionFeeLamports =
    feePayerNativeDeltaLamports + transactionFeeLamports;
  // Preserve every resolved account's exact native-balance movement for
  // independent review. This is observation only: without verified account
  // ownership and instruction/value-flow semantics it cannot classify costs.
  const nativeBalanceDeltas = Object.freeze(keyStrings.map((pubkey, accountIndex) =>
    Object.freeze({
      accountIndex,
      pubkey,
      preBalanceLamports: String(meta.preBalances[accountIndex]),
      postBalanceLamports: String(meta.postBalances[accountIndex]),
      deltaLamports: (BigInt(meta.postBalances[accountIndex]) -
        BigInt(meta.preBalances[accountIndex])).toString()
    })
  ));
  const nativeTransferBalanceComparison = compareObservedNativeTransfersToBalanceDeltas(
    cpiTrace.nativeTransferObservations, nativeBalanceDeltas
  );
  const nativeAccountCreationFundingComparisons =
    compareObservedNativeAccountCreationFundingToBalanceDeltas(
      cpiTrace.nativeAccountCreationObservations, nativeBalanceDeltas
    );
  const associatedTokenAccountCreationComparisons =
    compareObservedAssociatedTokenAccountCreationToBalanceDeltas(
      cpiTrace.associatedTokenAccountCreationObservations,
      cpiTrace.nativeAccountCreationObservations,
      nativeBalanceDeltas
    );
  // Publish explicit blockers instead of allowing observed fee arithmetic or
  // partial balance comparisons to be mistaken for complete all-in costs.
  const nativeCostReconciliationBlockers = Object.freeze([
    "base-fee-rate-not-independently-verified",
    "native-transfer-flow-coverage-incomplete",
    "native-account-creation-rent-not-verified",
    "associated-token-account-rent-not-verified",
    "token2022-withheld-fee-lifecycle-not-verified",
    "historical-token-account-state-at-transaction-slot-not-verified",
    "native-account-owner-and-authority-at-transaction-slot-not-verified",
    "wsol-principal-source-destination-flow-not-verified",
    "wrapped-sol-funding-and-unwrapping-not-reconciled",
    "semantic-cpi-and-route-value-flow-not-verified",
    "tip-and-other-native-outflows-not-fully-classified"
  ]);
  // Preserve recognized SPL transfer observations with their per-account
  // pre/post token balance rows. These are still observations, not proof of
  // token-account ownership, CPI authority, or route-value-flow semantics.
  const observedTokenTransferRows = [
    ...cpiTrace.outerInstructions,
    ...cpiTrace.innerInstructions
  ].filter(row => row?.decoded?.tokenAccountBalanceEvidence);
  const tokenTransferAccountUseCounts = collectObservedTokenTransferAccountUseCounts(
    observedTokenTransferRows,
    cpiTrace.token2022TransferFeeObservations
  );
  const observedToken2022TransferFees = scopeObservedToken2022TransferFeeBalanceFlow(
    cpiTrace.token2022TransferFeeObservations,
    tokenTransferAccountUseCounts
  );
  const observedTokenTransfers = Object.freeze(observedTokenTransferRows.map(row => {
    const balanceFlowObservation = compareObservedTokenTransferBalanceFlow(row.decoded);
    const touchesReusedTokenAccount = row.decoded.tokenAccountBalanceEvidence.some(account =>
      isCanonicalPublicKey(account?.pubkey) &&
      (tokenTransferAccountUseCounts[account.pubkey] ?? 0) > 1
    );
    const scopedBalanceFlowObservation = touchesReusedTokenAccount
      ? Object.freeze({
          ...balanceFlowObservation,
          scope: "rpc-pre-post-token-balance-delta-observation-only-ambiguous-shared-account",
          matchesInstructionAmount: false,
          verified: false,
          ambiguity: "token-account-is-used-by-multiple-observed-transfer-instructions"
        })
      : balanceFlowObservation;
    return Object.freeze({
      scope: Number.isInteger(row.index) ? "inner" : "outer",
      outerInstructionIndex: row.outerInstructionIndex,
      instructionIndex: Number.isInteger(row.index) ? row.index : null,
      programId: row.programId,
      parentProgramId: row.parentProgramId ?? null,
      accountPubkeys: row.accountPubkeys,
      decoded: row.decoded,
      balanceFlowObservation: scopedBalanceFlowObservation
    });
  }));

  // Explicit hand-off boundary for the Native Cost Reconciler. This provider
  // publishes finalized observations but deliberately does not manufacture
  // verified movements, WSOL principal proof, or coverage attestations.
  const syncNativeBalanceComparisons = compareObservedSyncNativeToBalanceDeltas(
    cpiTrace.syncNativeObservations,
    nativeBalanceDeltas
  );
  const nativeCostEvidence = Object.freeze({
    schema: "solana-native-cost-evidence/v1",
    status: "observation-only-incomplete",
    verified: false,
    signature,
    slot: transaction.slot,
    transactionBlockhash: message.recentBlockhash,
    transactionVersion: transaction.version ?? "legacy",
    feePayer: expectedOwner,
    inputMint,
    inputAmount,
    outputMint,
    outputAmount,
    transactionAccountCount: keyStrings.length,
    resolvedAccountKeys: Object.freeze([...keyStrings]),
    transactionFeeLamports: transactionFeeLamports.toString(),
    baseFeeLamports,
    // The observed residual is not an independently verified historical rate.
    baseFeeRateVerified: false,
    priorityFeeLamports,
    priorityFeeSource,
    priorityFeeVerified,
    feeBreakdownVerified,
    computeBudgetConfigurationVerified,
    computeUnitLimit,
    computeUnitPriceMicroLamports,
    nativeTransferBalanceComparison,
    nativeAccountCreationFundingComparisons,
    associatedTokenAccountCreationComparisons,
    seededNativeAddressVerifications,
    tokenCloseDestinationBalanceComparison: compareObservedTokenCloseDestinationsToBalanceDeltas(
      cpiTrace.tokenCloseObservations, nativeBalanceDeltas
    ),
    feePayerNativeBalanceDeltaLamports: feePayerNativeDeltaLamports.toString(),
    feePayerDeltaExcludingTransactionFeeLamports:
      feePayerDeltaExcludingTransactionFeeLamports.toString(),
    nativeBalanceDeltas,
    observedNativeTransfers: cpiTrace.nativeTransferObservations,
    observedAccountCreations: cpiTrace.nativeAccountCreationObservations,
    observedAssociatedTokenAccountCreations: cpiTrace.associatedTokenAccountCreationObservations,
    observedTokenCloses: cpiTrace.tokenCloseObservations,
    observedComputeBudget: cpiTrace.computeBudgetObservations,
    observedTokenTransfers,
    observedToken2022TransferFees,
    syncNativeBalanceComparisons,
    // Transaction metadata contains account keys and balance deltas, not the
    // historical program-owner/data/authority state required to classify every
    // native movement at this transaction slot. Never substitute latest-state RPC.
    accountOwnershipEvidence: null,
    accountAuthorityEvidence: null,
    principalEvidence: null,
    classifiedMovements: null,
    coverage: null,
    blockers: nativeCostReconciliationBlockers
  });

  return Object.freeze({
    verified: true,
    signature,
    slot: transaction.slot,
    confirmationStatus: "finalized",
    inputMint,
    inputAmount,
    outputMint,
    outputAmount,
    tokenBalanceEvidenceScope: "rpc-ui-token-amount-owner-scoped-base-units-only",
    token2022WithheldTransferFeesVerified: false,
    observedToken2022TransferFees,
    syncNativeBalanceComparisons,
    owner: expectedOwner,
    messageSignerEvidence,
    // Message signer metadata does not prove CPI token-authority authorization.
    cpiAuthorityVerified: false,
    transactionFeeLamports: transactionFeeLamports.toString(),
    baseFeeLamports,
    // Exact residual from finalized meta.fee; historical rate compliance is
    // intentionally not inferred from the observed signature count.
    baseFeeRateVerified: false,
    baseFeeSignatureCount,
    precompileSignatureCount,
    computeUnitsConsumed: meta.computeUnitsConsumed ?? null,
    // Consumed units are an execution result, not the requested transaction
    // limit. V1 configuration is read from the finalized message config;
    // legacy/v0 priority fees are derived only from unique recognized settings.
    computeBudgetConfigurationVerified,
    priorityFeeLamports,
    priorityFeeSource,
    priorityFeeVerified,
    feeBreakdownVerified,
    feePayerNativeBalanceDeltaLamports: feePayerNativeDeltaLamports.toString(),
    feePayerDeltaExcludingTransactionFeeLamports: feePayerDeltaExcludingTransactionFeeLamports.toString(),
    nativeBalanceDeltaScope: "all-resolved-transaction-accounts-observation-only",
    nativeBalanceDeltas,
    nativeTransferBalanceComparison,
    nativeAccountCreationFundingComparisons,
    nativeAccountCreationFundingComparisonScope:
      "observed-system-create-account-funding-versus-created-account-native-balance-delta-residual-only-not-rent-proof",
    nativeAccountCreationFundingComparisonsComplete: false,
    associatedTokenAccountCreationComparisons,
    associatedTokenAccountCreationComparisonScope:
      "ata-instruction-correlated-with-nested-system-create-account-cpi-and-finalized-account-balance-delta-observation-only-not-rent-proof",
    associatedTokenAccountCreationComparisonsComplete: false,
    seededNativeAddressVerifications,
    seededNativeAddressVerificationScope: "create-and-transfer-with-seed-address-derived-from-base-seed-owner",
    seededNativeAddressVerificationCount: seededNativeAddressVerifications.length,
    seededNativeAddressVerificationsComplete: true,
    seededNativeAddressVerificationFailed: seededNativeAddressVerifications.some(result => result.verified !== true),
    seededNativeAddressVerificationAllMatched: seededNativeAddressVerifications.length > 0
      ? seededNativeAddressVerifications.every(result => result.verified) : null,
    tokenCloseDestinationBalanceComparison:
      compareObservedTokenCloseDestinationsToBalanceDeltas(
        cpiTrace.tokenCloseObservations, nativeBalanceDeltas
      ),
    tokenCloseDestinationBalanceComparisonScope:
      "close-account-destination-native-balance-movement-observation-only-not-rent-refund-proof",
    nativeTransferBalanceComparisonScope: "recognized-system-vote-and-stake-native-movements-versus-finalized-account-delta-residuals-only",
    nativeTransferBalanceComparisonComplete: false,
    nativeCostReconciliationBlockers,
    nativeCostEvidence,
    nativeCostReconciliationComplete: false,
    allInCostsVerified: false,
    cpiTrace,
    // Structural trace presence is not semantic CPI verification.
    cpiVerification: false,
    semanticInstructionVerification: false
  });
}


/**
 * Fetches a bounded latest-finalized snapshot of token accounts and decodes
 * only the base SPL account layout. This is not historical transaction-slot
 * state, and no owner/authority or CPI permission is verified.
 */
export async function inspectLatestFinalizedTokenAccountSnapshots(accountPubkeys, fetchImpl = fetch) {
  if (!Array.isArray(accountPubkeys) || accountPubkeys.length < 1 ||
      accountPubkeys.length > 64 ||
      accountPubkeys.some(key => !isCanonicalPublicKey(key)) ||
      new Set(accountPubkeys).size !== accountPubkeys.length) {
    throw new Error("Token account snapshot keys must be 1-64 unique canonical public keys");
  }
  const result = await rpc(fetchImpl, "getMultipleAccounts", [
    accountPubkeys, { commitment: "finalized", encoding: "base64" }
  ]);
  const contextSlot = result?.context?.slot;
  const values = result?.value;
  if (!Number.isSafeInteger(contextSlot) || contextSlot < 1 ||
      !Array.isArray(values) || values.length !== accountPubkeys.length) {
    throw new Error("Token account snapshot RPC context or account count is invalid");
  }
  const rows = values.map((account, index) => {
    const base = {
      pubkey: accountPubkeys[index],
      contextSlot,
      stateScope: "latest-finalized-account-observation-not-transaction-slot-history",
      accountOwnerVerified: false,
      authorityVerified: false,
      historicalAtTransactionSlotVerified: false
    };
    if (account === null) {
      return Object.freeze({ ...base, status: "account-unavailable" });
    }
    if (!account || typeof account !== "object" || Array.isArray(account) ||
        !EXPECTED_TOKEN_PROGRAMS.has(account.owner) || account.executable !== false ||
        !Number.isSafeInteger(account.lamports) || account.lamports < 0 ||
        !Array.isArray(account.data) || account.data.length !== 2 ||
        typeof account.data[0] !== "string" || account.data[1] !== "base64") {
      return Object.freeze({ ...base, status: "malformed-or-unsupported-account-envelope" });
    }
    const encoded = account.data[0];
    if (encoded.length > 4 * Math.ceil(165 / 3) + 4096) {
      return Object.freeze({ ...base, status: "account-data-exceeds-bounded-size" });
    }
    let decoded;
    try {
      decoded = atob(encoded);
    } catch {
      return Object.freeze({ ...base, status: "account-data-base64-invalid" });
    }
    if (btoa(decoded) !== encoded) {
      return Object.freeze({ ...base, status: "account-data-base64-noncanonical" });
    }
    const bytes = Uint8Array.from(decoded, character => character.charCodeAt(0));
    // Token-2022 TLV/account-type and extension semantics are intentionally
    // not interpreted here. Extended accounts are observation-only blockers.
    if (bytes.length !== 165) {
      return Object.freeze({ ...base, status: "unsupported-token-account-layout" });
    }
    const readOption = offset => {
      const option = (bytes[offset] | (bytes[offset + 1] << 8) |
        (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
      if (option > 1) throw new Error("invalid COption");
      const keyBytes = bytes.slice(offset + 4, offset + 36);
      if (option === 0) {
        if (keyBytes.some(byte => byte !== 0)) throw new Error("noncanonical empty COption");
        return null;
      }
      return encodeBase58(keyBytes);
    };
    const state = bytes[108];
    if (state !== 0 && state !== 1 && state !== 2) {
      return Object.freeze({ ...base, status: "invalid-token-account-state" });
    }
    try {
      const mint = encodeBase58(bytes.slice(0, 32));
      const tokenAuthority = encodeBase58(bytes.slice(32, 64));
      const delegate = readOption(72);
      const closeAuthority = readOption(129);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const amount = view.getBigUint64(64, true).toString();
      const nativeOption = (bytes[109] | (bytes[110] << 8) |
        (bytes[111] << 16) | (bytes[112] << 24)) >>> 0;
      if (nativeOption > 1) throw new Error("invalid native COption");
      const nativeReserveBytes = bytes.slice(113, 121);
      if (nativeOption === 0 && nativeReserveBytes.some(byte => byte !== 0)) {
        throw new Error("noncanonical empty native COption");
      }
      const delegatedAmount = view.getBigUint64(121, true);
      if (delegate === null && delegatedAmount !== 0n) {
        throw new Error("delegated amount exists without a delegate");
      }
      return Object.freeze({
        ...base,
        status: "base-layout-observed",
        tokenProgramId: account.owner,
        mint,
        tokenAuthority,
        amountRaw: amount,
        delegate,
        delegatedAmountRaw: delegatedAmount.toString(),
        isNativeReserveLamports: nativeOption === 1
          ? view.getBigUint64(113, true).toString() : null,
        closeAuthority,
        accountState: state === 0 ? "uninitialized" : state === 1 ? "initialized" : "frozen",
        // Parsed fields remain observations of latest finalized state only.
        roleVerified: false
      });
    } catch {
      return Object.freeze({ ...base, status: "invalid-token-account-layout" });
    }
  });
  return Object.freeze({
    schema: "solana-token-account-snapshot-observation/v1",
    contextSlot,
    stateScope: "latest-finalized-account-observation-not-transaction-slot-history",
    verified: false,
    accountOwnerVerified: false,
    authorityVerified: false,
    historicalAtTransactionSlotVerified: false,
    rows: Object.freeze(rows)
  });
}

function parseMintAccount(account) {
  const contextSlot = account?.context?.slot;
  if (!Number.isSafeInteger(contextSlot) || contextSlot < 1) {
    throw new Error("Mint account finalized RPC context slot is unavailable");
  }
  const value = account?.value;
  if (!value) throw new Error("Mint account is unavailable");
  if (!EXPECTED_TOKEN_PROGRAMS.has(value.owner)) {
    throw new Error("Mint account is owned by an unsupported token program");
  }
  const raw = value.data;
  if (!Array.isArray(raw) || raw.length !== 2 || typeof raw[0] !== "string" || raw[1] !== "base64") {
    throw new Error("Mint account encoding is unsupported");
  }
  // Only the exact 82-byte base mint layout is currently accepted. Bound the
  // encoded RPC payload before base64 decoding; oversized Token-2022 extension
  // layouts remain explicitly unsafe rather than being decoded without limit.
  const maxBaseMintBase64Length = 4 * Math.ceil(82 / 3);
  if (raw[0].length > maxBaseMintBase64Length) {
    return {
      contextSlot,
      stateScope: "latest-finalized-mint-account-observation-not-transaction-slot-history",
      mintAuthoritySafe: false,
      freezeAuthoritySafe: false,
      token2022ExtensionsSafe: false
    };
  }
  const bytes = Uint8Array.from(atob(raw[0]), character => character.charCodeAt(0));
  if (bytes.length < 82) throw new Error("Mint account data is truncated");
  const u32 = offset => (bytes[offset] | (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
  const mintOption = u32(0);
  const freezeOption = u32(46);
  if (mintOption > 1 || freezeOption > 1) throw new Error("Mint authority layout is invalid");
  const extensions = [];
  if (bytes.length >= 166) {
    let offset = 166;
    while (offset + 4 <= bytes.length) {
      const type = bytes[offset] | (bytes[offset + 1] << 8);
      const length = bytes[offset + 2] | (bytes[offset + 3] << 8);
      if (type === 0 && length === 0) break;
      if (offset + 4 + length > bytes.length) throw new Error("Token-2022 extension data is truncated");
      extensions.push(type);
      offset += 4 + length;
    }
  }
  return {
    contextSlot,
    stateScope: "latest-finalized-mint-account-observation-not-transaction-slot-history",
    mintAuthoritySafe: mintOption === 0,
    freezeAuthoritySafe: freezeOption === 0,
    // Without a trusted Token-2022 TLV/account-type decoder, accept only
    // the exact 82-byte base mint. Any extended/raw layout fails closed.
    token2022ExtensionsSafe: value.owner === TOKEN_PROGRAM_ID
      ? bytes.length === 82
      : bytes.length === 82 && extensions.length === 0
  };
}

/**
 * Risk evidence is generated from server-fetched feeds for the exact mint.
 * Holder concentration is accepted only after all paginated token accounts
 * reconcile exactly to on-chain supply. Jupiter V2 /build responses are
 * inspected at the envelope level only; semantic instruction verification is
 * not implemented, so sell-route safety remains false and reservations fail closed.
 */
export async function fetchTrustedTokenRisk(mint, fetchImpl = fetch, alchemyApiKey = "", jupiterApiKey = "") {
  // Timestamp evidence before the slowest upstream request begins. Recording it
  // only after holder pagination and the Jupiter probe could make old market,
  // RugCheck, RPC, or holder data appear freshly fetched.
  const fetchedAt = Date.now();
  if (!isCanonicalPublicKey(mint) || mint === SOL_MINT) {
    throw new Error("A valid non-SOL output mint is required for risk inspection");
  }
  const [dex, rug, mintAccount, supply] = await Promise.all([
    fetchJson(fetchImpl, DEX_TOKEN_URL + encodeURIComponent(mint)),
    fetchJson(fetchImpl, RUGCHECK_URL + encodeURIComponent(mint) + "/report"),
    rpc(fetchImpl, "getAccountInfo", [mint, { encoding: "base64", commitment: "finalized" }]),
    rpc(fetchImpl, "getTokenSupply", [mint, { commitment: "finalized" }])
  ]);
  const pair = (dex?.pairs || [])
    .filter(item => item.chainId === "solana" && item.baseToken?.address === mint)
    .sort((a, b) => Number(b.liquidity?.usd || 0) - Number(a.liquidity?.usd || 0))[0];
  if (!pair) throw new Error("No verified Solana market pair for the requested mint");
  const liquidityUsd = positive(pair.liquidity?.usd, "Solana pair liquidity");
  const volume24hUsd = positive(pair.volume?.h24, "Solana pair 24-hour volume");
  const priceUsd = positive(pair.priceUsd, "Solana pair price");
  const sells24h = Number(pair.txns?.h24?.sells);
  if (!Number.isFinite(sells24h)) throw new Error("Solana pair sell-count data is unavailable");
  if (rug?.score == null || !Number.isFinite(Number(rug.score))) {
    throw new Error("RugCheck score is unavailable");
  }
  // Legacy SPL Token authority, supply, and holder concentration are all
  // derived from the same exact-slot finalized census. The earlier parallel
  // mint/supply reads are not mixed into that trust decision because RPC calls
  // can legitimately advance between finalized contexts.
  const finalizedHolderCensus = mintAccount?.value?.owner === TOKEN_PROGRAM_ID
    ? await fetchFinalizedHolderCensusSnapshot(mint, fetchImpl)
    : null;
  const mintSafety = finalizedHolderCensus
    ? Object.freeze({
        contextSlot: finalizedHolderCensus.contextSlot,
        stateScope: "finalized-mint-authority-and-holder-census-same-context-slot",
        mintAuthoritySafe: finalizedHolderCensus.mintAuthoritySafe,
        freezeAuthoritySafe: finalizedHolderCensus.freezeAuthoritySafe,
        token2022ExtensionsSafe: true
      })
    : parseMintAccount(mintAccount);
  const rawSupplyAmount = String(
    finalizedHolderCensus?.totalSupplyRaw ?? supply?.value?.amount ?? ""
  );
  if (!/^(?:0|[1-9][0-9]*)$/.test(rawSupplyAmount) || BigInt(rawSupplyAmount) <= 0n) {
    throw new Error("Mint supply data is incomplete");
  }
  const supplyAmount = BigInt(rawSupplyAmount);

  // Unsupported Token-2022 layouts retain Alchemy pages for diagnostics only;
  // they cannot promote the snapshot or concentration safety gate.
  const holderAccounts = finalizedHolderCensus
    ? []
    : await fetchCompleteMintTokenAccounts(mint, fetchImpl, alchemyApiKey);
  if (!finalizedHolderCensus && holderAccounts.length === 0) {
    throw new Error("Holder account data is incomplete");
  }
  const ownerBalances = new Map();
  let totalAccountBalance = 0n;
  for (const account of holderAccounts) {
    ownerBalances.set(account.owner, (ownerBalances.get(account.owner) || 0n) + account.amount);
    totalAccountBalance += account.amount;
  }
  if (!finalizedHolderCensus &&
      (ownerBalances.size === 0 || totalAccountBalance !== supplyAmount)) {
    throw new Error("Complete diagnostic holder pages do not reconcile to on-chain token supply");
  }
  const topTenBalance = [...ownerBalances.values()].sort((a, b) => a > b ? -1 : a < b ? 1 : 0)
    .slice(0, 10).reduce((sum, amount) => sum + amount, 0n);
  const concentrationScaled = (topTenBalance * 1_000_000n) / supplyAmount;
  const diagnosticTop10ConcentrationPct = Number(concentrationScaled) / 10_000;
  const top10OwnerConcentrationPct = finalizedHolderCensus
    ? finalizedHolderCensus.topTenOwnerConcentrationPct
    : diagnosticTop10ConcentrationPct;
  const holderCensusSnapshotVerified = finalizedHolderCensus?.snapshotCoherent === true;
  const holderCensusSnapshotStatus = holderCensusSnapshotVerified
    ? "finalized-rpc-single-response-exact-context-slot"
    : "unverified-provider-pagination-has-no-shared-finalized-context-slot";
  const holderCensusSnapshotBlocker = holderCensusSnapshotVerified
    ? null
    : mintAccount?.value?.owner === TOKEN_2022_PROGRAM_ID
      ? "token-2022-holder-layout-and-extension-semantics-not-supported"
      : "alchemy-getTokenAccounts-pages-do-not-share-a-finalized-context-slot";
  const sellRoute = await fetchTrustedSellRoute(
    mint,
    pair.priceUsd,
    supplyAmount,
    finalizedHolderCensus?.decimals ?? supply?.value?.decimals,
    fetchImpl,
    jupiterApiKey
  );

  const checks = {
    mintAuthoritySafe: mintSafety.mintAuthoritySafe,
    freezeAuthoritySafe: mintSafety.freezeAuthoritySafe,
    token2022ExtensionsSafe: mintSafety.token2022ExtensionsSafe,
    holderConcentrationSafe: holderCensusSnapshotVerified && top10OwnerConcentrationPct <= 50,
    // Structure alone does not verify programs, recipients, or lookup-table addresses.
    sellRouteAvailable: sellRoute.semanticInstructionVerification === true,
    marketLiquiditySafe: liquidityUsd >= 10000,
    marketVolumeSafe: volume24hUsd >= 1000 && sells24h > 0,
    rugCheckSafe: Number(rug.score) <= 2500
  };
  return Object.freeze({
    mint,
    provider: "DexScreener + RugCheck + Alchemy DAS diagnostics + finalized Solana RPC + Jupiter Swap API V2",
    fetchedAt,
    priceUsd,
    liquidityUsd,
    volume24hUsd,
    sells24h,
    rugScore: Number(rug.score),
    holderAccountCount: finalizedHolderCensus?.tokenAccountCount ?? holderAccounts.length,
    holderOwnerCount: finalizedHolderCensus?.positiveBalanceOwnerCount ?? ownerBalances.size,
    mintAccountContextSlot: mintSafety.contextSlot,
    mintAccountStateScope: mintSafety.stateScope,
    holderCensusComplete: true,
    holderCensusSnapshotVerified,
    holderCensusSnapshotStatus,
    holderCensusSnapshotBlocker,
    holderSampleOnly: false,
    top10OwnerConcentrationPct,
    sellRoute,
    checks,
    passed: Object.values(checks).every(value => value === true)
  });
}

export async function fetchTrustedLiveEvidence(mint, fetchImpl = fetch, alchemyApiKey = "", jupiterApiKey = "") {
  const [quote, risk] = await Promise.all([
    fetchTrustedSolUsdQuote(fetchImpl),
    fetchTrustedTokenRisk(mint, fetchImpl, alchemyApiKey, jupiterApiKey)
  ]);
  // Quote/risk collection is not transaction-cost evidence. Until a finalized
  // transaction has complete instruction, account-role, ownership and semantic
  // coverage, expose an explicit unavailable contract rather than omitting the
  // field and inviting callers to mistake absence for a zero-cost estimate.
  return Object.freeze({
    quote,
    risk,
    passed: risk.passed,
    costs: null,
    nativeCostReconciliationComplete: false,
    allInCostsVerified: false,
    costEvidenceStatus: "unavailable-finalized-transaction-evidence-required",
    costEvidenceBlockers: Object.freeze([
      "no-finalized-transaction-cost-inventory",
      "native-movement-account-roles-not-independently-verified",
      "instruction-and-cpi-semantic-coverage-incomplete"
    ])
  });
}
