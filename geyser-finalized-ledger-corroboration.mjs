import { compareFinalizedSlotTransactions } from "./geyser-finalized-ledger-compare.mjs";

/**
 * Fetch and compare one finalized slot through an explicitly configured
 * archive client. This orchestrates evidence collection only; it cannot
 * attest that the archive operator is independent of the stream provider.
 */
export async function corroborateFinalizedSlot({
  archiveClient,
  expectedGenesisHash,
  streamSourceId,
  finalizedSlot,
  finalizedParentSlot,
  streamTransactions
}) {
  const archiveStatus = archiveClient?.status;
  const archiveSourceId = archiveStatus?.sourceId;
  if (!archiveClient ||
      typeof archiveClient.verifyClusterIdentity !== "function" ||
      typeof archiveClient.getFinalizedBlock !== "function" ||
      !archiveStatus || typeof archiveSourceId !== "string") {
    throw new TypeError("a configured finalized archive RPC client is required");
  }

  const identity = await archiveClient.verifyClusterIdentity();
  if (!identity || identity.matched !== true ||
      identity.expectedGenesisHash !== expectedGenesisHash ||
      identity.observedGenesisHash !== expectedGenesisHash) {
    throw new Error("archive cluster identity verification did not match the pinned cluster");
  }

  const archiveBlock = await archiveClient.getFinalizedBlock(finalizedSlot);
  // Bind the fetched evidence to the configured source and require the
  // requested commitment explicitly. A client status label alone must not
  // silently attribute a block returned by another source or commitment.
  if (!archiveBlock || typeof archiveBlock !== "object" || Array.isArray(archiveBlock) ||
      archiveBlock.sourceId !== archiveSourceId) {
    throw new Error("archive block source identity does not match the configured archive client");
  }
  if (archiveBlock.commitment !== "finalized") {
    throw new Error("archive block is not explicitly finalized");
  }

  const result = compareFinalizedSlotTransactions({
    expectedGenesisHash,
    observedGenesisHash: identity.observedGenesisHash,
    streamSourceId,
    archiveSourceId,
    finalizedSlot,
    finalizedParentSlot,
    streamTransactions,
    archiveBlock
  });

  return Object.freeze({
    ...result,
    archiveClusterIdentityMatched: true,
    sourceIndependenceVerified: false,
    providerEventCompletenessVerified: false,
    historicalAccountStateVerified: false,
    verified: false
  });
}

/**
 * Load one finalized slot from the durable SQLite evidence store, then compare
 * that persisted stream evidence with the explicitly configured archive client.
 * The store read is completed before any archive RPC call; missing or malformed
 * local evidence therefore fails closed without contacting the archive.
 */
export async function corroboratePersistedFinalizedSlot({
  store,
  archiveClient,
  expectedGenesisHash,
  streamSourceId,
  finalizedSlot
}) {
  if (!store || typeof store.loadFinalizedSlotTransactions !== "function") {
    throw new TypeError("a SQLite finalized-slot evidence store is required");
  }

  const streamEvidence = await store.loadFinalizedSlotTransactions(finalizedSlot);
  const result = await corroborateFinalizedSlot({
    archiveClient,
    expectedGenesisHash,
    streamSourceId,
    finalizedSlot: streamEvidence.slot,
    finalizedParentSlot: streamEvidence.parentSlot,
    streamTransactions: streamEvidence.transactions
  });

  return Object.freeze({
    ...result,
    streamEvidencePersisted: true,
    streamEvidenceTransactionCount: streamEvidence.transactionCount,
    providerEventCompletenessVerified: false,
    historicalAccountStateVerified: false,
    sourceIndependenceVerified: false,
    verified: false
  });
}
