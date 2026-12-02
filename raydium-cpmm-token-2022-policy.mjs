const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

// Raydium CP-Swap utils/token.rs is_supported_mint default Token-2022 allowlist.
const RAYDIUM_DEFAULT_SUPPORTED_MINT_EXTENSIONS = new Set([1, 10, 18, 19, 25]);
// Mint-side ExtensionType discriminants only (Token-2022 interface 2.1.0).
const KNOWN_TOKEN_2022_MINT_EXTENSION_TYPES = new Set([
  1, 3, 4, 6, 9, 10, 12, 14, 16, 18, 19, 20, 21, 22, 23, 24, 25, 26, 28
]);

function isCanonicalPublicKey(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
  let decoded = 0n;
  for (const character of value) {
    const digit = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz".indexOf(character);
    if (digit < 0) return false;
    decoded = decoded * 58n + BigInt(digit);
  }
  let significantBytes = 0;
  for (let remaining = decoded; remaining > 0n; remaining >>= 8n) significantBytes++;
  const leadingZeroBytes = value.match(/^1*/)[0].length;
  return leadingZeroBytes + significantBytes === 32 &&
    !(leadingZeroBytes === 32 && significantBytes === 0);
}

function readInput(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error("Raydium mint policy input must be a plain object");
  }
  const allowed = ["mintAddress", "tokenProgramId", "extensionTypes", "supportMintAssociatedEvidence"];
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== "string" || !allowed.includes(key)) ||
      allowed.some(key => !Object.hasOwn(descriptors, key))) {
    throw new Error("Raydium mint policy input has missing or unsupported fields");
  }
  const result = Object.create(null);
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error("Raydium mint policy input cannot contain accessors or hidden fields");
    }
    result[key] = descriptor.value;
  }
  return result;
}

function readExtensionTypes(value) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw new Error("Token-2022 extensionTypes must be a plain array");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  const length = descriptors.length?.value;
  if (!Number.isSafeInteger(length) || length < 0 || length > 64 ||
      keys.length !== length + 1 ||
      keys.some(key => typeof key !== "string" ||
        (key !== "length" && !/^(0|[1-9]\d*)$/.test(key)))) {
    throw new Error("Token-2022 extensionTypes must be a dense data array with a bounded length");
  }
  const seen = new Set();
  for (let index = 0; index < length; index++) {
    const descriptor = descriptors[String(index)];
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error("Token-2022 extensionTypes must be a dense data array");
    }
    const type = descriptor.value;
    if (!Number.isInteger(type) || !KNOWN_TOKEN_2022_MINT_EXTENSION_TYPES.has(type)) {
      throw new Error("Token-2022 extensionTypes contains an unknown or non-mint extension ID");
    }
    if (seen.has(type)) {
      throw new Error("Token-2022 extensionTypes must not contain duplicates");
    }
    seen.add(type);
  }
  return [...seen].sort((left, right) => left - right);
}

function associationEvidenceMatches(value, mintAddress) {
  if (value === null) return false;
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error("SupportMintAssociated evidence must be null or a plain object");
  }
  const required = [
    "status", "mintAddress", "mintTokenProgramId",
    "protocolAssociationPresentInSuppliedSnapshot", "canonicalPdaMatches",
    "canonicalBumpMatches", "storedMintMatches", "approved", "mintApprovedForTrading"
  ];
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.length !== required.length ||
      keys.some(key => typeof key !== "string" || !required.includes(key))) {
    throw new Error("SupportMintAssociated evidence has missing or unsupported fields");
  }
  for (const key of required) {
    const descriptor = descriptors[key];
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error("SupportMintAssociated evidence must contain only enumerable own data fields");
    }
  }
  return descriptors.status.value === "raydium-support-mint-associated-structure-consistent-unverified" &&
    descriptors.mintAddress.value === mintAddress &&
    descriptors.mintTokenProgramId.value === TOKEN_2022_PROGRAM_ID &&
    descriptors.protocolAssociationPresentInSuppliedSnapshot.value === true &&
    descriptors.canonicalPdaMatches.value === true &&
    descriptors.canonicalBumpMatches.value === true &&
    descriptors.storedMintMatches.value === true &&
    descriptors.approved.value === false &&
    descriptors.mintApprovedForTrading.value === false;
}

/**
 * Classifies the upstream Raydium CP-Swap Token-2022 mint admission path.
 *
 * This is policy classification only. It does not verify extension payload
 * semantics, authenticate SupportMintAssociated evidence, prove RPC finality,
 * or approve a mint/pool/swap for live trading.
 */
export function classifyRaydiumCpmmToken2022MintPolicy(input) {
  const value = readInput(input);
  if (!isCanonicalPublicKey(value.mintAddress)) {
    throw new Error("Raydium mint policy requires a canonical nonzero 32-byte mintAddress");
  }
  const extensionTypes = readExtensionTypes(value.extensionTypes);

  if (value.tokenProgramId === TOKEN_PROGRAM_ID) {
    if (extensionTypes.length !== 0 || value.supportMintAssociatedEvidence !== null) {
      throw new Error("Classic SPL Token mint policy cannot include Token-2022 extensions or support PDA evidence");
    }
    return Object.freeze({
      status: "raydium-classic-token-policy-compatible-unverified",
      mintAddress: value.mintAddress,
      tokenProgramId: TOKEN_PROGRAM_ID,
      extensionTypes,
      defaultExtensionAllowlistMatch: true,
      supportMintAssociatedEvidencePresent: false,
      supportMintAssociatedEvidenceShapeMatches: false,
      upstreamAdmissionPath: "classic-token",
      extensionSemanticsVerified: false,
      mintApprovedForTrading: false,
      approved: false
    });
  }

  if (value.tokenProgramId !== TOKEN_2022_PROGRAM_ID) {
    throw new Error("Raydium mint policy requires a supported SPL Token program ID");
  }

  const unsupportedExtensions = extensionTypes.filter(
    type => !RAYDIUM_DEFAULT_SUPPORTED_MINT_EXTENSIONS.has(type)
  );
  const associationPresent = value.supportMintAssociatedEvidence !== null;
  const associationMatches = associationEvidenceMatches(
    value.supportMintAssociatedEvidence,
    value.mintAddress
  );
  const defaultAllowlistMatch = unsupportedExtensions.length === 0;

  let upstreamAdmissionPath = "default-extension-allowlist";
  if (!defaultAllowlistMatch && associationMatches) {
    upstreamAdmissionPath = "support-mint-associated-exception-unverified";
  } else if (!defaultAllowlistMatch) {
    upstreamAdmissionPath = "unsupported-extension-fail-closed";
  }

  return Object.freeze({
    status: "raydium-token-2022-policy-classified-unverified",
    mintAddress: value.mintAddress,
    tokenProgramId: TOKEN_2022_PROGRAM_ID,
    extensionTypes: Object.freeze(extensionTypes),
    defaultSupportedExtensionTypes: Object.freeze([...RAYDIUM_DEFAULT_SUPPORTED_MINT_EXTENSIONS].sort((a, b) => a - b)),
    unsupportedExtensionTypes: Object.freeze(unsupportedExtensions),
    defaultExtensionAllowlistMatch: defaultAllowlistMatch,
    supportMintAssociatedEvidencePresent: associationPresent,
    supportMintAssociatedEvidenceShapeMatches: associationMatches,
    upstreamAdmissionPath,
    protocolWouldUseAssociationExceptionIfEvidenceIsAuthentic: !defaultAllowlistMatch && associationMatches,
    extensionSemanticsVerified: false,
    supportMintAssociatedProvenanceVerified: false,
    mintApprovedForTrading: false,
    approved: false
  });
}
