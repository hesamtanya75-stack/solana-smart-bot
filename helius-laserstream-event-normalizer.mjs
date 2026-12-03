const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const MAX_U64 = (1n << 64n) - 1n;
// Solana runtime MAX_ACCOUNT_DATA_LEN: 10 MiB.
const MAX_ACCOUNT_DATA_BYTES = 10 * 1024 * 1024;
const SLOT_STATUS = Object.freeze({
  PROCESSED: 0,
  CONFIRMED: 1,
  FINALIZED: 2,
  FIRST_SHRED_RECEIVED: 3,
  COMPLETED: 4,
  CREATED_BANK: 5,
  DEAD: 6
});

function isRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function ownData(value, key, { optional = false } = {}) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) {
    if (optional) return undefined;
    throw new TypeError("missing source field: " + key);
  }
  if (!descriptor.enumerable || !("value" in descriptor)) {
    throw new TypeError("source field is not an own enumerable data property: " + key);
  }
  return descriptor.value;
}

function assertAllowedFields(value, allowed, label) {
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !allowed.includes(key)) {
      throw new TypeError(label + " contains an unknown source field");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      throw new TypeError(label + " contains an accessor or hidden field");
    }
  }
}

function decimalU64(value, label, { optional = false } = {}) {
  if ((value === undefined || value === null) && optional) return undefined;
  if (typeof value !== "string") {
    throw new TypeError(label + " must be a canonical decimal uint64 string");
  }
  // uint64 has at most 20 decimal digits. Reject oversized input before
  // regex scanning or BigInt parsing to bound provider-controlled work.
  if (value.length > 20) throw new RangeError(label + " exceeds uint64");
  if (!/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new TypeError(label + " must be a canonical decimal uint64 string");
  }
  const parsed = BigInt(value);
  if (parsed > MAX_U64) throw new RangeError(label + " exceeds uint64");
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(label + " exceeds the collector's safe integer slot/index range");
  }
  return Number(parsed);
}

function decimalU64Text(value, label, { optional = false } = {}) {
  if ((value === undefined || value === null) && optional) return undefined;
  if (typeof value !== "string") {
    throw new TypeError(label + " must be a canonical decimal uint64 string");
  }
  // Preserve the full uint64 range (including lamports/rentEpoch strings)
  // while rejecting oversized provider input before regex/BigInt work.
  if (value.length > 20) throw new RangeError(label + " exceeds uint64");
  if (!/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new TypeError(label + " must be a canonical decimal uint64 string");
  }
  const parsed = BigInt(value);
  if (parsed > MAX_U64) throw new RangeError(label + " exceeds uint64");
  return value;
}

function bytes(value, label, expectedLength, maxByteLength = Number.MAX_SAFE_INTEGER) {
  if (!(value instanceof Uint8Array)) throw new TypeError(label + " must be a Uint8Array/Buffer");
  if (expectedLength !== undefined && value.byteLength !== expectedLength) {
    throw new TypeError(label + " has an invalid byte length");
  }
  if (value.byteLength > maxByteLength) {
    throw new RangeError(label + " exceeds the Solana account data limit");
  }
  return Buffer.from(value);
}

function toBase58(input) {
  const buffer = Buffer.from(input);
  let zeros = 0;
  while (zeros < buffer.length && buffer[zeros] === 0) zeros++;
  let number = 0n;
  for (const byte of buffer) number = (number << 8n) | BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    const remainder = Number(number % 58n);
    number /= 58n;
    encoded = BASE58_ALPHABET[remainder] + encoded;
  }
  return "1".repeat(zeros) + encoded;
}

function normalizeData(value, ancestors = new WeakSet(), depth = 0) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new TypeError("protobuf payload contains a non-safe integer");
    return value;
  }
  if (value instanceof Uint8Array) return Buffer.from(value).toString("base64");
  if (depth > 24 || !value || typeof value !== "object" || ancestors.has(value)) {
    throw new TypeError("protobuf payload must be bounded acyclic plain data");
  }
  const array = Array.isArray(value);
  if (!array && !isRecord(value)) throw new TypeError("protobuf payload contains an unsupported object");
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== "string") || keys.length > 4096) {
    throw new TypeError("protobuf payload contains unsupported keys");
  }
  ancestors.add(value);
  if (array) {
    const length = Object.getOwnPropertyDescriptor(value, "length")?.value;
    if (!Number.isSafeInteger(length) || length > 100_000 || keys.length !== length + 1) {
      throw new TypeError("protobuf payload array is sparse, decorated, or oversized");
    }
    const output = [];
    for (let index = 0; index < length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
        throw new TypeError("protobuf payload array contains a hole or accessor");
      }
      output.push(normalizeData(descriptor.value, ancestors, depth + 1));
    }
    ancestors.delete(value);
    return output;
  }
  const output = Object.create(null);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      throw new TypeError("protobuf payload contains an accessor or hidden field");
    }
    // The decoder creates inactive oneof fields with value undefined.
    if (descriptor.value === undefined) continue;
    output[key] = normalizeData(descriptor.value, ancestors, depth + 1);
  }
  ancestors.delete(value);
  return output;
}

function identity(scheme, parts) {
  return Object.freeze({ scheme, key: JSON.stringify(parts) });
}

function baseObservation(streamEpoch, eventKind, slot, sourceIdentity, payload) {
  return {
    streamEpoch,
    sourceIdentity,
    eventKind,
    slot,
    payload
  };
}

/**
 * Normalize the exact decoded object shape from helius-laserstream v2.0.0.
 * Source identities are derived only from pinned protobuf fields:
 * account(pubkey, slot, write_version[, bank_id]),
 * transaction(signature, slot, index[, bank_id]),
 * slot(slot, status, parent[, bank_id]).
 *
 * No local counters, callback order, timestamps, or generated IDs are used.
 * The function is pure and does not import or connect the SDK.
 */
export function normalizeHeliusLaserstreamV2Update(update, { streamEpoch }) {
  if (typeof streamEpoch !== "string" || streamEpoch.length < 1 || streamEpoch.length > 128) {
    throw new TypeError("a pinned streamEpoch is required");
  }
  if (!isRecord(update)) throw new TypeError("LaserStream update must be a plain decoded object");
  const allowedEnvelopeKeys = new Set([
    "filters", "createdAt", "account", "transaction", "slot",
    "transactionStatus", "block", "ping", "pong", "blockMeta",
    "entry", "blockFooter", "entryUpdateParent"
  ]);
  for (const key of Reflect.ownKeys(update)) {
    if (typeof key !== "string" || !allowedEnvelopeKeys.has(key)) {
      throw new TypeError("LaserStream envelope contains an unknown field");
    }
    const descriptor = Object.getOwnPropertyDescriptor(update, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      throw new TypeError("LaserStream envelope contains an accessor or hidden field");
    }
  }

  const variants = ["account", "transaction", "slot"];
  const active = variants.filter(key => {
    const value = ownData(update, key, { optional: true });
    return value !== undefined && value !== null;
  });
  if (active.length !== 1) {
    throw new TypeError("exactly one supported LaserStream update variant is required");
  }
  const kind = active[0];
  const source = ownData(update, kind);
  if (!isRecord(source)) throw new TypeError("LaserStream update payload must be a plain object");

  if (kind === "account") {
    assertAllowedFields(source, ["account", "slot", "isStartup", "bankId"], "account update");
    const slotText = decimalU64Text(ownData(source, "slot"), "account.slot");
    const slot = decimalU64(slotText, "account.slot");
    const startup = ownData(source, "isStartup");
    if (typeof startup !== "boolean") throw new TypeError("account.isStartup must be boolean");

    const account = ownData(source, "account");
    if (!isRecord(account)) throw new TypeError("account.account must be a plain object");
    assertAllowedFields(account, ["pubkey", "lamports", "owner", "executable", "rentEpoch", "data", "writeVersion", "txnSignature"], "account.account");
    const pubkeyBytes = bytes(ownData(account, "pubkey"), "account.pubkey", 32);
    const ownerBytes = bytes(ownData(account, "owner"), "account.owner", 32);
    bytes(ownData(account, "data"), "account.data", undefined, MAX_ACCOUNT_DATA_BYTES);
    decimalU64Text(ownData(account, "lamports"), "account.lamports");
    decimalU64Text(ownData(account, "rentEpoch"), "account.rentEpoch");
    if (typeof ownData(account, "executable") !== "boolean") throw new TypeError("account.executable must be boolean");
    const writeVersionText = decimalU64Text(ownData(account, "writeVersion"), "account.writeVersion");
    const writeVersion = decimalU64(writeVersionText, "account.writeVersion");
    const bankIdText = decimalU64Text(ownData(source, "bankId", { optional: true }), "account.bankId", { optional: true });
    const transactionSignatureBytes = ownData(account, "txnSignature", { optional: true });
    const transactionSignature = transactionSignatureBytes === undefined || transactionSignatureBytes === null
      ? undefined
      : toBase58(bytes(transactionSignatureBytes, "account.txnSignature", 64));
    const normalizedAccount = normalizeData(account);
    delete normalizedAccount.pubkey;
    delete normalizedAccount.owner;
    delete normalizedAccount.txnSignature;
    const normalizedPayload = normalizeData({
      isStartup: startup,
      bankId: bankIdText,
      account: normalizedAccount,
      pubkey: toBase58(pubkeyBytes),
      owner: toBase58(ownerBytes),
      txnSignature: transactionSignature
    });
    return Object.freeze(baseObservation(
      streamEpoch,
      "account",
      slot,
      identity("helius.laserstream.v2.account-write.v1", [
        toBase58(pubkeyBytes), slotText, writeVersionText, bankIdText ?? null
      ]),
      normalizedPayload
    ));
  }

  if (kind === "transaction") {
    assertAllowedFields(source, ["transaction", "slot", "bankId"], "transaction update");
    const slotText = decimalU64Text(ownData(source, "slot"), "transaction.slot");
    const slot = decimalU64(slotText, "transaction.slot");
    const info = ownData(source, "transaction");
    if (!isRecord(info)) throw new TypeError("transaction.transaction must be a plain object");
    assertAllowedFields(info, ["signature", "isVote", "transaction", "meta", "index"], "transaction.transaction");
    if (typeof ownData(info, "isVote") !== "boolean") throw new TypeError("transaction.isVote must be boolean");
    if (!isRecord(ownData(info, "transaction")) || !isRecord(ownData(info, "meta"))) {
      throw new TypeError("transaction message and metadata must be present as plain objects");
    }
    const signature = toBase58(bytes(ownData(info, "signature"), "transaction.signature", 64));
    const indexText = decimalU64Text(ownData(info, "index"), "transaction.index");
    const index = decimalU64(indexText, "transaction.index");
    const bankIdText = decimalU64Text(ownData(source, "bankId", { optional: true }), "transaction.bankId", { optional: true });
    return Object.freeze(baseObservation(
      streamEpoch,
      "transaction",
      slot,
      identity("helius.laserstream.v2.transaction.v1", [
        signature, slotText, indexText, bankIdText ?? null
      ]),
      normalizeData({ bankId: bankIdText, transaction: info })
    ));
  }

  assertAllowedFields(source, ["slot", "parent", "status", "deadError", "bankId"], "slot");
  const slotText = decimalU64Text(ownData(source, "slot"), "slot.slot");
  const slot = decimalU64(slotText, "slot.slot");
  const status = ownData(source, "status");
  if (!Number.isInteger(status) || !Object.values(SLOT_STATUS).includes(status)) {
    throw new TypeError("slot.status is not a known LaserStream v2.0.0 SlotStatus value");
  }
  const parentText = decimalU64Text(ownData(source, "parent", { optional: true }), "slot.parent", { optional: true });
  const parentSlot = parentText === undefined ? undefined : decimalU64(parentText, "slot.parent");
  const bankIdText = decimalU64Text(ownData(source, "bankId", { optional: true }), "slot.bankId", { optional: true });
  const finalized = status === SLOT_STATUS.FINALIZED;
  if (finalized && (parentSlot === undefined || parentSlot >= slot)) {
    throw new TypeError("finalized slot requires a source parent lower than the slot");
  }
  const observation = baseObservation(
    streamEpoch,
    "slot",
    slot,
    identity("helius.laserstream.v2.slot-status.v1", [
      slotText, status, parentText ?? null, bankIdText ?? null
    ]),
    normalizeData(source)
  );
  observation.finalized = finalized;
  if (parentSlot !== undefined) observation.parentSlot = parentSlot;
  return Object.freeze(observation);
}
