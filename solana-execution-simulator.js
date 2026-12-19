/**
 * Read-only, unsigned Solana transaction simulation boundary.
 *
 * Transaction decoding is delegated to a trusted SDK-backed inspector. This
 * module never signs, sends, or persists. Do not expose the inspector or RPC
 * adapter to untrusted callers.
 */
import { isValidSolanaPublicKey } from "./solana-wallet-reconciliation.js";
import { inspectSolanaTransaction } from "./solana-sdk-transaction-inspector.js";

const ATOMIC = /^[1-9][0-9]{0,39}$/;
const DEFAULT_MAX_BYTES = 64 * 1024;
const MAX_PROGRAMS = 16;
const MAX_LOGS = 100;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isCanonicalBase64(value) {
  if (typeof value !== "string" || value.length === 0 ||
      value.length > Math.ceil(DEFAULT_MAX_BYTES / 3) * 4 ||
      value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return false;
  try {
    return btoa(atob(value)) === value;
  } catch {
    return false;
  }
}

function decodedByteLength(value) {
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return value.length / 4 * 3 - padding;
}

function validExpected(expected) {
  return isRecord(expected) &&
    isValidSolanaPublicKey(expected.feePayer) &&
    isValidSolanaPublicKey(expected.recipient) &&
    isValidSolanaPublicKey(expected.inputMint) &&
    isValidSolanaPublicKey(expected.outputMint) &&
    expected.inputMint !== expected.outputMint &&
    typeof expected.inputAmountAtomic === "string" && ATOMIC.test(expected.inputAmountAtomic) &&
    typeof expected.minimumOutputAtomic === "string" && ATOMIC.test(expected.minimumOutputAtomic) &&
    Array.isArray(expected.allowedProgramIds) &&
    expected.allowedProgramIds.length > 0 &&
    expected.allowedProgramIds.length <= MAX_PROGRAMS &&
    expected.allowedProgramIds.every(isValidSolanaPublicKey);
}

/**
 * @param {object} input
 * @param {string} input.transactionBase64 Canonical unsigned transaction bytes.
 * @param {object} input.expected Immutable order/settlement binding.
 * @param {(bytes: string) => Promise<object>} input.inspectUnsignedTransaction Trusted SDK decoder.
 * @param {(bytes: string, config: object) => Promise<object>} input.simulateRpc Read-only RPC simulateTransaction adapter.
 * @param {number} [input.maxTransactionBytes]
 */
export async function simulateUnsignedSwap({
  transactionBase64,
  expected,
  inspectUnsignedTransaction,
  resolveAddressLookupTables,
  resolveTokenAccounts,
  simulateRpc,
  maxTransactionBytes = DEFAULT_MAX_BYTES
} = {}) {
  const fail = reason => ({ ok: false, mode: "unsigned-simulation-only", execution: "not-authorized", reason });
  if (!isCanonicalBase64(transactionBase64)) return fail("Transaction must be canonical bounded base64");
  const byteLength = decodedByteLength(transactionBase64);
  if (!Number.isSafeInteger(maxTransactionBytes) || maxTransactionBytes < 1 ||
      maxTransactionBytes > DEFAULT_MAX_BYTES || byteLength > maxTransactionBytes) {
    return fail("Transaction exceeds the configured byte limit");
  }
  if (!validExpected(expected)) return fail("Expected order binding is malformed");
  const inspect = typeof inspectUnsignedTransaction === "function"
    ? inspectUnsignedTransaction
    : bytes => inspectSolanaTransaction({
      transactionBase64: bytes,
      resolveAddressLookupTables,
      resolveTokenAccounts,
      expectedRecipient: expected.recipient,
      expectedInputMint: expected.inputMint,
      expectedOutputMint: expected.outputMint,
      expectedInputAmountAtomic: expected.inputAmountAtomic,
      expectedMinimumOutputAtomic: expected.minimumOutputAtomic
    });
  if (typeof simulateRpc !== "function") {
    return fail("A read-only simulation RPC adapter is required");
  }

  let inspected;
  try {
    inspected = await inspect(transactionBase64);
  } catch {
    return fail("Unsigned transaction could not be decoded safely");
  }
  if (!isRecord(inspected) ||
      inspected.semanticVerification !== "complete" ||
      inspected.isSigned !== false ||
      inspected.nonZeroSignatureCount !== 0 ||
      inspected.requiredSignerCount !== 1 ||
      !Array.isArray(inspected.signerPublicKeys) ||
      inspected.signerPublicKeys.length !== 1 ||
      inspected.signerPublicKeys[0] !== expected.feePayer ||
      inspected.feePayer !== expected.feePayer ||
      inspected.recipient !== expected.recipient ||
      inspected.inputMint !== expected.inputMint ||
      inspected.outputMint !== expected.outputMint ||
      inspected.inputAmountAtomic !== expected.inputAmountAtomic ||
      inspected.minimumOutputAtomic !== expected.minimumOutputAtomic ||
      !isValidSolanaPublicKey(inspected.recentBlockhash) ||
      !Array.isArray(inspected.programIds) ||
      inspected.programIds.length < 1 ||
      inspected.programIds.length > MAX_PROGRAMS ||
      inspected.programIds.some(id => !isValidSolanaPublicKey(id) || !expected.allowedProgramIds.includes(id)) ||
      !Number.isSafeInteger(inspected.instructionCount) ||
      inspected.instructionCount < 1 || inspected.instructionCount > 64) {
    return fail("Decoded transaction is signed, malformed, semantically incomplete, or mismatches the immutable order binding");
  }

  let rpc;
  try {
    rpc = await simulateRpc(transactionBase64, Object.freeze({
      commitment: "processed",
      sigVerify: false,
      replaceRecentBlockhash: true,
      encoding: "base64"
    }));
  } catch {
    return fail("Read-only transaction simulation RPC failed");
  }
  const value = rpc?.value;
  if (!isRecord(value) || value.err !== null ||
      (value.unitsConsumed !== undefined &&
       (!Number.isSafeInteger(value.unitsConsumed) || value.unitsConsumed < 0)) ||
      (value.logs !== undefined &&
       (!Array.isArray(value.logs) || value.logs.length > MAX_LOGS ||
        value.logs.some(line => typeof line !== "string" || line.length > 2000)))) {
    return fail("Transaction simulation failed or returned malformed evidence");
  }

  return Object.freeze({
    ok: true,
    mode: "unsigned-simulation-only",
    execution: "not-authorized",
    signed: false,
    submitted: false,
    feePayer: inspected.feePayer,
    recipient: inspected.recipient,
    inputMint: inspected.inputMint,
    outputMint: inspected.outputMint,
    inputAmountAtomic: inspected.inputAmountAtomic,
    minimumOutputAtomic: inspected.minimumOutputAtomic,
    unitsConsumed: value.unitsConsumed ?? null,
    logs: Object.freeze([...(value.logs ?? [])])
  });
}
