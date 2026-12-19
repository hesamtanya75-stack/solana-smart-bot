import { AddressLookupTableAccount, PublicKey } from "@solana/web3.js";

const U64_MAX = (1n << 64n) - 1n;
const MAX_LOOKUP_ADDRESSES = 256;
const MAX_REQUESTED_INDEXES = 256;

function failure(reason) {
  return Object.freeze({
    ok: false,
    mode: "lookup-table-slot-consistency-only",
    lookupTableFreshnessVerified: false,
    lookupTableSlotConsistencyVerified: false,
    lookupTableDeactivationStateChecked: false,
    lookupTableAccountOwnerVerified: false,
    lookupTableDeactivationVerified: false,
    authorization: false,
    execution: "not-authorized",
    signed: false,
    submitted: false,
    reason
  });
}

/**
 * Check a decoded AddressLookupTableAccount snapshot against the slot used
 * for simulation. The caller must obtain the object from a trusted,
 * finalized Connection.getAddressLookupTable response and pass that
 * response's context.slot. This helper does not fetch RPC data and cannot
 * authenticate the RPC provider, account owner, or raw account bytes.
 *
 * Deliberately conservative policy:
 * - the snapshot context must be at or after the simulation slot;
 * - any table with a finite deactivationSlot is rejected;
 * - any table extended at or after the simulation slot is rejected;
 * - every requested address index must already exist in the snapshot.
 *
 * A successful result is slot-consistency evidence only, never authorization.
 */
export function verifyAddressLookupTableSnapshot({
  lookupTableAccount,
  expectedLookupTableKey,
  contextSlot,
  simulationSlot,
  requestedIndexes
} = {}) {
  try {
    if (!(lookupTableAccount instanceof AddressLookupTableAccount) ||
        !(expectedLookupTableKey instanceof PublicKey) ||
        !lookupTableAccount.key.equals(expectedLookupTableKey)) {
      return failure("Lookup-table account is missing, malformed, or does not match the expected key");
    }

    if (!Number.isSafeInteger(contextSlot) || contextSlot < 0 ||
        !Number.isSafeInteger(simulationSlot) || simulationSlot < 0 ||
        contextSlot < simulationSlot) {
      return failure("Lookup-table RPC context is older than or invalid for the simulation slot");
    }

    if (!Array.isArray(requestedIndexes) ||
        requestedIndexes.length < 1 ||
        requestedIndexes.length > MAX_REQUESTED_INDEXES ||
        requestedIndexes.some(index =>
          !Number.isSafeInteger(index) || index < 0 || index >= MAX_LOOKUP_ADDRESSES)) {
      return failure("Requested lookup-table indexes are malformed or outside the supported bound");
    }

    const state = lookupTableAccount.state;
    if (!state || typeof state !== "object" ||
        typeof state.deactivationSlot !== "bigint" ||
        !Number.isSafeInteger(state.lastExtendedSlot) ||
        state.lastExtendedSlot < 0 ||
        !Number.isSafeInteger(state.lastExtendedSlotStartIndex) ||
        state.lastExtendedSlotStartIndex < 0 ||
        !Array.isArray(state.addresses) ||
        state.addresses.length > MAX_LOOKUP_ADDRESSES ||
        state.lastExtendedSlotStartIndex > state.addresses.length) {
      return failure("Lookup-table state metadata is malformed or outside the supported bound");
    }

    if (state.deactivationSlot !== U64_MAX) {
      return failure("Deactivated or deactivating lookup tables are not accepted");
    }

    if (state.lastExtendedSlot >= simulationSlot) {
      return failure("Lookup table was extended at or after the simulation slot");
    }

    const uniqueIndexes = new Set(requestedIndexes);
    if (uniqueIndexes.size !== requestedIndexes.length ||
        requestedIndexes.some(index => index >= state.addresses.length)) {
      return failure("Requested lookup-table indexes are duplicate or absent from the fetched snapshot");
    }

    const addresses = requestedIndexes.map(index => state.addresses[index]);
    if (addresses.some(address => !(address instanceof PublicKey))) {
      return failure("Lookup-table snapshot contains a malformed requested address");
    }

    return Object.freeze({
      ok: true,
      mode: "lookup-table-slot-consistency-only",
      lookupTableKey: lookupTableAccount.key.toBase58(),
      contextSlot,
      simulationSlot,
      lastExtendedSlot: state.lastExtendedSlot,
      deactivationSlot: state.deactivationSlot.toString(),
      requestedIndexes: Object.freeze([...requestedIndexes]),
      resolvedAddresses: Object.freeze(addresses.map(address => address.toBase58())),
      lookupTableFreshnessVerified: false,
      lookupTableSlotConsistencyVerified: true,
      lookupTableDeactivationStateChecked: true,
      lookupTableAccountOwnerVerified: false,
      lookupTableDeactivationVerified: false,
      canonicalAccountDataVerified: false,
      rpcProviderIndependenceVerified: false,
      semanticVerification: false,
      authorization: false,
      execution: "not-authorized",
      signed: false,
      submitted: false
    });
  } catch {
    return failure("Lookup-table snapshot verification failed closed");
  }
}
