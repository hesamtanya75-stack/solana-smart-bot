const REQUIRED_STREAMS = Object.freeze(["accounts", "transactions", "slots"]);
const DEFAULT_MAX_PENDING = 1024;
const MAX_NOTIFICATION_NODES = 100_000;
const MAX_NOTIFICATION_BYTES = 16 * 1024 * 1024;
const MAX_REQUEST_NODES = 100_000;
const MAX_REQUEST_BYTES = 16 * 1024 * 1024;
const FINALIZED_COMMITMENT = 2;
const KNOWN_UPDATE_VARIANTS = Object.freeze(["account", "transaction", "slot", "transactionStatus", "block", "ping", "pong", "blockMeta", "entry", "blockFooter", "entryUpdateParent", "dataBytes", "accountDataSlice"]);
const KNOWN_UPDATE_METADATA = Object.freeze(["filters", "createdAt"]);

function isRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasOwnData(value, key) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return Boolean(descriptor && "value" in descriptor && descriptor.enumerable);
}

function validateConfig(config) {
  if (!isRecord(config)) {
    throw new TypeError("LaserStream config must be a plain data object");
  }
  // Read only own enumerable data descriptors. Never invoke caller getters or
  // trust Proxy get-traps to validate values different from the snapshot.
  const descriptors = Object.fromEntries(
    ["apiKey", "endpoint", "replay", "intraSlotUpdates"].map(key => [
      key, Object.getOwnPropertyDescriptor(config, key)
    ])
  );
  if (Object.values(descriptors).some(descriptor =>
        !descriptor || !descriptor.enumerable || !("value" in descriptor)) ||
      typeof descriptors.apiKey.value !== "string" ||
      descriptors.apiKey.value.trim().length === 0 ||
      typeof descriptors.endpoint.value !== "string" ||
      descriptors.endpoint.value.length > 512 ||
      descriptors.replay.value !== true ||
      descriptors.intraSlotUpdates.value !== true) {
    throw new TypeError("LaserStream API key, endpoint, replay, and intra-slot updates are required");
  }
  const apiKey = descriptors.apiKey.value;
  const endpointValue = descriptors.endpoint.value;
  let endpoint;
  try {
    endpoint = new URL(endpointValue);
  } catch {
    throw new TypeError("LaserStream endpoint must be a valid HTTPS URL");
  }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash ||
      endpoint.pathname !== "/" || endpoint.port !== "" ||
      !endpoint.hostname.startsWith("laserstream-devnet-") ||
      !endpoint.hostname.endsWith(".helius-rpc.com") ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(
        endpoint.hostname.slice("laserstream-devnet-".length, -".helius-rpc.com".length)
      )) {
    throw new TypeError("LaserStream endpoint must be HTTPS without embedded credentials or query data");
  }
  return Object.freeze({
    apiKey,
    endpoint: endpoint.toString().replace(/\/$/, ""),
    replay: true,
    intraSlotUpdates: true
  });
}

function cloneFrozenData(value, ancestors = new WeakSet(), depth = 0, budget = { nodes: 0, bytes: 0 }) {
  budget.nodes += 1;
  if (budget.nodes > MAX_REQUEST_NODES) {
    throw new TypeError("subscription request exceeds the aggregate node limit");
  }
  if (typeof value === "string") {
    budget.bytes += Buffer.byteLength(value, "utf8");
    if (budget.bytes > MAX_REQUEST_BYTES) {
      throw new TypeError("subscription request exceeds the aggregate byte limit");
    }
    return value;
  }
  if (value === null || value === undefined || typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))) {
    return value;
  }
  if (depth > 32) {
    throw new TypeError("subscription request nesting exceeds the supported depth");
  }
  if (typeof value !== "object" || ancestors.has(value)) {
    throw new TypeError("subscription request must contain bounded acyclic plain data only");
  }
  const isArray = Array.isArray(value);
  if (!isArray && !isRecord(value)) {
    throw new TypeError("subscription request must contain only plain objects and arrays");
  }
  if (isArray) {
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
    const length = lengthDescriptor?.value;
    if (!lengthDescriptor || !Number.isSafeInteger(length) || length < 0 || length > 100_000) {
      throw new TypeError("subscription request array length is invalid");
    }
    for (let index = 0; index < length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
        throw new TypeError("subscription request arrays must be dense plain data");
      }
    }
  }
  const keys = Reflect.ownKeys(value);
  if (keys.length > 4096) {
    throw new TypeError("subscription request object has too many keys");
  }
  ancestors.add(value);
  const copy = isArray ? [] : {};
  for (const key of keys) {
    if (isArray && key === "length") continue;
    if (typeof key !== "string") {
      throw new TypeError("subscription request cannot contain symbol keys");
    }
    budget.bytes += Buffer.byteLength(key, "utf8");
    if (budget.bytes > MAX_REQUEST_BYTES) {
      throw new TypeError("subscription request exceeds the aggregate byte limit");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      throw new TypeError("subscription request cannot contain accessors or hidden properties");
    }
    Object.defineProperty(copy, key, {
      value: cloneFrozenData(descriptor.value, ancestors, depth + 1, budget),
      enumerable: true,
      configurable: false,
      writable: false
    });
  }
  ancestors.delete(value);
  return Object.freeze(copy);
}

function snapshotNotification(value, ancestors = new WeakSet(), depth = 0, budget = { nodes: 0, bytes: 0 }) {
  budget.nodes += 1;
  if (budget.nodes > MAX_NOTIFICATION_NODES) {
    throw new TypeError("notification exceeds the aggregate node limit");
  }
  if (typeof value === "string") {
    budget.bytes += Buffer.byteLength(value, "utf8");
    if (budget.bytes > MAX_NOTIFICATION_BYTES) {
      throw new TypeError("notification exceeds the aggregate byte limit");
    }
    return value;
  }
  if (value === null || value === undefined || typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))) {
    return value;
  }
  // Protobuf byte fields are Uint8Array/Buffer values. Copy them synchronously
  // at the SDK callback boundary so later SDK buffer reuse cannot alter queued
  // notifications. The copied bytes are intentionally not frozen; consumers
  // receive an owned snapshot rather than provider-owned memory.
  if (value instanceof Uint8Array) {
    budget.bytes += value.byteLength;
    if (budget.bytes > MAX_NOTIFICATION_BYTES) {
      throw new TypeError("notification exceeds the aggregate byte limit");
    }
    return Uint8Array.from(value);
  }
  if (typeof value !== "object" || depth > 32 || ancestors.has(value)) {
    throw new TypeError("notification must contain bounded acyclic plain data");
  }
  const isArray = Array.isArray(value);
  if (!isArray && !isRecord(value)) {
    throw new TypeError("notification must contain only plain objects, arrays, and byte arrays");
  }
  if (isArray) {
    const length = Object.getOwnPropertyDescriptor(value, "length")?.value;
    if (!Number.isSafeInteger(length) || length < 0 || length > 100_000) {
      throw new TypeError("notification array length is invalid");
    }
    for (let index = 0; index < length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
        throw new TypeError("notification arrays must be dense plain data");
      }
    }
  }
  const keys = Reflect.ownKeys(value);
  if (keys.length > 4096) throw new TypeError("notification has too many fields");
  ancestors.add(value);
  const copy = isArray ? [] : {};
  for (const key of keys) {
    if (isArray && key === "length") continue;
    if (typeof key !== "string") {
      throw new TypeError("notification cannot contain symbol keys");
    }
    budget.bytes += Buffer.byteLength(key, "utf8");
    if (budget.bytes > MAX_NOTIFICATION_BYTES) {
      throw new TypeError("notification exceeds the aggregate byte limit");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      throw new TypeError("notification cannot contain accessors or hidden properties");
    }
    Object.defineProperty(copy, key, {
      value: snapshotNotification(descriptor.value, ancestors, depth + 1, budget),
      enumerable: true,
      configurable: false,
      writable: false
    });
  }
  ancestors.delete(value);
  return Object.freeze(copy);
}

function validateFullTransactionCoverage(transactions) {
  // Full-block corroboration is meaningful only when the subscription does not
  // intentionally omit vote, failed, signature, or account-selected transactions.
  const allowedSelectors = new Set([
    "vote", "failed", "signature", "accountInclude", "accountExclude", "accountRequired"
  ]);
  for (const [filterName, filter] of Object.entries(transactions)) {
    if (!isRecord(filter)) {
      throw new TypeError("transaction filters must be plain objects for full-slot coverage");
    }
    for (const key of Object.keys(filter)) {
      if (!allowedSelectors.has(key)) {
        throw new TypeError("unknown transaction selector cannot be proven full-slot");
      }
      const value = filter[key];
      if (value === undefined) continue;
      if (key === "vote" || key === "failed") {
        throw new TypeError("vote and failed selectors must be unset for full-slot transaction coverage");
      }
      if (key === "signature") {
        if (typeof value !== "string" || value.length !== 0) {
          throw new TypeError("signature selector narrows full-slot transaction coverage");
        }
        continue;
      }
      if (!Array.isArray(value) || value.length !== 0) {
        throw new TypeError("account selectors must be empty for full-slot transaction coverage");
      }
    }
  }
}

function validateRequest(request) {
  // Snapshot first, then validate the exact immutable object passed to the SDK.
  // This prevents Proxy get-traps from presenting one value during validation
  // and a different descriptor value during cloning.
  const safeRequest = cloneFrozenData(request);
  if (!isRecord(safeRequest)) throw new TypeError("subscription request must be a plain object");
  for (const stream of REQUIRED_STREAMS) {
    if (!hasOwnData(safeRequest, stream) || !isRecord(safeRequest[stream]) ||
        Object.keys(safeRequest[stream]).length === 0) {
      throw new TypeError("account, transaction, and slot subscriptions are all required");
    }
  }
  validateFullTransactionCoverage(safeRequest.transactions);
  if (!hasOwnData(safeRequest, "commitment") || safeRequest.commitment !== FINALIZED_COMMITMENT) {
    throw new TypeError("LaserStream adapter requires FINALIZED commitment");
  }
  if (Object.hasOwn(safeRequest, "fromSlot") &&
      (!Number.isSafeInteger(safeRequest.fromSlot) || safeRequest.fromSlot < 0)) {
    throw new TypeError("LaserStream fromSlot must be a non-negative safe integer");
  }
  return safeRequest;
}

function classifyUpdate(update) {
  if (!isRecord(update)) return null;
  const keys = Reflect.ownKeys(update);
  if (keys.some(key => typeof key !== "string" ||
      (!KNOWN_UPDATE_VARIANTS.includes(key) && !KNOWN_UPDATE_METADATA.includes(key)))) {
    return null;
  }
  const kinds = KNOWN_UPDATE_VARIANTS.filter(key =>
    hasOwnData(update, key) && update[key] !== undefined && update[key] !== null
  );
  if (kinds.length !== 1 || !["account", "transaction", "slot"].includes(kinds[0])) return null;
  const payload = update[kinds[0]];
  if (!isRecord(payload)) return null;
  return kinds[0];
}

/**
 * Dependency-injected, read-only boundary around the Helius LaserStream SDK.
 * This module deliberately does not import the SDK, read process.env, persist
 * events, or make any network connection on import.
 */
export function createLaserstreamReadOnlyAdapter({
  subscribe,
  config,
  request,
  onEvent,
  onFault,
  maxPending = DEFAULT_MAX_PENDING
}) {
  if (typeof subscribe !== "function" || typeof onEvent !== "function") {
    throw new TypeError("subscribe and onEvent callbacks are required");
  }
  if (onFault !== undefined && typeof onFault !== "function") {
    throw new TypeError("onFault must be a function");
  }
  if (!Number.isSafeInteger(maxPending) || maxPending < 1 || maxPending > 100_000) {
    throw new RangeError("maxPending is outside the supported range");
  }

  const safeConfig = validateConfig(config);
  const safeRequest = validateRequest(request);
  let stream = null;
  let subscriptionPromise = null;
  let cancelIssued = false;
  let started = false;
  let stopped = false;
  let faulted = false;
  let cancellationFailed = false;
  let pending = 0;
  let deliveryChain = Promise.resolve();
  let firstFault = null;

  function cancelActiveStream() {
    if (stream && typeof stream.cancel === "function" && !cancelIssued) {
      cancelIssued = true;
      try {
        stream.cancel();
      } catch {
        cancellationFailed = true;
      }
    }
  }

  function markFault(code) {
    if (faulted) return;
    faulted = true;
    firstFault = code;
    // Stop consuming immediately after any trust-boundary fault. If the
    // subscription handshake is still pending, start() cancels its handle
    // as soon as it becomes available.
    cancelActiveStream();
    try {
      const result = onFault?.(Object.freeze({
        code,
        providerEventCompletenessVerified: false,
        historicalAccountStateVerified: false,
        verified: false
      }));
      if (result && typeof result.then === "function") {
        result.catch(() => {});
      }
    } catch {
      // Fault reporting must never restore trust or hide the original fault.
    }
  }

  return Object.freeze({
    get status() {
      return Object.freeze({
        started,
        stopped,
        faulted,
        cancellationFailed,
        firstFault,
        pending,
        providerEventCompletenessVerified: false,
        historicalAccountStateVerified: false,
        verified: false
      });
    },

    async start() {
      if (started || stopped) throw new Error("adapter can only be started once");
      started = true;
      try {
        subscriptionPromise = Promise.resolve(subscribe(
          safeConfig,
          safeRequest,
          update => {
            if (stopped || faulted) return;
            let eventKind;
            let safeUpdate;
            try {
              // Snapshot protobuf objects and byte fields synchronously before
              // queueing delivery; the SDK may reuse/mutate callback buffers.
              safeUpdate = snapshotNotification(update);
              eventKind = classifyUpdate(safeUpdate);
            } catch {
              // A hostile/malformed object must not throw through the SDK's
              // native callback boundary. Treat inspection failure as a
              // terminal trust-boundary fault.
              markFault("malformed-notification-envelope");
              return undefined;
            }
            if (!eventKind) {
              markFault("unsupported-or-ambiguous-notification");
              return undefined;
            }
            pending += 1;
            if (pending > maxPending) {
              pending -= 1;
              markFault("consumer-backpressure-limit-exceeded");
              return;
            }
            const deliver = async () => {
              if (faulted) return;
              await onEvent(Object.freeze({
                provider: "helius-laserstream",
                eventKind,
                raw: safeUpdate,
                trust: Object.freeze({
                  providerEventCompletenessVerified: false,
                  historicalAccountStateVerified: false,
                  verified: false
                })
              }));
            };
            deliveryChain = deliveryChain.then(deliver).catch(() => {
              markFault("event-consumer-failed");
            }).finally(() => {
              pending -= 1;
            });
            // The SDK's JavaScript callback wrapper does not await onData's
            // returned promise. Never leak a rejected promise to its N-API callback.
            return undefined;
          },
          error => {
            let code = "provider-stream-error";
            try {
              const providerCode = error?.code;
              if (typeof providerCode === "string" &&
                  /^[A-Z0-9_]{1,48}$/.test(providerCode)) {
                code = "provider-stream-error:" + providerCode;
              }
            } catch {
              // Provider error objects are untrusted; callback inspection must
              // not throw or return a rejected promise into the SDK boundary.
            }
            markFault(code);
            return undefined;
          }
        ));
        stream = await subscriptionPromise;
        if (!stream || typeof stream.cancel !== "function") {
          markFault("stream-handle-invalid");
          throw new Error("LaserStream did not return a cancellable stream handle");
        }
        // stop() may have been called while subscribe() was still pending.
        // In that case, cancel the newly-created stream before start() resolves.
        if (stopped || faulted) cancelActiveStream();
        return this.status;
      } catch (error) {
        // A caller-requested stop may race with a pending subscription
        // handshake. Its rejection must not be mislabeled as a provider fault.
        if (!stopped) markFault("stream-start-failed");
        throw error;
      }
    },

    async drain() {
      await deliveryChain;
      return this.status;
    },

    async stop() {
      stopped = true;
      // A stop request can race with the asynchronous subscribe() handshake.
      // Wait for that handshake and cancel its handle before reporting stopped.
      if (stream) {
        cancelActiveStream();
      } else if (subscriptionPromise) {
        try {
          stream = await subscriptionPromise;
          cancelActiveStream();
        } catch {
          // start() reports subscription failures to its caller.
        }
      }
      await deliveryChain;
      return this.status;
    }
  });
}
