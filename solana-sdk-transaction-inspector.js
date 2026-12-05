import {
  AddressLookupTableAccount,
  VersionedTransaction
} from "@solana/web3.js";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const JUPITER_PROGRAMS = new Map([
  ["JUP4Fb2cqiRUcaTHdrPC8h2gNsA2ETXiPDD33WcGuJB", "jupiter-v4"],
  ["JUP5pEAZeHdHrLxh5UCwAbpjGwYKKoquCpda2hfP4u8", "jupiter-v5"],
  ["JUP5cHjnnCx2DppVsufsLrXs8EBZeEZzGtEK9Gdz6ow", "jupiter-v5.2"],
  ["JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", "jupiter-v6"]
]);
const MAX_INSTRUCTIONS = 64;
const MAX_ACCOUNTS = 256;

function decodeBase58(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  if (typeof value !== "string" || value.length > 128) {
    throw new Error("Invalid base58 instruction data");
  }
  if (value.length === 0) return new Uint8Array(0);
  let number = 0n;
  for (const character of value) {
    const digit = alphabet.indexOf(character);
    if (digit < 0) throw new Error("Invalid base58 instruction data");
    number = number * 58n + BigInt(digit);
  }
  const bytes = [];
  while (number > 0n) {
    bytes.unshift(Number(number & 255n));
    number >>= 8n;
  }
  let zeroes = 0;
  while (zeroes < value.length && value[zeroes] === "1") zeroes++;
  return Uint8Array.from([...new Array(zeroes).fill(0), ...bytes]);
}

function nonZero(bytes) {
  return bytes.some(byte => byte !== 0);
}

function readU64LE(data, offset) {
  if (data.length < offset + 8) throw new Error("Truncated token instruction amount");
  let value = 0n;
  for (let i = 7; i >= 0; i--) value = (value << 8n) | BigInt(data[offset + i]);
  return value.toString();
}

function normalizeInstructions(message, accountKeys) {
  const isLegacy = message.version === "legacy";
  const compiled = isLegacy ? message.instructions : message.compiledInstructions;
  if (!Array.isArray(compiled) || compiled.length < 1 || compiled.length > MAX_INSTRUCTIONS) {
    throw new Error("Transaction instruction count is outside the supported bound");
  }
  return compiled.map((instruction, index) => {
    const programId = accountKeys[instruction.programIdIndex];
    const rawAccountIndexes = isLegacy ? instruction.accounts : instruction.accountKeyIndexes;
    const accountIndexes = Array.from(rawAccountIndexes ?? []);
    if (!programId || !Array.isArray(accountIndexes) ||
        accountIndexes.some(accountIndex => !Number.isSafeInteger(accountIndex) ||
          accountIndex < 0 || accountIndex >= accountKeys.length)) {
      throw new Error("Transaction contains an invalid compiled account index");
    }
    const data = instruction.data instanceof Uint8Array
      ? instruction.data
      : decodeBase58(instruction.data);
    const program = programId.toBase58();
    let classification = "other";
    let tokenTransfer = null;
    let unsupportedReason = "Program is not in the verified instruction allowlist";

    if (program === TOKEN_PROGRAM || program === TOKEN_2022_PROGRAM) {
      classification = program === TOKEN_PROGRAM ? "spl-token" : "token-2022";
      const tag = data[0];
      if (tag === 12 && data.length === 10 && accountIndexes.length >= 4) {
        tokenTransfer = {
          kind: "transfer-checked",
          source: accountKeys[accountIndexes[0]].toBase58(),
          mint: accountKeys[accountIndexes[1]].toBase58(),
          destination: accountKeys[accountIndexes[2]].toBase58(),
          authority: accountKeys[accountIndexes[3]].toBase58(),
          amountAtomic: readU64LE(data, 1),
          decimals: data[9]
        };
        unsupportedReason = "Transfer fields decoded; token-account ownership and mint-state verification are still required";
      } else if (tag === 3 && data.length === 9 && accountIndexes.length >= 3) {
        tokenTransfer = {
          kind: "transfer",
          source: accountKeys[accountIndexes[0]].toBase58(),
          destination: accountKeys[accountIndexes[1]].toBase58(),
          authority: accountKeys[accountIndexes[2]].toBase58(),
          amountAtomic: readU64LE(data, 1),
          mint: null,
          decimals: null
        };
        unsupportedReason = "Unchecked token transfer requires independent token-account mint resolution";
      } else {
        unsupportedReason = "Token instruction variant is not in the verified decoder allowlist";
      }
    } else if (JUPITER_PROGRAMS.has(program)) {
      classification = JUPITER_PROGRAMS.get(program);
      unsupportedReason = "Jupiter instruction payload is identified but not yet semantically decoded";
    }

    return Object.freeze({
      index,
      programId: program,
      classification,
      accountKeys: Object.freeze(accountIndexes.map(accountIndex => accountKeys[accountIndex].toBase58())),
      dataBase64: Buffer.from(data).toString("base64"),
      tokenTransfer: tokenTransfer ? Object.freeze(tokenTransfer) : null,
      unsupportedReason
    });
  });
}

/**
 * Decode a serialized Solana legacy or v0 transaction with the official
 * web3.js v1 transaction/message decoder. No signing or RPC submission occurs.
 *
 * Versioned transactions with address-table lookups require an explicit,
 * read-only resolver. Missing or incomplete lookup data fails closed.
 */
export async function inspectSolanaTransaction({
  transactionBase64,
  resolveAddressLookupTables
} = {}) {
  if (typeof transactionBase64 !== "string" || transactionBase64.length === 0 ||
      transactionBase64.length > 90_000 ||
      transactionBase64.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(transactionBase64)) {
    throw new TypeError("Serialized transaction must be bounded canonical base64");
  }
  const bytes = Buffer.from(transactionBase64, "base64");
  if (bytes.length === 0 || bytes.length > 64 * 1024 ||
      bytes.toString("base64") !== transactionBase64) {
    throw new TypeError("Serialized transaction byte length or base64 encoding is invalid");
  }

  let transaction;
  try {
    transaction = VersionedTransaction.deserialize(bytes);
  } catch {
    throw new Error("Solana SDK could not deserialize the legacy or supported versioned transaction");
  }

  const message = transaction.message;
  const transactionVersion = transaction.version;
  const isVersioned = transactionVersion !== "legacy";
  const isV0 = transactionVersion === 0;
  if (transactionVersion !== "legacy" && transactionVersion !== 0 && transactionVersion !== 1) {
    throw new Error("Solana SDK returned an unsupported transaction version");
  }
  let accountKeys;
  if (isVersioned) {
    let lookupAccounts;
    if (isV0 && message.addressTableLookups.length > 0) {
      if (typeof resolveAddressLookupTables !== "function") {
        throw new Error("Versioned transaction address lookup tables require a trusted read-only resolver");
      }
      lookupAccounts = await resolveAddressLookupTables(
        message.addressTableLookups.map(lookup => lookup.accountKey.toBase58())
      );
      if (!Array.isArray(lookupAccounts) ||
          lookupAccounts.length !== message.addressTableLookups.length ||
          lookupAccounts.some((account, index) =>
            !(account instanceof AddressLookupTableAccount) ||
            !account.key.equals(message.addressTableLookups[index].accountKey))) {
        throw new Error("Address lookup table resolution is incomplete or mismatched");
      }
      accountKeys = message.getAccountKeys({ addressLookupTableAccounts: lookupAccounts });
    } else {
      if (isV0 && message.addressTableLookups.length > 0) {
        throw new Error("Versioned v0 address lookup tables were not fully resolved");
      }
      accountKeys = message.getAccountKeys();
    }
    accountKeys = Array.from({ length: accountKeys.length }, (_, index) => accountKeys.get(index));
  } else {
    accountKeys = message.accountKeys;
  }

  if (!Array.isArray(accountKeys) || accountKeys.length < 1 ||
      accountKeys.length > MAX_ACCOUNTS || accountKeys.some(key => !key)) {
    throw new Error("Decoded transaction account-key set is invalid");
  }

  const requiredSignerCount = message.header?.numRequiredSignatures;
  if (!Number.isSafeInteger(requiredSignerCount) || requiredSignerCount < 1 ||
      requiredSignerCount > accountKeys.length || transaction.signatures.length !== requiredSignerCount) {
    throw new Error("Decoded transaction signer header is invalid");
  }
  const signerPublicKeys = accountKeys.slice(0, requiredSignerCount).map(key => key.toBase58());
  const nonZeroSignatureCount = transaction.signatures.filter(nonZero).length;
  const instructions = normalizeInstructions(message, accountKeys);
  const unsupportedInstructions = instructions
    .filter(instruction => instruction.unsupportedReason)
    .map(instruction => Object.freeze({
      index: instruction.index,
      programId: instruction.programId,
      reason: instruction.unsupportedReason
    }));

  return Object.freeze({
    transactionVersion,
    isSigned: nonZeroSignatureCount > 0,
    nonZeroSignatureCount,
    requiredSignerCount,
    signerPublicKeys: Object.freeze(signerPublicKeys),
    feePayer: signerPublicKeys[0],
    recentBlockhash: message.recentBlockhash,
    accountKeys: Object.freeze(accountKeys.map(key => key.toBase58())),
    instructionCount: instructions.length,
    programIds: Object.freeze([...new Set(instructions.map(instruction => instruction.programId))]),
    instructions: Object.freeze(instructions),
    unsupportedInstructions: Object.freeze(unsupportedInstructions),
    semanticVerification: unsupportedInstructions.length === 0 ? "partial" : "incomplete"
  });
}
