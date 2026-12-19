// Narrow, offline decoder for the standard SPL Token / Token-2022
// TransferChecked instruction. Decoding is descriptive only: it does not
// establish account state, ATA derivation, deployed program identity, CPI
// behavior, or transaction authorization.
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const TRANSFER_CHECKED_TAG = 12;
const TRANSFER_CHECKED_DATA_LENGTH = 10;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validPublicKey(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const char of value) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) return false;
    number = number * 58n + BigInt(digit);
  }
  let bytes = 0;
  while (number > 0n) {
    bytes += 1;
    number >>= 8n;
  }
  for (const char of value) {
    if (char !== "1") break;
    bytes += 1;
  }
  return bytes === 32;
}

/**
 * Decode only the single-authority TransferChecked wire format.
 *
 * Input is a normalized instruction with:
 *   { programId, data: Uint8Array|Buffer, keys: [{pubkey,isSigner,isWritable}] }
 *
 * Returns a descriptive decode result, never an approval decision.
 * Multisig, Token-2022 extension instructions, unknown tags, and all other
 * instruction variants are intentionally unsupported.
 */
export function decodeStandardTransferChecked(instruction) {
  if (!isRecord(instruction) ||
      ![TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].includes(instruction.programId) ||
      !(instruction.data instanceof Uint8Array) ||
      instruction.data.length !== TRANSFER_CHECKED_DATA_LENGTH ||
      instruction.data[0] !== TRANSFER_CHECKED_TAG ||
      !Array.isArray(instruction.keys) ||
      instruction.keys.length !== 4) {
    return Object.freeze({ ok: false, reason: "Unsupported or malformed token instruction" });
  }

  const [source, mint, destination, authority] = instruction.keys;
  const accounts = [source, mint, destination, authority];
  if (accounts.some(account =>
    !isRecord(account) ||
    !validPublicKey(account.pubkey) ||
    typeof account.isSigner !== "boolean" ||
    typeof account.isWritable !== "boolean")) {
    return Object.freeze({ ok: false, reason: "TransferChecked account metadata is malformed" });
  }

  if (source.pubkey === destination.pubkey ||
      source.pubkey === mint.pubkey ||
      destination.pubkey === mint.pubkey ||
      !source.isWritable ||
      mint.isWritable ||
      !destination.isWritable ||
      !authority.isSigner ||
      authority.isWritable) {
    return Object.freeze({ ok: false, reason: "TransferChecked account roles or privileges are invalid" });
  }

  const amount = instruction.data.readBigUInt64LE
    ? instruction.data.readBigUInt64LE(1)
    : new DataView(instruction.data.buffer, instruction.data.byteOffset, instruction.data.byteLength)
      .getBigUint64(1, true);
  const decimals = instruction.data[9];

  return Object.freeze({
    ok: true,
    kind: "spl-token-transfer-checked",
    tokenProgramId: instruction.programId,
    source: source.pubkey,
    mint: mint.pubkey,
    destination: destination.pubkey,
    authority: authority.pubkey,
    amountAtomic: amount.toString(),
    decimals,
    semanticVerification: "decoded-standard-instruction-only",
    accountStateVerified: false,
    associatedTokenAddressVerified: false,
    programDeploymentVerified: false,
    cpiBehaviorVerified: false,
    authorization: false
  });
}

export const STANDARD_TOKEN_PROGRAM_IDS = Object.freeze([
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID
]);
