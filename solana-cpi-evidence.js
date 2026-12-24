"use strict";

/*
 * Read-only CPI trace evidence verifier.
 * Requires caller-supplied, reviewed program allowlists. This does not infer
 * a program manifest and never signs, submits, or mutates transaction state.
 */
function fail(reason) { return { ok: false, reason: String(reason || "CPI trace rejected") }; }
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function validPublicKey(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
  let n = 0n;
  for (const ch of value) {
    const digit = BASE58.indexOf(ch);
    if (digit < 0) return false;
    n = n * 58n + BigInt(digit);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? [] : hex.match(/.{2}/g).map(v => parseInt(v, 16));
  let zeroes = 0;
  while (zeroes < value.length && value[zeroes] === "1") zeroes++;
  return zeroes + body.length === 32;
}
function accountKeyString(value) {
  if (typeof value === "string" && value.length > 0) return value;
  if (value && typeof value === "object" && typeof value.pubkey === "string" && value.pubkey.length > 0) return value.pubkey;
  throw new Error("transaction account key is malformed");
}
function instructionProgramId(ix, accountKeys) {
  if (typeof ix?.programId === "string" && ix.programId.length > 0) return ix.programId;
  if (!Number.isInteger(ix?.programIdIndex) || ix.programIdIndex < 0 || ix.programIdIndex >= accountKeys.length) {
    throw new Error("CPI instruction program index is invalid");
  }
  return accountKeys[ix.programIdIndex];
}
function verifyCpiTrace({ transaction, allowedProgramIds, expectedProgramIds = [], requireCpi = true } = {}) {
  try {
    if (!transaction || typeof transaction !== "object") throw new Error("confirmed transaction metadata is required");
    if (!Array.isArray(allowedProgramIds) || allowedProgramIds.length === 0 ||
        allowedProgramIds.some(id => !validPublicKey(id))) {
      throw new Error("explicit reviewed CPI program allowlist is required");
    }
    if (!Array.isArray(expectedProgramIds) ||
        expectedProgramIds.some(id => !validPublicKey(id) || !allowedProgramIds.includes(id))) {
      throw new Error("expected CPI programs must be included in the explicit allowlist");
    }
    const meta = transaction.meta;
    if (!meta || meta.err !== null) throw new Error("transaction is not confirmed successful");
    const message = transaction.transaction?.message;
    if (!message || !Array.isArray(message.accountKeys) || !Array.isArray(message.instructions)) {
      throw new Error("transaction message is incomplete");
    }
    const accountKeys = message.accountKeys.map(accountKeyString);
    const loaded = meta.loadedAddresses || {};
    for (const key of [...(loaded.writable || []), ...(loaded.readonly || [])]) accountKeys.push(accountKeyString(key));
    const groups = meta.innerInstructions;
    if (!Array.isArray(groups)) throw new Error("confirmed transaction does not include innerInstructions");
    if (requireCpi && groups.length === 0) throw new Error("CPI trace is empty; expected at least one inner instruction group");

    const seenOuterIndexes = new Set();
    const observedPrograms = new Set();
    let innerInstructionCount = 0;
    for (const group of groups) {
      if (!group || !Number.isInteger(group.index) || group.index < 0 || group.index >= message.instructions.length ||
          !Array.isArray(group.instructions) || group.instructions.length === 0) {
        throw new Error("CPI trace contains an invalid outer instruction group");
      }
      if (seenOuterIndexes.has(group.index)) throw new Error("CPI trace contains duplicate outer instruction groups");
      seenOuterIndexes.add(group.index);
      for (const ix of group.instructions) {
        if (!ix || typeof ix !== "object" || !Array.isArray(ix.accounts)) {
          throw new Error("CPI instruction account list is missing or malformed");
        }
        const programId = instructionProgramId(ix, accountKeys);
        if (!allowedProgramIds.includes(programId)) throw new Error("CPI trace contains a program outside the reviewed allowlist");
        if (ix.stackHeight !== undefined &&
            (!Number.isInteger(ix.stackHeight) || ix.stackHeight < 2 || ix.stackHeight > 64)) {
          throw new Error("CPI trace stack height is invalid");
        }
        if (Array.isArray(ix.accounts)) {
          for (const index of ix.accounts) {
            if (!Number.isInteger(index) || index < 0 || index >= accountKeys.length) {
              throw new Error("CPI instruction references an invalid account index");
            }
          }
        }
        observedPrograms.add(programId);
        innerInstructionCount++;
      }
    }
    for (const expected of expectedProgramIds) {
      if (!observedPrograms.has(expected)) throw new Error("CPI trace is missing an expected program invocation");
    }
    return {
      ok: true,
      reason: "confirmed CPI trace structure and explicit program allowlist validated",
      innerInstructionCount,
      outerInstructionIndexes: [...seenOuterIndexes].sort((a, b) => a - b),
      observedProgramIds: [...observedPrograms]
    };
  } catch (error) {
    return fail(error?.message || "CPI trace rejected");
  }
}

async function fetchAndVerifyCpiTrace({ rpcRequest, signature, allowedProgramIds, expectedProgramIds = [], requireCpi = true } = {}) {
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
    if (!transaction) throw new Error("confirmed transaction was not found");
    if (!Number.isSafeInteger(transaction.slot) || transaction.slot <= 0) {
      throw new Error("confirmed transaction slot is missing or invalid");
    }
    const signatures = transaction.transaction?.signatures;
    if (!Array.isArray(signatures) || !signatures.includes(signature)) {
      throw new Error("RPC transaction signature does not match the requested signature");
    }
    const result = verifyCpiTrace({ transaction, allowedProgramIds, expectedProgramIds, requireCpi });
    if (!result.ok) return result;
    return { ...result, signature, slot: transaction.slot, commitment: "confirmed", source: "solana-json-rpc" };
  } catch (error) {
    return fail(error?.message || "CPI RPC evidence rejected");
  }
}

module.exports = { verifyCpiTrace, fetchAndVerifyCpiTrace };
