import {
  AddressLookupTableAccount,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction
} from "@solana/web3.js";

const MAX_INSTRUCTIONS = 64;
const MAX_ACCOUNTS = 256;
const MAX_TRANSACTION_BYTES = 1232;
const MAX_LOOKUP_TABLES = 8;
const MAX_INSTRUCTION_DATA_BYTES = 16 * 1024;
const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
const MAX_COMPUTE_UNITS = 1_400_000;
const BASE_SIGNATURE_FEE_LAMPORTS = 5000n;
const ATOMIC = /^[1-9][0-9]{0,39}$/;

function fail(reason) {
  return Object.freeze({
    ok: false,
    mode: "unsigned-swap-construction-only",
    execution: "not-authorized",
    signed: false,
    submitted: false,
    reason
  });
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validKey(value) {
  if (typeof value !== "string") return false;
  try {
    return new PublicKey(value).toBase58() === value;
  } catch {
    return false;
  }
}

function inspectComputeBudget(instructions) {
  let computeUnitLimit = null;
  let computeUnitPriceMicroLamports = 0n;
  let sawLimit = false;
  let sawPrice = false;
  for (const instruction of instructions) {
    if (instruction.programId.toBase58() !== COMPUTE_BUDGET_PROGRAM) {
      throw new Error("Compute budget instruction uses an unexpected program");
    }
    const data = instruction.data;
    if (data.length === 5 && data[0] === 2) {
      if (sawLimit) throw new Error("Duplicate compute-unit limit instruction");
      sawLimit = true;
      computeUnitLimit = (data[1] | (data[2] << 8) | (data[3] << 16) | (data[4] << 24)) >>> 0;
      if (computeUnitLimit < 1 || computeUnitLimit > MAX_COMPUTE_UNITS) {
        throw new Error("Compute-unit limit is outside the supported Solana bound");
      }
    } else if (data.length === 9 && data[0] === 3) {
      if (sawPrice) throw new Error("Duplicate compute-unit price instruction");
      sawPrice = true;
      computeUnitPriceMicroLamports = Array.from(data.subarray(1)).reduceRight((value, byte) => (value << 8n) | BigInt(byte), 0n);
    } else {
      throw new Error("Compute budget instruction discriminator or data length is unsupported");
    }
  }
  const chargedUnits = computeUnitLimit ?? MAX_COMPUTE_UNITS;
  const priorityFeeLamports =
    (computeUnitPriceMicroLamports * BigInt(chargedUnits) + 999_999n) / 1_000_000n;
  return Object.freeze({
    computeUnitLimit,
    computeUnitPriceMicroLamports: computeUnitPriceMicroLamports.toString(),
    priorityFeeLamports,
    estimatedFeeLamports: BASE_SIGNATURE_FEE_LAMPORTS + priorityFeeLamports
  });
}

function decodeInstruction(value, allowedProgramIds) {
  if (!isRecord(value) ||
      Object.keys(value).sort().join(",") !== "accounts,data,programId" ||
      !validKey(value.programId) ||
      !allowedProgramIds.has(value.programId) ||
      !Array.isArray(value.accounts) ||
      value.accounts.length > MAX_ACCOUNTS ||
      typeof value.data !== "string" ||
      value.data.length === 0 ||
      value.data.length > Math.ceil(MAX_INSTRUCTION_DATA_BYTES / 3) * 4 ||
      value.data.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.data)) {
    throw new Error("Jupiter instruction envelope is malformed or uses a disallowed program");
  }

  const data = Buffer.from(value.data, "base64");
  if (data.length === 0 || data.length > MAX_INSTRUCTION_DATA_BYTES ||
      data.toString("base64") !== value.data) {
    throw new Error("Jupiter instruction data is not bounded canonical base64");
  }

  const keys = value.accounts.map(account => {
    if (!isRecord(account) ||
        Object.keys(account).sort().join(",") !== "isSigner,isWritable,pubkey" ||
        !validKey(account.pubkey) ||
        typeof account.isSigner !== "boolean" ||
        typeof account.isWritable !== "boolean") {
      throw new Error("Jupiter instruction account meta is malformed");
    }
    return {
      pubkey: new PublicKey(account.pubkey),
      isSigner: account.isSigner,
      isWritable: account.isWritable
    };
  });

  return new TransactionInstruction({
    programId: new PublicKey(value.programId),
    keys,
    data
  });
}

/**
 * Assemble Jupiter Swap API v2 /build instructions into an unsigned v0
 * transaction. This function does not fetch RPC state, inspect swap semantics,
 * sign, simulate, submit, or authorize execution.
 *
 * recentBlockhash must come from a separate read-only RPC source. Lookup-table
 * accounts must come from a separately validated read-only resolver.
 */
export async function buildUnsignedSwapTransaction({
  buildResponse,
  expected,
  recentBlockhash,
  resolveAddressLookupTables,
  maxTransactionBytes = MAX_TRANSACTION_BYTES
} = {}) {
  try {
    if (!isRecord(expected) ||
        !["buy", "sell"].includes(expected.side) ||
        !validKey(expected.owner) ||
        !validKey(expected.inputMint) ||
        !validKey(expected.outputMint) ||
        expected.inputMint === expected.outputMint ||
        typeof expected.amountAtomic !== "string" ||
        !ATOMIC.test(expected.amountAtomic) ||
        typeof expected.minimumOutputAtomic !== "string" ||
        !ATOMIC.test(expected.minimumOutputAtomic) ||
        typeof expected.maxFeeLamports !== "string" ||
        !ATOMIC.test(expected.maxFeeLamports) ||
        BigInt(expected.maxFeeLamports) < BASE_SIGNATURE_FEE_LAMPORTS ||
        !Array.isArray(expected.allowedProgramIds) ||
        expected.allowedProgramIds.length < 1 ||
        expected.allowedProgramIds.length > 32 ||
        expected.allowedProgramIds.some(id => !validKey(id)) ||
        new Set(expected.allowedProgramIds).size !== expected.allowedProgramIds.length) {
      return fail("Immutable Buy/Sell construction binding is malformed");
    }
    if (!validKey(recentBlockhash)) {
      return fail("A separately obtained valid recent blockhash is required");
    }
    if (!Number.isSafeInteger(maxTransactionBytes) ||
        maxTransactionBytes < 1 || maxTransactionBytes > MAX_TRANSACTION_BYTES) {
      return fail("Transaction byte limit is outside the Solana packet bound");
    }

    const response = buildResponse;
    if (!isRecord(response) ||
        response.inputMint !== expected.inputMint ||
        response.outputMint !== expected.outputMint ||
        response.inAmount !== expected.amountAtomic ||
        (response.taker !== undefined && response.taker !== expected.owner) ||
        typeof response.outAmount !== "string" || !ATOMIC.test(response.outAmount) ||
        typeof response.otherAmountThreshold !== "string" ||
        !ATOMIC.test(response.otherAmountThreshold) ||
        BigInt(response.outAmount) < BigInt(expected.minimumOutputAtomic) ||
        BigInt(response.otherAmountThreshold) < BigInt(expected.minimumOutputAtomic) ||
        BigInt(response.otherAmountThreshold) > BigInt(response.outAmount) ||
        (response.transactionVersion !== undefined && response.transactionVersion !== 0) ||
        (response.tipInstruction !== undefined && response.tipInstruction !== null) ||
        !Array.isArray(response.computeBudgetInstructions) ||
        !Array.isArray(response.setupInstructions) ||
        !Array.isArray(response.otherInstructions) ||
        !isRecord(response.swapInstruction) ||
        !(response.cleanupInstruction === null ||
          response.cleanupInstruction === undefined ||
          isRecord(response.cleanupInstruction)) ||
        !(response.addressesByLookupTableAddress === null ||
          (isRecord(response.addressesByLookupTableAddress) &&
           Object.values(response.addressesByLookupTableAddress).every(addresses =>
             Array.isArray(addresses) && addresses.length <= MAX_ACCOUNTS &&
             addresses.every(validKey) && new Set(addresses).size === addresses.length)))) {
      return fail("Jupiter build response is missing or mismatches the immutable order binding");
    }

    if (!response.swapInstruction.accounts.some(account =>
      account?.pubkey === expected.owner && account?.isSigner === true)) {
      return fail("Jupiter swap instruction does not bind the immutable wallet owner as signer");
    }

    const lookupMap = response.addressesByLookupTableAddress || {};
    const lookupAddresses = Object.keys(lookupMap);
    if (lookupAddresses.length > MAX_LOOKUP_TABLES ||
        lookupAddresses.some(id => !validKey(id)) ||
        new Set(lookupAddresses).size !== lookupAddresses.length) {
      return fail("Address lookup table address list is malformed or duplicated");
    }
    if (lookupAddresses.length > 0 && typeof resolveAddressLookupTables !== "function") {
      return fail("A validated read-only address lookup table resolver is required");
    }

    if (response.computeBudgetInstructions.some(item =>
      !isRecord(item) || item.programId !== COMPUTE_BUDGET_PROGRAM)) {
      return fail("Jupiter compute-budget instructions must use the canonical Compute Budget program");
    }
    const allowedProgramIds = new Set([...expected.allowedProgramIds, COMPUTE_BUDGET_PROGRAM]);
    const instructionPayloads = [
      ...response.computeBudgetInstructions,
      ...response.setupInstructions,
      response.swapInstruction,
      ...(response.cleanupInstruction ? [response.cleanupInstruction] : []),
      ...response.otherInstructions
    ];
    if (instructionPayloads.length < 1 || instructionPayloads.length > MAX_INSTRUCTIONS) {
      return fail("Jupiter instruction count is outside the supported bound");
    }

    const instructions = instructionPayloads.map(item =>
      decodeInstruction(item, allowedProgramIds)
    );
    if (instructions.slice(response.computeBudgetInstructions.length).some(instruction =>
      instruction.programId.toBase58() === COMPUTE_BUDGET_PROGRAM)) {
      return fail("Compute Budget instructions must appear only in the dedicated compute-budget section");
    }
    const fee = inspectComputeBudget(instructions.slice(0, response.computeBudgetInstructions.length));
    if (fee.estimatedFeeLamports > BigInt(expected.maxFeeLamports)) {
      return fail("Estimated base plus priority fee exceeds the immutable fee ceiling");
    }
    for (const instruction of instructions) {
      for (const meta of instruction.keys) {
        if (meta.isSigner && meta.pubkey.toBase58() !== expected.owner) {
          return fail("Transaction requests an additional signer beyond the immutable wallet owner");
        }
      }
    }

    const lookupDescriptors = lookupAddresses.map(accountKey => {
      const addresses = lookupMap[accountKey];
      const addressIndexes = new Map(addresses.map((address, index) => [address, index]));
      const writable = new Set();
      const readonly = new Set();
      for (const instruction of instructions) {
        for (const meta of instruction.keys) {
          if (meta.isSigner) continue;
          const index = addressIndexes.get(meta.pubkey.toBase58());
          if (index === undefined) continue;
          if (meta.isWritable) {
            writable.add(index);
            readonly.delete(index);
          } else if (!writable.has(index)) {
            readonly.add(index);
          }
        }
      }
      const writableIndexes = [...writable].sort((a, b) => a - b);
      const readonlyIndexes = [...readonly].sort((a, b) => a - b);
      if (writableIndexes.length + readonlyIndexes.length < 1) {
        throw new Error("Jupiter supplied an unused address lookup table");
      }
      return { accountKey, writableIndexes, readonlyIndexes };
    });

    let lookupTables = [];
    if (lookupAddresses.length > 0) {
      lookupTables = await resolveAddressLookupTables(lookupDescriptors);
      if (!Array.isArray(lookupTables) ||
          lookupTables.length !== lookupAddresses.length ||
          lookupTables.some((table, index) =>
            !(table instanceof AddressLookupTableAccount) ||
            table.key.toBase58() !== lookupAddresses[index] ||
            table.state.addresses.length !== lookupMap[lookupAddresses[index]].length ||
            table.state.addresses.some((address, addressIndex) =>
              address.toBase58() !== lookupMap[lookupAddresses[index]][addressIndex]))) {
        return fail("Address lookup table resolution is incomplete or mismatched");
      }
    }

    const message = new TransactionMessage({
      payerKey: new PublicKey(expected.owner),
      recentBlockhash,
      instructions
    }).compileToV0Message(lookupTables);

    const transaction = new VersionedTransaction(message);
    if (transaction.signatures.length !== 1 ||
        transaction.signatures.some(signature => signature.some(byte => byte !== 0))) {
      return fail("Constructed transaction is not a single-signer unsigned transaction");
    }

    const serialized = Buffer.from(transaction.serialize());
    if (serialized.length < 1 || serialized.length > maxTransactionBytes) {
      return fail("Constructed transaction exceeds the configured Solana packet size");
    }

    const signerKeys = message.staticAccountKeys
      .slice(0, message.header.numRequiredSignatures)
      .map(key => key.toBase58());
    if (signerKeys.length !== 1 || signerKeys[0] !== expected.owner) {
      return fail("Compiled message signer set does not exactly match the immutable wallet owner");
    }

    return Object.freeze({
      ok: true,
      mode: "unsigned-swap-construction-only",
      execution: "not-authorized",
      authorization: false,
      side: expected.side,
      owner: expected.owner,
      inputMint: expected.inputMint,
      outputMint: expected.outputMint,
      inputAmountAtomic: expected.amountAtomic,
      minimumOutputAtomic: expected.minimumOutputAtomic,
      quotedOutputAtomic: response.outAmount,
      quotedMinimumOutputAtomic: response.otherAmountThreshold,
      maxFeeLamports: expected.maxFeeLamports,
      estimatedFeeLamports: fee.estimatedFeeLamports.toString(),
      computeUnitLimit: fee.computeUnitLimit,
      computeUnitPriceMicroLamports: fee.computeUnitPriceMicroLamports,
      transactionVersion: 0,
      transactionBase64: serialized.toString("base64"),
      transactionBytes: serialized.length,
      instructionCount: instructions.length,
      lookupTableCount: lookupTables.length,
      signerPublicKeys: Object.freeze(signerKeys),
      semanticVerification: "not-performed",
      quoteAuthenticityVerified: false,
      signed: false,
      submitted: false
    });
  } catch {
    return fail("Unsigned transaction construction failed closed");
  }
}
