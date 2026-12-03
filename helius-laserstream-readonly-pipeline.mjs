import { createLaserstreamReadOnlyAdapter } from "./helius-laserstream-readonly-adapter.mjs";
import { normalizeHeliusLaserstreamV2Update } from "./helius-laserstream-event-normalizer.mjs";
import { prepareHeliusLaserstreamReconnect } from "./helius-laserstream-reconnect-policy.mjs";

const MAX_PIPELINE_DATA_NODES = 100_000;
const MAX_PIPELINE_DATA_BYTES = 16 * 1024 * 1024;

function cloneFrozenPlainData(value, ancestors = new WeakSet(), depth = 0, budget = { nodes: 0, bytes: 0 }) {
  budget.nodes += 1;
  if (budget.nodes > MAX_PIPELINE_DATA_NODES) {
    throw new TypeError("pipeline config and request exceed the aggregate node limit");
  }
  if (typeof value === "string") {
    budget.bytes += Buffer.byteLength(value, "utf8");
    if (budget.bytes > MAX_PIPELINE_DATA_BYTES) {
      throw new TypeError("pipeline config and request exceed the aggregate byte limit");
    }
    return value;
  }
  if (depth > 32) {
    throw new TypeError("pipeline config and request nesting exceeds the supported depth");
  }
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
  const keys = Reflect.ownKeys(value);
  if (keys.length > 4_096) {
    throw new TypeError("pipeline config and request object has too many keys");
  }
  ancestors.add(value);
  const copy = isArray ? [] : {};
  for (const key of keys) {
    if (isArray && key === "length") continue;
    if (typeof key !== "string") {
      throw new TypeError("pipeline config and request cannot contain symbol keys");
    }
    budget.bytes += Buffer.byteLength(key, "utf8");
    if (budget.bytes > MAX_PIPELINE_DATA_BYTES) {
      throw new TypeError("pipeline config and request exceed the aggregate byte limit");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      throw new TypeError("pipeline config and request cannot contain accessors or hidden properties");
    }
    Object.defineProperty(copy, key, {
      value: cloneFrozenPlainData(descriptor.value, ancestors, depth + 1, budget),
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
  onFault,
  slotProgressTimeoutMs = 60_000,
  slotProgressCheckIntervalMs = 1_000,
  now = () => Date.now(),
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval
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
  if (!Number.isSafeInteger(slotProgressTimeoutMs) || slotProgressTimeoutMs < 1_000 ||
      slotProgressTimeoutMs > 24 * 60 * 60 * 1_000 ||
      !Number.isSafeInteger(slotProgressCheckIntervalMs) || slotProgressCheckIntervalMs < 100 ||
      slotProgressCheckIntervalMs > slotProgressTimeoutMs ||
      typeof now !== "function" || typeof setIntervalFn !== "function" ||
      typeof clearIntervalFn !== "function") {
    throw new RangeError("slot-progress watchdog settings are invalid");
  }

  // Snapshot caller-controlled transport settings before any asynchronous boundary.
  // Replay-info RPC latency must not permit subscription filters or credentials to change.
  const snapshotBudget = { nodes: 0, bytes: 0 };
  const safeConfig = cloneFrozenPlainData(config, new WeakSet(), 0, snapshotBudget);
  const safeBaseRequest = cloneFrozenPlainData(request, new WeakSet(), 0, snapshotBudget);

  let adapter = null;
  let started = false;
  let stopped = false;
  let faulted = false;
  let firstFault = null;
  let replayDecision = null;
  let watchdogTimer = null;
  let lastProgressAt = null;
  let lastProgressSlot = null;
  let watchdogTimedOut = false;

  function clearWatchdog() {
    if (watchdogTimer !== null) {
      clearIntervalFn(watchdogTimer);
      watchdogTimer = null;
    }
  }

  function latchFault(code) {
    if (!faulted) {
      faulted = true;
      firstFault = code;
    }
  }

  function assertNotStopped() {
    if (stopped) throw new Error("pipeline start cancelled by stop request");
  }

  function handleAdapterFault(fault) {
    clearWatchdog();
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

  async function handleSlotProgressTimeout() {
    if (faulted || stopped || !started || watchdogTimedOut) return;
    watchdogTimedOut = true;
    latchFault("slot-progress-timeout");
    clearWatchdog();
    const fault = Object.freeze({
      code: "slot-progress-timeout",
      lastFinalizedSlot: lastProgressSlot,
      timeoutMs: slotProgressTimeoutMs,
      providerEventCompletenessVerified: false,
      historicalAccountStateVerified: false,
      verified: false
    });
    const stoppingAdapter = adapter ? adapter.stop() : Promise.resolve();
    const reporting = handleAdapterFault(fault);
    await Promise.allSettled([stoppingAdapter, reporting]);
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
        slotProgressWatchdog: Object.freeze({
          enabled: true,
          timedOut: watchdogTimedOut,
          timeoutMs: slotProgressTimeoutMs,
          lastFinalizedSlot: lastProgressSlot,
          ageMs: lastProgressAt === null ? null : Math.max(0, now() - lastProgressAt)
        }),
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
        assertNotStopped();
        const checkpoint = collector.status.checkpoint;
        if (!checkpoint) throw new Error("durable checkpoint is unavailable");

        // Fetch a fresh endpoint retention lower bound immediately before
        // subscription. A missing or malformed response is fail-closed.
        const replayInfo = await getReplayInfo();
        assertNotStopped();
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
            const committed = await collector.ingest(observation);
            // Only a newly committed, advancing finalized slot refreshes the
            // watchdog. Account/transaction traffic and replay duplicates do not.
            if (observation.eventKind === "slot" && observation.finalized &&
                committed.checkpoint.lastFinalizedSlot > (lastProgressSlot ?? -1)) {
              lastProgressSlot = committed.checkpoint.lastFinalizedSlot;
              lastProgressAt = now();
            }
          },
          onFault: handleAdapterFault
        });
        await adapter.start();
        assertNotStopped();
        started = true;
        lastProgressSlot = collector.status.checkpoint.lastFinalizedSlot;
        lastProgressAt ??= now();
        watchdogTimer = setIntervalFn(() => {
          if (lastProgressAt !== null && now() - lastProgressAt >= slotProgressTimeoutMs) {
            return handleSlotProgressTimeout();
          }
          return undefined;
        }, slotProgressCheckIntervalMs);
        // This is a process-local safety timer, not a reason to keep an
        // otherwise idle CLI/test process alive.
        watchdogTimer?.unref?.();
        return this.status;
      } catch (error) {
        // A caller-requested stop during an awaited startup phase is a normal
        // cancellation, not a provider or trust-boundary fault. The checks
        // after each await prevent a late replay response from opening a stream.
        if (!stopped) latchFault(firstFault ?? "pipeline-start-failed");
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
      clearWatchdog();
      if (adapter) await adapter.stop();
      await collector.stop();
      return this.status;
    }
  });
}
