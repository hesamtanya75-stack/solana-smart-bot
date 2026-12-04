import { createHash } from "node:crypto";

const EVENT_SCHEMA = "solana-historical-capture-event/v1";
const RESULT_SCHEMA = "solana-historical-capture-event-range/v1";
const MAX_EVENTS = 4096;
const MAX_NODES = 100000;
const MAX_TOTAL_STRING_BYTES = 4 * 1024 * 1024;
const MAX_DEPTH = 16;
const REQUIRED_EVENT_KEYS = [
  "schema", "clusterGenesisHash", "providerId", "streamId", "streamEpoch",
  "sequence", "eventKind", "payload", "sourceContext"
];
const OPTIONAL_EVENT_KEYS = [
  "slot", "transactionSignature", "transactionIndex", "writeVersion"
];

function snapshotJson(value, budget = { nodes: 0 }) {
  function visit(input, depth) {
    budget.nodes += 1;
    if (budget.nodes > MAX_NODES || depth > MAX_DEPTH) {
      throw new Error("event range exceeds bounded JSON limits");
    }
    if (input === null || typeof input === "boolean") return input;
    if (typeof input === "string") {
      budget.stringBytes = (budget.stringBytes ?? 0) + Buffer.byteLength(input, "utf8");
      if (budget.stringBytes > MAX_TOTAL_STRING_BYTES) throw new Error("event range string data exceeds size limit");
      return input;
    }
    if (typeof input === "number") {
      if (!Number.isSafeInteger(input)) throw new Error("event range numbers must be safe integers");
      return input;
    }
    if (typeof input !== "object") throw new Error("event range contains a non-JSON value");
    if (Array.isArray(input)) {
      if (Object.getPrototypeOf(input) !== Array.prototype) throw new Error("event range array is not plain");
      const length = Object.getOwnPropertyDescriptor(input, "length")?.value;
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_EVENTS * 16) {
        throw new Error("event range array length is invalid");
      }
      const keys = Reflect.ownKeys(input);
      if (keys.length !== length + 1 || !keys.includes("length")) {
        throw new Error("event range array is sparse or decorated");
      }
      const output = [];
      for (let index = 0; index < length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
        if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
          throw new Error("event range array contains an accessor or hole");
        }
        output.push(visit(descriptor.value, depth + 1));
      }
      return output;
    }
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error("event range record is not plain");
    }
    const keys = Reflect.ownKeys(input);
    if (keys.length > 256 || keys.some(key => typeof key !== "string")) {
      throw new Error("event range record has unsupported keys");
    }
    const output = Object.create(null);
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
        throw new Error("event range record contains an accessor or hidden field");
      }
      output[key] = visit(descriptor.value, depth + 1);
    }
    return output;
  }
  return visit(value, 0);
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort((left, right) => Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"))).map(key =>
    JSON.stringify(key) + ":" + canonicalJson(value[key])
  ).join(",") + "}";
}

function exactKeys(value, required, optional = []) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== "string" ||
      (!required.includes(key) && !optional.includes(key)))) return false;
  if (!required.every(key => Object.hasOwn(value, key))) return false;
  return keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && "value" in descriptor && descriptor.enumerable;
  });
}

function validDigest(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function validBase58(value, bytes) {
  if (typeof value !== "string" || value.length < 1 ||
      value.length > Math.ceil(bytes * Math.log(256) / Math.log(58)) ||
      !/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) return false;
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const character of value) number = number * 58n + BigInt(alphabet.indexOf(character));
  let length = 0;
  while (number > 0n) { length++; number >>= 8n; }
  for (let index = 0; index < value.length && value[index] === "1"; index++) length++;
  return length === bytes;
}

function reject(reason) {
  return Object.freeze({
    schema: RESULT_SCHEMA,
    status: "rejected",
    eventRangeDigestRecomputed: false,
    providerEventCompletenessVerified: false,
    historicalAccountStateVerified: false,
    verified: false,
    reason
  });
}

/**
 * Recomputes a deterministic digest over a bounded, ordered normalized event
 * range and binds it to verifier-owned stream/provider pins and one target
 * transaction. A matching digest proves only local byte-level consistency:
 * it does not prove upstream delivery completeness or canonical ledger history.
 */
export function recomputeHistoricalCaptureEventRange(events, manifestPayload, trust) {
  try {
    const safeEvents = snapshotJson(events);
    const manifest = snapshotJson(manifestPayload);
    const pins = snapshotJson(trust);
    if (!Array.isArray(safeEvents) || safeEvents.length < 1 ||
        safeEvents.length > MAX_EVENTS ||
        !exactKeys(manifest, [
          "schema", "operatorPublicKey", "streamId", "sequenceStart", "sequenceEnd",
          "eventCount", "eventRangeDigest", "previousManifestSha256", "transaction",
          "coverage", "rootedChain"
        ]) ||
        manifest.schema !== "solana-historical-capture-manifest/v1" ||
        !exactKeys(manifest.transaction, ["signature", "slot", "transactionIndex", "blockhash"]) ||
        !exactKeys(pins, [
          "eventSchema", "clusterGenesisHash", "providerId", "streamId",
          "streamEpoch", "allowedEventKinds"
        ]) ||
        pins.eventSchema !== EVENT_SCHEMA ||
        !validBase58(pins.clusterGenesisHash, 32) ||
        typeof pins.providerId !== "string" || pins.providerId.length < 1 || pins.providerId.length > 128 ||
        typeof pins.streamId !== "string" || pins.streamId.length < 1 || pins.streamId.length > 128 ||
        typeof pins.streamEpoch !== "string" || pins.streamEpoch.length < 1 || pins.streamEpoch.length > 128 ||
        !Array.isArray(pins.allowedEventKinds) || pins.allowedEventKinds.length < 1 ||
        pins.allowedEventKinds.length > 64 ||
        pins.allowedEventKinds.some(kind => typeof kind !== "string" || !/^[a-z][a-z0-9._-]{0,63}$/.test(kind)) ||
        new Set(pins.allowedEventKinds).size !== pins.allowedEventKinds.length) {
      return reject("invalid-event-range-manifest-or-trust-pins");
    }
    if (manifest.streamId !== pins.streamId ||
        !Number.isSafeInteger(manifest.sequenceStart) || manifest.sequenceStart < 0 ||
        !Number.isSafeInteger(manifest.sequenceEnd) || manifest.sequenceEnd < manifest.sequenceStart ||
        !Number.isSafeInteger(manifest.eventCount) || manifest.eventCount !== safeEvents.length ||
        manifest.sequenceEnd - manifest.sequenceStart + 1 !== manifest.eventCount ||
        !validDigest(manifest.eventRangeDigest) ||
        !validDigest(manifest.previousManifestSha256) ||
        !validBase58(manifest.transaction.signature, 64) ||
        !Number.isSafeInteger(manifest.transaction.slot) || manifest.transaction.slot < 1 ||
        !Number.isSafeInteger(manifest.transaction.transactionIndex) || manifest.transaction.transactionIndex < 0 ||
        !validBase58(manifest.transaction.blockhash, 32)) {
      return reject("manifest-event-range-or-transaction-binding-invalid");
    }

    let targetTransactionObserved = false;
    for (let index = 0; index < safeEvents.length; index++) {
      const event = safeEvents[index];
      if (!exactKeys(event, REQUIRED_EVENT_KEYS, OPTIONAL_EVENT_KEYS) ||
          event.schema !== pins.eventSchema ||
          event.clusterGenesisHash !== pins.clusterGenesisHash ||
          event.providerId !== pins.providerId ||
          event.streamId !== pins.streamId ||
          event.streamEpoch !== pins.streamEpoch ||
          event.sequence !== manifest.sequenceStart + index ||
          !pins.allowedEventKinds.includes(event.eventKind) ||
          !event.payload || typeof event.payload !== "object" ||
          !event.sourceContext || typeof event.sourceContext !== "object" ||
          Array.isArray(event.payload) || Array.isArray(event.sourceContext)) {
        return reject("event-envelope-pin-sequence-or-schema-mismatch");
      }
      if (Object.hasOwn(event, "slot") &&
          (!Number.isSafeInteger(event.slot) || event.slot < 1)) {
        return reject("event-slot-invalid");
      }
      if (Object.hasOwn(event, "transactionSignature") &&
          !validBase58(event.transactionSignature, 64)) {
        return reject("event-transaction-signature-invalid");
      }
      if (Object.hasOwn(event, "transactionIndex") &&
          (!Number.isSafeInteger(event.transactionIndex) || event.transactionIndex < 0)) {
        return reject("event-transaction-index-invalid");
      }
      if (Object.hasOwn(event, "writeVersion") &&
          (!Number.isSafeInteger(event.writeVersion) || event.writeVersion < 0)) {
        return reject("event-write-version-invalid");
      }
      if (event.eventKind === "transaction.notification" &&
          event.transactionSignature === manifest.transaction.signature &&
          event.slot === manifest.transaction.slot &&
          event.transactionIndex === manifest.transaction.transactionIndex) {
        if (targetTransactionObserved) return reject("duplicate-target-transaction-notification");
        targetTransactionObserved = true;
      }
    }
    if (!targetTransactionObserved) return reject("target-transaction-not-present-in-event-range");

    const canonicalBytes = canonicalJson(safeEvents);
    const digest = createHash("sha256").update(canonicalBytes, "utf8").digest("hex");
    if (digest !== manifest.eventRangeDigest) return reject("event-range-digest-mismatch");

    return Object.freeze({
      schema: RESULT_SCHEMA,
      status: "event-range-digest-recomputed-operator-supplied-records",
      eventRangeDigestRecomputed: true,
      eventRangeDigest: digest,
      eventCount: safeEvents.length,
      sequenceStart: manifest.sequenceStart,
      sequenceEnd: manifest.sequenceEnd,
      providerId: pins.providerId,
      streamId: pins.streamId,
      streamEpoch: pins.streamEpoch,
      targetTransactionObserved: true,
      providerEventCompletenessVerified: false,
      historicalAccountStateVerified: false,
      verified: false,
      limitations: Object.freeze([
        "digest-recomputes-over-caller-supplied-records-only",
        "contiguous-local-sequence-does-not-prove-upstream-provider-delivery-completeness",
        "provider-identity-and-cluster-pins-require-independent-provisioning",
        "rooted-chain-canonicality-and-ledger-provenance-not-verified",
        "account-write-version-ordering-is-not-independent-ledger-proof"
      ])
    });
  } catch {
    return reject("event-range-input-inspection-failed");
  }
}
