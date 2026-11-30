const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const SHA256_HEX = /^[a-f0-9]{64}$/;
const UPGRADEABLE_BPF_LOADER_ID = "BPFLoaderUpgradeab1e11111111111111111111111";
const NON_UPGRADEABLE_BPF_LOADER_IDS = new Set([
  "BPFLoader1111111111111111111111111111111111",
  "BPFLoader2111111111111111111111111111111111"
]);
const NON_EMPTY = /\S/;

function isCleanEvidenceString(value, maxLength) {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLength &&
    value.trim() === value &&
    NON_EMPTY.test(value) &&
    !CONTROL_CHARACTERS.test(value);
}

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


function readDenseStringArray(value) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    return null;
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const length = descriptors.length?.value;
  if (!Number.isSafeInteger(length) || length < 1 || length > 64) return null;
  const keys = Reflect.ownKeys(descriptors);
  if (keys.length !== length + 1 ||
      keys.some(key => key !== "length" &&
        (typeof key !== "string" || !/^(?:0|[1-9]\d*)$/.test(key) ||
         Number(key) >= length))) {
    return null;
  }
  const values = [];
  for (let index = 0; index < length; index++) {
    const descriptor = descriptors[String(index)];
    if (!descriptor || !Object.hasOwn(descriptor, "value") ||
        descriptor.enumerable !== true) {
      return null;
    }
    values.push(descriptor.value);
  }
  return values;
}

const REQUIRED_STRING_FIELDS = Object.freeze([
  "programId",
  "loaderOwner",
  "upgradeAuthorityPolicy",
  "deployedBinarySha256",
  "decoderVersion",
  "evidenceVersion"
]);
const STRING_FIELD_LIMITS = Object.freeze({
  programId: 44,
  loaderOwner: 44,
  programDataAddress: 44,
  upgradeAuthorityPolicy: 32,
  deployedBinarySha256: 64,
  decoderVersion: 128,
  evidenceVersion: 64,
  reviewReference: 512
});
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/**
 * Validates the shape and consistency of a proposed DEX CPI evidence record.
 *
 * This function is deliberately not an approval mechanism. Even a complete
 * record remains unapproved until an independent review and runtime account
 * proof system exist. Callers must never use this result to authorize trading.
 */
export function evaluateCpiProgramRegistryEvidence(entry) {
  const reasons = [];
  const reject = reason => reasons.push(reason);
  const rejectedResult = reasonList => Object.freeze({
    accepted: false,
    status: "rejected",
    evidenceComplete: false,
    approved: false,
    cpiVerification: false,
    semanticInstructionVerification: false,
    reasons: Object.freeze(reasonList)
  });

  try {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return rejectedResult(["registry entry must be an object"]);
  }

  // Only plain records are accepted. Reject class instances, custom prototypes,
  // and null-prototype dictionaries so validation has deterministic semantics.
  const prototype = Object.getPrototypeOf(entry);
  if (prototype !== Object.prototype) {
    return rejectedResult(["registry entry must have a plain object prototype"]);
  }

  // Inspect descriptors, never property values, until accessors have been
  // rejected. This prevents an untrusted getter from executing during validation.
  const descriptors = Object.getOwnPropertyDescriptors(entry);
  const allowedFields = new Set([
    ...REQUIRED_STRING_FIELDS,
    "programDataAddress",
    "deploymentSlot",
    "observedAtSlot",
    "upgradeAuthority",
    "supportedSwapVariants",
    "finalizedEvidence",
    "binaryIdentityReviewed",
    "variantMappingReviewed",
    "poolOwnershipReviewed",
    "accountPrivilegesReviewed",
    "reviewReference"
  ]);
  const data = Object.create(null);

  for (const field of Reflect.ownKeys(descriptors)) {
    if (typeof field !== "string" || !allowedFields.has(field)) {
      reject("unknown evidence field: " +
        (typeof field === "string" ? field : "[symbol]"));
      continue;
    }
    const descriptor = descriptors[field];
    if (!Object.hasOwn(descriptor, "value")) {
      reject("accessor property is not allowed: " + field);
      continue;
    }
    if (descriptor.enumerable !== true) {
      reject("non-enumerable evidence property is not allowed: " + field);
      continue;
    }
    data[field] = descriptor.value;
  }

  // All later reads use a sanitized snapshot containing only own data
  // properties. Inherited and accessor-backed values are never read.
  for (const field of REQUIRED_STRING_FIELDS) {
    if (!isCleanEvidenceString(data[field], STRING_FIELD_LIMITS[field])) {
      reject(field + " is missing or invalid");
    }
  }

  if (typeof data.programId === "string" && !isCanonicalPublicKey(data.programId)) {
    reject("programId is not a canonical public key");
  }
  if (typeof data.loaderOwner === "string" && !isCanonicalPublicKey(data.loaderOwner)) {
    reject("loaderOwner is not a canonical public key");
  }
  if (data.loaderOwner === UPGRADEABLE_BPF_LOADER_ID) {
    if (typeof data.programDataAddress !== "string" ||
        !isCanonicalPublicKey(data.programDataAddress)) {
      reject("upgradeable BPF loader requires a canonical ProgramData address");
    }
    if (data.programDataAddress === data.programId) {
      reject("ProgramData address must differ from the program address");
    }
    if (!Number.isSafeInteger(data.deploymentSlot) || data.deploymentSlot < 1) {
      reject("upgradeable BPF loader requires a positive deploymentSlot");
    }
    if (!Number.isSafeInteger(data.observedAtSlot) || data.observedAtSlot < 1) {
      reject("upgradeable BPF loader requires a positive observedAtSlot");
    } else if (Number.isSafeInteger(data.deploymentSlot) &&
        data.deploymentSlot >= 1 && data.observedAtSlot < data.deploymentSlot) {
      reject("observedAtSlot must not precede deploymentSlot");
    }
  } else if (NON_UPGRADEABLE_BPF_LOADER_IDS.has(data.loaderOwner)) {
    if (data.programDataAddress !== null) {
      reject("non-upgradeable BPF loader must use a null ProgramData address");
    }
    if (data.deploymentSlot !== null) {
      reject("non-upgradeable BPF loader must not claim a deploymentSlot");
    }
    if (!Number.isSafeInteger(data.observedAtSlot) || data.observedAtSlot < 1) {
      reject("non-upgradeable BPF loader requires a positive observedAtSlot");
    }
    if (data.upgradeAuthorityPolicy !== "immutable-only") {
      reject("non-upgradeable BPF loader requires immutable-only policy");
    }
  } else {
    reject("loaderOwner is not a supported BPF loader");
  }
  if (typeof data.deployedBinarySha256 === "string" &&
      !SHA256_HEX.test(data.deployedBinarySha256)) {
    reject("deployedBinarySha256 must be a lowercase SHA-256 hex digest");
  }

  const supportedSwapVariants = readDenseStringArray(data.supportedSwapVariants);
  if (!supportedSwapVariants ||
      supportedSwapVariants.some(value =>
        !isCleanEvidenceString(value, 64)) ||
      new Set(supportedSwapVariants).size !== supportedSwapVariants.length) {
    reject("supportedSwapVariants must be a dense, non-empty unique string array");
  } else {
    // Keep only a sanitized copy; never retain a caller-owned mutable array.
    data.supportedSwapVariants = Object.freeze([...supportedSwapVariants]);
  }
  if (data.upgradeAuthorityPolicy !== "immutable-only" &&
      data.upgradeAuthorityPolicy !== "pinned-authority") {
    reject("upgradeAuthorityPolicy must be immutable-only or pinned-authority");
  }
  if (data.upgradeAuthorityPolicy === "immutable-only" && data.upgradeAuthority !== null) {
    reject("immutable-only policy requires a null upgradeAuthority");
  }
  if (data.upgradeAuthorityPolicy === "pinned-authority" &&
      (typeof data.upgradeAuthority !== "string" ||
       !isCanonicalPublicKey(data.upgradeAuthority))) {
    reject("pinned-authority policy requires a canonical upgradeAuthority");
  }
  for (const field of [
    "finalizedEvidence",
    "binaryIdentityReviewed",
    "variantMappingReviewed",
    "poolOwnershipReviewed",
    "accountPrivilegesReviewed"
  ]) {
    if (data[field] !== true) reject(field + " must be explicitly true");
  }
  if (!isCleanEvidenceString(data.reviewReference, STRING_FIELD_LIMITS.reviewReference)) {
    reject("reviewReference is missing or invalid");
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
  } catch {
    // Hostile Proxy traps or revoked proxies must reject, never escape validation.
    return rejectedResult(["registry entry could not be safely inspected"]);
  }
}

/**
 * Validates a proposed set of DEX evidence records as a one-to-one mapping
 * from Jupiter swap variants to deployed program IDs.
 *
 * This remains a shape/consistency check only. It never approves a program,
 * authenticates review references, or enables CPI/semantic verification.
 */
export function evaluateCpiProgramRegistrySet(entries) {
  const rejected = reasons => Object.freeze({
    accepted: false,
    status: "rejected",
    evidenceComplete: false,
    approved: false,
    cpiVerification: false,
    semanticInstructionVerification: false,
    reasons: Object.freeze(reasons)
  });

  try {
    if (!Array.isArray(entries) || Object.getPrototypeOf(entries) !== Array.prototype) {
      return rejected(["registry set must be a plain array"]);
    }
    const descriptors = Object.getOwnPropertyDescriptors(entries);
    const length = descriptors.length?.value;
    const keys = Reflect.ownKeys(descriptors);
    if (!Number.isSafeInteger(length) || length < 1 || length > 256 ||
        keys.length !== length + 1 ||
        keys.some(key => key !== "length" &&
          (typeof key !== "string" || !/^(?:0|[1-9]\d*)$/.test(key) ||
           Number(key) >= length))) {
      return rejected(["registry set must be a dense array of 1-256 entries"]);
    }

    const programIds = new Set();
    const variantOwners = new Map();
    const reasons = [];
    for (let index = 0; index < length; index++) {
      const descriptor = descriptors[String(index)];
      if (!descriptor || !Object.hasOwn(descriptor, "value") ||
          descriptor.enumerable !== true) {
        reasons.push("registry set entry " + index + " must be an own data property");
        continue;
      }
      const entry = descriptor.value;
      if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
          Object.getPrototypeOf(entry) !== Object.prototype) {
        reasons.push("registry set entry " + index + " must be a plain evidence object");
        continue;
      }

      // Snapshot the outer record and its nested variant list exactly once.
      // Re-reading descriptors from a Proxy after validation could otherwise
      // validate one mapping and count a different mapping in the set.
      const sourceDescriptors = Object.getOwnPropertyDescriptors(entry);
      const snapshot = {};
      for (const key of Reflect.ownKeys(sourceDescriptors)) {
        const sourceDescriptor = sourceDescriptors[key];
        if (key === "supportedSwapVariants" && Object.hasOwn(sourceDescriptor, "value")) {
          const sourceVariants = readDenseStringArray(sourceDescriptor.value);
          Object.defineProperty(snapshot, key, {
            ...sourceDescriptor,
            value: sourceVariants ? Object.freeze([...sourceVariants]) : null
          });
        } else {
          Object.defineProperty(snapshot, key, sourceDescriptor);
        }
      }

      const result = evaluateCpiProgramRegistryEvidence(snapshot);
      if (!result.accepted) {
        reasons.push("registry set entry " + index + " is incomplete");
        continue;
      }

      const entryDescriptors = Object.getOwnPropertyDescriptors(snapshot);
      const programId = entryDescriptors.programId?.value;
      const variants = readDenseStringArray(entryDescriptors.supportedSwapVariants?.value);
      if (programIds.has(programId)) {
        reasons.push("duplicate DEX program ID: " + programId);
      } else {
        programIds.add(programId);
      }
      for (const variant of variants ?? []) {
        const owner = variantOwners.get(variant);
        if (owner && owner !== programId) {
          reasons.push("Jupiter swap variant maps to multiple DEX programs: " + variant);
        } else {
          variantOwners.set(variant, programId);
        }
      }
    }

    const evidenceComplete = reasons.length === 0;
    return Object.freeze({
      accepted: evidenceComplete,
      status: evidenceComplete ? "evidence-complete-unapproved" : "rejected",
      evidenceComplete,
      programCount: evidenceComplete ? length : 0,
      variantCount: evidenceComplete ? variantOwners.size : 0,
      approved: false,
      cpiVerification: false,
      semanticInstructionVerification: false,
      reasons: Object.freeze(reasons)
    });
  } catch {
    return rejected(["registry set could not be safely inspected"]);
  }
}

/**
 * A registry with no reviewed production entries. Do not populate this list
 * from provider labels, Jupiter route metadata, ammKey, or observed CPI IDs.
 */
export const APPROVED_CPI_PROGRAM_REGISTRY = Object.freeze([]);
