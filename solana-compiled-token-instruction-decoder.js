import {
  AddressLookupTableAccount,
  VersionedTransaction
} from "@solana/web3.js";
import {
  decodeStandardTransferChecked,
  STANDARD_TOKEN_PROGRAM_IDS
} from "./solana-token-instruction-decoder.js";

const MAX_TRANSACTION_BYTES = 1232;
const MAX_LOOKUP_TABLES = 32;

function failure(reason) {
  return Object.freeze({
    ok: false,
    mode: "compiled-top-level-token-decode-only",
    semanticVerification: false,
    authorization: false,
    execution: "not-authorized",
    signed: false,
    submitted: false,
    reason
  });
}

/**
 * Decode supported top-level TransferChecked instructions from the actual
 * serialized v0 transaction message. Account keys and signer/writable flags
 * are derived from the compiled message and supplied ALT account objects;
 * caller-supplied normalized instruction metadata is never accepted.
 *
 * ALT authenticity/freshness, transaction provenance, CPI semantics,
 * deployed program identity, account state, and authorization remain outside
 * this helper. The input transaction must be unsigned.
 */
export function decodeCompiledTopLevelTokenInstructions({
  transactionBase64,
  lookupTableAccounts = []
} = {}) {
  try {
    if (typeof transactionBase64 !== "string" ||
        transactionBase64.length === 0 ||
        transactionBase64.length > Math.ceil(MAX_TRANSACTION_BYTES * 4 / 3) ||
        transactionBase64.length % 4 !== 0 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(transactionBase64)) {
      return failure("Transaction must be bounded canonical base64");
    }
    const raw = Buffer.from(transactionBase64, "base64");
    if (raw.length < 1 || raw.length > MAX_TRANSACTION_BYTES ||
        raw.toString("base64") !== transactionBase64) {
      return failure("Serialized transaction is outside the supported packet bound");
    }
    if (!Array.isArray(lookupTableAccounts) ||
        lookupTableAccounts.length > MAX_LOOKUP_TABLES ||
        lookupTableAccounts.some(table => !(table instanceof AddressLookupTableAccount))) {
      return failure("Address lookup table accounts are malformed or oversized");
    }

    const transaction = VersionedTransaction.deserialize(raw);
    const message = transaction.message;
    if (message.version !== 0 ||
        transaction.signatures.length !== message.header.numRequiredSignatures ||
        transaction.signatures.some(signature => signature.some(byte => byte !== 0))) {
      return failure("Only unsigned version-0 transactions are supported");
    }

    const tableLookups = message.addressTableLookups || [];
    if (lookupTableAccounts.length !== tableLookups.length ||
        lookupTableAccounts.some((table, index) =>
          table.key.toBase58() !== tableLookups[index].accountKey.toBase58())) {
      return failure("Address lookup table accounts do not exactly match the compiled message lookups");
    }

    const accountKeys = message.getAccountKeys({
      addressLookupTableAccounts: lookupTableAccounts
    });
    const decodedInstructions = [];
    for (let instructionIndex = 0;
         instructionIndex < message.compiledInstructions.length;
         instructionIndex += 1) {
      const compiled = message.compiledInstructions[instructionIndex];
      const program = accountKeys.get(compiled.programIdIndex);
      if (!program) return failure("Compiled program index is unresolved");

      const keys = [];
      for (const accountIndex of compiled.accountKeyIndexes) {
        const pubkey = accountKeys.get(accountIndex);
        if (!pubkey) return failure("Compiled instruction account index is unresolved");
        keys.push({
          pubkey: pubkey.toBase58(),
          isSigner: message.isAccountSigner(accountIndex),
          isWritable: message.isAccountWritable(accountIndex)
        });
      }

      const decoded = decodeStandardTransferChecked({
        programId: program.toBase58(),
        data: compiled.data,
        keys
      });
      if (!decoded.ok && STANDARD_TOKEN_PROGRAM_IDS.includes(program.toBase58())) {
        return failure("Unsupported or malformed top-level Token or Token-2022 instruction");
      }
      if (decoded.ok) {
        decodedInstructions.push(Object.freeze({
          instructionIndex,
          decoded
        }));
      }
    }

    return Object.freeze({
      ok: true,
      mode: "compiled-top-level-token-decode-only",
      decodedInstructions: Object.freeze(decodedInstructions),
      compiledInstructionCount: message.compiledInstructions.length,
      staticAccountKeyCount: message.staticAccountKeys.length,
      lookupTableCount: lookupTableAccounts.length,
      source: "serialized-unsigned-v0-message",
      altFreshnessVerified: false,
      altAuthenticityVerified: false,
      transactionProvenanceAuthenticated: false,
      cpiBehaviorVerified: false,
      programDeploymentVerified: false,
      accountStateVerified: false,
      semanticVerification: "supported-top-level-transferchecked-only",
      authorization: false,
      execution: "not-authorized",
      signed: false,
      submitted: false
    });
  } catch {
    return failure("Compiled transaction decoding failed closed");
  }
}
