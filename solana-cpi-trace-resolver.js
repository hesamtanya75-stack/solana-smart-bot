import {
  AddressLookupTableAccount,
  PublicKey,
  VersionedTransaction
} from "@solana/web3.js";

const MAX_TRANSACTION_BYTES = 1232;
const MAX_INNER_INSTRUCTIONS = 256;
const MAX_INNER_GROUPS = 64;
const MAX_ACCOUNT_KEYS = 256;
const MAX_DATA_LENGTH = 16 * 1024;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]*$/;

function failure(reason) {
  return Object.freeze({
    ok: false,
    execution: "not-authorized",
    semanticVerification: false,
    authorization: false,
    signed: false,
    submitted: false,
    reason
  });
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Resolve RPC inner-instruction account indexes against the exact compiled
 * v0 transaction message and its separately fetched AddressLookupTableAccount
 * objects. This is index/key binding only; it does not decode CPI semantics,
 * verify ALT freshness/deployment identity, or authorize execution.
 */
export function resolveCpiTraceAccountKeys({
  transactionBase64,
  innerInstructions,
  lookupTableAccounts = []
} = {}) {
  try {
    if (typeof transactionBase64 !== "string" ||
        transactionBase64.length === 0 ||
        transactionBase64.length > Math.ceil(MAX_TRANSACTION_BYTES * 4 / 3) ||
        transactionBase64.length % 4 !== 0 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(transactionBase64)) {
      return failure("Compiled transaction encoding is invalid or exceeds the packet bound");
    }
    const raw = Buffer.from(transactionBase64, "base64");
    if (raw.length < 1 || raw.length > MAX_TRANSACTION_BYTES ||
        raw.toString("base64") !== transactionBase64) {
      return failure("Compiled transaction bytes are not canonical or bounded");
    }
    if (!Array.isArray(innerInstructions) ||
        innerInstructions.length > MAX_INNER_GROUPS ||
        !Array.isArray(lookupTableAccounts)) {
      return failure("CPI trace or lookup-table account list is malformed");
    }

    const transaction = VersionedTransaction.deserialize(raw);
    const message = transaction.message;
    if (message.version !== 0 ||
        !Array.isArray(message.compiledInstructions) ||
        message.compiledInstructions.length < 1 ||
        message.compiledInstructions.length > 64) {
      return failure("Only bounded v0 compiled messages are supported for CPI index resolution");
    }
    if (transaction.signatures.some(signature =>
      !(signature instanceof Uint8Array) ||
      signature.length !== 64 ||
      signature.some(byte => byte !== 0))) {
      return failure("CPI index resolution accepts unsigned transaction signatures only");
    }

    const tableLookups = message.addressTableLookups || [];
    if (lookupTableAccounts.length !== tableLookups.length ||
        lookupTableAccounts.some((table, index) =>
          !(table instanceof AddressLookupTableAccount) ||
          table.key.toBase58() !== tableLookups[index].accountKey.toBase58())) {
      return failure("Address lookup table accounts do not exactly match the compiled message lookups");
    }
    const tableKeys = lookupTableAccounts.map(table => table.key.toBase58());
    if (new Set(tableKeys).size !== tableKeys.length) {
      return failure("Duplicate address lookup table accounts are not permitted");
    }

    const messageKeys = message.getAccountKeys({
      addressLookupTableAccounts: lookupTableAccounts
    });
    if (!Number.isSafeInteger(messageKeys.length) ||
        messageKeys.length < 1 ||
        messageKeys.length > MAX_ACCOUNT_KEYS) {
      return failure("Compiled message account-key set is outside the supported bound");
    }

    const resolvedGroups = [];
    const seenGroupIndexes = new Set();
    let previousGroupIndex = -1;
    let totalInnerInstructions = 0;

    for (const group of innerInstructions) {
      if (!isRecord(group) ||
          !Number.isSafeInteger(group.index) ||
          group.index < 0 ||
          group.index >= message.compiledInstructions.length ||
          group.index <= previousGroupIndex ||
          seenGroupIndexes.has(group.index) ||
          !Array.isArray(group.instructions)) {
        return failure("CPI group does not bind to a valid, ordered top-level instruction index");
      }
      previousGroupIndex = group.index;
      seenGroupIndexes.add(group.index);
      const topLevelInstruction = message.compiledInstructions[group.index];
      const topLevelProgram = messageKeys.get(topLevelInstruction.programIdIndex);
      if (!(topLevelProgram instanceof PublicKey)) {
        return failure("Top-level instruction program index cannot be resolved");
      }

      const resolvedInstructions = [];
      // Stack-height continuity is checkable only across adjacent entries that both carry metadata.
      // Missing values break the comparison chain; they must not be treated as an inferred depth.
      let previousStackHeight = null;
      let firstInnerInstruction = true;
      for (const inner of group.instructions) {
        totalInnerInstructions += 1;
        if (totalInnerInstructions > MAX_INNER_INSTRUCTIONS ||
            !isRecord(inner) ||
            !Number.isSafeInteger(inner.programIdIndex) ||
            inner.programIdIndex < 0 ||
            inner.programIdIndex >= messageKeys.length ||
            !Array.isArray(inner.accounts) ||
            inner.accounts.length > MAX_ACCOUNT_KEYS ||
            inner.accounts.some(index =>
              !Number.isSafeInteger(index) || index < 0 || index >= messageKeys.length) ||
            typeof inner.data !== "string" ||
            inner.data.length > Math.ceil(MAX_DATA_LENGTH * 4 / 3) ||
            !BASE58.test(inner.data) ||
            (inner.stackHeight !== undefined && inner.stackHeight !== null &&
              (!Number.isSafeInteger(inner.stackHeight) ||
               inner.stackHeight < 2 || inner.stackHeight > 64 ||
               (firstInnerInstruction && inner.stackHeight !== 2) ||
               (previousStackHeight !== null &&
                inner.stackHeight > previousStackHeight + 1)))) {
          return failure("CPI instruction contains an invalid or out-of-range compiled account index");
        }
        previousStackHeight = inner.stackHeight ?? null;
        firstInnerInstruction = false;
        const programId = messageKeys.get(inner.programIdIndex);
        const accounts = inner.accounts.map(index => messageKeys.get(index));
        if (!(programId instanceof PublicKey) ||
            accounts.some(account => !(account instanceof PublicKey))) {
          return failure("CPI program or account index could not be resolved");
        }
        resolvedInstructions.push(Object.freeze({
          programId: programId.toBase58(),
          accounts: Object.freeze(accounts.map(account => account.toBase58())),
          data: inner.data,
          stackHeight: inner.stackHeight ?? null
        }));
      }
      resolvedGroups.push(Object.freeze({
        topLevelInstructionIndex: group.index,
        topLevelProgramId: topLevelProgram.toBase58(),
        instructions: Object.freeze(resolvedInstructions)
      }));
    }

    return Object.freeze({
      ok: true,
      mode: "compiled-cpi-index-resolution-only",
      resolvedGroups: Object.freeze(resolvedGroups),
      staticAccountKeyCount: message.staticAccountKeys.length,
      totalAccountKeyCount: messageKeys.length,
      lookupTableCount: tableLookups.length,
      lookupTableKeys: Object.freeze(tableKeys),
      accountIndexesResolved: true,
      lookupTableFreshnessVerified: false,
      cpiSemanticsVerified: false,
      programDeploymentVerified: false,
      semanticVerification: false,
      authorization: false,
      execution: "not-authorized",
      signed: false,
      submitted: false
    });
  } catch {
    return failure("CPI account-key resolution failed closed");
  }
}
