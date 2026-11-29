const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const SHA256_HEX = /^[a-f0-9]{64}$/;
const NON_EMPTY = /\S/;

function isCanonicalPublicKey(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) {
    return false;
  }
  let decoded = 0n;
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit < 0) return false;
    decoded = decoded * 58n + BigInt(digit);
  }
  let significantBytes = 0;
  for (let remaining = decoded; remaining > 0n; remaining >>= 8n) significantBytes += 1;
  const leadingZeroBytes = value.match(/^1*/)[0].length;
  return leadingZeroBytes + significantBytes === 32;
}


const REQUIRED_STRING_FIELDS = Object.freeze([
  "programId",
  "loaderOwner",
  "programDataAddress",
  "upgradeAuthorityPolicy",
  "deployedBinarySha256",
  "decoderVersion",
  "evidenceVersion"
]);

/**
 * Validates the shape and consistency of a proposed DEX CPI evidence record.
 *
 * This function is deliberately not an approval mechanism. Even a complete
 * record remains unapproved until an independent review and runtime account
 * proof system exist. Callers must never use this result to authorize trading.
 */
export function evaluateCpiProgramRegistryEvidence(entry) {
  const reasons = [];

  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return Object.freeze({
      accepted: false,
      status: "rejected",
      evidenceComplete: false,
      approved: false,
      cpiVerification: false,
      semanticInstructionVerification: false,
      reasons: Object.freeze(["registry entry must be an object"])
    });
  }

  for (const field of REQUIRED_STRING_FIELDS) {
    if (typeof entry[field] !== "string" || !NON_EMPTY.test(entry[field])) {
      reasons.push(field + " is missing or invalid");
    }
  }

  if (typeof entry.programId === "string" && !isCanonicalPublicKey(entry.programId)) {
    reasons.push("programId is not a canonical public key");
  }
  if (typeof entry.loaderOwner === "string" && !isCanonicalPublicKey(entry.loaderOwner)) {
    reasons.push("loaderOwner is not a canonical public key");
  }
  if (typeof entry.programDataAddress === "string" &&
      entry.programDataAddress !== "not-applicable" &&
      !isCanonicalPublicKey(entry.programDataAddress)) {
    reasons.push("programDataAddress must be a canonical public key or not-applicable");
  }
  if (typeof entry.deployedBinarySha256 === "string" &&
      !SHA256_HEX.test(entry.deployedBinarySha256)) {
    reasons.push("deployedBinarySha256 must be a lowercase SHA-256 hex digest");
  }
  // Evidence records must be closed schemas. Unknown fields can otherwise smuggle
  // unreviewed approval claims into a record consumed by a future integration.
  const allowedFields = new Set([
    ...REQUIRED_STRING_FIELDS,
    "deploymentSlot",
    "upgradeAuthority",
    "supportedSwapVariants",
    "finalizedEvidence",
    "binaryIdentityReviewed",
    "variantMappingReviewed",
    "poolOwnershipReviewed",
    "accountPrivilegesReviewed",
    "reviewReference"
  ]);
  for (const field of Object.keys(entry)) {
    if (!allowedFields.has(field)) reasons.push("unknown evidence field: " + field);
  }

  if (!Number.isSafeInteger(entry.deploymentSlot) || entry.deploymentSlot < 0) {
    reasons.push("deploymentSlot must be a non-negative safe integer");
  }
  if (!Array.isArray(entry.supportedSwapVariants) ||
      entry.supportedSwapVariants.length === 0 ||
      entry.supportedSwapVariants.some(value => typeof value !== "string" || !NON_EMPTY.test(value)) ||
      new Set(entry.supportedSwapVariants).size !== entry.supportedSwapVariants.length) {
    reasons.push("supportedSwapVariants must be a non-empty unique string array");
  }
  if (entry.upgradeAuthorityPolicy !== "immutable-only" &&
      entry.upgradeAuthorityPolicy !== "pinned-authority") {
    reasons.push("upgradeAuthorityPolicy must be immutable-only or pinned-authority");
  }
  if (entry.upgradeAuthorityPolicy === "immutable-only" && entry.upgradeAuthority !== null) {
    reasons.push("immutable-only policy requires a null upgradeAuthority");
  }
  if (entry.upgradeAuthorityPolicy === "pinned-authority" &&
      (typeof entry.upgradeAuthority !== "string" ||
       !isCanonicalPublicKey(entry.upgradeAuthority))) {
    reasons.push("pinned-authority policy requires a canonical upgradeAuthority");
  }
  if (entry.finalizedEvidence !== true) {
    reasons.push("finalizedEvidence must be explicitly true");
  }
  if (entry.binaryIdentityReviewed !== true) {
    reasons.push("binaryIdentityReviewed must be explicitly true");
  }
  if (entry.variantMappingReviewed !== true) {
    reasons.push("variantMappingReviewed must be explicitly true");
  }
  if (entry.poolOwnershipReviewed !== true) {
    reasons.push("poolOwnershipReviewed must be explicitly true");
  }
  if (entry.accountPrivilegesReviewed !== true) {
    reasons.push("accountPrivilegesReviewed must be explicitly true");
  }
  if (typeof entry.reviewReference !== "string" || !NON_EMPTY.test(entry.reviewReference)) {
    reasons.push("reviewReference is missing");
  }

  const evidenceComplete = reasons.length === 0;
  return Object.freeze({
    accepted: evidenceComplete,
    status: evidenceComplete ? "evidence-complete-unapproved" : "rejected",
    evidenceComplete,
    approved: false,
    cpiVerification: false,
    semanticInstructionVerification: false,
    reasons: Object.freeze(reasons)
  });
}

/**
 * A registry with no reviewed production entries. Do not populate this list
 * from provider labels, Jupiter route metadata, ammKey, or observed CPI IDs.
 */
export const APPROVED_CPI_PROGRAM_REGISTRY = Object.freeze([]);
