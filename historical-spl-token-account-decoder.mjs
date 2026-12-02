import { createHash } from "node:crypto";

const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const STATE_KEYS = ["ownerProgramId", "lamports", "executable", "rentEpoch", "dataHex", "sha256"];

function exactDataRecord(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const ownKeys = Reflect.ownKeys(descriptors);
  if (ownKeys.length !== keys.length ||
      ownKeys.some(key => typeof key !== "string" || !keys.includes(key))) return null;
  const result = Object.create(null);
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) return null;
    result[key] = descriptor.value;
  }
  return result;
}

function encodeBase58(bytes) {
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let encoded = "";
  while (value > 0n) {
    encoded = BASE58[Number(value % 58n)] + encoded;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    encoded = "1" + encoded;
  }
  return encoded || "1".repeat(bytes.length);
}

function decodeCOptionPubkey(bytes, offset, name) {
  const tag = bytes.readUInt32LE(offset);
  const keyBytes = bytes.subarray(offset + 4, offset + 36);
  if (tag === 0) {
    if (keyBytes.some(byte => byte !== 0)) throw new Error(name + " None payload is not canonical");
    return null;
  }
  if (tag !== 1) throw new Error(name + " tag is invalid");
  return encodeBase58(keyBytes);
}

function decodeCOptionU64(bytes, offset) {
  const tag = bytes.readUInt32LE(offset);
  const payload = bytes.subarray(offset + 4, offset + 12);
  if (tag === 0) {
    if (payload.some(byte => byte !== 0)) throw new Error("isNative None payload is not canonical");
    return null;
  }
  if (tag !== 1) throw new Error("isNative tag is invalid");
  return bytes.readBigUInt64LE(offset + 4).toString();
}

/**
 * Decodes a classic SPL Token Account state captured at a transaction slot.
 * The result is an observation only: decoding bytes does not authenticate
 * the capture operator, event completeness, or ledger provenance.
 */
export function decodeHistoricalSplTokenAccountState(input) {
  try {
    const state = exactDataRecord(input, STATE_KEYS);
    if (!state || state.ownerProgramId !== SPL_TOKEN_PROGRAM ||
        !Number.isSafeInteger(state.lamports) || state.lamports < 0 ||
        state.executable !== false ||
        !Number.isSafeInteger(state.rentEpoch) || state.rentEpoch < 0 ||
        typeof state.dataHex !== "string" || state.dataHex.length !== 330 ||
        !/^[0-9a-f]{330}$/i.test(state.dataHex) ||
        typeof state.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(state.sha256)) {
      throw new Error("historical state is not a canonical classic SPL Token account");
    }
    const digest = createHash("sha256").update(Buffer.from(state.dataHex, "hex")).digest("hex");
    if (digest !== state.sha256.toLowerCase()) throw new Error("historical account data digest mismatch");
    const bytes = Buffer.from(state.dataHex, "hex");
    const accountState = bytes[108];
    if (accountState !== 1 && accountState !== 2) {
      throw new Error("token account state is not initialized or frozen");
    }
    const result = {
      schema: "solana-historical-spl-token-account-observation/v1",
      status: "decoded-observation-not-authenticated",
      verified: false,
      historicalAtTransactionSlotVerified: false,
      ownerProgramId: state.ownerProgramId,
      lamports: state.lamports,
      mint: encodeBase58(bytes.subarray(0, 32)),
      tokenOwner: encodeBase58(bytes.subarray(32, 64)),
      amount: bytes.readBigUInt64LE(64).toString(),
      delegate: decodeCOptionPubkey(bytes, 72, "delegate"),
      state: accountState === 1 ? "initialized" : "frozen",
      isNativeReserveLamports: decodeCOptionU64(bytes, 109),
      delegatedAmount: bytes.readBigUInt64LE(121).toString(),
      closeAuthority: decodeCOptionPubkey(bytes, 129, "closeAuthority"),
      dataSha256: digest,
      limitations: Object.freeze([
        "capture-operator-and-event-completeness-not-authenticated-by-this-decoder",
        "historical-ledger-provenance-not-independently-verified",
        "decoded-account-roles-do-not-establish-transaction-instruction-semantics"
      ])
    };
    return Object.freeze(result);
  } catch (error) {
    return Object.freeze({
      schema: "solana-historical-spl-token-account-observation/v1",
      status: "rejected",
      verified: false,
      historicalAtTransactionSlotVerified: false,
      reason: error instanceof Error ? error.message : "historical-token-account-decode-failed"
    });
  }
}
