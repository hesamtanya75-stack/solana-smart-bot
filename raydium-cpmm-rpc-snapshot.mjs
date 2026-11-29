import { RAYDIUM_CPMM_PROGRAM_IDS } from "./raydium-cpmm-pool-state.mjs";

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

/**
 * Strictly normalizes a caller-supplied Solana getAccountInfo JSON-RPC result.
 *
 * This function does not perform network I/O and cannot authenticate the RPC
 * provider or prove the caller actually requested commitment=finalized. The
 * caller's request declaration is retained as an unverified claim only.
 */
export function normalizeRaydiumCpmmFinalizedAccountInfo(input) {
  const response = plainRecord(
    input,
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
  if (typeof account.owner !== "string" ||
      account.owner !== RAYDIUM_CPMM_PROGRAM_IDS[input.cluster]) {
    throw new Error("Solana account owner does not match the explicit Raydium CPMM cluster");
  }
  if (!Array.isArray(account.data) || account.data.length !== 2 ||
      typeof account.data[0] !== "string" || account.data[1] !== "base64") {
    throw new Error("Solana account data must be a [base64, base64] tuple");
  }

  return Object.freeze({
    cluster: input.cluster,
    contextSlot: context.slot,
    accountOwnerProgramId: account.owner,
    dataBase64: account.data[0],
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
 * Validate the outer request declaration before the RPC response is read.
 */
export function normalizeRaydiumCpmmRpcSnapshot(input) {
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
  if (!Object.hasOwn(request.response, "result")) {
    throw new Error("Solana RPC response is missing its result");
  }
  return normalizeRaydiumCpmmFinalizedAccountInfo({
    ...request.response,
    cluster: request.cluster
  });
}
