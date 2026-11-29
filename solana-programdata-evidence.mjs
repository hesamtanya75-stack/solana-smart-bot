import { readBoundedJsonResponse } from "./rpc-response.mjs";

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const UPGRADEABLE_LOADER_ID = "BPFLoaderUpgradeab1e11111111111111111111111";
const PDA_MARKER = new TextEncoder().encode("ProgramDerivedAddress");
const FIELD = 2n ** 255n - 19n;
const CURVE_D = mod(-121665n * powMod(121666n, FIELD - 2n));
const SQRT_MINUS_ONE = powMod(2n, (FIELD - 1n) / 4n);
const MAX_PROGRAM_BYTES = 10 * 1024 * 1024;
const MAX_RPC_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAINNET_RPC_URL = "https://api.mainnet-beta.solana.com";
const PROGRAMDATA_METADATA_LENGTH = 45;

function mod(value) {
  const result = value % FIELD;
  return result < 0n ? result + FIELD : result;
}

function powMod(base, exponent) {
  let value = mod(base);
  let power = exponent;
  let result = 1n;
  while (power > 0n) {
    if (power & 1n) result = mod(result * value);
    value = mod(value * value);
    power >>= 1n;
  }
  return result;
}

function decodeBase58(value) {
  if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) {
    throw new Error("Program address is not canonical base58");
  }
  let number = 0n;
  for (const character of value) number = number * 58n + BigInt(BASE58.indexOf(character));
  const bytes = [];
  while (number > 0n) {
    bytes.unshift(Number(number & 255n));
    number >>= 8n;
  }
  for (let index = 0; index < value.length && value[index] === "1"; index++) bytes.unshift(0);
  if (bytes.length !== 32 || encodeBase58(Uint8Array.from(bytes)) !== value) {
    throw new Error("Program address must decode to exactly 32 canonical bytes");
  }
  return Uint8Array.from(bytes);
}

function encodeBase58(bytes) {
  let number = 0n;
  for (const byte of bytes) number = number * 256n + BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    const remainder = Number(number % 58n);
    encoded = BASE58[remainder] + encoded;
    number /= 58n;
  }
  let zeroes = 0;
  while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes++;
  return "1".repeat(zeroes) + encoded;
}

function isEd25519Point(compressedPoint) {
  if (!(compressedPoint instanceof Uint8Array) || compressedPoint.length !== 32) return false;
  const encodedY = Uint8Array.from(compressedPoint);
  const sign = encodedY[31] >>> 7;
  encodedY[31] &= 0x7f;
  let y = 0n;
  for (let index = 31; index >= 0; index--) y = (y << 8n) | BigInt(encodedY[index]);
  if (y >= FIELD) return false;
  const ySquared = mod(y * y);
  const numerator = mod(ySquared - 1n);
  const denominator = mod(CURVE_D * ySquared + 1n);
  if (denominator === 0n) return false;
  const xSquared = mod(numerator * powMod(denominator, FIELD - 2n));
  let x = powMod(xSquared, (FIELD + 3n) / 8n);
  if (mod(x * x) !== xSquared) x = mod(x * SQRT_MINUS_ONE);
  if (mod(x * x) !== xSquared) return false;
  return !(x === 0n && sign === 1);
}

async function sha256(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== "function") {
    throw new Error("WebCrypto SHA-256 is unavailable; ProgramData evidence cannot be verified");
  }
  return new Uint8Array(await subtle.digest("SHA-256", bytes));
}

function concatBytes(...parts) {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function toHex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Derives the ProgramData PDA using the upgradeable loader's canonical recipe:
 * the program public key is the sole seed and the upgradeable loader is the
 * deriving program. This is address derivation only, not on-chain evidence.
 */
export async function deriveUpgradeableProgramDataAddress(programId) {
  const programBytes = decodeBase58(programId);
  const loaderBytes = decodeBase58(UPGRADEABLE_LOADER_ID);
  for (let bump = 255; bump >= 0; bump--) {
    const digest = await sha256(concatBytes(
      programBytes, Uint8Array.of(bump), loaderBytes, PDA_MARKER
    ));
    if (!isEd25519Point(digest)) {
      return Object.freeze({ address: encodeBase58(digest), bump });
    }
  }
  throw new Error("Unable to derive an off-curve ProgramData PDA");
}

function readU32LE(bytes, offset) {
  return bytes[offset] + bytes[offset + 1] * 256 +
    bytes[offset + 2] * 65536 + bytes[offset + 3] * 16777216;
}

function readU64LE(bytes, offset) {
  let value = 0n;
  for (let index = 7; index >= 0; index--) value = (value << 8n) | BigInt(bytes[offset + index]);
  return value;
}

function decodeCanonicalBase64(value, maxBytes) {
  if (typeof value !== "string" || value.length === 0 ||
      value.length > 4 * Math.ceil(maxBytes / 3) ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("Program or ProgramData account has malformed or oversized base64 data");
  }
  const binary = atob(value);
  if (btoa(binary) !== value || binary.length > maxBytes) {
    throw new Error("Program or ProgramData account base64 data is non-canonical or oversized");
  }
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function parseProgramAccount(account, expectedProgramDataAddress) {
  if (!account || account.owner !== UPGRADEABLE_LOADER_ID || account.executable !== true ||
      !Number.isSafeInteger(account.lamports) || account.lamports <= 0 ||
      !Array.isArray(account.data) || account.data.length !== 2 || account.data[1] !== "base64") {
    throw new Error("Upgradeable Program account is missing or has invalid loader ownership/executable metadata");
  }
  const bytes = decodeCanonicalBase64(account.data[0], 36);
  if (bytes.length !== 36 || readU32LE(bytes, 0) !== 2) {
    throw new Error("Upgradeable Program account has an invalid loader state layout");
  }
  const embeddedAddress = encodeBase58(bytes.slice(4, 36));
  if (embeddedAddress !== expectedProgramDataAddress) {
    throw new Error("Upgradeable Program account does not reference its derived ProgramData PDA");
  }
}

function parseProgramDataAccount(account) {
  if (!account || account.owner !== UPGRADEABLE_LOADER_ID || account.executable !== false ||
      !Number.isSafeInteger(account.lamports) || account.lamports <= 0 ||
      !Array.isArray(account.data) || account.data.length !== 2 || account.data[1] !== "base64") {
    throw new Error("ProgramData account is missing or has invalid loader ownership/executable metadata");
  }
  const bytes = decodeCanonicalBase64(account.data[0], MAX_PROGRAM_BYTES + PROGRAMDATA_METADATA_LENGTH);
  if (bytes.length <= PROGRAMDATA_METADATA_LENGTH || readU32LE(bytes, 0) !== 3) {
    throw new Error("ProgramData account has an invalid loader state layout or empty deployed binary");
  }
  const deploymentSlotBig = readU64LE(bytes, 4);
  if (deploymentSlotBig < 1n || deploymentSlotBig > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("ProgramData deployment slot is outside the safe integer range");
  }
  const authorityOption = bytes[12];
  let upgradeAuthority = null;
  let metadataLength;
  if (authorityOption === 1) {
    if (bytes.length <= PROGRAMDATA_METADATA_LENGTH) {
      throw new Error("ProgramData account contains no deployed binary");
    }
    upgradeAuthority = encodeBase58(bytes.slice(13, 45));
    metadataLength = PROGRAMDATA_METADATA_LENGTH;
  } else if (authorityOption === 0) {
    // Bincode serializes Option::None as only its one-byte variant tag.
    // It does not reserve 32 bytes for a missing Pubkey.
    metadataLength = 13;
    if (bytes.length <= metadataLength) {
      throw new Error("ProgramData account contains no deployed binary");
    }
  } else {
    throw new Error("ProgramData account has an unsupported upgrade-authority option");
  }
  const payload = bytes.slice(metadataLength);
  if (payload.length === 0 || payload.length > MAX_PROGRAM_BYTES) {
    throw new Error("ProgramData deployed binary is empty or exceeds the program size limit");
  }
  return { deploymentSlot: Number(deploymentSlotBig), upgradeAuthority, payload };
}

async function fetchFinalizedAccounts(fetchImpl, rpcUrl, addresses) {
  const response = await fetchImpl(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getMultipleAccounts",
      params: [addresses, { commitment: "finalized", encoding: "base64" }]
    })
  });
  if (!response?.ok) throw new Error("Finalized ProgramData RPC request failed");
  const payload = await readBoundedJsonResponse(response, MAX_RPC_RESPONSE_BYTES);
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      payload.jsonrpc !== "2.0" || payload.id !== 1 || payload.error ||
      !Object.prototype.hasOwnProperty.call(payload, "result")) {
    throw new Error("Finalized ProgramData RPC response envelope is invalid");
  }
  const result = payload.result;
  if (!Number.isSafeInteger(result?.context?.slot) || result.context.slot < 1 ||
      !Array.isArray(result.value) || result.value.length !== addresses.length) {
    throw new Error("Finalized ProgramData RPC context or account count is invalid");
  }
  return result;
}

/**
 * Fetches Program and ProgramData at one finalized RPC context, validates the
 * loader state/PDA/authority/deployment slot, and hashes the deployed bytes.
 * It is read-only evidence: it never approves a DEX or enables CPI verification.
 */
export async function fetchFinalizedUpgradeableProgramEvidence({
  programId,
  expectedProgramDataAddress,
  expectedDeploymentSlot,
  expectedUpgradeAuthorityPolicy,
  expectedUpgradeAuthority,
  transactionSlot,
  rpcUrl = MAINNET_RPC_URL
}, fetchImpl = fetch) {
  decodeBase58(programId);
  let parsedUrl;
  try { parsedUrl = new URL(rpcUrl); } catch {
    throw new Error("A valid HTTPS Solana RPC URL is required");
  }
  if (parsedUrl.protocol !== "https:" || !parsedUrl.hostname ||
      parsedUrl.username || parsedUrl.password || rpcUrl.length > 2048) {
    throw new Error("A valid HTTPS Solana RPC URL is required");
  }

  const derived = await deriveUpgradeableProgramDataAddress(programId);
  if (expectedProgramDataAddress != null && expectedProgramDataAddress !== derived.address) {
    throw new Error("Supplied ProgramData address does not match the derived PDA");
  }
  if (expectedDeploymentSlot != null &&
      (!Number.isSafeInteger(expectedDeploymentSlot) || expectedDeploymentSlot < 1)) {
    throw new Error("Expected ProgramData deployment slot is invalid");
  }
  if (expectedUpgradeAuthorityPolicy != null &&
      !["immutable-only", "pinned-authority"].includes(expectedUpgradeAuthorityPolicy)) {
    throw new Error("Expected upgrade-authority policy is unsupported");
  }
  if (expectedUpgradeAuthorityPolicy === "immutable-only" && expectedUpgradeAuthority != null) {
    throw new Error("Immutable-only policy cannot include an expected upgrade authority");
  }
  if (expectedUpgradeAuthorityPolicy === "pinned-authority") decodeBase58(expectedUpgradeAuthority);
  if (transactionSlot != null && (!Number.isSafeInteger(transactionSlot) || transactionSlot < 1)) {
    throw new Error("Transaction slot is invalid");
  }

  const result = await fetchFinalizedAccounts(fetchImpl, rpcUrl, [programId, derived.address]);
  const [programAccount, programDataAccount] = result.value;
  parseProgramAccount(programAccount, derived.address);
  const programData = parseProgramDataAccount(programDataAccount);
  if (programData.deploymentSlot > result.context.slot) {
    throw new Error("ProgramData deployment slot is newer than the finalized RPC context");
  }
  if (expectedDeploymentSlot != null && programData.deploymentSlot !== expectedDeploymentSlot) {
    throw new Error("ProgramData deployment slot does not match the pinned evidence");
  }
  if (expectedUpgradeAuthorityPolicy === "immutable-only" && programData.upgradeAuthority !== null) {
    throw new Error("ProgramData upgrade authority violates immutable-only policy");
  }
  if (expectedUpgradeAuthorityPolicy === "pinned-authority" &&
      programData.upgradeAuthority !== expectedUpgradeAuthority) {
    throw new Error("ProgramData upgrade authority does not match the pinned authority");
  }
  if (transactionSlot != null &&
      (transactionSlot > result.context.slot || programData.deploymentSlot >= transactionSlot)) {
    throw new Error("ProgramData deployed in the transaction slot is not active until the next slot");
  }

  // The loader account may reserve more capacity than the ELF occupies. Hash
  // the full post-metadata payload, including any trailing zero padding; this
  // digest is not a deployed-ELF identity or reproducible-build proof.
  const programDataPayloadSha256 = toHex(await sha256(programData.payload));
  return Object.freeze({
    verified: true,
    approved: false,
    cpiVerification: false,
    semanticInstructionVerification: false,
    commitment: "finalized",
    contextSlot: result.context.slot,
    programId,
    loaderOwner: UPGRADEABLE_LOADER_ID,
    programExecutable: true,
    programDataAddress: derived.address,
    programDataExecutable: false,
    programDataDeploymentSlot: programData.deploymentSlot,
    upgradeAuthority: programData.upgradeAuthority,
    programDataPayloadSha256,
    binaryIdentityVerified: false,
    programDataBump: derived.bump,
    transactionSlot: transactionSlot ?? null,
    historicalProgramIdentityBound: transactionSlot != null
  });
}
