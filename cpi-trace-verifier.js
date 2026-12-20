"use strict";

/*
 * cpi-trace-verifier.js
 * Pure verifier for an already-fetched Solana getTransaction-style result.
 * It performs no RPC, signing, submission, or state mutation.
 *
 * This verifies structure and transaction/slot binding only. It does not
 * independently authenticate the RPC provider or prove RPC metadata honesty.
 */

const MAX_INSTRUCTION_TRACE_LENGTH = 64;
const MAX_RESOLVED_ACCOUNT_KEYS = 64;

function fail(reason) {
  return { ok: false, reason: String(reason) };
}

function keyString(value) {
  if (typeof value === "string" && value.length > 0) return value;
  if (value && typeof value.pubkey === "string" && value.pubkey.length > 0) return value.pubkey;
  throw new Error("account key entry is missing a public key");
}

function validIndex(value, upperBound, label) {
  if (!Number.isSafeInteger(value) || value < 0 || value >= upperBound) {
    throw new Error(label + " is out of range");
  }
}

function verifyCpiTrace({ expectedSignature, expectedSlot, rpcTransaction } = {}) {
  try {
    if (typeof expectedSignature !== "string" || expectedSignature.length < 32) {
      throw new Error("expected transaction signature is required");
    }
    if (!Number.isSafeInteger(expectedSlot) || expectedSlot < 0) {
      throw new Error("expected transaction slot is invalid");
    }
    if (!rpcTransaction || typeof rpcTransaction !== "object") {
      throw new Error("RPC transaction result is required");
    }
    if (rpcTransaction.slot !== expectedSlot) {
      throw new Error("RPC transaction slot does not match expected slot");
    }

    const signatures = rpcTransaction.transaction?.signatures;
    if (!Array.isArray(signatures) || signatures.length === 0 ||
        signatures[0] !== expectedSignature) {
      throw new Error("RPC transaction first signature does not match expected transaction id");
    }

    const message = rpcTransaction.transaction?.message;
    const meta = rpcTransaction.meta;
    if (!message || !Array.isArray(message.accountKeys) || !Array.isArray(message.instructions)) {
      throw new Error("transaction message account keys or outer instructions are missing");
    }
    if (message.instructions.length > MAX_INSTRUCTION_TRACE_LENGTH) {
      throw new Error("total top-level and CPI instruction trace exceeds runtime limit of 64");
    }
    if (!meta || meta.err !== null) {
      throw new Error("transaction execution status is missing or unsuccessful");
    }
    if (!Array.isArray(meta.innerInstructions)) {
      throw new Error("CPI trace metadata is missing; absence is not proof of no CPI");
    }

    const staticKeys = message.accountKeys.map(keyString);
    const loaded = meta.loadedAddresses;
    let loadedWritable = [];
    let loadedReadonly = [];
    if (loaded !== undefined && loaded !== null) {
      if (!Array.isArray(loaded.writable) || !Array.isArray(loaded.readonly)) {
        throw new Error("loaded address metadata is incomplete");
      }
      loadedWritable = loaded.writable.map(keyString);
      loadedReadonly = loaded.readonly.map(keyString);
    }

    const accountKeys = [
      ...staticKeys.map((pubkey, index) => ({ pubkey, source: "static", index })),
      ...loadedWritable.map((pubkey, index) => ({ pubkey, source: "loaded-writable", index })),
      ...loadedReadonly.map((pubkey, index) => ({ pubkey, source: "loaded-readonly", index }))
    ];
    if (accountKeys.length > MAX_RESOLVED_ACCOUNT_KEYS) {
      throw new Error("resolved account key count exceeds runtime limit of 64");
    }

    // Validate the complete outer-instruction envelope before trusting CPI
    // group indexes. getTransaction JSON/base58 encoding supplies data strings.
    for (const [outerIndex, instruction] of message.instructions.entries()) {
      if (!instruction || typeof instruction !== "object") {
        throw new Error("invalid outer instruction");
      }
      validIndex(instruction.programIdIndex, accountKeys.length, "outer program id index");
      if (!Array.isArray(instruction.accounts)) {
        throw new Error("outer instruction account indexes are missing");
      }
      for (const accountIndex of instruction.accounts) {
        validIndex(accountIndex, accountKeys.length, "outer account index");
      }
      if (typeof instruction.data !== "string" ||
          !/^[1-9A-HJ-NP-Za-km-z]*$/.test(instruction.data)) {
        throw new Error("outer instruction data is missing or not canonical base58");
      }
    }

    const seenOuterIndexes = new Set();
    const traces = [];
    for (const group of meta.innerInstructions) {
      if (!group || typeof group !== "object") throw new Error("invalid inner-instruction group");
      const outerIndex = group.index;
      validIndex(outerIndex, message.instructions.length, "outer instruction index");
      if (seenOuterIndexes.has(outerIndex)) throw new Error("duplicate outer instruction trace group");
      seenOuterIndexes.add(outerIndex);
      if (!Array.isArray(group.instructions) || group.instructions.length === 0) {
        throw new Error("inner-instruction group is empty or malformed");
      }

      group.instructions.forEach((instruction, innerIndex) => {
        if (!instruction || typeof instruction !== "object") throw new Error("invalid inner instruction");
        validIndex(instruction.programIdIndex, accountKeys.length, "inner program id index");
        if (!Array.isArray(instruction.accounts)) throw new Error("inner instruction account indexes are missing");
        for (const accountIndex of instruction.accounts) {
          validIndex(accountIndex, accountKeys.length, "inner account index");
        }
        if (typeof instruction.data !== "string" ||
            !/^[1-9A-HJ-NP-Za-km-z]*$/.test(instruction.data)) {
          throw new Error("inner instruction data is missing or not canonical base58");
        }
        const stackHeight = instruction.stackHeight === undefined ? null : instruction.stackHeight;
        if (stackHeight !== null && (!Number.isSafeInteger(stackHeight) || stackHeight < 2)) {
          throw new Error("inner instruction stack height is invalid");
        }
        if (message.instructions.length + traces.length + 1 > MAX_INSTRUCTION_TRACE_LENGTH) {
          throw new Error("total top-level and CPI instruction trace exceeds runtime limit of 64");
        }
        const program = accountKeys[instruction.programIdIndex];
        traces.push({
          outerInstructionIndex: outerIndex,
          innerInstructionIndex: innerIndex,
          stackHeight,
          stackHeightAvailable: stackHeight !== null,
          programId: program.pubkey,
          programIdSource: program.source,
          accountIndexes: instruction.accounts.slice(),
          accounts: instruction.accounts.map(index => ({
            index,
            pubkey: accountKeys[index].pubkey,
            source: accountKeys[index].source,
            sourceIndex: accountKeys[index].index
          })),
          data: typeof instruction.data === "string" ? instruction.data : null
        });
      });
    }

    return Object.freeze({
      ok: true,
      reason: "ok",
      signature: expectedSignature,
      slot: expectedSlot,
      outerInstructionCount: message.instructions.length,
      accountKeyCount: accountKeys.length,
      totalInstructionTraceCount: message.instructions.length + traces.length,
      cpiObserved: traces.length > 0,
      traceMetadataPresent: true,
      trace: Object.freeze(traces.map(item => Object.freeze(item)))
    });
  } catch (error) {
    return fail(error?.message || error);
  }
}

module.exports = { MAX_INSTRUCTION_TRACE_LENGTH, verifyCpiTrace };
