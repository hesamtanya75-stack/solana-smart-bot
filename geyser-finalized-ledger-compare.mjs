const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function decodeBase58(value, label, expectedBytes = 64) {
  if (typeof value !== "string" || value.length < 1 || value.length > 88) {
    throw new TypeError(label + " must be a bounded base58 string");
  }
  let number = 0n;
  for (const character of value) {
    const digit = BASE58.indexOf(character);
    if (digit < 0) throw new TypeError(label + " contains a non-base58 character");
    number = number * 58n + BigInt(digit);
  }
  const bytes = [];
  while (number > 0n) {
    bytes.push(Number(number & 255n));
    number >>= 8n;
  }
  bytes.reverse();
  let zeroes = 0;
  while (zeroes < value.length && value[zeroes] === "1") zeroes++;
  const decodedLength = zeroes + bytes.length;
  if (decodedLength !== expectedBytes) throw new TypeError(label + " must decode to exactly " + expectedBytes + " bytes");
  return value;
}

function boundedIdentifier(value, label) {
  if (typeof value !== "string" || value.length < 1 || value.length > 256 ||
      value.trim() !== value) {
    throw new TypeError(label + " must be a non-empty bounded identifier");
  }
  return value;
}

function safeSlot(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(label + " must be a non-negative safe integer");
  }
  return value;
}

/**
 * Compare the complete ordered transaction-signature list observed in one
 * finalized stream slot with a separately fetched archive block.
 *
 * This is a comparison primitive only. Distinct source identifiers are not
 * proof of operational independence; the caller must assess provider,
 * organization, infrastructure, and data-path independence separately.
 * A match does not prove stream completeness outside this slot, account-state
 * history, or provider delivery completeness.
 */
export function compareFinalizedSlotTransactions({
  expectedGenesisHash,
  observedGenesisHash,
  streamSourceId,
  archiveSourceId,
  finalizedSlot,
  finalizedParentSlot,
  streamTransactions,
  archiveBlock
}) {
  decodeBase58(expectedGenesisHash, "expectedGenesisHash", 32);
  decodeBase58(observedGenesisHash, "observedGenesisHash", 32);
  const streamId = boundedIdentifier(streamSourceId, "streamSourceId");
  const archiveId = boundedIdentifier(archiveSourceId, "archiveSourceId");
  const slot = safeSlot(finalizedSlot, "finalizedSlot");
  const parent = safeSlot(finalizedParentSlot, "finalizedParentSlot");
  if (parent >= slot) throw new RangeError("finalizedParentSlot must be lower than finalizedSlot");
  if (!Array.isArray(streamTransactions) || !Array.isArray(archiveBlock?.transactions)) {
    throw new TypeError("streamTransactions and archiveBlock.transactions must be arrays");
  }
  if (streamTransactions.length > 100_000 || archiveBlock.transactions.length > 100_000) {
    throw new RangeError("transaction list exceeds the supported bound");
  }
  if (!archiveBlock || typeof archiveBlock !== "object" ||
      safeSlot(archiveBlock.slot, "archiveBlock.slot") !== slot ||
      safeSlot(archiveBlock.parentSlot, "archiveBlock.parentSlot") !== parent) {
    throw new Error("archive block slot or parent does not match the finalized stream slot");
  }
  decodeBase58(archiveBlock.blockhash, "archiveBlock.blockhash", 32);
  decodeBase58(archiveBlock.previousBlockhash, "archiveBlock.previousBlockhash", 32);

  const mismatches = [];
  if (expectedGenesisHash !== observedGenesisHash) mismatches.push("cluster-genesis-mismatch");
  if (streamId === archiveId) mismatches.push("source-identifiers-not-distinct");
  if (streamTransactions.length !== archiveBlock.transactions.length) {
    mismatches.push("transaction-count-mismatch");
  }

  const streamSignatures = streamTransactions.map((entry, index) => {
    if (!entry || typeof entry !== "object" ||
        safeSlot(entry.slot, "streamTransactions[" + index + "].slot") !== slot ||
        safeSlot(entry.index, "streamTransactions[" + index + "].index") !== index) {
      throw new Error("stream transaction slot/index is not a contiguous ordered block position");
    }
    return decodeBase58(entry.signature, "streamTransactions[" + index + "].signature");
  });
  const archiveSignatures = archiveBlock.transactions.map((signature, index) =>
    decodeBase58(signature, "archiveBlock.transactions[" + index + "]")
  );

  const sharedLength = Math.min(streamSignatures.length, archiveSignatures.length);
  for (let index = 0; index < sharedLength; index++) {
    if (streamSignatures[index] !== archiveSignatures[index]) {
      mismatches.push("transaction-signature-order-mismatch:" + index);
      break;
    }
  }

  const matched = mismatches.length === 0;
  return Object.freeze({
    matched,
    slot,
    parentSlot: parent,
    blockhash: archiveBlock.blockhash,
    previousBlockhash: archiveBlock.previousBlockhash,
    streamSourceId: streamId,
    archiveSourceId: archiveId,
    transactionCount: streamSignatures.length,
    archiveTransactionCount: archiveSignatures.length,
    mismatches: Object.freeze(mismatches),
    sourceIndependenceVerified: false,
    providerEventCompletenessVerified: false,
    historicalAccountStateVerified: false,
    verified: false
  });
}
