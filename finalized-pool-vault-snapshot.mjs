const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const TOKEN_PROGRAM_IDS = new Set([
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
]);
const MAX_POOL_ACCOUNT_BYTES = 1024 * 1024;
const MAX_TOKEN_ACCOUNT_BYTES = 4096;

function isCanonicalPublicKey(value) {
  if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return false;
  let number = 0n;
  for (const character of value) {
    const digit = BASE58.indexOf(character);
    if (digit < 0) return false;
    number = number * 58n + BigInt(digit);
  }
  let byteLength = 0;
  while (number > 0n) { byteLength++; number >>= 8n; }
  return byteLength + value.match(/^1*/)[0].length === 32;
}

function readPlainRecord(value, label, allowedKeys, requiredKeys = allowedKeys) {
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
  const snapshot = Object.create(null);
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error(label + " cannot contain accessors or hidden fields");
    }
    snapshot[key] = descriptor.value;
  }
  return snapshot;
}

function readDenseArray(value, expectedLength, label) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw new Error(label + " must be a plain array");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  if (descriptors.length?.value !== expectedLength || keys.length !== expectedLength + 1 ||
      keys.some(key => key !== "length" &&
        (typeof key !== "string" || !/^(0|[1-9]\\d*)$/.test(key) ||
          Number(key) >= expectedLength))) {
    throw new Error(label + " must be a dense, undecorated array of the expected length");
  }
  const snapshot = [];
  for (let index = 0; index < expectedLength; index++) {
    const descriptor = descriptors[String(index)];
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error(label + " must contain own data entries");
    }
    snapshot.push(descriptor.value);
  }
  return Object.freeze(snapshot);
}

function decodeCanonicalBase64(value, maxBytes, label) {
  if (typeof value !== "string" || value.length === 0 ||
      value.length > 4 * Math.ceil(maxBytes / 3) ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error(label + " account data is missing, oversized, or malformed base64");
  }
  let binary;
  try { binary = atob(value); } catch {
    throw new Error(label + " account data is not valid base64");
  }
  if (btoa(binary) !== value || binary.length === 0 || binary.length > maxBytes) {
    throw new Error(label + " account data is not canonical or exceeds its size limit");
  }
  return binary.length;
}

function validateAccount(rawAccount, address, expectedOwner, maxBytes, label) {
  const account = readPlainRecord(
    rawAccount,
    label + " account",
    ["owner", "executable", "lamports", "data", "rentEpoch", "space"],
    ["owner", "executable", "lamports", "data"]
  );
  const data = readDenseArray(account.data, 2, label + " account data tuple");
  if (account.owner !== expectedOwner || account.executable !== false ||
      !Number.isSafeInteger(account.lamports) || account.lamports <= 0 ||
      data[1] !== "base64") {
    throw new Error(label + " account is missing, malformed, executable, or has an unexpected owner");
  }
  const dataLength = decodeCanonicalBase64(data[0], maxBytes, label);
  return Object.freeze({
    address,
    ownerProgramId: account.owner,
    lamports: account.lamports,
    executable: false,
    dataBase64: data[0],
    dataLength
  });
}

/**
 * Fetches one finalized, common-context account snapshot for a DEX pool and
 * its two token vaults. The injected rpc function must be the caller's trusted
 * JSON-RPC transport. This module validates the returned envelope and account
 * metadata only; it does not authenticate the RPC provider, decode DEX state,
 * derive PDAs, or establish historical provenance independently.
 */
export async function fetchFinalizedPoolVaultAccountSnapshot({
  programId, poolAddress, vaultAddresses, rpc
}) {
  if (!isCanonicalPublicKey(programId) || !isCanonicalPublicKey(poolAddress) ||
      !Array.isArray(vaultAddresses) || Object.getPrototypeOf(vaultAddresses) !== Array.prototype ||
      vaultAddresses.length !== 2 || typeof rpc !== "function") {
    throw new Error("A canonical DEX program, pool, two vaults, and trusted RPC function are required");
  }
  const descriptors = Object.getOwnPropertyDescriptors(vaultAddresses);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.length !== 3 || keys.some(key =>
    key !== "length" && (typeof key !== "string" || !/^[01]$/.test(key)))) {
    throw new Error("Vault address list must be a dense, undecorated two-item array");
  }
  const vaults = [];
  for (let index = 0; index < 2; index++) {
    const descriptor = descriptors[String(index)];
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true ||
        !isCanonicalPublicKey(descriptor.value)) {
      throw new Error("Vault address list contains a missing or invalid public key");
    }
    vaults.push(descriptor.value);
  }
  const addresses = [poolAddress, ...vaults];
  if (new Set(addresses).size !== 3) {
    throw new Error("Pool and vault account addresses must be distinct");
  }

  const rawResult = await rpc("getMultipleAccounts", [
    addresses,
    { commitment: "finalized", encoding: "base64" }
  ]);
  const result = readPlainRecord(
    rawResult, "Finalized account snapshot RPC result", ["context", "value"]
  );
  const context = readPlainRecord(
    result.context, "Finalized account snapshot RPC context", ["slot", "apiVersion"], ["slot"]
  );
  if (!Number.isSafeInteger(context.slot) || context.slot < 1) {
    throw new Error("Finalized account snapshot RPC context or account count is invalid");
  }
  const accounts = readDenseArray(result.value, addresses.length, "Finalized account snapshot accounts");
  const pool = validateAccount(
    accounts[0], poolAddress, programId, MAX_POOL_ACCOUNT_BYTES, "Pool"
  );
  const inputVaultRecord = readPlainRecord(
    accounts[1], "Input vault account", ["owner", "executable", "lamports", "data", "rentEpoch", "space"],
    ["owner", "executable", "lamports", "data"]
  );
  const outputVaultRecord = readPlainRecord(
    accounts[2], "Output vault account", ["owner", "executable", "lamports", "data", "rentEpoch", "space"],
    ["owner", "executable", "lamports", "data"]
  );
  const inputVault = validateAccount(
    inputVaultRecord, vaults[0], TOKEN_PROGRAM_IDS.has(inputVaultRecord.owner)
      ? inputVaultRecord.owner : "", MAX_TOKEN_ACCOUNT_BYTES, "Input vault"
  );
  const outputVault = validateAccount(
    outputVaultRecord, vaults[1], TOKEN_PROGRAM_IDS.has(outputVaultRecord.owner)
      ? outputVaultRecord.owner : "", MAX_TOKEN_ACCOUNT_BYTES, "Output vault"
  );

  return Object.freeze({
    status: "finalized-account-snapshot-unverified",
    commitment: "finalized",
    contextSlot: context.slot,
    programId,
    pool,
    vaults: Object.freeze([inputVault, outputVault]),
    authenticatedRpcProvenance: false,
    poolStateLayoutVerified: false,
    vaultMintMatching: false,
    vaultAuthorityMatching: false,
    approved: false,
    cpiVerification: false,
    semanticInstructionVerification: false
  });
}
