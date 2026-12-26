"use strict";

const amountPolicy = require("./swap-amount-policy.js");
const programManifest = require("./program-manifest.js");
const stage16 = require("./solana-stage16-route-binding.js");
const jupiterDecoder = require("./jupiter-v6-instruction-decoder.js");
const jupiterRouteV2Decoder = require("./jupiter-v6-route-v2-decoder.js");

/*
 * tx-guard.js
 * Standalone, fail-closed guard for an unsigned Solana transaction immediately
 * before a caller's signing operation. No signing, RPC, network, KV or Worker
 * state access occurs here.
 */

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const SYSTEM_PROGRAM_ID = programManifest.PROGRAM_IDS.system;
const COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";
const ASSOCIATED_TOKEN_PROGRAM_ID = programManifest.PROGRAM_IDS.associatedToken;
const CLASSIC_TOKEN_PROGRAM_ID = programManifest.PROGRAM_IDS.classicToken;
const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";
const LIGHTHOUSE_PROGRAM_ID = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
const U64_MAX = (1n << 64n) - 1n;
const DEFAULT_MAX_PRIORITY_FEE_LAMPORTS = 1000000;
const MAX_COMPUTE_UNIT_LIMIT = 1400000;

function fail(reason) {
  return { ok: false, reason: String(reason || "transaction rejected") };
}

function deepFreeze(value, seen = new Set()) {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) {
    const child = value[key];
    deepFreeze(child, seen);
  }
  return Object.freeze(value);
}

function decodeBase58(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) throw new Error("invalid public key");
  let number = 0n;
  for (const char of value) {
    const digit = BASE58_ALPHABET.indexOf(char);
    if (digit < 0) throw new Error("invalid public key");
    number = number * 58n + BigInt(digit);
  }
  let hex = number.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? [] : hex.match(/.{2}/g).map(part => parseInt(part, 16));
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros++;
  const bytes = new Uint8Array(zeros + body.length);
  bytes.set(body, zeros);
  if (bytes.length !== 32) throw new Error("public key must decode to 32 bytes");
  return bytes;
}

function encodeBase58(bytes) {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  let number = 0n;
  for (const byte of bytes) number = (number << 8n) + BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    const remainder = Number(number % 58n);
    encoded = BASE58_ALPHABET[remainder] + encoded;
    number /= 58n;
  }
  return "1".repeat(zeros) + encoded;
}

function cloneAndFreezeConfig(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("config must be an object");
  const walletPublicKey = String(input.walletPublicKey || "");
  decodeBase58(walletPublicKey);
  const systemProgramId = String(input.systemProgramId || "");
  decodeBase58(systemProgramId);
  if (systemProgramId !== SYSTEM_PROGRAM_ID) {
    throw new Error("System Program ID does not match the pinned canonical program ID");
  }

  if (!Array.isArray(input.allowedProgramIds) || input.allowedProgramIds.length === 0) {
    throw new Error("allowedProgramIds must be a non-empty configured array");
  }
  if (!Array.isArray(input.expectedSwapAccounts)) throw new Error("expectedSwapAccounts must be an array");

  const allowedProgramIds = input.allowedProgramIds.map(value => {
    const key = String(value);
    decodeBase58(key);
    return key;
  });
  if (new Set(allowedProgramIds).size !== allowedProgramIds.length) {
    throw new Error("configured program allowlist contains duplicate program IDs");
  }
  // This module currently implements only the System Program decoder.
  // Do not let configuration imply that unsupported programs are trusted.
  if (allowedProgramIds.length !== 1 || allowedProgramIds[0] !== systemProgramId) {
    throw new Error("configured program allowlist must contain only the decoded System Program");
  }
  const expectedSwapAccounts = input.expectedSwapAccounts.map(value => {
    const key = String(value);
    decodeBase58(key);
    return key;
  });
  if (new Set(expectedSwapAccounts).size !== expectedSwapAccounts.length) {
    throw new Error("expected swap account configuration contains duplicate accounts");
  }

  const maxInstructions = input.maxInstructions === undefined ? 32 : input.maxInstructions;
  if (!Number.isInteger(maxInstructions) || maxInstructions < 1 || maxInstructions > 256) {
    throw new Error("maxInstructions must be an integer from 1 to 256");
  }
  const maxTransactionBytes = input.maxTransactionBytes === undefined ? 1232 : input.maxTransactionBytes;
  if (!Number.isInteger(maxTransactionBytes) || maxTransactionBytes < 1 || maxTransactionBytes > 1232) {
    throw new Error("maxTransactionBytes must be an integer from 1 to 1232");
  }
  const maxPriorityFeeLamports = input.maxPriorityFeeLamports === undefined
    ? DEFAULT_MAX_PRIORITY_FEE_LAMPORTS : input.maxPriorityFeeLamports;
  if (!Number.isSafeInteger(maxPriorityFeeLamports) || maxPriorityFeeLamports < 0) {
    throw new Error("maxPriorityFeeLamports must be a non-negative safe integer");
  }

  const addressLookupTables = {};
  if (input.addressLookupTables !== undefined) {
    if (!input.addressLookupTables || typeof input.addressLookupTables !== "object" || Array.isArray(input.addressLookupTables)) {
      throw new Error("addressLookupTables must be an object");
    }
    for (const [tableKey, entry] of Object.entries(input.addressLookupTables)) {
      decodeBase58(tableKey);
      if (!entry || typeof entry !== "object") throw new Error("invalid address lookup table config");
      if (!Array.isArray(entry.addresses) || entry.addresses.length === 0 || entry.addresses.length > 256) {
        throw new Error("lookup table must provide its single ordered addresses array");
      }
      const addresses = entry.addresses.map(key => {
        const s = String(key);
        decodeBase58(s);
        return s;
      });
      if (new Set(addresses).size !== addresses.length) {
        throw new Error("lookup table configuration contains duplicate addresses");
      }
      addressLookupTables[tableKey] = { addresses };
    }
  }

  let netOutputPostcondition = null;
  if (input.netOutputPostcondition !== undefined) {
    netOutputPostcondition = cloneNetOutputPostcondition(input.netOutputPostcondition);
  }

  return deepFreeze({
    netOutputPostcondition,
    walletPublicKey,
    systemProgramId,
    allowedProgramIds,
    expectedSwapAccounts,
    maxInstructions,
    maxTransactionBytes,
    maxPriorityFeeLamports,
    addressLookupTables
  });
}

/*
 * Optional bot-supplied post-condition. Every value must come from the bot's own
 * policy and account reads, never from the transaction being inspected.
 */
function cloneNetOutputPostcondition(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("netOutputPostcondition must be an object");
  }
  const destinationTokenAccount = String(input.destinationTokenAccount || "");
  decodeBase58(destinationTokenAccount);
  const destinationMint = String(input.destinationMint || "");
  decodeBase58(destinationMint);
  const amount = name => {
    const value = input[name];
    if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(value) || BigInt(value) > U64_MAX) {
      throw new Error("netOutputPostcondition." + name + " must be a u64 decimal string");
    }
    return BigInt(value);
  };
  const preBalance = amount("preBalance");
  const minNetOut = amount("minNetOut");
  if (minNetOut === 0n) throw new Error("netOutputPostcondition.minNetOut must be greater than zero");
  if (preBalance + minNetOut > U64_MAX) throw new Error("netOutputPostcondition balance threshold exceeds u64");
  return {
    destinationTokenAccount,
    destinationMint,
    preBalance: preBalance.toString(),
    minNetOut: minNetOut.toString()
  };
}

function readShortVec(bytes, state) {
  let value = 0;
  let multiplier = 1;
  for (let i = 0; i < 3; i++) {
    if (state.offset >= bytes.length) throw new Error("truncated compact length");
    const byte = bytes[state.offset++];
    const digit = byte & 0x7f;
    value += digit * multiplier;
    if (value > 0xffff) throw new Error("compact length exceeds u16");
    if ((byte & 0x80) === 0) {
      if (i > 0 && digit === 0) throw new Error("non-canonical compact length");
      return value;
    }
    if (i === 2) throw new Error("invalid compact length");
    multiplier *= 128;
  }
  throw new Error("invalid compact length");
}

function readBytes(bytes, state, count) {
  if (!Number.isSafeInteger(count) || count < 0 || state.offset + count > bytes.length) {
    throw new Error("truncated transaction");
  }
  const result = bytes.subarray(state.offset, state.offset + count);
  state.offset += count;
  return result;
}

function decodeBase64(value) {
  if (typeof value !== "string" || value.length === 0 ||
      value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("transaction must be canonical base64");
  }
  const binary = atob(value);
  // atob accepts non-zero unused pad bits. Re-encode and compare so only
  // one canonical Base64 representation is accepted at this trust boundary.
  if (btoa(binary) !== value) throw new Error("transaction must use canonical base64 padding bits");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function parseTransaction(bytes, config) {
  const state = { offset: 0 };
  const signatureCount = readShortVec(bytes, state);
  if (signatureCount < 1 || signatureCount > 64) throw new Error("invalid signature count");
  const signatureSlots = readBytes(bytes, state, signatureCount * 64);
  // Jupiter order transactions must be unsigned at the guard boundary.
  // Reject any pre-existing signature bytes rather than silently ignoring them.
  if (signatureSlots.some(byte => byte !== 0)) throw new Error("unsigned transaction contains non-zero signature bytes");

  const firstMessageByte = readBytes(bytes, state, 1)[0];
  let version = "legacy";
  let numRequiredSignatures;
  let numReadonlySignedAccounts;
  let numReadonlyUnsignedAccounts;

  if ((firstMessageByte & 0x80) !== 0) {
    const messageVersion = firstMessageByte & 0x7f;
    if (messageVersion !== 0) throw new Error("unsupported message version");
    version = 0;
    const header = readBytes(bytes, state, 3);
    numRequiredSignatures = header[0];
    numReadonlySignedAccounts = header[1];
    numReadonlyUnsignedAccounts = header[2];
  } else {
    const header = new Uint8Array(3);
    header[0] = firstMessageByte;
    header.set(readBytes(bytes, state, 2), 1);
    numRequiredSignatures = header[0];
    numReadonlySignedAccounts = header[1];
    numReadonlyUnsignedAccounts = header[2];
  }

  if (numRequiredSignatures !== signatureCount || numRequiredSignatures < 1 ||
      numReadonlySignedAccounts >= numRequiredSignatures) {
    throw new Error("signature header is inconsistent");
  }

  const staticKeyCount = readShortVec(bytes, state);
  if (staticKeyCount < numRequiredSignatures || staticKeyCount > 256 ||
      numReadonlySignedAccounts + numRequiredSignatures > staticKeyCount ||
      numReadonlyUnsignedAccounts > staticKeyCount - numRequiredSignatures) {
    throw new Error("invalid static account count or readonly header");
  }
  const staticKeys = [];
  for (let i = 0; i < staticKeyCount; i++) staticKeys.push(encodeBase58(readBytes(bytes, state, 32)));
  const feePayer = staticKeys[0];
  const accountPrivileges = staticKeys.map((_, index) => ({
    signer: index < numRequiredSignatures,
    writable: index < numRequiredSignatures - numReadonlySignedAccounts ||
      (index >= numRequiredSignatures && index < staticKeyCount - numReadonlyUnsignedAccounts)
  }));
  if (!accountPrivileges[0]?.signer || !accountPrivileges[0]?.writable) {
    throw new Error("fee payer must be a writable signer");
  }

  readBytes(bytes, state, 32); // recent blockhash
  const instructionCount = readShortVec(bytes, state);
  if (instructionCount < 1) throw new Error("transaction must contain at least one instruction");
  if (instructionCount > config.maxInstructions) throw new Error("instruction count exceeds configured maximum");

  const instructions = [];
  for (let i = 0; i < instructionCount; i++) {
    const programIdIndex = readBytes(bytes, state, 1)[0];
    const accountCount = readShortVec(bytes, state);
    if (accountCount > 256) throw new Error("instruction account count is invalid");
    const accountIndexes = Array.from(readBytes(bytes, state, accountCount));
    const dataLength = readShortVec(bytes, state);
    const data = new Uint8Array(readBytes(bytes, state, dataLength));
    instructions.push({ programIdIndex, accountIndexes, data });
  }

  const loadedWritable = [];
  const loadedReadonly = [];
  if (version === 0) {
    const lookupCount = readShortVec(bytes, state);
    if (lookupCount > 64) throw new Error("too many address table lookups");
    const seenLookupTables = new Set();
    for (let i = 0; i < lookupCount; i++) {
      const tableKey = encodeBase58(readBytes(bytes, state, 32));
      if (seenLookupTables.has(tableKey)) {
        throw new Error("duplicate address lookup table reference");
      }
      seenLookupTables.add(tableKey);
      const writableIndexes = Array.from(readBytes(bytes, state, readShortVec(bytes, state)));
      const readonlyIndexes = Array.from(readBytes(bytes, state, readShortVec(bytes, state)));
      const seenIndexes = new Set();
      for (const index of [...writableIndexes, ...readonlyIndexes]) {
        if (seenIndexes.has(index)) throw new Error("duplicate address lookup index");
        seenIndexes.add(index);
      }
      const table = config.addressLookupTables[tableKey];
      if (!table) throw new Error("address lookup table is not resolved by trusted config");
      for (const index of writableIndexes) {
        if (index >= table.addresses.length) throw new Error("writable lookup index is out of range");
        loadedWritable.push(table.addresses[index]);
      }
      for (const index of readonlyIndexes) {
        if (index >= table.addresses.length) throw new Error("readonly lookup index is out of range");
        loadedReadonly.push(table.addresses[index]);
      }
    }
  }

  if (state.offset !== bytes.length) throw new Error("trailing transaction bytes");
  const accountKeys = staticKeys.concat(loadedWritable, loadedReadonly);
  if (new Set(accountKeys).size !== accountKeys.length) {
    throw new Error("transaction contains duplicate resolved account keys");
  }
  accountPrivileges.push(...loadedWritable.map(() => ({ signer: false, writable: true })));
  accountPrivileges.push(...loadedReadonly.map(() => ({ signer: false, writable: false })));
  for (const instruction of instructions) {
    if (instruction.programIdIndex >= accountKeys.length ||
        instruction.accountIndexes.some(index => index >= accountKeys.length)) {
      throw new Error("instruction account index is out of range");
    }
    const programPrivileges = accountPrivileges[instruction.programIdIndex];
    if (!programPrivileges || programPrivileges.signer || programPrivileges.writable) {
      throw new Error("instruction program account must be readonly and non-signer");
    }
  }

  return { feePayer, accountKeys, accountPrivileges, instructions };
}

function readU32LE(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function inspectSystemInstruction(instruction, keys, privileges, config) {
  const programId = keys[instruction.programIdIndex];
  if (programId !== config.systemProgramId) return null;
  const data = instruction.data;
  if (data.length < 4) throw new Error("malformed System Program instruction");
  const discriminator = readU32LE(data, 0);
  let sourceIndex;
  let destinationIndex;

  if (discriminator === 2) {
    if (data.length !== 12 || instruction.accountIndexes.length !== 2) {
      throw new Error("malformed System Program transfer");
    }
    sourceIndex = instruction.accountIndexes[0];
    destinationIndex = instruction.accountIndexes[1];
    if (!privileges[sourceIndex]?.signer || !privileges[sourceIndex]?.writable ||
        !privileges[destinationIndex]?.writable) {
      throw new Error("System transfer signer/writable privileges are invalid");
    }
  } else if (discriminator === 11) {
    if (instruction.accountIndexes.length !== 3 || data.length < 52) {
      throw new Error("malformed System Program transfer-with-seed");
    }
    let seedLength = 0n;
    for (let i = 0; i < 8; i++) seedLength |= BigInt(data[12 + i]) << (8n * BigInt(i));
    if (seedLength > 32n) throw new Error("malformed transfer-with-seed data");
    const expectedLength = 4 + 8 + 8 + Number(seedLength) + 32;
    if (expectedLength !== data.length) throw new Error("malformed transfer-with-seed data");
    sourceIndex = instruction.accountIndexes[0];
    destinationIndex = instruction.accountIndexes[2];
    const baseIndex = instruction.accountIndexes[1];
    if (!privileges[sourceIndex]?.writable || !privileges[destinationIndex]?.writable ||
        !privileges[baseIndex]?.signer) {
      throw new Error("System transfer-with-seed signer/writable privileges are invalid");
    }
  } else {
    throw new Error("unrecognized System Program instruction discriminator");
  }

  const source = keys[sourceIndex];
  const destination = keys[destinationIndex];
  if (discriminator === 2) {
    if (source !== config.walletPublicKey) {
      throw new Error("System transfer source must be the configured wallet");
    }
    if (!config.expectedSwapAccounts.includes(destination)) {
      throw new Error("wallet SOL transfer destination is not an expected swap account");
    }
  } else {
    const base = keys[instruction.accountIndexes[1]];
    if (base !== config.walletPublicKey ||
        !config.expectedSwapAccounts.includes(source) ||
        !config.expectedSwapAccounts.includes(destination)) {
      throw new Error("transfer-with-seed accounts are not bound to configured wallet and swap accounts");
    }
  }
  return null;
}


/*
 * Inspection-only allowlist for safe top-level setup around one direct route_v2:
 * Compute Budget, wallet-owned ATA creation, and an exact native-SOL wrap into
 * the route's WSOL source followed immediately by SyncNative. A temporary WSOL
 * source may use non-idempotent ATA Create and be closed to the wallet after
 * the swap; idempotent/pre-existing accounts and output accounts cannot close.
 */
function inspectSurroundingInstructions(parsed, swapInstruction, swap, config) {
  const swapPosition = parsed.instructions.indexOf(swapInstruction);
  const postcondition = config.netOutputPostcondition;
  if (postcondition) {
    if (swap.instruction !== "route_v2" ||
        swap.userDestinationTokenAccount !== postcondition.destinationTokenAccount ||
        swap.destinationMint !== postcondition.destinationMint ||
        swap.destinationMint === WRAPPED_SOL_MINT ||
        swap.sourceTokenAccount === swap.userDestinationTokenAccount ||
        swap.optionalDestinationTokenAccount) {
      throw new Error("net output post-condition does not match a supported route_v2 destination");
    }
    // Exactly one assertion, immediately after the swap, so nothing runs between them.
    const next = parsed.instructions[swapPosition + 1];
    if (!next || parsed.accountKeys[next.programIdIndex] !== LIGHTHOUSE_PROGRAM_ID) {
      throw new Error("net output post-condition must immediately follow route_v2");
    }
  }
  if (parsed.instructions.length === 1) {
    return {
      netOutputPostconditionPresent: false,
      surroundingInstructions: [],
      priorityFeeLamports: "0",
      ataAddressDerivationVerified: false,
      wsolAccountStateVerified: false
    };
  }
  if (swap.instruction !== "route_v2") {
    throw new Error("additional instructions are supported only around Jupiter route_v2");
  }
  const wallet = config.walletPublicKey;
  const inputs = [swap.sourceTokenAccount, swap.sourceMint, swap.sourceTokenProgram];
  const outputs = [swap.userDestinationTokenAccount, swap.destinationMint, swap.destinationTokenProgram];
  const summary = [];
  const createdAccounts = new Set();
  let unitLimit = null;
  let unitPrice = null;
  let wrapped = false;
  let pendingSync = null;
  let swapSeen = false;
  let createdTemporaryWsolSource = false;
  let closedTemporaryWsolSource = false;
  let postconditionSeen = false;

  const readUint = bytes => bytes.reduceRight((n, byte) => (n << 8n) | BigInt(byte), 0n);
  const requirePrivilege = (accountIndex, { signer, writable }, label) => {
    const actual = parsed.accountPrivileges[accountIndex];
    if (!actual || actual.signer !== signer || actual.writable !== writable) {
      throw new Error(label + " signer/writable privilege mismatch");
    }
  };
  const isWrappedSolSource = account => inputs[0] === account &&
    inputs[1] === WRAPPED_SOL_MINT && inputs[2] === CLASSIC_TOKEN_PROGRAM_ID;

  parsed.instructions.forEach((instruction, position) => {
    if (instruction === swapInstruction) {
      if (pendingSync) throw new Error("wrapped SOL transfer must be followed by SyncNative");
      if (swapSeen) throw new Error("only one Jupiter route instruction is supported");
      swapSeen = true;
      return;
    }
    const programId = parsed.accountKeys[instruction.programIdIndex];
    const accounts = instruction.accountIndexes.map(index => parsed.accountKeys[index]);
    const data = instruction.data;
    const beforeSwap = position < swapPosition;

    if (pendingSync) {
      if (programId !== CLASSIC_TOKEN_PROGRAM_ID || data.length !== 1 || data[0] !== 17 ||
          instruction.accountIndexes.length !== 1 || accounts[0] !== pendingSync) {
        throw new Error("wrapped SOL transfer must be followed by SyncNative");
      }
      requirePrivilege(instruction.accountIndexes[0], { signer: false, writable: true }, "SyncNative account");
      pendingSync = null;
      summary.push("syncNative");
    } else if (programId === LIGHTHOUSE_PROGRAM_ID && postcondition &&
        position === swapPosition + 1) {
      // Borsh: AssertTokenAccount (9), LogLevel::Silent (0),
      // TokenAccountAssertion::Amount (2), u64 LE, IntegerOperator >= (4).
      if (instruction.accountIndexes.length !== 1 || data.length !== 12 ||
          data[0] !== 9 || data[1] !== 0 || data[2] !== 2 || data[11] !== 4 ||
          accounts[0] !== postcondition.destinationTokenAccount ||
          readUint(data.subarray(3, 11)) !==
            BigInt(postcondition.preBalance) + BigInt(postcondition.minNetOut)) {
        throw new Error("Lighthouse assertion does not match the configured net output post-condition");
      }
      // The swap writes this account, so the message-level privilege is writable.
      requirePrivilege(instruction.accountIndexes[0], { signer: false, writable: true }, "asserted destination");
      postconditionSeen = true;
      summary.push("assertMinimumDestinationBalance");
    } else if (programId === COMPUTE_BUDGET_PROGRAM_ID && beforeSwap &&
        instruction.accountIndexes.length === 0) {
      if (data.length === 5 && data[0] === 2 && unitLimit === null) {
        unitLimit = readUint(data.subarray(1));
        if (unitLimit < 1n || unitLimit > BigInt(MAX_COMPUTE_UNIT_LIMIT)) {
          throw new Error("compute unit limit is outside 1..1400000");
        }
        summary.push("setComputeUnitLimit");
      } else if (data.length === 9 && data[0] === 3 && unitPrice === null) {
        unitPrice = readUint(data.subarray(1));
        summary.push("setComputeUnitPrice");
      } else {
        throw new Error("unsupported or duplicate Compute Budget instruction");
      }
    } else if (programId === ASSOCIATED_TOKEN_PROGRAM_ID && beforeSwap) {
      if (instruction.accountIndexes.length !== 6 || data.length !== 1) {
        throw new Error("unsupported Associated Token Account instruction layout");
      }
      const [funder, account, owner, mint, system, tokenProgram] = accounts;
      const nonIdempotentTemporaryWsol = data[0] === 0 &&
        account === inputs[0] && mint === WRAPPED_SOL_MINT &&
        inputs[1] === WRAPPED_SOL_MINT && tokenProgram === CLASSIC_TOKEN_PROGRAM_ID;
      if (data[0] !== 1 && !nonIdempotentTemporaryWsol) {
        throw new Error("only idempotent ATA creation or non-idempotent temporary WSOL source creation is supported");
      }
      const bound = [inputs, outputs].some(([a, m, p]) =>
        account === a && mint === m && tokenProgram === p);
      if (funder !== wallet || owner !== wallet || system !== config.systemProgramId ||
          !bound || createdAccounts.has(account) ||
          (nonIdempotentTemporaryWsol && createdTemporaryWsolSource)) {
        throw new Error("associated token account creation is not bound to the wallet and swap accounts");
      }
      const [funderIndex, accountIndex, ownerIndex, mintIndex, systemIndex, tokenIndex] = instruction.accountIndexes;
      requirePrivilege(funderIndex, { signer: true, writable: true }, "ATA funder");
      requirePrivilege(accountIndex, { signer: false, writable: true }, "ATA address");
      // The ATA owner is the fee payer here, so message-level privileges
      // are globally elevated to signer+writable for the same public key.
      requirePrivilege(ownerIndex, { signer: true, writable: true }, "ATA owner/fee payer");
      requirePrivilege(mintIndex, { signer: false, writable: false }, "ATA mint");
      requirePrivilege(systemIndex, { signer: false, writable: false }, "ATA System Program");
      requirePrivilege(tokenIndex, { signer: false, writable: false }, "ATA token program");
      createdAccounts.add(account);
      if (nonIdempotentTemporaryWsol) {
        createdTemporaryWsolSource = true;
        summary.push("createTemporaryWsolSourceAta");
      } else {
        summary.push("createAssociatedTokenAccountIdempotent");
      }
    } else if (programId === config.systemProgramId && beforeSwap) {
      if (wrapped || data.length !== 12 || readU32LE(data, 0) !== 2 ||
          instruction.accountIndexes.length !== 2 || accounts[0] !== wallet ||
          accounts[1] !== swap.sourceTokenAccount || !isWrappedSolSource(accounts[1]) ||
          readUint(data.subarray(4)) !== BigInt(swap.inAmount)) {
        throw new Error("System transfer is not an exact wrap of the route_v2 WSOL input amount");
      }
      requirePrivilege(instruction.accountIndexes[0], { signer: true, writable: true }, "SOL wrap source");
      requirePrivilege(instruction.accountIndexes[1], { signer: false, writable: true }, "SOL wrap destination");
      wrapped = true;
      pendingSync = accounts[1];
      summary.push("wrapSol");
    } else if (programId === CLASSIC_TOKEN_PROGRAM_ID && swapSeen &&
        position === parsed.instructions.length - 1 &&
        instruction.accountIndexes.length === 3 && data.length === 1 && data[0] === 9 &&
        accounts[0] === inputs[0] && accounts[1] === wallet && accounts[2] === wallet &&
        isWrappedSolSource(accounts[0]) && wrapped &&
        createdTemporaryWsolSource && !closedTemporaryWsolSource) {
      const [accountIndex, destinationIndex, authorityIndex] = instruction.accountIndexes;
      requirePrivilege(accountIndex, { signer: false, writable: true }, "temporary WSOL close account");
      // The wallet is already the fee payer, so its message-level privilege is
      // signer+writable for both destination and authority account positions.
      requirePrivilege(destinationIndex, { signer: true, writable: true }, "temporary WSOL close destination");
      requirePrivilege(authorityIndex, { signer: true, writable: true }, "temporary WSOL close authority");
      closedTemporaryWsolSource = true;
      summary.push("closeTemporaryWsolSource");
    } else {
      throw new Error("unsupported additional top-level instructions");
    }
  });

  if (pendingSync) throw new Error("wrapped SOL transfer must be followed by SyncNative");
  if (createdTemporaryWsolSource && (!wrapped || !swapSeen || !closedTemporaryWsolSource)) {
    throw new Error("temporary WSOL source must be wrapped, swapped, and closed back to the wallet");
  }
  if (unitPrice !== null && unitLimit === null) {
    throw new Error("compute unit price requires an explicit compute unit limit");
  }
  const priorityFee = unitPrice === null ? 0n :
    (unitLimit * unitPrice + 999999n) / 1000000n;
  if (priorityFee > BigInt(config.maxPriorityFeeLamports)) {
    throw new Error("priority fee exceeds configured maximum");
  }
  return {
    netOutputPostconditionPresent: postconditionSeen,
    surroundingInstructions: summary,
    priorityFeeLamports: priorityFee.toString(),
    // The ATA program validates its PDA during execution; this inspection
    // does not independently derive the address or inspect its account bytes.
    ataAddressDerivationVerified: false,
    wsolAccountStateVerified: false
  };
}

function decodeJupiterInstructionForInspection(parsed, instruction) {
  const programId = parsed.accountKeys[instruction.programIdIndex];
  const data = instruction.data;
  const discriminator = data instanceof Uint8Array && data.length >= 8
    ? Array.from(data.subarray(0, 8), byte => byte.toString(16).padStart(2, "0")).join("")
    : null;
  if (discriminator === jupiterRouteV2Decoder.ROUTE_V2_DISCRIMINATOR) {
    const decoded = jupiterRouteV2Decoder.decodeJupiterV6RouteV2Instruction({
      programId,
      compiledProgramId: programId,
      data,
      accountCount: instruction.accountIndexes.length
    });
    if (!decoded.ok) return decoded;
    const accountEvidence = jupiterRouteV2Decoder.validateJupiterV6RouteV2AccountBindings({
      programId,
      feePayer: parsed.feePayer,
      accountKeys: parsed.accountKeys,
      accountIndexes: instruction.accountIndexes,
      accountPrivileges: parsed.accountPrivileges
    });
    if (!accountEvidence.ok) return accountEvidence;
    return {
      ...decoded,
      programIdIndex: instruction.programIdIndex,
      accountIndexes: [...instruction.accountIndexes],
      resolvedInstructionAccounts: instruction.accountIndexes.map(index => parsed.accountKeys[index]),
      routeV2BaseAccountBindingsVerified: accountEvidence.baseAccountBindingsVerified,
      remainingAccountSignerPrivilegesRejected: accountEvidence.remainingAccountSignerPrivilegesRejected,
      remainingAccountsBound: accountEvidence.remainingAccountsBound,
      resolvedBaseAccounts: accountEvidence.resolvedBaseAccounts,
      remainingAccounts: accountEvidence.remainingAccounts,
      sourceTokenProgram: accountEvidence.sourceTokenProgram,
      destinationTokenProgram: accountEvidence.destinationTokenProgram,
      sourceMint: accountEvidence.sourceMint,
      destinationMint: accountEvidence.destinationMint,
      sourceTokenAccount: accountEvidence.sourceTokenAccount,
      userDestinationTokenAccount: accountEvidence.userDestinationTokenAccount,
      optionalDestinationTokenAccount: accountEvidence.optionalDestinationTokenAccount
    };
  }
  return jupiterDecoder.decodeJupiterV6CompiledInstruction({
    accountKeys: parsed.accountKeys,
    programIdIndex: instruction.programIdIndex,
    accountIndexes: instruction.accountIndexes,
    data: instruction.data
  });
}

function createTxGuardConfig(input) {
  return cloneAndFreezeConfig(input);
}

/*
 * Inspection-only Jupiter V6 transaction decoder binding.
 * This proves only that the unsigned message contains one supported,
 * correctly indexed Jupiter V6 instruction. It does NOT verify pool/mint/
 * token/CPI/ALT evidence and can never authorize signing or submission.
 */
function inspectJupiterV6Transaction(input) {
  try {
    const safeConfig = cloneAndFreezeConfig(input?.config);
    const bytes = decodeBase64(input?.transactionBase64);
    if (bytes.length > safeConfig.maxTransactionBytes) throw new Error("transaction exceeds configured byte limit");
    const parsed = parseTransaction(bytes, safeConfig);
    if (parsed.feePayer !== safeConfig.walletPublicKey) throw new Error("fee payer does not match configured wallet");
    for (let i = 0; i < parsed.accountPrivileges.length; i++) {
      if (parsed.accountPrivileges[i]?.signer && parsed.accountKeys[i] !== safeConfig.walletPublicKey) {
        throw new Error("transaction contains an unauthorized signer");
      }
    }
    const jupiterInstructions = parsed.instructions.filter(ix =>
      parsed.accountKeys[ix.programIdIndex] === jupiterDecoder.JUPITER_V6_PROGRAM_ID
    );
    if (jupiterInstructions.length !== 1) {
      throw new Error("exactly one pinned Jupiter V6 instruction is required");
    }
    const ix = jupiterInstructions[0];
    const decoded = decodeJupiterInstructionForInspection(parsed, ix);
    if (!decoded.ok) throw new Error("Jupiter V6 instruction decode rejected: " + decoded.reason);
    const surrounding = inspectSurroundingInstructions(parsed, ix, decoded, safeConfig);
    return {
      ...surrounding,
      ok: true,
      reason: "Jupiter V6 instruction decoded for inspection only; execution remains blocked",
      instructionDecoded: true,
      programIdentityVerified: decoded.programIdentityVerified === true,
      instruction: decoded.instruction,
      discriminator: decoded.discriminator,
      routePlan: decoded.routePlan,
      resolvedInstructionAccounts: decoded.resolvedInstructionAccounts,
      routeV2BaseAccountBindingsVerified: decoded.routeV2BaseAccountBindingsVerified === true,
      remainingAccountSignerPrivilegesRejected: decoded.remainingAccountSignerPrivilegesRejected === true,
      remainingAccountsBound: decoded.remainingAccountsBound === true,
      resolvedBaseAccounts: decoded.resolvedBaseAccounts ?? null,
      remainingAccounts: decoded.remainingAccounts ?? null,
      sourceTokenProgram: decoded.sourceTokenProgram ?? null,
      destinationTokenProgram: decoded.destinationTokenProgram ?? null,
      sourceMint: decoded.sourceMint ?? null,
      destinationMint: decoded.destinationMint ?? null,
      sourceTokenAccount: decoded.sourceTokenAccount ?? null,
      userDestinationTokenAccount: decoded.userDestinationTokenAccount ?? null,
      optionalDestinationTokenAccount: decoded.optionalDestinationTokenAccount ?? null,
      positiveSlippageBps: decoded.positiveSlippageBps ?? null,
      minimumOutputVerified: decoded.minimumOutputVerified === true,
      token2022FeeSemanticsVerified: decoded.token2022FeeSemanticsVerified === true,
      executionApproved: false,
      signingAllowed: false,
      submissionAllowed: false,
      inAmount: decoded.inAmount ?? null,
      quotedOutAmount: decoded.quotedOutAmount ?? null,
      slippageBps: decoded.slippageBps ?? null,
      platformFeeBps: decoded.platformFeeBps ?? null,
      feePayer: parsed.feePayer,
      executionApproval: "BLOCKED",
      signingAllowed: false,
      submissionAllowed: false
    };
  } catch (error) {
    return {
      ...fail(error?.message || "Jupiter V6 transaction inspection rejected"),
      instructionDecoded: false,
      executionApproval: "BLOCKED",
      signingAllowed: false,
      submissionAllowed: false
    };
  }
}

function inspectJupiterV6RouteV2WithToken2022OutputEvidence(input) {
  try {
    if (!input || typeof input !== "object") throw new Error("route_v2 output evidence inspection input is required");
    const inspection = inspectJupiterV6Transaction({
      transactionBase64: input.transactionBase64,
      config: input.config
    });
    if (!inspection.ok) throw new Error(inspection.reason || "Jupiter V6 transaction inspection rejected");
    const outputEvidence = amountPolicy.bindJupiterRouteV2Token2022OutputEvidence({
      inspection,
      outputEvidence: input.outputEvidence
    });
    if (!outputEvidence.ok) throw new Error(outputEvidence.reason);
    // Caller-supplied minimum NET output, evaluated against the conservative
    // slippage-adjusted candidate. This is inspection-only and does not prove
    // deployed route_v2 fee semantics or authorize execution.
    const netOutput = amountPolicy.validateToken2022NetOutputFromEvidence({
      grossAmount: outputEvidence.minimumOutputCandidate,
      outputEvidence: input.outputEvidence,
      minOutAmount: input.minNetOutAmount
    });
    if (!netOutput.ok) throw new Error(netOutput.reason);
    return Object.freeze({
      ok: true,
      reason: "Jupiter route_v2 output evidence and caller minimum net output checked for inspection only; execution remains blocked",
      instructionDecoded: true,
      instruction: inspection.instruction,
      routeV2BaseAccountBindingsVerified: inspection.routeV2BaseAccountBindingsVerified,
      outputEvidence,
      netOutput,
      minimumOutputVerified: false,
      token2022FeeSemanticsVerified: false,
      executionApproval: "BLOCKED",
      signingAllowed: false,
      submissionAllowed: false
    });
  } catch (error) {
    return {
      ...fail(error?.message || "Jupiter route_v2 output evidence inspection rejected"),
      executionApproval: "BLOCKED",
      signingAllowed: false,
      submissionAllowed: false
    };
  }
}

function guardJupiterTransaction(input) {
  try {
    const transactionBase64 = input?.transactionBase64;
    const config = input?.config;
    const safeConfig = cloneAndFreezeConfig(config);
    const bytes = decodeBase64(transactionBase64);
    if (bytes.length > safeConfig.maxTransactionBytes) throw new Error("transaction exceeds configured byte limit");
    const parsed = parseTransaction(bytes, safeConfig);

    if (parsed.feePayer !== safeConfig.walletPublicKey) throw new Error("fee payer does not match configured wallet");
    // A fee payer match alone is insufficient: reject every additional signer.
    for (let i = 0; i < parsed.accountPrivileges.length; i++) {
      if (parsed.accountPrivileges[i]?.signer && parsed.accountKeys[i] !== safeConfig.walletPublicKey) {
        throw new Error("transaction contains an unauthorized signer");
      }
    }

    // Bind the pinned Jupiter V6 decoder directly to the guard's parsed
    // unsigned message. This path is inspection-only: successful decoding
    // never overrides missing AMM/CPI/token/temporal evidence or authorizes
    // signing and submission.
    const jupiterInstructions = parsed.instructions.filter(instruction =>
      parsed.accountKeys[instruction.programIdIndex] === jupiterDecoder.JUPITER_V6_PROGRAM_ID
    );
    if (jupiterInstructions.length > 0) {
      if (jupiterInstructions.length !== 1) {
        throw new Error("Jupiter inspection requires exactly one Jupiter instruction");
      }
      const instruction = jupiterInstructions[0];
      const decoded = decodeJupiterInstructionForInspection(parsed, instruction);
      if (!decoded.ok) {
        throw new Error("Jupiter V6 instruction decode rejected: " + decoded.reason);
      }
      const surrounding = inspectSurroundingInstructions(parsed, instruction, decoded, safeConfig);
      return {
        ...surrounding,
        ...fail("Jupiter V6 instruction decoded by Transaction Guard, but execution remains blocked pending complete V29 evidence"),
        instructionDecoded: true,
        programIdentityVerified: decoded.programIdentityVerified === true,
        instruction: decoded.instruction,
        discriminator: decoded.discriminator,
        routePlan: decoded.routePlan,
        resolvedInstructionAccounts: decoded.resolvedInstructionAccounts,
        routeV2BaseAccountBindingsVerified: decoded.routeV2BaseAccountBindingsVerified === true,
        remainingAccountSignerPrivilegesRejected: decoded.remainingAccountSignerPrivilegesRejected === true,
        remainingAccountsBound: decoded.remainingAccountsBound === true,
        resolvedBaseAccounts: decoded.resolvedBaseAccounts ?? null,
        remainingAccounts: decoded.remainingAccounts ?? null,
        sourceTokenProgram: decoded.sourceTokenProgram ?? null,
        destinationTokenProgram: decoded.destinationTokenProgram ?? null,
        sourceMint: decoded.sourceMint ?? null,
        destinationMint: decoded.destinationMint ?? null,
        sourceTokenAccount: decoded.sourceTokenAccount ?? null,
        userDestinationTokenAccount: decoded.userDestinationTokenAccount ?? null,
        optionalDestinationTokenAccount: decoded.optionalDestinationTokenAccount ?? null,
        positiveSlippageBps: decoded.positiveSlippageBps ?? null,
        minimumOutputVerified: decoded.minimumOutputVerified === true,
        token2022FeeSemanticsVerified: decoded.token2022FeeSemanticsVerified === true,
        executionApproved: false,
        signingAllowed: false,
        submissionAllowed: false,
        inAmount: decoded.inAmount ?? null,
        quotedOutAmount: decoded.quotedOutAmount ?? null,
        slippageBps: decoded.slippageBps ?? null,
        platformFeeBps: decoded.platformFeeBps ?? null,
        executionApproval: "BLOCKED",
        signingAllowed: false,
        submissionAllowed: false
      };
    }

    for (const instruction of parsed.instructions) {
      const programId = parsed.accountKeys[instruction.programIdIndex];
      if (!safeConfig.allowedProgramIds.includes(programId)) {
        throw new Error("unknown program is not in the configured allowlist");
      }
      if (programId !== safeConfig.systemProgramId) {
        throw new Error("program-specific instruction decoder is not configured; transaction rejected");
      }
      inspectSystemInstruction(instruction, parsed.accountKeys, parsed.accountPrivileges, safeConfig);
    }

    // The System Program transfer decoder above validates SOL transfers only.
    // It does not decode or prove a Jupiter swap. Never report a Jupiter order
    // as approved until a supported Jupiter instruction decoder is configured.
    throw new Error("Jupiter swap instruction decoder is not configured; transaction rejected");
  } catch (error) {
    let reason = "transaction rejected";
    try {
      if (typeof error?.message === "string" && error.message) reason = error.message;
    } catch {}
    return { ok: false, reason };
  }
}

/*
 * Evidence-bound pre-sign entry point for isolated callers and tests.
 * It never signs or submits. A valid amount proof is necessary but not
 * sufficient: the underlying transaction decoder remains independently
 * fail-closed until Jupiter instruction decoding is implemented.
 */
function guardJupiterTransactionWithEvidence(input) {
  try {
    if (!input || typeof input !== "object") throw new Error("guard input is required");
    const amountCheck = amountPolicy.validatePreSignInputAmount({
      evidence: input.accountEvidence,
      wallet: input.walletPublicKey,
      mint: input.inputMint,
      inAmount: input.inAmount
    });
    if (!amountCheck.ok) return fail("account amount evidence rejected: " + amountCheck.reason);
    const transactionCheck = guardJupiterTransaction({
      transactionBase64: input.transactionBase64,
      config: input.config
    });
    if (!transactionCheck.ok) return transactionCheck;
    return { ok: true, reason: "transaction and source amount evidence validated", amountEvidence: amountCheck };
  } catch (error) {
    return fail(error?.message || "evidence-bound transaction rejected");
  }
}


/*
 * Evidence-bound pre-sign gate. Opaque route/account/CPI evidence is checked
 * before the existing transaction decoder. This function never signs or
 * submits and keeps execution approval blocked even if evidence is valid.
 */
function guardJupiterTransactionWithRouteEvidence(input) {
  try {
    if (!input || typeof input !== "object" ||
        !stage16.isVerifiedTransactionGuardEvidence(input.routeEvidence)) {
      return { ...fail("opaque verified Route Account and CPI evidence is required"), executionApproval: "BLOCKED" };
    }
    const evidence = input.routeEvidence;
    const jupiterInspection = inspectJupiterV6Transaction({
      transactionBase64: input.transactionBase64,
      config: input.config
    });
    const transactionCheck = guardJupiterTransaction({
      transactionBase64: input.transactionBase64,
      config: input.config
    });
    return {
      ok: false,
      reason: transactionCheck.reason || "execution approval remains blocked",
      routeEvidenceBound: true,
      cpiEvidenceBound: evidence.cpiEvidenceVerified === true,
      jupiterInstructionDecoded: jupiterInspection.ok === true,
      jupiterInstruction: jupiterInspection.ok ? jupiterInspection.instruction : null,
      jupiterInspectionReason: jupiterInspection.reason,
      signature: evidence.signature,
      transactionSlot: evidence.transactionSlot,
      executionApproval: "BLOCKED",
      signingAllowed: false,
      submissionAllowed: false
    };
  } catch (error) {
    return { ...fail(error?.message || "route evidence transaction guard rejected"), executionApproval: "BLOCKED" };
  }
}

/*
 * Inspection-only V29 gate for the composed Stage 11/16 account evidence.
 * It validates the unsigned Jupiter instruction amount against the opaque
 * evidence bundle, but deliberately does not authorize signing/submission.
 */
function inspectJupiterWithWalletTokenEvidence(input) {
  try {
    if (!input || typeof input !== "object" ||
        !stage16.isVerifiedWalletTokenTransactionEvidence(input.evidence)) {
      throw new Error("opaque verified V29 CPI/ALT/route/ATA evidence is required");
    }
    const evidence = input.evidence;
    const inspection = inspectJupiterV6Transaction({
      transactionBase64: input.transactionBase64,
      config: input.config
    });
    if (!inspection.ok) throw new Error(inspection.reason || "Jupiter V6 inspection rejected");
    if (inspection.inAmount !== evidence.inputAmount ||
        inspection.quotedOutAmount !== evidence.quotedOutAmount ||
        inspection.instruction !== evidence.instruction) {
      throw new Error("unsigned Jupiter instruction layout or aggregate amounts do not match opaque V29 evidence");
    }
    if (inspection.feePayer !== evidence.walletPublicKey ||
        JSON.stringify(inspection.resolvedInstructionAccounts) !== JSON.stringify(evidence.resolvedRouteAccounts)) {
      throw new Error("unsigned Jupiter wallet/source/destination/mint account bindings do not match opaque V29 evidence");
    }
    if (JSON.stringify(inspection.routePlan) !== JSON.stringify(evidence.routePlan)) {
      throw new Error("unsigned Jupiter compiled route plan does not match opaque V29 evidence");
    }
    if (inspection.sourceMint && inspection.sourceMint !== evidence.inputMint) {
      throw new Error("unsigned Jupiter source mint does not match opaque V29 wallet token evidence");
    }
    if (inspection.sourceMint === WRAPPED_SOL_MINT && evidence.wsolAccountStateVerified !== true) {
      throw new Error("confirmed native WSOL account evidence is required for the unsigned WSOL input");
    }
    if (evidence.wsolAccountStateVerified === true && inspection.sourceMint !== WRAPPED_SOL_MINT) {
      throw new Error("native WSOL evidence does not match the unsigned Jupiter source mint");
    }
    return {
      ok: true,
      reason: evidence.ammPoolIdentityVerified || evidence.cpmmPoolEvidenceBound
        ? "Jupiter instruction amount matches composed V29 evidence; execution remains blocked"
        : "Jupiter instruction amount matches composed V29 evidence; AMM pool identity remains unverified and execution is blocked",
      instructionDecoded: true,
      instruction: inspection.instruction,
      inAmount: inspection.inAmount,
      evidenceSignature: evidence.signature,
      evidenceTransactionSlot: evidence.transactionSlot,
      accountEvidenceSlot: evidence.accountEvidenceSlot,
      cpiEvidenceBound: evidence.cpiEvidenceVerified,
      altEvidenceBound: evidence.altEvidenceVerified,
      walletAtaAmountBound: evidence.walletTokenEvidenceBound,
      ataAddressDerivationVerified: evidence.walletTokenEvidenceBound === true,
      wsolAccountStateVerified: evidence.wsolAccountStateVerified === true,
      wsolLamports: evidence.wsolLamports ?? null,
      wsolRentExemptReserveLamports: evidence.wsolRentExemptReserveLamports ?? null,
      destinationVaultBound: false,
      ammPoolIdentityVerified: evidence.ammPoolIdentityVerified,
      cpmmPoolEvidenceBound: evidence.cpmmPoolEvidenceBound === true,
      cpmmPoolAddress: evidence.cpmmPoolAddress ?? null,
      cpmmVaultAddresses: evidence.cpmmVaultAddresses ?? [],
      cpmmAccountEvidenceSlot: evidence.cpmmAccountEvidenceSlot ?? null,
      historicalPoolStateVerified: evidence.historicalPoolStateVerified === true,
      executionApproval: "BLOCKED",
      signingAllowed: false,
      submissionAllowed: false
    };
  } catch (error) {
    return {
      ...fail(error?.message || "V29 composed evidence inspection rejected"),
      executionApproval: "BLOCKED",
      signingAllowed: false,
      submissionAllowed: false
    };
  }
}

module.exports = {
  createTxGuardConfig,
  guardJupiterTransaction,
  inspectJupiterV6Transaction,
  inspectJupiterV6RouteV2WithToken2022OutputEvidence,
  inspectJupiterWithWalletTokenEvidence,
  guardJupiterTransactionWithEvidence,
  guardJupiterTransactionWithRouteEvidence
};
