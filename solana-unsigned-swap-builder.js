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
const MAX_INSTRUCTION_DATA_BYTES = 16 * 1024;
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
  expected: expectedInput,
  recentBlockhash,
  resolveAddressLookupTables,
  maxTransactionBytes = MAX_TRANSACTION_BYTES
} = {}) {
  try {
    if (!isRecord(expectedInput) ||
        !["buy", "sell"].includes(expectedInput.side) ||
        !validKey(expectedInput.owner) ||
        !validKey(expectedInput.inputMint) ||
        !validKey(expectedInput.outputMint) ||
        expectedInput.inputMint === expectedInput.outputMint ||
        typeof expectedInput.amountAtomic !== "string" ||
        !ATOMIC.test(expectedInput.amountAtomic) ||
        typeof expectedInput.minimumOutputAtomic !== "string" ||
        !ATOMIC.test(expectedInput.minimumOutputAtomic) ||
        !Array.isArray(expectedInput.allowedProgramIds) ||
        expectedInput.allowedProgramIds.length < 1 ||
        expectedInput.allowedProgramIds.length > 32 ||
        expectedInput.allowedProgramIds.some(id => !validKey(id)) ||
        new Set(expectedInput.allowedProgramIds).size !== expectedInput.allowedProgramIds.length) {
      return fail("Immutable Buy/Sell construction binding is malformed");
    }
    // Snapshot the caller's order binding before the first await. The lookup-table
    // resolver is asynchronous and must not be able to mutate the order that this
    // transaction was checked against (time-of-check/time-of-use protection).
    const expected = Object.freeze({
      ...expectedInput,
      allowedProgramIds: Object.freeze([...expectedInput.allowedProgramIds])
    });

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
             addresses.every(validKey))))) {
      return fail("Jupiter build response is missing or mismatches the immutable order binding");
    }

    if (!response.swapInstruction.accounts.some(account =>
      account?.pubkey === expected.owner && account?.isSigner === true)) {
      return fail("Jupiter swap instruction does not bind the immutable wallet owner as signer");
    }

    const lookupMap = response.addressesByLookupTableAddress || {};
    const lookupSnapshot = new Map(Object.entries(lookupMap).map(([key, addresses]) =>
      [key, Object.freeze([...addresses])]
    ));
    const lookupAddresses = [...lookupSnapshot.keys()];
    const quotedOutputAtomic = response.outAmount;
    const quotedMinimumOutputAtomic = response.otherAmountThreshold;
    if (lookupAddresses.length > 32 ||
        lookupAddresses.some(id => !validKey(id)) ||
        new Set(lookupAddresses).size !== lookupAddresses.length) {
      return fail("Address lookup table address list is malformed or duplicated");
    }
    if (lookupAddresses.length > 0 && typeof resolveAddressLookupTables !== "function") {
      return fail("A validated read-only address lookup table resolver is required");
    }

    const allowedProgramIds = new Set(expected.allowedProgramIds);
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
    for (const instruction of instructions) {
      for (const meta of instruction.keys) {
        if (meta.isSigner && meta.pubkey.toBase58() !== expected.owner) {
          return fail("Transaction requests an additional signer beyond the immutable wallet owner");
        }
      }
    }

    let lookupTables = [];
    if (lookupAddresses.length > 0) {
      lookupTables = await resolveAddressLookupTables([...lookupAddresses]);
      if (!Array.isArray(lookupTables) ||
          lookupTables.length !== lookupAddresses.length ||
          lookupTables.some((table, index) =>
            !(table instanceof AddressLookupTableAccount) ||
            table.key.toBase58() !== lookupAddresses[index] ||
            table.state.addresses.length !== lookupSnapshot.get(lookupAddresses[index]).length ||
            table.state.addresses.some((address, addressIndex) =>
              address.toBase58() !== lookupSnapshot.get(lookupAddresses[index])[addressIndex]))) {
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
      quotedOutputAtomic,
      quotedMinimumOutputAtomic,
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
