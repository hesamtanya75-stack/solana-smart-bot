import { findSolanaProgramAddress } from "./raydium-cpmm-pda.mjs";
import {
  normalizeRaydiumCpmmFinalizedAccountInfo,
  normalizeSolanaAccountInfo
} from "./raydium-cpmm-rpc-snapshot.mjs";
import { decodeSplTokenMintAccount } from "./spl-token-mint-layout.mjs";

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const SUPPORT_MINT_SEED = new TextEncoder().encode("support_mint");
const SUPPORT_MINT_ASSOCIATED_DISCRIMINATOR = Uint8Array.of(
  0x86, 0x28, 0xb7, 0x4f, 0x0c, 0x70, 0xa2, 0x35
);
const SUPPORT_MINT_ASSOCIATED_LENGTH = 8 + 1 + 32 + 8 * 8;

function readInput(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error("Raydium support-mint evidence input must be a plain object");
  }
  const allowed = [
    "cluster", "requestedCommitment", "mintAddress",
    "supportMintAssociatedAddress", "mintAccountRequest",
    "supportMintAssociatedRequest", "mintAccountResponse", "response"
  ];
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== "string" || !allowed.includes(key)) ||
      allowed.some(key => !Object.hasOwn(descriptors, key))) {
    throw new Error("Raydium support-mint evidence input has missing or unsupported fields");
  }
  const result = Object.create(null);
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error("Raydium support-mint evidence input cannot contain accessors or hidden fields");
    }
    result[key] = descriptor.value;
  }
  return result;
}

function validateGetAccountInfoRequest(value, address, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error(label + " must be a plain request metadata object");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const allowed = ["id", "method", "address", "commitment", "encoding"];
  const keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== "string" || !allowed.includes(key)) ||
      allowed.some(key => !Object.hasOwn(descriptors, key))) {
    throw new Error(label + " has missing or unsupported fields");
  }
  const fields = Object.create(null);
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error(label + " cannot contain accessors or hidden fields");
    }
    fields[key] = descriptor.value;
  }
  if (!(typeof fields.id === "string" && fields.id.length > 0) &&
      !(Number.isSafeInteger(fields.id) && fields.id >= 0)) {
    throw new Error(label + " id must be a non-empty string or non-negative safe integer");
  }
  if (fields.method !== "getAccountInfo" || fields.address !== address ||
      fields.commitment !== "finalized" || fields.encoding !== "base64") {
    throw new Error(label + " must target the expected address with finalized base64 getAccountInfo");
  }
  return fields.id;
}

function assertRpcResponseId(response, expectedId, label) {
  if (!response || typeof response !== "object" || Array.isArray(response) ||
      Object.getPrototypeOf(response) !== Object.prototype) {
    throw new Error(label + " must be a plain JSON-RPC response object");
  }
  const descriptor = Object.getOwnPropertyDescriptor(response, "id");
  if (!descriptor || !Object.hasOwn(descriptor, "value") ||
      descriptor.enumerable !== true || descriptor.value !== expectedId) {
    throw new Error(label + " JSON-RPC response id does not match its request id");
  }
}

function decodeBase58(value, label) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) {
    throw new Error(label + " must be a base58-encoded 32-byte public key");
  }
  let number = 0n;
  for (const character of value) {
    const digit = BASE58.indexOf(character);
    if (digit < 0) throw new Error(label + " contains an invalid base58 character");
    number = number * 58n + BigInt(digit);
  }
  const tail = [];
  while (number > 0n) {
    tail.unshift(Number(number & 255n));
    number >>= 8n;
  }
  let zeroes = 0;
  while (zeroes < value.length && value[zeroes] === "1") zeroes++;
  const bytes = Uint8Array.from([...new Array(zeroes).fill(0), ...tail]);
  if (bytes.length !== 32 || encodeBase58(bytes) !== value || bytes.every(byte => byte === 0)) {
    throw new Error(label + " is not a canonical non-default 32-byte public key");
  }
  return bytes;
}

function encodeBase58(bytes) {
  let number = 0n;
  for (const byte of bytes) number = (number << 8n) | BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    encoded = BASE58[Number(number % 58n)] + encoded;
    number /= 58n;
  }
  let zeroes = 0;
  while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes++;
  return "1".repeat(zeroes) + encoded;
}

function decodeCanonicalBase64(value) {
  if (typeof value !== "string" ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("SupportMintAssociated data must be canonical base64");
  }
  let binary;
  try {
    binary = atob(value);
  } catch {
    throw new Error("SupportMintAssociated data is invalid base64");
  }
  if (btoa(binary) !== value) {
    throw new Error("SupportMintAssociated data has a non-canonical base64 encoding");
  }
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function equalBytes(left, right) {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/**
 * Decodes read-only evidence for Raydium CP-Swap's SupportMintAssociated PDA.
 *
 * Upstream behavior: is_supported_mint returns true for a Token-2022 mint when
 * this PDA is present and its stored mint matches, before applying the default
 * extension allowlist. This helper validates supplied mint and association
 * account snapshots, their shared context slot, the canonical PDA, Anchor
 * discriminator, bump, stored mint, and zeroed padding. It also checks that
 * caller-supplied getAccountInfo request metadata targets each expected address
 * and that each JSON-RPC response ID matches its recorded request ID. These
 * request metadata fields are caller claims, not a cryptographic proof of the
 * actual network request. It does not authenticate
 * the RPC provider, independently prove finalized commitment, or approve a mint.
 */
export async function verifyRaydiumCpmmSupportMintAssociated(input) {
  const value = readInput(input);
  if (value.cluster !== "mainnet-beta" && value.cluster !== "devnet") {
    throw new Error("Raydium support-mint evidence requires mainnet-beta or devnet");
  }
  if (value.requestedCommitment !== "finalized") {
    throw new Error("Raydium support-mint evidence requires requested commitment finalized");
  }

  const mintRequestId = validateGetAccountInfoRequest(
    value.mintAccountRequest, value.mintAddress, "Mint getAccountInfo request"
  );
  const supportRequestId = validateGetAccountInfoRequest(
    value.supportMintAssociatedRequest,
    value.supportMintAssociatedAddress,
    "SupportMintAssociated getAccountInfo request"
  );
  if (mintRequestId === supportRequestId) {
    throw new Error("Mint and SupportMintAssociated getAccountInfo request IDs must be unique");
  }
  assertRpcResponseId(value.mintAccountResponse, mintRequestId, "Mint");
  assertRpcResponseId(value.response, supportRequestId, "SupportMintAssociated");

  const mintBytes = decodeBase58(value.mintAddress, "mintAddress");
  decodeBase58(value.supportMintAssociatedAddress, "supportMintAssociatedAddress");
  const programId = value.cluster === "devnet"
    ? "DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb"
    : "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C";
  const expected = await findSolanaProgramAddress(
    [SUPPORT_MINT_SEED, mintBytes],
    programId
  );
  if (expected.address !== value.supportMintAssociatedAddress) {
    throw new Error("SupportMintAssociated address does not match the canonical Raydium PDA");
  }

  const mintAccount = normalizeSolanaAccountInfo({
    cluster: value.cluster,
    requestedCommitment: value.requestedCommitment,
    expectedOwnerProgramId: TOKEN_2022_PROGRAM_ID,
    response: value.mintAccountResponse
  });
  const mint = decodeSplTokenMintAccount({
    accountOwnerProgramId: mintAccount.accountOwnerProgramId,
    dataBase64: mintAccount.dataBase64
  });

  const account = normalizeRaydiumCpmmFinalizedAccountInfo({
    cluster: value.cluster,
    requestedCommitment: value.requestedCommitment,
    response: value.response
  });
  if (account.contextSlot !== mintAccount.contextSlot) {
    throw new Error("Mint and SupportMintAssociated snapshots must share the same RPC context slot");
  }
  if (account.accountOwnerProgramId !== programId) {
    throw new Error("SupportMintAssociated account owner does not match the Raydium CPMM program");
  }

  const data = decodeCanonicalBase64(account.dataBase64);
  if (data.length !== SUPPORT_MINT_ASSOCIATED_LENGTH) {
    throw new Error("SupportMintAssociated account data has an invalid exact length");
  }
  if (!equalBytes(data.slice(0, 8), SUPPORT_MINT_ASSOCIATED_DISCRIMINATOR)) {
    throw new Error("SupportMintAssociated Anchor discriminator is invalid");
  }
  if (data[8] !== expected.bump) {
    throw new Error("SupportMintAssociated bump does not match the canonical PDA bump");
  }
  if (!equalBytes(data.slice(9, 41), mintBytes)) {
    throw new Error("SupportMintAssociated stored mint does not match the requested mint");
  }
  if (data.slice(41).some(byte => byte !== 0)) {
    throw new Error("SupportMintAssociated reserved padding must be zero");
  }

  return Object.freeze({
    status: "raydium-support-mint-associated-structure-consistent-unverified",
    cluster: value.cluster,
    programId,
    mintAddress: value.mintAddress,
    requestResponseIdsMatched: true,
    requestMetadataAuthenticated: false,
    mintTokenProgramId: mintAccount.accountOwnerProgramId,
    mintDecimals: mint.decimals,
    mintExtensionTypes: mint.extensionTypes,
    mintExtensionsSemanticallyVerified: false,
    supportMintAssociatedAddress: value.supportMintAssociatedAddress,
    contextSlot: account.contextSlot,
    accountDataLength: data.length,
    accountDiscriminator: "8628b74f0c70a235",
    canonicalPdaMatches: true,
    canonicalBumpMatches: true,
    storedMintMatches: true,
    reservedPaddingZeroed: true,
    protocolAssociationPresentInSuppliedSnapshot: true,
    finalizedCommitmentIndependentlyVerified: false,
    rpcProviderAuthenticated: false,
    accountResponseIntegrityVerified: false,
    mintAccountAddressCryptographicallyBound: false,
    supportAccountAddressCryptographicallyBound: false,
    token2022ExtensionSemanticsVerified: false,
    mintApprovedForTrading: false,
    cpiVerification: false,
    semanticInstructionVerification: false,
    approved: false
  });
}
