const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

const EXTENSION = Object.freeze({
  TRANSFER_FEE_CONFIG: 1,
  DEFAULT_ACCOUNT_STATE: 6,
  NON_TRANSFERABLE: 9,
  TRANSFER_HOOK: 14,
  PAUSABLE: 26
});
const KNOWN_MINT_EXTENSIONS = new Set([
  1, 3, 4, 6, 9, 10, 12, 14, 16, 18, 19, 20, 21, 22, 23, 24, 25, 26
]);
// Extensions with an explicitly reviewed Raydium transfer-path treatment.
// Any other known Mint extension is blocked rather than assumed compatible.
const CLASSIFIED_TRANSFER_EXTENSIONS = new Set([1, 6, 9, 10, 14, 18, 19, 25, 26]);

function readInput(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error("Raydium transfer policy input must be a plain object");
  }
  const allowed = [
    "tokenProgramId", "extensionTypes", "defaultAccountState", "pausableState"
  ];
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== "string" || !allowed.includes(key)) ||
      allowed.some(key => !Object.hasOwn(descriptors, key))) {
    throw new Error("Raydium transfer policy input has missing or unsupported fields");
  }
  const result = Object.create(null);
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error("Raydium transfer policy input cannot contain accessors or hidden fields");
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
  const lengthDescriptor = descriptors.length;
  const length = lengthDescriptor?.value;
  if (!lengthDescriptor || !Object.hasOwn(lengthDescriptor, "value") ||
      !Number.isSafeInteger(length) || length < 0 || length > 64 ||
      keys.length !== length + 1 ||
      keys.some(key => typeof key !== "string" ||
        (key !== "length" && !/^(0|[1-9]\d*)$/.test(key)))) {
    throw new Error("Token-2022 extensionTypes must be a dense bounded data array");
  }
  const seen = new Set();
  for (let index = 0; index < length; index++) {
    const descriptor = descriptors[String(index)];
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error("Token-2022 extensionTypes must be a dense data array");
    }
    const type = descriptor.value;
    if (!Number.isInteger(type) || !KNOWN_MINT_EXTENSIONS.has(type)) {
      throw new Error("Token-2022 mint extension ID is unknown or invalid for Mint data");
    }
    if (seen.has(type)) {
      throw new Error("Token-2022 mint extension IDs must not contain duplicates");
    }
    seen.add(type);
  }
  return [...seen].sort((a, b) => a - b);
}

/**
 * Classifies whether the pinned Raydium CP-Swap transfer CPI path has enough
 * known support to proceed for the supplied mint extension set.
 *
 * Upstream transfer helpers invoke transfer_checked with only the standard
 * from/to/authority/mint accounts; they do not forward transfer-hook extra
 * accounts. TransferFeeConfig is handled by Raydium's fee calculation helpers.
 * State-dependent extension values are caller-supplied claims, not decoded or
 * authenticated on-chain evidence. Missing or non-matching claims fail closed.
 *
 * This helper does not parse extension payloads, authenticate RPC evidence,
 * approve a mint, or authorize a live swap.
 */
function classifyRaydiumCpmmToken2022TransferPathParsed(input) {
  const value = readInput(input);
  const extensionTypes = readExtensionTypes(value.extensionTypes);

  if (value.tokenProgramId === TOKEN_PROGRAM_ID) {
    if (extensionTypes.length !== 0 ||
        value.defaultAccountState !== null || value.pausableState !== null) {
      throw new Error("Classic SPL Token transfer policy cannot include Token-2022 extension state");
    }
    return Object.freeze({
      status: "raydium-classic-token-transfer-path-unverified",
      tokenProgramId: TOKEN_PROGRAM_ID,
      extensionTypes,
      transferPathStructurallyCompatible: true,
      transferFeeConfigPresent: false,
      transferFeeHandledByRaydium: true,
      transferHookPresent: false,
      transferHookExtraAccountsForwarded: false,
      nonTransferable: false,
      defaultAccountState: null,
      pausableState: null,
      stateEvidenceSource: "not-applicable",
      stateDependentExtensionClaimsMatchExpected: true,
      stateDependentExtensionsVerified: false,
      mintApprovedForTrading: false,
      approved: false
    });
  }

  if (value.tokenProgramId !== TOKEN_2022_PROGRAM_ID) {
    throw new Error("Raydium transfer policy requires a supported SPL Token program ID");
  }

  const has = type => extensionTypes.includes(type);
  const transferHookPresent = has(EXTENSION.TRANSFER_HOOK);
  const nonTransferable = has(EXTENSION.NON_TRANSFERABLE);
  const hasDefaultAccountState = has(EXTENSION.DEFAULT_ACCOUNT_STATE);
  const hasPausable = has(EXTENSION.PAUSABLE);
  const defaultStateClaimMatches = hasDefaultAccountState
    ? value.defaultAccountState === "initialized"
    : value.defaultAccountState === null;
  const pausableStateClaimMatches = hasPausable
    ? value.pausableState === "unpaused"
    : value.pausableState === null;
  const stateClaimsMatchExpected = defaultStateClaimMatches && pausableStateClaimMatches;

  const blockers = [];
  for (const type of extensionTypes) {
    if (!CLASSIFIED_TRANSFER_EXTENSIONS.has(type)) {
      blockers.push("unsupported-transfer-extension-" + type);
    }
  }
  if (transferHookPresent) {
    blockers.push("transfer-hook-extra-accounts-not-forwarded");
  }
  if (nonTransferable) {
    blockers.push("non-transferable-mint-cannot-swap");
  }
  if (!defaultStateClaimMatches) {
    blockers.push(
      hasDefaultAccountState
        ? "default-account-state-not-proven-initialized"
        : "unexpected-default-account-state-evidence"
    );
  }
  if (!pausableStateClaimMatches) {
    blockers.push(
      hasPausable
        ? "pausable-mint-not-proven-unpaused"
        : "unexpected-pausable-state-evidence"
    );
  }

  return Object.freeze({
    status: blockers.length === 0
      ? "raydium-token-2022-transfer-path-compatible-unverified"
      : "raydium-token-2022-transfer-path-fail-closed",
    tokenProgramId: TOKEN_2022_PROGRAM_ID,
    extensionTypes: Object.freeze(extensionTypes),
    transferPathStructurallyCompatible: blockers.length === 0,
    blockers: Object.freeze(blockers),
    transferFeeConfigPresent: has(EXTENSION.TRANSFER_FEE_CONFIG),
    transferFeeHandledByRaydium: true,
    transferFeeEpochAndPayloadSemanticsVerified: false,
    transferHookPresent,
    transferHookExtraAccountsForwarded: false,
    nonTransferable,
    defaultAccountState: hasDefaultAccountState ? value.defaultAccountState : null,
    pausableState: hasPausable ? value.pausableState : null,
    stateEvidenceSource: "caller-supplied-unverified-claims",
    stateDependentExtensionClaimsMatchExpected: stateClaimsMatchExpected,
    stateDependentExtensionsVerified: false,
    supportMintAssociatedDoesNotOverrideTransferBlockers: true,
    mintApprovedForTrading: false,
    approved: false
  });
}

/**
 * Public trust boundary: accept serialized JSON only. JSON.parse creates fresh
 * data-only objects/arrays, so caller-owned getters and Proxy traps cannot run
 * inside the policy validator. Do not replace this boundary with object input.
 */
export function classifyRaydiumCpmmToken2022TransferPath(serializedInput) {
  if (typeof serializedInput !== "string" || serializedInput.length > 16384) {
    throw new Error("Raydium transfer policy input must be bounded serialized JSON");
  }
  let parsed;
  try {
    parsed = JSON.parse(serializedInput);
  } catch {
    throw new Error("Raydium transfer policy input must be valid JSON");
  }
  return classifyRaydiumCpmmToken2022TransferPathParsed(parsed);
}
