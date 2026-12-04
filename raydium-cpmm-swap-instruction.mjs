const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const PROGRAM_IDS = Object.freeze({
  "mainnet-beta": "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C",
  devnet: "DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb"
});
const SWAP_BASE_INPUT_DISCRIMINATOR = Uint8Array.of(
  0x8f, 0xbe, 0x5a, 0xda, 0xc4, 0x1e, 0x33, 0xde
);
const ACCOUNT_ROLES = Object.freeze([
  ["payer", true, false],
  ["authority", false, false],
  ["ammConfig", false, false],
  ["poolState", false, true],
  ["inputTokenAccount", false, true],
  ["outputTokenAccount", false, true],
  ["inputVault", false, true],
  ["outputVault", false, true],
  ["inputTokenProgram", false, false],
  ["outputTokenProgram", false, false],
  ["inputTokenMint", false, false],
  ["outputTokenMint", false, false],
  ["observationState", false, true]
]);

function readInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.getPrototypeOf(input) !== Object.prototype) {
    throw new Error("Raydium swap decoder input must be a plain object");
  }
  const allowed = ["cluster", "invokedProgramId", "accountPubkeys", "dataBase58"];
  const descriptors = Object.getOwnPropertyDescriptors(input);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.length !== allowed.length ||
      keys.some(key => typeof key !== "string" || !allowed.includes(key))) {
    throw new Error("Raydium swap decoder input has missing or unsupported fields");
  }
  const result = Object.create(null);
  for (const key of allowed) {
    const descriptor = descriptors[key];
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error("Raydium swap decoder input cannot contain accessors or hidden fields");
    }
    result[key] = descriptor.value;
  }
  return result;
}

function decodePublicKey(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return null;
  let number = 0n;
  for (const character of value) {
    const digit = BASE58.indexOf(character);
    if (digit < 0) return null;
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
  if (bytes.length !== 32 || bytes.every(byte => byte === 0)) return null;
  let encoded = "";
  let integer = 0n;
  for (const byte of bytes) integer = (integer << 8n) | BigInt(byte);
  while (integer > 0n) {
    encoded = BASE58[Number(integer % 58n)] + encoded;
    integer /= 58n;
  }
  if ("1".repeat(zeroes) + encoded !== value) return null;
  return bytes;
}

function decodeBase58(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 64 ||
      !/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) {
    throw new Error("Raydium swap instruction data must be canonical base58");
  }
  let number = 0n;
  for (const character of value) number = number * 58n + BigInt(BASE58.indexOf(character));
  const tail = [];
  while (number > 0n) {
    tail.unshift(Number(number & 255n));
    number >>= 8n;
  }
  let zeroes = 0;
  while (zeroes < value.length && value[zeroes] === "1") zeroes++;
  const bytes = Uint8Array.from([...new Array(zeroes).fill(0), ...tail]);
  let encoded = "";
  let integer = 0n;
  for (const byte of bytes) integer = (integer << 8n) | BigInt(byte);
  while (integer > 0n) {
    encoded = BASE58[Number(integer % 58n)] + encoded;
    integer /= 58n;
  }
  if ("1".repeat(zeroes) + encoded !== value) {
    throw new Error("Raydium swap instruction data is non-canonical");
  }
  return bytes;
}

function readU64LE(bytes, offset) {
  let value = 0n;
  for (let index = 0; index < 8; index++) {
    value |= BigInt(bytes[offset + index]) << BigInt(index * 8);
  }
  return value.toString();
}


/**
 * Compares the two direct TransferChecked CPI observations emitted by the
 * pinned Raydium swap helpers. This is structural correlation only: finalized
 * RPC does not expose effective per-CPI privileges or prove CPI authorization.
 */
export function observeRaydiumCpmmSwapBaseInputTransferCheckedCpis(swap, children) {
  if (!swap || swap.instruction !== "swap_base_input" ||
      swap.decoder !== "raydium-cpmm-swap-base-input-v1" ||
      !Array.isArray(swap.accounts) || !Array.isArray(children)) {
    return Object.freeze({
      status: "unavailable",
      observedDirectChildCount: Array.isArray(children) ? children.length : null,
      transferCheckedCpiCount: 0,
      sequenceMatched: false,
      cpiVerification: false,
      approved: false
    });
  }
  const byRole = new Map(swap.accounts.map(account => [account.role, account.pubkey]));
  const roles = [
    "payer", "authority", "inputTokenAccount", "outputTokenAccount",
    "inputVault", "outputVault", "inputTokenProgram", "outputTokenProgram",
    "inputTokenMint", "outputTokenMint"
  ];
  if (roles.some(role => !decodePublicKey(byRole.get(role)))) {
    return Object.freeze({
      status: "invalid-swap-account-roles",
      observedDirectChildCount: children.length,
      transferCheckedCpiCount: 0,
      sequenceMatched: false,
      cpiVerification: false,
      approved: false
    });
  }
  const canonicalU64 = value => typeof value === "string" &&
    /^(0|[1-9][0-9]*)$/.test(value) && BigInt(value) <= 18446744073709551615n;
  if (!canonicalU64(swap.amountIn) || !canonicalU64(swap.minimumAmountOut)) {
    return Object.freeze({
      status: "invalid-swap-amount-bounds",
      observedDirectChildCount: children.length,
      transferCheckedCpiCount: 0,
      sequenceMatched: false,
      amountConstraintsMatched: false,
      cpiVerification: false,
      approved: false
    });
  }
  const expected = [
    {
      direction: "input",
      programId: byRole.get("inputTokenProgram"),
      accountPubkeys: [
        byRole.get("inputTokenAccount"), byRole.get("inputTokenMint"),
        byRole.get("inputVault"), byRole.get("payer")
      ],
      amountRaw: swap.amountIn
    },
    {
      direction: "output",
      programId: byRole.get("outputTokenProgram"),
      accountPubkeys: [
        byRole.get("outputVault"), byRole.get("outputTokenMint"),
        byRole.get("outputTokenAccount"), byRole.get("authority")
      ],
      amountRaw: null
    }
  ];
  const outputGrossMeetsMinimum = children.length === 2 &&
    canonicalU64(String(children[1]?.decoded?.amountRaw)) &&
    BigInt(children[1].decoded.amountRaw) >= BigInt(swap.minimumAmountOut);
  const matched = children.length === 2 && expected.every((entry, index) => {
    const child = children[index];
    const decoded = child?.decoded;
    if (!child || child.programId !== entry.programId ||
        !decoded || decoded.decoder !== "spl-token-transfer-checked-v1" ||
        decoded.instruction !== "TransferChecked" ||
        !canonicalU64(String(decoded.amountRaw)) ||
        BigInt(decoded.amountRaw) === 0n ||
        !Number.isInteger(decoded.decimals) || decoded.decimals < 0 || decoded.decimals > 255 ||
        !Array.isArray(child.accountPubkeys) ||
        child.accountPubkeys.length !== entry.accountPubkeys.length) return false;
    if (entry.amountRaw !== null && decoded.amountRaw !== entry.amountRaw) return false;
    // Raydium's swap_base_input requires net output >= minimum_amount_out.
    // The gross TransferChecked amount must therefore at least meet that bound;
    // transfer-fee and actual received amount still require separate evidence.
    if (index === 1 && BigInt(decoded.amountRaw) < BigInt(swap.minimumAmountOut)) return false;
    return entry.accountPubkeys.every((pubkey, accountIndex) =>
      child.accountPubkeys[accountIndex] === pubkey
    );
  });
  return Object.freeze({
    status: matched ? "two-transfer-checked-cpis-correlated" : "transfer-checked-cpi-sequence-unmatched",
    observedDirectChildCount: children.length,
    transferCheckedCpiCount: children.filter(child =>
      child?.decoded?.decoder === "spl-token-transfer-checked-v1"
    ).length,
    sequence: Object.freeze(expected.map(entry => entry.direction)),
    sequenceMatched: matched,
    // Only the gross output transfer amount is observable here. Raydium's
    // minimum applies after Token-2022 transfer fees, which this trace alone
    // cannot derive; do not report the net minimum constraint as verified.
    grossOutputAtLeastMinimum: outputGrossMeetsMinimum,
    netOutputMinimumVerified: false,
    amountConstraintsMatched: false,
    cpiVerification: false,
    effectiveCpiPrivilegesVerified: false,
    authorityVerified: false,
    approved: false
  });
}

/**
 * Decodes the pinned Raydium CP-Swap swap_base_input instruction wire layout.
 * The 13 account roles and message-level privilege ceilings are observations
 * only. Inner-instruction RPC data does not expose effective per-CPI privileges,
 * so this helper never claims role, authority, semantic, or CPI verification.
 */
export function decodeRaydiumCpmmSwapBaseInputInstruction(input) {
  const value = readInput(input);
  if (value.cluster !== "mainnet-beta" && value.cluster !== "devnet") {
    throw new Error("Raydium swap decoder requires an explicit supported cluster");
  }
  if (value.invokedProgramId !== PROGRAM_IDS[value.cluster]) {
    throw new Error("Raydium swap invocation program ID does not match the selected cluster");
  }
  if (!Array.isArray(value.accountPubkeys) ||
      Object.getPrototypeOf(value.accountPubkeys) !== Array.prototype) {
    throw new Error("Raydium swap accountPubkeys must be a plain array");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value.accountPubkeys);
  const length = descriptors.length?.value;
  const keys = Reflect.ownKeys(descriptors);
  if (length !== ACCOUNT_ROLES.length || keys.length !== length + 1 ||
      keys.some(key => typeof key !== "string" ||
        (key !== "length" && !/^(0|[1-9][0-9]*)$/.test(key)))) {
    throw new Error("Raydium swap_base_input requires exactly 13 dense account metas");
  }
  const accounts = [];
  for (let index = 0; index < length; index++) {
    const descriptor = descriptors[String(index)];
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error("Raydium swap accountPubkeys must be a dense data array");
    }
    const pubkey = descriptor.value;
    if (!decodePublicKey(pubkey)) {
      throw new Error("Raydium swap account meta contains a malformed or zero public key");
    }
    accounts.push(pubkey);
  }
  const firstIndexByKey = new Map();
  for (let index = 0; index < accounts.length; index++) {
    const previous = firstIndexByKey.get(accounts[index]);
    // The two token-program roles legitimately alias when both pool mints use
    // the classic SPL Token program (or another shared token interface).
    if (previous !== undefined && !(previous === 8 && index === 9)) {
      throw new Error("Raydium swap account roles must not alias except shared token-program roles");
    }
    if (previous === undefined) firstIndexByKey.set(accounts[index], index);
  }

  const data = decodeBase58(value.dataBase58);
  if (data.length !== 24 ||
      SWAP_BASE_INPUT_DISCRIMINATOR.some((byte, index) => data[index] !== byte)) {
    throw new Error("Raydium instruction is not the pinned swap_base_input wire layout");
  }
  const amountIn = readU64LE(data, 8);
  const minimumAmountOut = readU64LE(data, 16);
  if (amountIn === "0") {
    throw new Error("Raydium swap_base_input amount_in must be nonzero");
  }

  return Object.freeze({
    status: "raydium-cpmm-swap-base-input-decoded-unverified",
    cluster: value.cluster,
    programId: value.invokedProgramId,
    decoder: "raydium-cpmm-swap-base-input-v1",
    instruction: "swap_base_input",
    instructionDiscriminator: "8fbe5adac41e33de",
    accountCount: accounts.length,
    accounts: Object.freeze(accounts.map((pubkey, index) => Object.freeze({
      index,
      pubkey,
      role: ACCOUNT_ROLES[index][0],
      expectedTransactionSignerCeiling: ACCOUNT_ROLES[index][1],
      expectedTransactionWritableCeiling: ACCOUNT_ROLES[index][2]
    }))),
    amountIn,
    minimumAmountOut,
    accountRolesDecoded: true,
    accountRoleSemanticsVerified: false,
    effectiveCpiPrivilegesVerified: false,
    accountOwnershipVerified: false,
    poolAndVaultBindingsVerified: false,
    semanticInstructionVerification: false,
    cpiVerification: false,
    approved: false
  });
}
