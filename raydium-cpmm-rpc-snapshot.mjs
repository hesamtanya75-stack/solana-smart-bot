import { RAYDIUM_CPMM_PROGRAM_IDS } from "./raydium-cpmm-pool-state.mjs";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const MAX_ACCOUNT_DATA_BASE64_CHARS = 14 * 1024 * 1024;
const CANONICAL_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function isCanonicalPublicKey(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
  let decoded = 0n;
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit < 0) return false;
    decoded = decoded * 58n + BigInt(digit);
  }
  let significantBytes = 0;
  for (let remaining = decoded; remaining > 0n; remaining >>= 8n) significantBytes++;
  const leadingZeroBytes = value.match(/^1*/)[0].length;
  return leadingZeroBytes + significantBytes === 32;
}

function plainRecord(value, label, allowedKeys, requiredKeys) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error(label + " must be a plain object");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== "string" || !allowedKeys.includes(key)) ||
      requiredKeys.some(key => !Object.hasOwn(descriptors, key))) {
    throw new Error(label + " has missing or unsupported fields");
  }
  const output = Object.create(null);
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error(label + " cannot contain accessors or hidden fields");
    }
    output[key] = descriptor.value;
  }
  return output;
}

function readBase64Tuple(value) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw new Error("Solana account data must be a standard base64 tuple array");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => key !== "0" && key !== "1" && key !== "length") ||
      !Object.hasOwn(descriptors, "0") || !Object.hasOwn(descriptors, "1")) {
    throw new Error("Solana account data must be a dense two-element base64 tuple");
  }
  const length = descriptors.length;
  const encoded = descriptors["0"];
  const encoding = descriptors["1"];
  if (!Object.hasOwn(length, "value") || length.value !== 2 ||
      !Object.hasOwn(encoded, "value") || encoded.enumerable !== true ||
      !Object.hasOwn(encoding, "value") || encoding.enumerable !== true) {
    throw new Error("Solana account data tuple cannot contain accessors, holes, or hidden fields");
  }
  if (typeof encoded.value !== "string" || encoding.value !== "base64") {
    throw new Error("Solana account data must be a base64 tuple [data, encoding]");
  }
  if (encoded.value.length > MAX_ACCOUNT_DATA_BASE64_CHARS ||
      !CANONICAL_BASE64.test(encoded.value)) {
    throw new Error("Solana account data must contain bounded canonical base64");
  }
  return encoded.value;
}

function normalizeAccountInfo(cluster, rawResponse, expectedOwner = RAYDIUM_CPMM_PROGRAM_IDS[cluster]) {
  const response = plainRecord(
    rawResponse,
    "Solana RPC response",
    ["jsonrpc", "id", "result", "error"],
    ["jsonrpc", "id", "result"]
  );
  if (response.jsonrpc !== "2.0") {
    throw new Error("Solana RPC response must use JSON-RPC 2.0");
  }
  if (Object.hasOwn(response, "error") && response.error !== undefined) {
    throw new Error("Solana RPC returned an error instead of account data");
  }

  const result = plainRecord(
    response.result,
    "Solana getAccountInfo result",
    ["context", "value"],
    ["context", "value"]
  );
  const context = plainRecord(
    result.context,
    "Solana RPC context",
    ["slot", "apiVersion"],
    ["slot"]
  );
  if (!Number.isSafeInteger(context.slot) || context.slot < 1) {
    throw new Error("Solana RPC context slot must be a positive safe integer");
  }
  if (result.value === null) {
    throw new Error("Solana RPC reports that the requested account does not exist");
  }

  const account = plainRecord(
    result.value,
    "Solana account value",
    ["lamports", "owner", "data", "executable", "rentEpoch", "space"],
    ["lamports", "owner", "data", "executable", "rentEpoch"]
  );
  if (!Number.isSafeInteger(account.lamports) || account.lamports < 0) {
    throw new Error("Solana account lamports must be a non-negative safe integer");
  }
  if (account.executable !== false) {
    throw new Error("Raydium PoolState account must not be executable");
  }
  if (!Number.isSafeInteger(account.rentEpoch) || account.rentEpoch < 0) {
    throw new Error("Solana account rentEpoch must be a non-negative safe integer");
  }
  if (!isCanonicalPublicKey(account.owner) ||
      !isCanonicalPublicKey(expectedOwner) ||
      account.owner !== expectedOwner) {
    throw new Error("Solana account owner does not match the explicit expected program ID");
  }
  const dataBase64 = readBase64Tuple(account.data);

  return Object.freeze({
    cluster,
    contextSlot: context.slot,
    accountOwnerProgramId: account.owner,
    dataBase64,
    lamports: account.lamports,
    executable: account.executable,
    rentEpoch: account.rentEpoch,
    requestedCommitment: "finalized",
    finalizedCommitmentClaimedByCaller: true,
    finalizedCommitmentIndependentlyVerified: false,
    rpcProviderAuthenticated: false,
    responseIntegrityVerified: false,
    accountExistenceObservedInSuppliedResponse: true,
    approved: false
  });
}

/**
 * Generic read-only account envelope normalizer for SPL Token and other
 * explicitly expected account owners. It preserves the same unverified
 * commitment/provider boundary as the Raydium PoolState normalizer.
 */
export function normalizeSolanaAccountInfo(input) {
  const request = plainRecord(
    input,
    "Solana account snapshot input",
    ["cluster", "requestedCommitment", "expectedOwnerProgramId", "response"],
    ["cluster", "requestedCommitment", "expectedOwnerProgramId", "response"]
  );
  if (request.cluster !== "mainnet-beta" && request.cluster !== "devnet") {
    throw new Error("Solana account snapshot requires an explicit supported cluster");
  }
  if (request.requestedCommitment !== "finalized") {
    throw new Error("Solana account evidence requires requested commitment finalized");
  }
  if (!isCanonicalPublicKey(request.expectedOwnerProgramId)) {
    throw new Error("Solana account snapshot requires a canonical expected owner program ID");
  }
  const normalized = normalizeAccountInfo(
    request.cluster,
    request.response,
    request.expectedOwnerProgramId
  );
  return Object.freeze({
    ...normalized,
    expectedOwnerProgramId: request.expectedOwnerProgramId
  });
}

/**
 * Strictly normalizes a caller-supplied Solana getAccountInfo JSON-RPC result.
 *
 * This function does not perform network I/O and cannot authenticate the RPC
 * provider or prove the caller actually requested commitment=finalized. The
 * caller's request declaration is retained as an unverified claim only.
 */
export function normalizeRaydiumCpmmFinalizedAccountInfo(input) {
  const request = plainRecord(
    input,
    "Raydium CPMM RPC snapshot input",
    ["cluster", "requestedCommitment", "response"],
    ["cluster", "requestedCommitment", "response"]
  );
  if (request.cluster !== "mainnet-beta" && request.cluster !== "devnet") {
    throw new Error("Raydium CPMM RPC snapshot requires an explicit supported cluster");
  }
  if (request.requestedCommitment !== "finalized") {
    throw new Error("Raydium CPMM account evidence requires requested commitment finalized");
  }
  return normalizeAccountInfo(request.cluster, request.response);
}
