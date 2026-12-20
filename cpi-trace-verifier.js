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
  const key = typeof value === "string" ? value :
    (value && typeof value.pubkey === "string" ? value.pubkey : null);
  if (typeof key !== "string" || key.length < 32 || key.length > 44) {
    throw new Error("account key entry is not a canonical 32-byte base58 public key");
  }
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const char of key) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) throw new Error("account key entry is not a canonical 32-byte base58 public key");
    number = number * 58n + BigInt(digit);
  }
  const body = [];
  while (number > 0n) {
    body.push(Number(number & 0xffn));
    number >>= 8n;
  }
  body.reverse();
  let leadingZeroes = 0;
  while (leadingZeroes < key.length && key[leadingZeroes] === "1") leadingZeroes++;
  const bytes = new Uint8Array(leadingZeroes + body.length);
  bytes.set(body, leadingZeroes);
  if (bytes.length !== 32) {
    throw new Error("account key entry is not a canonical 32-byte base58 public key");
  }
  let encodedNumber = 0n;
  for (const byte of bytes) encodedNumber = (encodedNumber << 8n) | BigInt(byte);
  let encoded = "";
  while (encodedNumber > 0n) {
    const remainder = Number(encodedNumber % 58n);
    encoded = alphabet[remainder] + encoded;
    encodedNumber /= 58n;
  }
  if ("1".repeat(leadingZeroes) + encoded !== key) {
    throw new Error("account key entry is not a canonical 32-byte base58 public key");
  }
  return key;
}

function validIndex(value, upperBound, label) {
  if (!Number.isSafeInteger(value) || value < 0 || value >= upperBound) {
    throw new Error(label + " is out of range");
  }
}

function decodeCanonicalBase58Signature(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  if (typeof value !== "string" || value.length < 64 || value.length > 88) {
    throw new Error("transaction signature must be canonical base58 encoding of 64 bytes");
  }
  let number = 0n;
  for (const char of value) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) throw new Error("transaction signature must be canonical base58 encoding of 64 bytes");
    number = number * 58n + BigInt(digit);
  }
  const body = [];
  while (number > 0n) {
    body.push(Number(number & 0xffn));
    number >>= 8n;
  }
  body.reverse();
  let leadingZeroes = 0;
  while (leadingZeroes < value.length && value[leadingZeroes] === "1") leadingZeroes++;
  const bytes = new Uint8Array(leadingZeroes + body.length);
  bytes.set(body, leadingZeroes);
  if (bytes.length !== 64) {
    throw new Error("transaction signature must be canonical base58 encoding of 64 bytes");
  }
  let encodedNumber = 0n;
  for (const byte of bytes) encodedNumber = (encodedNumber << 8n) | BigInt(byte);
  let encoded = "";
  while (encodedNumber > 0n) {
    const remainder = Number(encodedNumber % 58n);
    encoded = alphabet[remainder] + encoded;
    encodedNumber /= 58n;
  }
  if ("1".repeat(leadingZeroes) + encoded !== value) {
    throw new Error("transaction signature base58 encoding is not canonical");
  }
  return bytes;
}


function verifyCpiTrace({ expectedSignature, expectedSlot, rpcTransaction } = {}) {
  try {
    decodeCanonicalBase58Signature(expectedSignature);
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
    if (!Array.isArray(signatures) || signatures.length === 0) {
      throw new Error("RPC transaction first signature does not match expected transaction id");
    }
    decodeCanonicalBase58Signature(signatures[0]);
    if (signatures[0] !== expectedSignature) {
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

    if (message.accountKeys.length > MAX_RESOLVED_ACCOUNT_KEYS) {
      throw new Error("resolved account key count exceeds runtime limit of 64");
    }
    const lookupDescriptors = message.addressTableLookups;
    if (rpcTransaction.version === 0 && lookupDescriptors === undefined) {
      throw new Error("version-0 transaction is missing address table lookup descriptors");
    }
    if ((meta.loadedAddresses !== undefined && meta.loadedAddresses !== null) &&
        lookupDescriptors === undefined) {
      throw new Error("loaded address metadata has no matching address table lookup descriptors");
    }
    let expectedLoadedWritable = 0;
    let expectedLoadedReadonly = 0;
    if (lookupDescriptors !== undefined) {
      if (!Array.isArray(lookupDescriptors)) {
        throw new Error("address table lookup descriptors are malformed");
      }
      for (const lookup of lookupDescriptors) {
        if (!lookup || typeof lookup !== "object") {
          throw new Error("address table lookup descriptor is malformed");
        }
        keyString(lookup.accountKey);
        if (!Array.isArray(lookup.writableIndexes) ||
            !Array.isArray(lookup.readonlyIndexes)) {
          throw new Error("address table lookup indexes are incomplete");
        }
        for (const index of lookup.writableIndexes) {
          if (!Number.isSafeInteger(index) || index < 0 || index > 255) {
            throw new Error("address table writable lookup index is invalid");
          }
        }
        for (const index of lookup.readonlyIndexes) {
          if (!Number.isSafeInteger(index) || index < 0 || index > 255) {
            throw new Error("address table readonly lookup index is invalid");
          }
        }
        expectedLoadedWritable += lookup.writableIndexes.length;
        expectedLoadedReadonly += lookup.readonlyIndexes.length;
      }
    }

    const loaded = meta.loadedAddresses;
    let loadedWritableRaw = [];
    let loadedReadonlyRaw = [];
    if (loaded !== undefined && loaded !== null) {
      if (!Array.isArray(loaded.writable) || !Array.isArray(loaded.readonly)) {
        throw new Error("loaded address metadata is incomplete");
      }
      loadedWritableRaw = loaded.writable;
      loadedReadonlyRaw = loaded.readonly;
    } else if (expectedLoadedWritable + expectedLoadedReadonly > 0) {
      throw new Error("loaded address metadata is missing for declared address table lookups");
    }
    if (lookupDescriptors !== undefined &&
        (loadedWritableRaw.length !== expectedLoadedWritable ||
         loadedReadonlyRaw.length !== expectedLoadedReadonly)) {
      throw new Error("loaded address metadata count does not match address table lookup descriptors");
    }
    if (message.accountKeys.length + loadedWritableRaw.length + loadedReadonlyRaw.length >
        MAX_RESOLVED_ACCOUNT_KEYS) {
      throw new Error("resolved account key count exceeds runtime limit of 64");
    }

    const staticKeys = message.accountKeys.map(keyString);
    const loadedWritable = loadedWritableRaw.map(keyString);
    const loadedReadonly = loadedReadonlyRaw.map(keyString);
    const accountKeys = [
      ...staticKeys.map((pubkey, index) => ({ pubkey, source: "static", index })),
      ...loadedWritable.map((pubkey, index) => ({ pubkey, source: "loaded-writable", index })),
      ...loadedReadonly.map((pubkey, index) => ({ pubkey, source: "loaded-readonly", index }))
    ];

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
    let previousOuterIndex = -1;
    for (const group of meta.innerInstructions) {
      if (!group || typeof group !== "object") throw new Error("invalid inner-instruction group");
      const outerIndex = group.index;
      validIndex(outerIndex, message.instructions.length, "outer instruction index");
      if (seenOuterIndexes.has(outerIndex)) throw new Error("duplicate outer instruction trace group");
      if (outerIndex <= previousOuterIndex) {
        throw new Error("outer instruction trace groups are not in canonical ascending order");
      }
      seenOuterIndexes.add(outerIndex);
      previousOuterIndex = outerIndex;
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
