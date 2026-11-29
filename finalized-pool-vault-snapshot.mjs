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

function validateAccount(account, address, expectedOwner, maxBytes, label) {
  if (!account || typeof account !== "object" || Array.isArray(account) ||
      account.owner !== expectedOwner || account.executable !== false ||
      !Number.isSafeInteger(account.lamports) || account.lamports <= 0 ||
      !Array.isArray(account.data) || account.data.length !== 2 ||
      account.data[1] !== "base64") {
    throw new Error(label + " account is missing, malformed, executable, or has an unexpected owner");
  }
  const dataLength = decodeCanonicalBase64(account.data[0], maxBytes, label);
  return Object.freeze({
    address,
    ownerProgramId: account.owner,
    lamports: account.lamports,
    executable: false,
    dataBase64: account.data[0],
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

  const result = await rpc("getMultipleAccounts", [
    addresses,
    { commitment: "finalized", encoding: "base64" }
  ]);
  if (!result || typeof result !== "object" || Array.isArray(result) ||
      !result.context || typeof result.context !== "object" ||
      !Number.isSafeInteger(result.context.slot) || result.context.slot < 1 ||
      !Array.isArray(result.value) || result.value.length !== addresses.length) {
    throw new Error("Finalized account snapshot RPC context or account count is invalid");
  }

  const pool = validateAccount(
    result.value[0], poolAddress, programId, MAX_POOL_ACCOUNT_BYTES, "Pool"
  );
  const inputVault = validateAccount(
    result.value[1], vaults[0], TOKEN_PROGRAM_IDS.has(result.value[1]?.owner)
      ? result.value[1].owner : "", MAX_TOKEN_ACCOUNT_BYTES, "Input vault"
  );
  const outputVault = validateAccount(
    result.value[2], vaults[1], TOKEN_PROGRAM_IDS.has(result.value[2]?.owner)
      ? result.value[2].owner : "", MAX_TOKEN_ACCOUNT_BYTES, "Output vault"
  );

  return Object.freeze({
    status: "finalized-account-snapshot-unverified",
    commitment: "finalized",
    contextSlot: result.context.slot,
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
