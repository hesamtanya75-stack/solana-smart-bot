const MAX_PENDING_DEFAULT = 1024;
const EVENT_KINDS = Object.freeze(["account", "transaction", "slot"]);

function isPlainRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function snapshotData(value, ancestors = new WeakSet(), depth = 0) {
  if (value === null || typeof value === "string" || typeof value === "boolean" ||
      (typeof value === "number" && Number.isSafeInteger(value))) return value;
  if (depth > 24 || !value || typeof value !== "object" || ancestors.has(value)) {
    throw new TypeError("collector observation must be bounded acyclic plain data");
  }
  const array = Array.isArray(value);
  if (!array && !isPlainRecord(value)) throw new TypeError("collector observation contains a non-plain object");
  ancestors.add(value);
  const keys = Reflect.ownKeys(value);
  if (keys.length > 4096 || keys.some(key => typeof key !== "string")) {
    throw new TypeError("collector observation has unsupported keys");
  }
  if (array) {
    const length = Object.getOwnPropertyDescriptor(value, "length")?.value;
    if (!Number.isSafeInteger(length) || length < 0 || length > 100_000 || keys.length !== length + 1) {
      throw new TypeError("collector observation arrays must be dense and bounded");
    }
    const output = [];
    for (let i = 0; i < length; i++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
        throw new TypeError("collector observation arrays cannot contain holes or accessors");
      }
      output.push(snapshotData(descriptor.value, ancestors, depth + 1));
    }
    ancestors.delete(value);
    return Object.freeze(output);
  }
  const output = Object.create(null);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      throw new TypeError("collector observation cannot contain accessors or hidden fields");
    }
    output[key] = snapshotData(descriptor.value, ancestors, depth + 1);
  }
  ancestors.delete(value);
  return Object.freeze(output);
}

function validateObservation(input, expectedEpoch) {
  const event = snapshotData(input);
  if (!isPlainRecord(event) ||
      !EVENT_KINDS.includes(event.eventKind) ||
      event.streamEpoch !== expectedEpoch ||
      !isPlainRecord(event.sourceIdentity) ||
      typeof event.sourceIdentity.scheme !== "string" ||
      !/^[a-z][a-z0-9._-]{0,63}$/.test(event.sourceIdentity.scheme) ||
      typeof event.sourceIdentity.key !== "string" ||
      event.sourceIdentity.key.length < 1 || event.sourceIdentity.key.length > 512 ||
      !Number.isSafeInteger(event.slot) || event.slot < 1 ||
      !isPlainRecord(event.payload)) {
    throw new TypeError("collector observation identity, epoch, slot, kind, or payload is invalid");
  }
  if (event.eventKind === "slot" &&
      (typeof event.finalized !== "boolean" ||
       (event.finalized && (!Number.isSafeInteger(event.parentSlot) ||
        event.parentSlot < 0 || event.parentSlot >= event.slot)))) {
    throw new TypeError("slot observation requires explicit finalized and valid parentSlot fields");
  }
  if (event.eventKind !== "slot" &&
      (Object.hasOwn(event, "finalized") || Object.hasOwn(event, "parentSlot"))) {
    throw new TypeError("only slot observations may carry finalized or parentSlot");
  }
  return event;
}

function validCheckpoint(checkpoint, streamEpoch) {
  return isPlainRecord(checkpoint) &&
    checkpoint.streamEpoch === streamEpoch &&
    Number.isSafeInteger(checkpoint.lastFinalizedSlot) &&
    checkpoint.lastFinalizedSlot >= 0;
}

/**
 * Read-only collector core. Source identity is supplied by a separately
 * reviewed provider normalizer; this module never invents event IDs.
 *
 * Store contract:
 * - loadCheckpoint() returns a durable checkpoint or null.
 * - commitObservation({ observation, expectedCheckpoint, nextCheckpoint })
 *   atomically checks source identity before continuity/CAS, then compares
 *   the expected checkpoint, validates finalized parent continuity, appends
 *   the observation, and advances the checkpoint.
 * - It returns { inserted, checkpoint }. Replays with identical identity and
 *   bytes return inserted=false without re-applying an old parent transition;
 *   identity collisions with different bytes must reject. A failed transaction
 *   must change neither events nor cursor.
 */
export function createReadOnlyGeyserCollector({
  store,
  streamEpoch,
  onQuarantine,
  maxPending = MAX_PENDING_DEFAULT
}) {
  if (!store || typeof store.loadCheckpoint !== "function" ||
      typeof store.commitObservation !== "function") {
    throw new TypeError("collector requires a durable transactional store");
  }
  if (typeof streamEpoch !== "string" || streamEpoch.length < 1 || streamEpoch.length > 128) {
    throw new TypeError("collector requires a pinned stream epoch");
  }
  if (onQuarantine !== undefined && typeof onQuarantine !== "function") {
    throw new TypeError("onQuarantine must be a function");
  }
  if (!Number.isSafeInteger(maxPending) || maxPending < 1 || maxPending > 100_000) {
    throw new RangeError("maxPending is outside the supported range");
  }

  let checkpoint = null;
  let started = false;
  let stopped = false;
  let faulted = false;
  let pending = 0;
  let chain = Promise.resolve();
  let firstFault = null;

  function quarantine(code) {
    if (faulted) return;
    faulted = true;
    firstFault = code;
    try {
      const result = onQuarantine?.(Object.freeze({
        code,
        providerEventCompletenessVerified: false,
        historicalAccountStateVerified: false,
        verified: false
      }));
      if (result && typeof result.then === "function") result.catch(() => {});
    } catch {
      // Quarantine reporting cannot restore trust or mask the original fault.
    }
  }

  return Object.freeze({
    get status() {
      return Object.freeze({
        started, stopped, faulted, firstFault, pending,
        checkpoint: checkpoint ? Object.freeze({ ...checkpoint }) : null,
        providerEventCompletenessVerified: false,
        historicalAccountStateVerified: false,
        verified: false
      });
    },

    async start() {
      if (started || stopped) throw new Error("collector can only be started once");
      started = true;
      try {
        const loaded = await store.loadCheckpoint();
        if (!validCheckpoint(loaded, streamEpoch)) {
          quarantine("missing-or-mismatched-durable-checkpoint");
          throw new Error("collector requires a durable checkpoint pinned to this stream epoch");
        }
        checkpoint = Object.freeze({
          streamEpoch: loaded.streamEpoch,
          lastFinalizedSlot: loaded.lastFinalizedSlot
        });
        return this.status;
      } catch (error) {
        quarantine("durable-checkpoint-load-failed");
        throw error;
      }
    },

    ingest(input) {
      if (!started || stopped || faulted) return Promise.reject(new Error("collector is not accepting observations"));
      pending += 1;
      if (pending > maxPending) {
        pending -= 1;
        quarantine("collector-backpressure-limit-exceeded");
        return Promise.reject(new Error("collector backpressure limit exceeded"));
      }
      // Snapshot caller-owned data synchronously, before queuing behind prior
      // writes. Otherwise the caller could mutate an accepted event before this
      // chain callback runs and change the bytes that become durable.
      let observation;
      try {
        observation = validateObservation(input, streamEpoch);
      } catch (error) {
        pending -= 1;
        quarantine("collector-ingestion-failed");
        return Promise.reject(error);
      }

      const task = chain.then(async () => {
        // Work accepted before stop() must drain; stop() blocks only new calls.
        const expectedCheckpoint = checkpoint;
        let nextCheckpoint = expectedCheckpoint;
        if (observation.eventKind === "slot" && observation.finalized) {
          nextCheckpoint = Object.freeze({
            streamEpoch,
            lastFinalizedSlot: observation.slot
          });
        }
        let result;
        try {
          result = await store.commitObservation({
            observation,
            expectedCheckpoint,
            nextCheckpoint,
            expectedParentSlot: observation.eventKind === "slot" && observation.finalized
              ? observation.parentSlot
              : null
          });
        } catch (error) {
          if (observation.eventKind === "slot" && observation.finalized) {
            quarantine("finalized-slot-parent-discontinuity-or-identity-conflict");
          }
          throw error;
        }
        if (!isPlainRecord(result) || typeof result.inserted !== "boolean" ||
            !validCheckpoint(result.checkpoint, streamEpoch)) {
          quarantine("durable-store-returned-invalid-commit-result");
          throw new Error("durable store returned an invalid commit result");
        }
        // The store owns replay idempotency and the atomic event+checkpoint
        // transaction. Its returned checkpoint is authoritative.
        checkpoint = Object.freeze({
          streamEpoch: result.checkpoint.streamEpoch,
          lastFinalizedSlot: result.checkpoint.lastFinalizedSlot
        });
        const expectedReturnedSlot = result.inserted
          ? nextCheckpoint.lastFinalizedSlot
          : expectedCheckpoint.lastFinalizedSlot;
        if (checkpoint.lastFinalizedSlot !== expectedReturnedSlot) {
          quarantine("durable-checkpoint-regressed-or-jumped");
          throw new Error("durable checkpoint moved outside the requested transition");
        }
        return Object.freeze({
          inserted: result.inserted,
          duplicate: !result.inserted,
          sourceIdentity: observation.sourceIdentity,
          checkpoint,
          providerEventCompletenessVerified: false,
          historicalAccountStateVerified: false,
          verified: false
        });
      }).catch(error => {
        if (!faulted) quarantine("collector-ingestion-failed");
        throw error;
      }).finally(() => {
        pending -= 1;
      });
      chain = task.catch(() => {});
      return task;
    },

    async drain() {
      await chain;
      return this.status;
    },

    async stop() {
      stopped = true;
      await chain;
      return this.status;
    }
  });
}
