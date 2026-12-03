import { createLaserstreamReadOnlyAdapter } from "./helius-laserstream-readonly-adapter.mjs";
import { normalizeHeliusLaserstreamV2Update } from "./helius-laserstream-event-normalizer.mjs";
import { prepareHeliusLaserstreamReconnect } from "./helius-laserstream-reconnect-policy.mjs";

function cloneFrozenPlainData(value, ancestors = new WeakSet()) {
  if (value === null || value === undefined ||
      typeof value === "string" || typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))) {
    return value;
  }
  if (typeof value !== "object" || ancestors.has(value)) {
    throw new TypeError("pipeline config and request must contain acyclic plain data only");
  }
  const isArray = Array.isArray(value);
  if (!isArray) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("pipeline config and request must contain only plain objects and arrays");
    }
  }
  if (isArray) {
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
    const length = lengthDescriptor?.value;
    if (!lengthDescriptor || !Number.isSafeInteger(length) || length < 0 || length > 100_000) {
      throw new TypeError("pipeline request array length is invalid");
    }
    for (let index = 0; index < length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
        throw new TypeError("pipeline request arrays must be dense plain data");
      }
    }
  }
  ancestors.add(value);
  const copy = isArray ? [] : {};
  for (const key of Reflect.ownKeys(value)) {
    if (isArray && key === "length") continue;
    if (typeof key !== "string") {
      throw new TypeError("pipeline config and request cannot contain symbol keys");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      throw new TypeError("pipeline config and request cannot contain accessors or hidden properties");
    }
    Object.defineProperty(copy, key, {
      value: cloneFrozenPlainData(descriptor.value, ancestors),
      enumerable: true,
      configurable: false,
      writable: false
    });
  }
  ancestors.delete(value);
  return Object.freeze(copy);
}

function snapshotRequestWithReplaySlot(request, fromSlot) {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new TypeError("subscription request must be a plain data object");
  }
  const prototype = Object.getPrototypeOf(request);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("subscription request must be a plain data object");
  }
  const output = Object.create(null);
  for (const key of Reflect.ownKeys(request)) {
    if (typeof key !== "string") throw new TypeError("subscription request cannot contain symbol keys");
    const descriptor = Object.getOwnPropertyDescriptor(request, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      throw new TypeError("subscription request cannot contain accessors or hidden properties");
    }
    if (key !== "fromSlot") {
      Object.defineProperty(output, key, {
        value: descriptor.value, enumerable: true, writable: false, configurable: false
      });
    }
  }
  Object.defineProperty(output, "fromSlot", {
    value: fromSlot, enumerable: true, writable: false, configurable: false
  });
  return Object.freeze(output);
}

function readReplayLowerBound(info) {
  if (!info || typeof info !== "object" || Array.isArray(info)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(info, "firstAvailable");
  return descriptor && descriptor.enumerable && "value" in descriptor
    ? descriptor.value
    : undefined;
}

/**
 * Compose the injected SDK transport, pinned v2.0.0 normalizer, replay
 * retention gate, and durable read-only collector. Replay metadata is fetched
 * before each subscription attempt; the request is resumed from the durable
 * checkpoint only when the provider lower bound still covers it.
 *
 * getReplayInfo is an injected unary-RPC boundary. It must return the fresh
 * subscribeReplayInfo() response shape { firstAvailable }. This module never
 * imports the SDK or opens a connection on import.
 */
export function createHeliusLaserstreamReadOnlyPipeline({
  subscribe,
  getReplayInfo,
  config,
  request,
  collector,
  streamEpoch,
  reconnectAttempt = 1,
  maxReconnectAttempts = 3,
  onFault
}) {
  if (typeof getReplayInfo !== "function") {
    throw new TypeError("pipeline requires an injected replay-info provider");
  }
  if (!collector || typeof collector.start !== "function" ||
      typeof collector.ingest !== "function" ||
      typeof collector.drain !== "function" ||
      typeof collector.stop !== "function") {
    throw new TypeError("pipeline requires a read-only collector");
  }
  if (typeof streamEpoch !== "string" || streamEpoch.length < 1 || streamEpoch.length > 128) {
    throw new TypeError("pipeline requires a pinned stream epoch");
  }
  if (onFault !== undefined && typeof onFault !== "function") {
    throw new TypeError("onFault must be a function");
  }

  // Snapshot caller-controlled transport settings before any asynchronous boundary.\n  // Replay-info RPC latency must not permit subscription filters or credentials to change.\n  const safeConfig = cloneFrozenPlainData(config);\n  const safeBaseRequest = cloneFrozenPlainData(request);\n\n  let adapter = null;\n  let started = false;
  let stopped = false;
  let faulted = false;
  let firstFault = null;
  let replayDecision = null;

  function latchFault(code) {
    if (!faulted) {
      faulted = true;
      firstFault = code;
    }
  }

  function handleAdapterFault(fault) {
    latchFault(fault.code);
    // A transport/normalization/collector failure closes ingestion. Drain
    // any observations already accepted by the collector before returning.
    const stopping = collector.stop();
    try {
      const result = onFault?.(fault);
      if (result && typeof result.then === "function") {
        return Promise.all([stopping, result]).then(() => undefined);
      }
    } catch {
      // Reporting cannot restore trust or suppress the original fault.
    }
    return stopping;
  }

  return Object.freeze({
    get status() {
      return Object.freeze({
        started,
        stopped,
        faulted,
        firstFault,
        replay: replayDecision,
        adapter: adapter?.status ?? null,
        collector: collector.status,
        providerEventCompletenessVerified: false,
        historicalAccountStateVerified: false,
        verified: false
      });
    },

    async start() {
      if (started || stopped) throw new Error("pipeline can only be started once");
      try {
        await collector.start();
        const checkpoint = collector.status.checkpoint;
        if (!checkpoint) throw new Error("durable checkpoint is unavailable");

        // Fetch a fresh endpoint retention lower bound immediately before
        // subscription. A missing or malformed response is fail-closed.
        const replayInfo = await getReplayInfo();
        const firstAvailable = readReplayLowerBound(replayInfo);
        replayDecision = prepareHeliusLaserstreamReconnect({
          checkpoint,
          previousStreamEpoch: streamEpoch,
          nextStreamEpoch: streamEpoch,
          firstAvailable,
          attempt: reconnectAttempt,
          maxAttempts: maxReconnectAttempts
        });
        if (!replayDecision.accepted) {
          latchFault("replay-gate:" + replayDecision.reason);
          await collector.stop();
          throw new Error("LaserStream replay gate rejected subscription: " + replayDecision.reason);
        }

        // LaserStream v2.0.0 SubscribeRequest.fromSlot is a number. The
        // decision policy bounds it to a safe integer and never clamps over
        // an unavailable interval.
        const safeRequest = snapshotRequestWithReplaySlot(safeBaseRequest, replayDecision.fromSlot);
        adapter = createLaserstreamReadOnlyAdapter({
          subscribe,
          config: safeConfig,
          request: safeRequest,
          onEvent: async event => {
            const observation = normalizeHeliusLaserstreamV2Update(event.raw, { streamEpoch });
            await collector.ingest(observation);
          },
          onFault: handleAdapterFault
        });
        await adapter.start();
        started = true;
        return this.status;
      } catch (error) {
        latchFault(firstFault ?? "pipeline-start-failed");
        await collector.stop();
        throw error;
      }
    },

    async drain() {
      if (adapter) await adapter.drain();
      await collector.drain();
      return this.status;
    },

    async stop() {
      stopped = true;
      if (adapter) await adapter.stop();
      await collector.stop();
      return this.status;
    }
  });
}
