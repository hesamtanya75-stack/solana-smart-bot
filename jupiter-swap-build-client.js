import { PublicKey } from "@solana/web3.js";
import { buildUnsignedSwapTransaction } from "./solana-unsigned-swap-builder.js";
import { inspectSolanaTransaction } from "./solana-sdk-transaction-inspector.js";

const BASE_URL = "https://api.jup.ag/swap/v2/build";
const MAX_RESPONSE_BYTES = 256 * 1024;
const AMOUNT = /^[1-9][0-9]{0,39}$/;
const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
const MAX_INSTRUCTIONS = 64;
const MAX_ACCOUNTS = 256;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validKey(value) {
  if (typeof value !== "string") return false;
  try { return new PublicKey(value).toBase58() === value; } catch { return false; }
}

function validateInstruction(value, { computeBudget = false } = {}) {
  if (!isRecord(value) ||
      Object.keys(value).sort().join(",") !== "accounts,data,programId" ||
      !validKey(value.programId) ||
      (computeBudget && value.programId !== COMPUTE_BUDGET_PROGRAM) ||
      !Array.isArray(value.accounts) || value.accounts.length > MAX_ACCOUNTS ||
      typeof value.data !== "string" || value.data.length === 0 ||
      value.data.length > 87384 || value.data.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.data)) {
    throw new Error("Jupiter build instruction envelope is malformed");
  }
  const bytes = Buffer.from(value.data, "base64");
  if (bytes.length === 0 || bytes.length > 64 * 1024 || bytes.toString("base64") !== value.data) {
    throw new Error("Jupiter build instruction data is not bounded canonical base64");
  }
  const accounts = value.accounts.map(account => {
    if (!isRecord(account) ||
        Object.keys(account).sort().join(",") !== "isSigner,isWritable,pubkey" ||
        !validKey(account.pubkey) ||
        typeof account.isSigner !== "boolean" ||
        typeof account.isWritable !== "boolean") {
      throw new Error("Jupiter build account meta is malformed");
    }
    return Object.freeze({
      pubkey: account.pubkey,
      isSigner: account.isSigner,
      isWritable: account.isWritable
    });
  });
  return Object.freeze({ programId: value.programId, accounts: Object.freeze(accounts), data: value.data });
}

async function readBoundedText(response) {
  const declaredLength = response.headers?.get?.("Content-Length");
  if (declaredLength !== null && declaredLength !== undefined &&
      (!/^\d+$/.test(declaredLength) || Number(declaredLength) > MAX_RESPONSE_BYTES)) {
    throw new Error("Jupiter build response exceeds the safe size limit");
  }
  const reader = response?.body?.getReader?.();
  if (!reader) throw new Error("Jupiter build response body is unavailable");
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) throw new Error("Jupiter build response stream is invalid");
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error("Jupiter build response exceeds the safe size limit");
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new Error("Jupiter build response is not valid UTF-8"); }
}

/**
 * Fetch Jupiter Swap API v2 raw build instructions. This adapter only obtains
 * bounded, untrusted instruction data; it never assembles, signs, simulates,
 * submits, or authorizes a transaction.
 */
export async function fetchJupiterSwapBuild({
  inputMint,
  outputMint,
  amountAtomic,
  taker,
  slippageBps = 50,
  apiKey,
  fetchImpl = fetch,
  timeoutMs = 8000
} = {}) {
  if (!validKey(inputMint) || !validKey(outputMint) || inputMint === outputMint ||
      !validKey(taker) || typeof amountAtomic !== "string" || !AMOUNT.test(amountAtomic) ||
      !Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 10000) {
    throw new TypeError("Jupiter build request binding is invalid");
  }
  if (typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 100 || timeoutMs > 30000) {
    throw new TypeError("Jupiter build client configuration is invalid");
  }
  const url = new URL(BASE_URL);
  url.searchParams.set("inputMint", inputMint);
  url.searchParams.set("outputMint", outputMint);
  url.searchParams.set("amount", amountAtomic);
  url.searchParams.set("taker", taker);
  url.searchParams.set("slippageBps", String(slippageBps));
  const headers = { Accept: "application/json" };
  if (apiKey !== undefined) {
    if (typeof apiKey !== "string" || apiKey.length < 1 || apiKey.length > 512 ||
        /[\r\n]/.test(apiKey)) throw new TypeError("Jupiter API key format is invalid");
    headers["x-api-key"] = apiKey;
  }

  let response;
  try {
    response = await fetchImpl(url.toString(), {
      method: "GET",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch {
    throw new Error("Jupiter build request failed or timed out");
  }
  if (!response?.ok) {
    const status = Number(response?.status);
    throw new Error("Jupiter build service returned HTTP " +
      (Number.isInteger(status) ? status : "unknown"));
  }
  let body;
  try { body = JSON.parse(await readBoundedText(response)); }
  catch (error) {
    if (/safe size limit|UTF-8|body is unavailable/.test(String(error?.message))) throw error;
    throw new Error("Jupiter build response is not valid JSON");
  }
  if (!isRecord(body) || body.inputMint !== inputMint ||
      body.outputMint !== outputMint || body.inAmount !== amountAtomic ||
      (body.taker !== undefined && body.taker !== taker) ||
      typeof body.outAmount !== "string" || !AMOUNT.test(body.outAmount) ||
      typeof body.otherAmountThreshold !== "string" || !AMOUNT.test(body.otherAmountThreshold) ||
      BigInt(body.otherAmountThreshold) > BigInt(body.outAmount) ||
      !Array.isArray(body.computeBudgetInstructions) ||
      !Array.isArray(body.setupInstructions) ||
      !Array.isArray(body.otherInstructions) ||
      !isRecord(body.swapInstruction) ||
      !(body.cleanupInstruction === undefined || body.cleanupInstruction === null || isRecord(body.cleanupInstruction)) ||
      !(body.tipInstruction === undefined || body.tipInstruction === null) ||
      !(body.addressesByLookupTableAddress === undefined ||
        body.addressesByLookupTableAddress === null || isRecord(body.addressesByLookupTableAddress))) {
    throw new Error("Jupiter build response does not match the requested order or supported schema");
  }
  const computeBudgetInstructions = body.computeBudgetInstructions.map(item =>
    validateInstruction(item, { computeBudget: true }));
  const setupInstructions = body.setupInstructions.map(item => validateInstruction(item));
  const swapInstruction = validateInstruction(body.swapInstruction);
  const cleanupInstruction = body.cleanupInstruction ? validateInstruction(body.cleanupInstruction) : null;
  const otherInstructions = body.otherInstructions.map(item => validateInstruction(item));
  const instructionCount = computeBudgetInstructions.length + setupInstructions.length +
    1 + (cleanupInstruction ? 1 : 0) + otherInstructions.length;
  if (instructionCount > MAX_INSTRUCTIONS ||
      !swapInstruction.accounts.some(account => account.pubkey === taker && account.isSigner)) {
    throw new Error("Jupiter build instructions exceed bounds or omit the requested taker signer");
  }
  const addressesByLookupTableAddress = {};
  for (const [table, addresses] of Object.entries(body.addressesByLookupTableAddress || {})) {
    if (!validKey(table) || !Array.isArray(addresses) || addresses.length > MAX_ACCOUNTS ||
        addresses.some(address => !validKey(address))) {
      throw new Error("Jupiter build address lookup table map is malformed");
    }
    addressesByLookupTableAddress[table] = Object.freeze([...addresses]);
  }
  return Object.freeze({
    inputMint,
    outputMint,
    inAmount: body.inAmount,
    outAmount: body.outAmount,
    otherAmountThreshold: body.otherAmountThreshold,
    taker,
    computeBudgetInstructions: Object.freeze(computeBudgetInstructions),
    setupInstructions: Object.freeze(setupInstructions),
    swapInstruction,
    cleanupInstruction,
    otherInstructions: Object.freeze(otherInstructions),
    addressesByLookupTableAddress: Object.freeze(addressesByLookupTableAddress),
    evidenceClass: "provider-response-unverified",
    transactionAssembly: "not-performed",
    execution: "not-authorized"
  });
}


/**
 * Fetch untrusted Jupiter /build instructions and assemble a structurally
 * bounded unsigned transaction. This does not prove swap semantics, sign,
 * simulate, submit, or authorize execution.
 */
async function prepareUnsignedJupiterSwapInternal({
  expected,
  recentBlockhash,
  apiKey,
  fetchImpl = fetch,
  resolveAddressLookupTables,
  resolveTokenAccounts,
  slippageBps = 50,
  timeoutMs = 8000
} = {}) {
  // Validate the complete immutable order envelope before contacting the
  // external quote/build provider. Invalid local intent must have no network
  // side effect, even when the builder would later reject it.
  if (!isRecord(expected) || !["buy", "sell"].includes(expected.side) ||
      !validKey(expected.owner) ||
      !validKey(expected.inputMint) || !validKey(expected.outputMint) ||
      expected.inputMint === expected.outputMint ||
      typeof expected.amountAtomic !== "string" || !AMOUNT.test(expected.amountAtomic) ||
      typeof expected.minimumOutputAtomic !== "string" || !AMOUNT.test(expected.minimumOutputAtomic) ||
      typeof expected.maxFeeLamports !== "string" || !AMOUNT.test(expected.maxFeeLamports) ||
      BigInt(expected.maxFeeLamports) < 5000n ||
      !Array.isArray(expected.allowedProgramIds) ||
      expected.allowedProgramIds.length < 1 || expected.allowedProgramIds.length > 32 ||
      expected.allowedProgramIds.some(id => !validKey(id)) ||
      new Set(expected.allowedProgramIds).size !== expected.allowedProgramIds.length ||
      !validKey(recentBlockhash)) {
    return Object.freeze({
      ok: false,
      mode: "unsigned-swap-construction-only",
      execution: "not-authorized",
      signed: false,
      submitted: false,
      reason: "Immutable Buy/Sell order binding or recent blockhash is malformed"
    });
  }
  let buildResponse;
  try {
    buildResponse = await fetchJupiterSwapBuild({
      inputMint: expected.inputMint,
      outputMint: expected.outputMint,
      amountAtomic: expected.amountAtomic,
      taker: expected.owner,
      slippageBps,
      apiKey,
      fetchImpl,
      timeoutMs
    });
  } catch {
    return Object.freeze({
      ok: false,
      mode: "unsigned-swap-construction-only",
      execution: "not-authorized",
      signed: false,
      submitted: false,
      reason: "Jupiter build evidence could not be obtained safely"
    });
  }
  // Reuse the exact finalized ALT snapshot for both compilation and
  // independent SDK inspection. A second RPC read could observe a different
  // table context and would no longer prove the transaction against the
  // state used to compile it.
  let resolvedLookupDescriptors = null;
  let resolvedLookupTables = null;
  const resolveAndCacheAddressLookupTables = async descriptors => {
    const fingerprint = JSON.stringify(descriptors);
    if (resolvedLookupTables !== null) {
      if (fingerprint !== resolvedLookupDescriptors) {
        throw new Error("Transaction inspection requested different address lookup descriptors");
      }
      return resolvedLookupTables;
    }
    if (typeof resolveAddressLookupTables !== "function") {
      throw new Error("A trusted read-only address lookup table resolver is required");
    }
    const tables = await resolveAddressLookupTables(descriptors);
    if (!Array.isArray(tables)) {
      throw new Error("Address lookup table resolver returned an invalid result");
    }
    resolvedLookupDescriptors = fingerprint;
    resolvedLookupTables = Object.freeze([...tables]);
    return resolvedLookupTables;
  };

  const assembled = await buildUnsignedSwapTransaction({
    buildResponse,
    expected,
    recentBlockhash,
    resolveAddressLookupTables: resolveAndCacheAddressLookupTables
  });
  if (!assembled.ok) return assembled;

  // Independently decode the exact serialized bytes produced by the builder.
  // This is structural inspection only: it does not authorize swap semantics.
  let transactionInspection;
  try {
    transactionInspection = await inspectSolanaTransaction({
      transactionBase64: assembled.transactionBase64,
      resolveAddressLookupTables: resolveAndCacheAddressLookupTables,
      resolveTokenAccounts,
      expectedRecipient: expected.owner,
      expectedInputMint: expected.inputMint,
      expectedOutputMint: expected.outputMint,
      expectedInputAmountAtomic: expected.amountAtomic,
      expectedMinimumOutputAtomic: expected.minimumOutputAtomic
    });
  } catch {
    return Object.freeze({
      ok: false,
      mode: "unsigned-swap-construction-only",
      execution: "not-authorized",
      signed: false,
      submitted: false,
      reason: "Constructed transaction failed independent SDK inspection"
    });
  }

  const jupiterRouteInstructions = transactionInspection.instructions.filter(
    instruction => instruction.jupiterRoute
  );
  const hasJupiterRoute = jupiterRouteInstructions.length > 0;
  if (hasJupiterRoute) {
    const routeEvidence = transactionInspection.tokenAccountEvidence.filter(
      evidence => evidence.kind === "jupiter-route-boundary"
    );
    if (typeof resolveTokenAccounts !== "function" ||
        routeEvidence.length !== jupiterRouteInstructions.length ||
        routeEvidence.some(evidence =>
          evidence.sourceOwner !== expected.owner ||
          evidence.destinationOwner !== expected.owner ||
          evidence.inputMint !== expected.inputMint ||
          evidence.outputMint !== expected.outputMint ||
          !["exact-in-bound", "exact-out-bound"].includes(evidence.amountBinding))) {
      return Object.freeze({
        ok: false,
        mode: "unsigned-swap-construction-only",
        execution: "not-authorized",
        signed: false,
        submitted: false,
        reason: "Jupiter route lacks finalized token-account ownership, mint, or amount binding"
      });
    }
  }

  const allowedProgramIds = new Set([
    ...expected.allowedProgramIds,
    "ComputeBudget111111111111111111111111111111"
  ]);
  if (transactionInspection.transactionVersion !== 0 ||
      transactionInspection.isSigned !== false ||
      transactionInspection.nonZeroSignatureCount !== 0 ||
      transactionInspection.requiredSignerCount !== 1 ||
      transactionInspection.signerPublicKeys.length !== 1 ||
      transactionInspection.signerPublicKeys[0] !== expected.owner ||
      transactionInspection.feePayer !== expected.owner ||
      transactionInspection.recentBlockhash !== recentBlockhash ||
      transactionInspection.instructionCount !== assembled.instructionCount ||
      transactionInspection.programIds.some(programId => !allowedProgramIds.has(programId))) {
    return Object.freeze({
      ok: false,
      mode: "unsigned-swap-construction-only",
      execution: "not-authorized",
      signed: false,
      submitted: false,
      reason: "SDK inspection did not match the immutable unsigned transaction binding"
    });
  }

  return Object.freeze({
    ...assembled,
    quoteEvidenceClass: buildResponse.evidenceClass,
    transactionInspection,
    transactionInspectionClass: hasJupiterRoute
      ? "finalized-account-state-bound-structural-only"
      : "decoded-structural-only",
    semanticVerification: transactionInspection.semanticVerification,
    execution: "not-authorized",
    signed: false,
    submitted: false
  });
}

/**
 * Public hostile-input boundary. Parameter destructuring occurs only inside
 * the catch boundary so Proxy traps/accessors cannot escape as exceptions.
 */
export async function prepareUnsignedJupiterSwap(input = {}) {
  try {
    return await prepareUnsignedJupiterSwapInternal(input);
  } catch {
    return Object.freeze({
      ok: false,
      mode: "unsigned-swap-construction-only",
      execution: "not-authorized",
      signed: false,
      submitted: false,
      reason: "Jupiter swap preparation rejected hostile or unsupported input"
    });
  }
}
