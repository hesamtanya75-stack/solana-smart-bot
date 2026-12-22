"use strict";

const cpiEvidence = require("./solana-cpi-evidence.js");
const altEvidence = require("./solana-alt-evidence.js");
const MAX_U64 = "18446744073709551615";
const verifiedAltEvidence = new WeakSet();
const verifiedStage11Evidence = new WeakSet();
const verifiedStage11Transactions = new WeakMap();

function immutableCopy(value) {
  if (Array.isArray(value)) return Object.freeze(value.map(immutableCopy));
  if (value && typeof value === "object") {
    const copy = {};
    for (const [key, child] of Object.entries(value)) copy[key] = immutableCopy(child);
    return Object.freeze(copy);
  }
  return value;
}

function freezeStage11Evidence(result, transaction) {
  Object.freeze(result.cpi.observedProgramIds);
  Object.freeze(result.cpi.outerInstructionIndexes);
  Object.freeze(result.cpi);
  Object.freeze(result.alt.loadedWritableAddresses);
  Object.freeze(result.alt.loadedReadonlyAddresses);
  for (const binding of result.alt.tableBindings) {
    Object.freeze(binding.writableIndexes);
    Object.freeze(binding.readonlyIndexes);
    Object.freeze(binding);
  }
  Object.freeze(result.alt.tableBindings);
  Object.freeze(result.alt);
  Object.freeze(result);
  verifiedStage11Evidence.add(result);
  verifiedStage11Transactions.set(result, immutableCopy(transaction));
  return result;
}

function isVerifiedStage11Evidence(value) {
  return !!value && typeof value === "object" && verifiedStage11Evidence.has(value);
}

function getVerifiedStage11Transaction(value) {
  if (!isVerifiedStage11Evidence(value)) return null;
  return verifiedStage11Transactions.get(value) || null;
}

function fail(reason) {
  return { ok: false, reason: String(reason || "Stage 11 evidence rejected") };
}
function keyString(value) {
  if (typeof value === "string" && value.length > 0) return value;
  if (value && typeof value === "object" && typeof value.pubkey === "string" && value.pubkey.length > 0) return value.pubkey;
  throw new Error("compiled account key is malformed");
}
function sameList(actual, expected, label) {
  if (!Array.isArray(actual) || actual.length !== expected.length ||
      actual.some((value, index) => keyString(value) !== expected[index])) {
    throw new Error(label + " does not match resolved ALT addresses in compiled message order");
  }
}
function bindAddressLookupTables({ transaction, altEvidenceByTable } = {}) {
  try {
    if (!transaction || typeof transaction !== "object") throw new Error("confirmed transaction is required for ALT binding");
    if (!Number.isSafeInteger(transaction.slot) || transaction.slot <= 0) throw new Error("transaction slot is missing or invalid");
    const message = transaction.transaction?.message;
    const meta = transaction.meta;
    if (!message || !Array.isArray(message.accountKeys) || !meta || !meta.loadedAddresses) {
      throw new Error("transaction message and loaded address metadata are required");
    }
    const lookups = message.addressTableLookups;
    if (!Array.isArray(lookups)) throw new Error("transaction address lookup table references are malformed");
    if (!altEvidenceByTable || typeof altEvidenceByTable !== "object" || Array.isArray(altEvidenceByTable)) {
      throw new Error("verified ALT evidence map is required");
    }
    const loadedAddresses = meta.loadedAddresses || (lookups.length === 0
      ? { writable: [], readonly: [] }
      : null);
    if (!loadedAddresses || !Array.isArray(loadedAddresses.writable) || !Array.isArray(loadedAddresses.readonly)) {
      throw new Error("RPC loaded writable/readonly addresses are required when address lookup tables are present");
    }
    if (lookups.length === 0 && (loadedAddresses.writable.length !== 0 || loadedAddresses.readonly.length !== 0)) {
      throw new Error("transaction has loaded addresses but no compiled address lookup table references");
    }

    const seenTables = new Set();
    const writable = [];
    const readonly = [];
    const tableBindings = [];
    for (const lookup of lookups) {
      const tableAddress = keyString(lookup?.accountKey);
      if (seenTables.has(tableAddress)) throw new Error("compiled message contains duplicate ALT table references");
      seenTables.add(tableAddress);
      if (!Array.isArray(lookup.writableIndexes) || !Array.isArray(lookup.readonlyIndexes)) {
        throw new Error("compiled ALT writable/readonly index lists are malformed");
      }
      const evidence = altEvidenceByTable[tableAddress];
      if (!evidence || !verifiedAltEvidence.has(evidence) || evidence.ok !== true || evidence.source !== "solana-json-rpc" || evidence.commitment !== "confirmed" || evidence.tableAddress !== tableAddress) {
        throw new Error("ALT evidence is missing or bound to a different table address");
      }
      if (!Number.isSafeInteger(evidence.slot) || evidence.slot < transaction.slot) {
        throw new Error("ALT account snapshot does not cover the confirmed transaction slot");
      }
      let lastExtended;
      let deactivation;
      try {
        lastExtended = BigInt(evidence.lastExtendedSlot);
        deactivation = BigInt(evidence.deactivationSlot);
      } catch {
        throw new Error("ALT slot metadata is malformed");
      }
      if (lastExtended > BigInt(transaction.slot)) {
        throw new Error("ALT contains an extension newer than the transaction slot");
      }
      if (deactivation !== BigInt(MAX_U64)) {
        throw new Error("ALT is not currently active; historical binding is rejected conservatively");
      }
      if (!Array.isArray(evidence.addresses)) throw new Error("ALT evidence address list is malformed");

      const seenIndexes = new Set();
      const resolve = (indexes, target, kind) => {
        for (const index of indexes) {
          if (!Number.isInteger(index) || index < 0 || index >= evidence.addresses.length) {
            throw new Error("compiled ALT " + kind + " index is out of range");
          }
          if (seenIndexes.has(index)) throw new Error("compiled ALT contains duplicate writable/readonly indexes");
          seenIndexes.add(index);
          const address = evidence.addresses[index];
          if (typeof address !== "string" || address.length === 0) throw new Error("ALT resolved address is malformed");
          target.push(address);
        }
      };
      resolve(lookup.writableIndexes, writable, "writable");
      resolve(lookup.readonlyIndexes, readonly, "readonly");
      tableBindings.push({
        tableAddress,
        writableIndexes: [...lookup.writableIndexes],
        readonlyIndexes: [...lookup.readonlyIndexes],
        evidenceSlot: evidence.slot,
        lastExtendedSlot: lastExtended.toString()
      });
    }

    sameList(loadedAddresses.writable, writable, "RPC loaded writable addresses");
    sameList(loadedAddresses.readonly, readonly, "RPC loaded readonly addresses");
    const staticKeys = message.accountKeys.map(keyString);
    const allKeys = staticKeys.concat(writable, readonly);
    if (new Set(allKeys).size !== allKeys.length) throw new Error("resolved compiled message contains duplicate account keys");
    return {
      ok: true,
      reason: "confirmed transaction ALT table identities, indexes, slot history, and loaded address ordering are bound",
      transactionSlot: transaction.slot,
      staticAccountCount: staticKeys.length,
      loadedWritableAddresses: writable,
      loadedReadonlyAddresses: readonly,
      lookupTablesPresent: lookups.length > 0,
      tableBindings
    };
  } catch (error) {
    return fail(error?.message || "ALT message binding rejected");
  }
}

function verifyStage11Evidence({ transaction, signature, allowedCpiProgramIds, expectedCpiProgramIds = [], altEvidenceByTable } = {}) {
  try {
    if (typeof signature !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) {
      throw new Error("confirmed transaction signature is invalid");
    }
    const signatures = transaction?.transaction?.signatures;
    if (!Array.isArray(signatures) || !signatures.includes(signature)) {
      throw new Error("transaction signature does not match Stage 11 evidence request");
    }
    const alt = bindAddressLookupTables({ transaction, altEvidenceByTable });
    if (!alt.ok) throw new Error("ALT binding rejected: " + alt.reason);
    const cpi = cpiEvidence.verifyCpiTrace({
      transaction,
      allowedProgramIds: allowedCpiProgramIds,
      expectedProgramIds: expectedCpiProgramIds,
      requireCpi: true
    });
    if (!cpi.ok) throw new Error("CPI binding rejected: " + cpi.reason);
    return {
      ok: true,
      reason: "CPI trace and ALT resolution are bound to the same confirmed transaction and slot",
      signature,
      transactionSlot: transaction.slot,
      commitment: "confirmed",
      cpi: {
        innerInstructionCount: cpi.innerInstructionCount,
        outerInstructionIndexes: cpi.outerInstructionIndexes,
        observedProgramIds: cpi.observedProgramIds
      },
      alt
    };
  } catch (error) {
    return fail(error?.message || "Stage 11 CPI/ALT evidence rejected");
  }
}

async function fetchAndVerifyStage11Evidence({ rpcRequest, signature, allowedCpiProgramIds, expectedCpiProgramIds = [] } = {}) {
  try {
    if (typeof rpcRequest !== "function") throw new Error("read-only Solana RPC request function is required");
    if (typeof signature !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) {
      throw new Error("transaction signature is invalid");
    }
    const response = await rpcRequest("getTransaction", [signature, {
      commitment: "confirmed",
      encoding: "json",
      maxSupportedTransactionVersion: 0
    }]);
    const transaction = response?.result;
    if (!transaction || !Number.isSafeInteger(transaction.slot) || transaction.slot <= 0) {
      throw new Error("confirmed versioned transaction and slot were not found");
    }
    if (!Array.isArray(transaction.transaction?.signatures) ||
        !transaction.transaction.signatures.includes(signature)) {
      throw new Error("RPC transaction signature does not match request");
    }
    const lookups = transaction.transaction?.message?.addressTableLookups;
    if (!Array.isArray(lookups)) throw new Error("transaction address lookup table references are malformed");
    const evidenceEntries = await Promise.all(lookups.map(async lookup => {
      const tableAddress = keyString(lookup?.accountKey);
      const indexes = [...(lookup.writableIndexes || []), ...(lookup.readonlyIndexes || [])];
      const evidence = await altEvidence.fetchAndVerifyAddressLookupTable({
        rpcRequest,
        tableAddress,
        indexes
      });
      if (!evidence.ok) throw new Error("ALT " + tableAddress + " rejected: " + evidence.reason);
      verifiedAltEvidence.add(evidence);
      return [tableAddress, evidence];
    }));
    const result = verifyStage11Evidence({
      transaction,
      signature,
      allowedCpiProgramIds,
      expectedCpiProgramIds,
      altEvidenceByTable: Object.fromEntries(evidenceEntries)
    });
    if (!result.ok) return result;
    return freezeStage11Evidence({ ...result, source: "solana-json-rpc" }, transaction);
  } catch (error) {
    return fail(error?.message || "Stage 11 RPC evidence rejected");
  }
}

module.exports = { bindAddressLookupTables, verifyStage11Evidence, fetchAndVerifyStage11Evidence, isVerifiedStage11Evidence, getVerifiedStage11Transaction };
