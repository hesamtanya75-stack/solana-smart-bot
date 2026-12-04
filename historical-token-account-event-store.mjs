const STORE_SCHEMA = "solana-historical-capture-event-store/v1";
const EVENT_SCHEMA = "solana-historical-capture-event/v1";
const META_KEY = "historical_capture_event_store_meta_v1";
const EVENT_KEY_PREFIX = "historical_capture_event_v1:";
const MAX_EVENTS = 4096;
const MAX_RETAINED_EVENTS = 1000000;
const MAX_RETAINED_PAYLOAD_BYTES = 256 * 1024 * 1024;
const MAX_NODES = 100000;
const MAX_STRING_BYTES = 4 * 1024 * 1024;
const REQUIRED_KEYS = [
  "schema", "clusterGenesisHash", "providerId", "streamId", "streamEpoch",
  "sequence", "eventKind", "payload", "sourceContext"
];
const OPTIONAL_KEYS = ["slot", "transactionSignature", "transactionIndex", "writeVersion"];

function snapshotJson(value) {
  const budget = { nodes: 0, stringBytes: 0 };
  function visit(input, depth) {
    if (++budget.nodes > MAX_NODES || depth > 16) throw new Error("event batch exceeds structural limits");
    if (input === null || typeof input === "boolean") return input;
    if (typeof input === "string") {
      budget.stringBytes += Buffer.byteLength(input, "utf8");
      if (budget.stringBytes > MAX_STRING_BYTES) throw new Error("event batch exceeds string budget");
      return input;
    }
    if (typeof input === "number") {
      if (!Number.isSafeInteger(input)) throw new Error("event batch contains a non-integer number");
      return input;
    }
    if (!input || typeof input !== "object") throw new Error("event batch contains a non-JSON value");
    if (Array.isArray(input)) {
      if (Object.getPrototypeOf(input) !== Array.prototype) throw new Error("event batch array is not plain");
      const length = Object.getOwnPropertyDescriptor(input, "length")?.value;
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_EVENTS * 16) {
        throw new Error("event batch array length is invalid");
      }
      const keys = Reflect.ownKeys(input);
      if (keys.length !== length + 1 || !keys.includes("length")) throw new Error("event batch array is sparse");
      const output = [];
      for (let i = 0; i < length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(input, String(i));
        if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
          throw new Error("event batch array contains an accessor");
        }
        output.push(visit(descriptor.value, depth + 1));
      }
      return output;
    }
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) throw new Error("event batch record is not plain");
    const keys = Reflect.ownKeys(input);
    if (keys.length > 256 || keys.some(key => typeof key !== "string")) throw new Error("event batch record keys are invalid");
    const output = Object.create(null);
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
        throw new Error("event batch record contains an accessor or hidden field");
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
  return "{" + Object.keys(value).sort((a, b) =>
    Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"))
  ).map(key => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
}

function exactEvent(event, pins, expectedSequence) {
  if (!event || typeof event !== "object" || Array.isArray(event)) return false;
  const keys = Reflect.ownKeys(event);
  if (keys.some(key => typeof key !== "string" ||
      (!REQUIRED_KEYS.includes(key) && !OPTIONAL_KEYS.includes(key))) ||
      !REQUIRED_KEYS.every(key => Object.hasOwn(event, key))) return false;
  if (!keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(event, key);
    return descriptor && "value" in descriptor && descriptor.enumerable;
  })) return false;
  if (event.schema !== EVENT_SCHEMA ||
      event.clusterGenesisHash !== pins.clusterGenesisHash ||
      event.providerId !== pins.providerId ||
      event.streamId !== pins.streamId ||
      event.streamEpoch !== pins.streamEpoch ||
      event.sequence !== expectedSequence ||
      !pins.allowedEventKinds.includes(event.eventKind) ||
      !event.payload || typeof event.payload !== "object" || Array.isArray(event.payload) ||
      !event.sourceContext || typeof event.sourceContext !== "object" || Array.isArray(event.sourceContext)) return false;
  if (Object.hasOwn(event, "slot") && (!Number.isSafeInteger(event.slot) || event.slot < 1)) return false;
  if (Object.hasOwn(event, "transactionIndex") &&
      (!Number.isSafeInteger(event.transactionIndex) || event.transactionIndex < 0)) return false;
  if (Object.hasOwn(event, "writeVersion") &&
      (!Number.isSafeInteger(event.writeVersion) || event.writeVersion < 0)) return false;
  if (Object.hasOwn(event, "transactionSignature") &&
      (typeof event.transactionSignature !== "string" ||
       event.transactionSignature.length < 80 || event.transactionSignature.length > 90 ||
       !/^[1-9A-HJ-NP-Za-km-z]+$/.test(event.transactionSignature))) return false;
  return true;
}

function metadataMatches(meta, pins) {
  const keys = [
    "schema", "clusterGenesisHash", "providerId", "streamId",
    "streamEpoch", "initialSequence", "nextSequence", "revision", "retainedPayloadBytes"
  ];
  if (!meta || typeof meta !== "object" || Array.isArray(meta) ||
      (Object.getPrototypeOf(meta) !== Object.prototype &&
       Object.getPrototypeOf(meta) !== null)) return false;
  const ownKeys = Reflect.ownKeys(meta);
  if (ownKeys.length !== keys.length ||
      !ownKeys.every(key => typeof key === "string" && keys.includes(key)) ||
      !keys.every(key => {
        const descriptor = Object.getOwnPropertyDescriptor(meta, key);
        return descriptor && "value" in descriptor && descriptor.enumerable;
      })) return false;
  return meta.schema === STORE_SCHEMA &&
    meta.clusterGenesisHash === pins.clusterGenesisHash &&
    meta.providerId === pins.providerId &&
    meta.streamId === pins.streamId &&
    meta.streamEpoch === pins.streamEpoch &&
    Number.isSafeInteger(meta.initialSequence) && meta.initialSequence >= 0 &&
    Number.isSafeInteger(meta.nextSequence) && meta.nextSequence >= meta.initialSequence &&
    meta.nextSequence - meta.initialSequence <= MAX_RETAINED_EVENTS &&
    Number.isSafeInteger(meta.revision) && meta.revision >= 0 &&
    Number.isSafeInteger(meta.retainedPayloadBytes) &&
    meta.retainedPayloadBytes >= 0 && meta.retainedPayloadBytes <= MAX_RETAINED_PAYLOAD_BYTES;
}

function eventKey(sequence) {
  return EVENT_KEY_PREFIX + String(sequence).padStart(16, "0");
}

function validStoredRecord(record, sequence) {
  if (!record || typeof record !== "object" || Array.isArray(record) ||
      (Object.getPrototypeOf(record) !== Object.prototype &&
       Object.getPrototypeOf(record) !== null)) return false;
  const keys = ["schema", "sequence", "batchId", "canonicalEvent", "canonicalInputEvent", "event"];
  const ownKeys = Reflect.ownKeys(record);
  if (ownKeys.length !== keys.length ||
      !ownKeys.every(key => typeof key === "string" && keys.includes(key)) ||
      !keys.every(key => {
        const descriptor = Object.getOwnPropertyDescriptor(record, key);
        return descriptor && "value" in descriptor && descriptor.enumerable;
      })) return false;
  try {
    return record.schema === EVENT_SCHEMA &&
      record.sequence === sequence &&
      typeof record.batchId === "string" &&
      /^[A-Za-z0-9_-]{16,128}$/.test(record.batchId) &&
      typeof record.canonicalEvent === "string" &&
      typeof record.canonicalInputEvent === "string" &&
      canonicalJson(snapshotJson(record.event)) === record.canonicalEvent &&
      (() => {
        const { sequence: storedSequence, ...inputEvent } = record.event;
        return storedSequence === sequence &&
          canonicalJson(snapshotJson(inputEvent)) === record.canonicalInputEvent;
      })();
  } catch {
    return false;
  }
}

function validBatchReceipt(receipt, batchId, eventCount = null) {
  const keys = ["schema", "batchId", "canonicalInput", "sequenceStart", "sequenceEnd"];
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt) ||
      (Object.getPrototypeOf(receipt) !== Object.prototype &&
       Object.getPrototypeOf(receipt) !== null)) return false;
  const ownKeys = Reflect.ownKeys(receipt);
  if (ownKeys.length !== keys.length ||
      !ownKeys.every(key => typeof key === "string" && keys.includes(key)) ||
      !keys.every(key => {
        const descriptor = Object.getOwnPropertyDescriptor(receipt, key);
        return descriptor && "value" in descriptor && descriptor.enumerable;
      })) return false;
  return receipt.schema === "solana-historical-capture-batch-receipt/v1" &&
    receipt.batchId === batchId &&
    typeof receipt.canonicalInput === "string" &&
    Number.isSafeInteger(receipt.sequenceStart) && receipt.sequenceStart >= 0 &&
    Number.isSafeInteger(receipt.sequenceEnd) && receipt.sequenceEnd >= receipt.sequenceStart &&
    Number.isSafeInteger(receipt.sequenceEnd - receipt.sequenceStart + 1) &&
    receipt.sequenceEnd - receipt.sequenceStart + 1 >= 1 &&
    receipt.sequenceEnd - receipt.sequenceStart + 1 <= MAX_EVENTS &&
    (eventCount === null || receipt.sequenceEnd - receipt.sequenceStart + 1 === eventCount);
}


/**
 * Append-only, server-owned Durable Object event storage.
 * The caller must authenticate ingestion before invoking this function.
 * Storage proves retention and exact byte identity, not provider authenticity
 * or upstream event completeness.
 */
const BATCH_RECEIPT_PREFIX = "historical_capture_event_batch_v1:";

export async function appendHistoricalCaptureEventBatch(storage, events, pins, initialSequence, batchId) {
  let safeInput;
  let canonicalInput;
  try {
    if (typeof batchId !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(batchId)) {
      throw new Error("invalid batch id");
    }
    safeInput = snapshotJson(events);
    if (!Array.isArray(safeInput) || safeInput.length < 1 || safeInput.length > MAX_EVENTS ||
        !pins || pins.eventSchema !== EVENT_SCHEMA ||
        typeof pins.clusterGenesisHash !== "string" ||
        typeof pins.providerId !== "string" ||
        typeof pins.streamId !== "string" ||
        typeof pins.streamEpoch !== "string" ||
        !Array.isArray(pins.allowedEventKinds) ||
        !Number.isSafeInteger(initialSequence) || initialSequence < 0) {
      throw new Error("invalid event store input");
    }
    safeInput = safeInput.map(input => {
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("invalid event");
      const withoutCallerSequence = { ...input };
      delete withoutCallerSequence.sequence;
      return withoutCallerSequence;
    });
    for (const event of safeInput) {
      if (event.schema === EVENT_SCHEMA &&
          (event.clusterGenesisHash !== pins.clusterGenesisHash ||
           event.providerId !== pins.providerId ||
           event.streamId !== pins.streamId ||
           event.streamEpoch !== pins.streamEpoch)) {
        return Object.freeze({
          schema: STORE_SCHEMA,
          status: "rejected",
          ok: false,
          reason: "event-store-trust-anchor-mismatch",
          providerEventCompletenessVerified: false,
          verified: false
        });
      }
      if (!exactEvent({ ...event, sequence: 0 }, pins, 0)) throw new Error("invalid event envelope");
    }
    canonicalInput = canonicalJson(safeInput);
  } catch {
    return Object.freeze({
      schema: STORE_SCHEMA,
      status: "rejected",
      ok: false,
      reason: "event-store-input-inspection-failed",
      providerEventCompletenessVerified: false,
      verified: false
    });
  }
  try {
    const result = await storage.transaction(async txn => {
      let meta = await txn.get(META_KEY);
      const metadataWasMissing = meta === undefined;
      if (metadataWasMissing) {
        meta = {
          schema: STORE_SCHEMA,
          clusterGenesisHash: pins.clusterGenesisHash,
          providerId: pins.providerId,
          streamId: pins.streamId,
          streamEpoch: pins.streamEpoch,
          initialSequence,
          nextSequence: initialSequence,
          revision: 0,
          retainedPayloadBytes: 0
        };
      }
      if (!metadataMatches(meta, pins) || meta.initialSequence !== initialSequence) return { ok: false, reason: "event-store-trust-anchor-mismatch" };
      if (metadataWasMissing) {
        // Metadata loss must never make the store look empty when any event or
        // receipt rows remain. Check both namespaces before reusing sequence
        // keys; otherwise a missing first row could hide later orphaned rows.
        const orphanedEvents = await txn.list({ prefix: EVENT_KEY_PREFIX, limit: 1 });
        const orphanedReceipts = await txn.list({ prefix: BATCH_RECEIPT_PREFIX, limit: 1 });
        if (orphanedEvents.size > 0 || orphanedReceipts.size > 0) {
          return { ok: false, reason: "event-store-metadata-missing" };
        }
      }

      const receiptKey = BATCH_RECEIPT_PREFIX + batchId;
      const priorReceipt = await txn.get(receiptKey);
      if (priorReceipt !== undefined) {
        if (metadataWasMissing) return { ok: false, reason: "event-store-metadata-missing" };
        if (!validBatchReceipt(priorReceipt, batchId, safeInput.length) ||
            priorReceipt.canonicalInput !== canonicalInput) {
          return { ok: false, reason: "event-store-batch-id-conflict" };
        }
        if (priorReceipt.sequenceStart < meta.initialSequence ||
            priorReceipt.sequenceEnd >= meta.nextSequence) {
          return { ok: false, reason: "event-store-replay-record-unavailable" };
        }
        const assignedEvents = [];
        for (let i = 0; i < safeInput.length; i++) {
          const sequence = priorReceipt.sequenceStart + i;
          const record = await txn.get(eventKey(sequence));
          if (!validStoredRecord(record, sequence)) {
            return { ok: false, reason: "event-store-replay-record-unavailable" };
          }
          if (record.batchId !== batchId) {
            return { ok: false, reason: "event-store-replay-record-mismatch" };
          }
          if (record.canonicalInputEvent !== canonicalJson(safeInput[i])) {
            return { ok: false, reason: "event-store-replay-record-mismatch" };
          }
          assignedEvents.push(record.event);
        }
        return {
          ok: true, duplicate: true, acceptedCount: assignedEvents.length,
          sequenceStart: priorReceipt.sequenceStart, sequenceEnd: priorReceipt.sequenceEnd,
          nextSequence: meta.nextSequence, revision: meta.revision, events: assignedEvents
        };
      }

      const sequenceStart = meta.nextSequence;
      const sequenceEnd = sequenceStart + safeInput.length - 1;
      if (meta.nextSequence - meta.initialSequence + safeInput.length > MAX_RETAINED_EVENTS) {
        return { ok: false, reason: "event-store-retention-cap-reached" };
      }
      if (meta.revision >= Number.MAX_SAFE_INTEGER - 1 || sequenceEnd >= Number.MAX_SAFE_INTEGER - 1) {
        return { ok: false, reason: "event-store-counter-exhausted" };
      }
      // Append-only means sequence keys must never be overwritten, even
      // if metadata was restored or corrupted to point at an occupied key.
      for (let sequence = sequenceStart; sequence <= sequenceEnd; sequence++) {
        if (await txn.get(eventKey(sequence)) !== undefined) {
          return { ok: false, reason: "event-store-sequence-key-already-exists" };
        }
      }
      const assignedEvents = safeInput.map((event, index) => ({
        ...event, sequence: sequenceStart + index
      }));
      const storedEventBytes = assignedEvents.map((event, index) => ({
        canonicalEvent: canonicalJson(event),
        canonicalInputEvent: canonicalJson(safeInput[index])
      }));
      const batchPayloadBytes = Buffer.byteLength(canonicalInput, "utf8") +
        storedEventBytes.reduce((total, record) =>
          total + Buffer.byteLength(record.canonicalEvent, "utf8") +
            Buffer.byteLength(record.canonicalInputEvent, "utf8"), 0);
      if (!Number.isSafeInteger(batchPayloadBytes) ||
          meta.retainedPayloadBytes + batchPayloadBytes > MAX_RETAINED_PAYLOAD_BYTES) {
        return { ok: false, reason: "event-store-retained-payload-cap-reached" };
      }
      for (let i = 0; i < assignedEvents.length; i++) {
        const event = assignedEvents[i];
        await txn.put(eventKey(sequenceStart + i), {
          schema: EVENT_SCHEMA,
          sequence: sequenceStart + i,
          batchId,
          canonicalEvent: storedEventBytes[i].canonicalEvent,
          canonicalInputEvent: storedEventBytes[i].canonicalInputEvent,
          event
        });
      }
      const next = {
        ...meta,
        nextSequence: sequenceEnd + 1,
        revision: meta.revision + 1,
        retainedPayloadBytes: meta.retainedPayloadBytes + batchPayloadBytes
      };
      await txn.put(META_KEY, next);
      await txn.put(receiptKey, {
        schema: "solana-historical-capture-batch-receipt/v1",
        batchId,
        canonicalInput,
        sequenceStart,
        sequenceEnd
      });
      return {
        ok: true, duplicate: false, acceptedCount: assignedEvents.length,
        sequenceStart, sequenceEnd, nextSequence: next.nextSequence,
        revision: next.revision, events: assignedEvents
      };
    });
    return Object.freeze({
      schema: STORE_SCHEMA,
      status: result.ok ? "stored" : "rejected",
      ...result,
      providerEventCompletenessVerified: false,
      verified: false
    });
  } catch {
    return Object.freeze({
      schema: STORE_SCHEMA,
      status: "unavailable",
      ok: false,
      reason: "event-store-transaction-failed",
      providerEventCompletenessVerified: false,
      verified: false
    });
  }
}

export async function readHistoricalCaptureEventBatch(storage, sequenceStart, sequenceEnd, pins, initialSequence) {
  try {
    if (!Number.isSafeInteger(sequenceStart) || sequenceStart < 0 ||
        !Number.isSafeInteger(sequenceEnd) || sequenceEnd < sequenceStart ||
        sequenceEnd - sequenceStart + 1 > MAX_EVENTS ||
        !Number.isSafeInteger(initialSequence) || initialSequence < 0) {
      return Object.freeze({ ok: false, reason: "event-store-range-invalid" });
    }
    const events = await storage.transaction(async txn => {
      const meta = await txn.get(META_KEY);
      if (!metadataMatches(meta, pins) || meta.initialSequence !== initialSequence || sequenceStart < 0 || sequenceEnd >= meta.nextSequence) return null;
      const records = [];
      const verifiedBatches = new Set();
      for (let sequence = sequenceStart; sequence <= sequenceEnd; sequence++) {
        const record = await txn.get(eventKey(sequence));
        if (!validStoredRecord(record, sequence)) return null;
        if (!verifiedBatches.has(record.batchId)) {
          const receipt = await txn.get(BATCH_RECEIPT_PREFIX + record.batchId);
          if (!validBatchReceipt(receipt, record.batchId) ||
              receipt.sequenceStart < meta.initialSequence ||
              receipt.sequenceEnd >= meta.nextSequence ||
              sequence < receipt.sequenceStart || sequence > receipt.sequenceEnd) return null;
          const canonicalInputEvents = [];
          for (let batchSequence = receipt.sequenceStart;
               batchSequence <= receipt.sequenceEnd; batchSequence++) {
            const batchRecord = await txn.get(eventKey(batchSequence));
            if (!validStoredRecord(batchRecord, batchSequence) ||
                batchRecord.batchId !== record.batchId) return null;
            const { sequence: storedSequence, ...inputEvent } = batchRecord.event;
            if (storedSequence !== batchSequence ||
                canonicalJson(snapshotJson(inputEvent)) !== batchRecord.canonicalInputEvent) return null;
            canonicalInputEvents.push(inputEvent);
          }
          if (canonicalJson(canonicalInputEvents) !== receipt.canonicalInput) return null;
          verifiedBatches.add(record.batchId);
        }
        records.push(record.event);
      }
      return records;
    });
    return events
      ? Object.freeze({ ok: true, events, eventCount: events.length, providerEventCompletenessVerified: false, verified: false })
      : Object.freeze({ ok: false, reason: "event-store-range-missing-or-untrusted" });
  } catch {
    return Object.freeze({ ok: false, reason: "event-store-read-failed" });
  }
}
