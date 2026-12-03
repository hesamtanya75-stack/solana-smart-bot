import { createLaserstreamReadOnlyAdapter } from "./helius-laserstream-readonly-adapter.mjs";
import { normalizeHeliusLaserstreamV2Update } from "./helius-laserstream-event-normalizer.mjs";

/**
 * Compose the mockable SDK transport boundary, pinned v2.0.0 event normalizer,
 * and durable read-only collector. The SDK subscribe function is injected;
 * this module never imports the native SDK or opens a connection on import.
 */
export function createHeliusLaserstreamReadOnlyPipeline({
  subscribe,
  config,
  request,
  collector,
  streamEpoch,
  onFault
}) {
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

  let started = false;
  let stopped = false;
  let faulted = false;
  let firstFault = null;

  const adapter = createLaserstreamReadOnlyAdapter({
    subscribe,
    config,
    request,
    onEvent: async event => {
      const observation = normalizeHeliusLaserstreamV2Update(event.raw, { streamEpoch });
      await collector.ingest(observation);
    },
    onFault: fault => {
      if (!faulted) {
        faulted = true;
        firstFault = fault.code;
      }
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
  });

  return Object.freeze({
    get status() {
      return Object.freeze({
        started,
        stopped,
        faulted,
        firstFault,
        adapter: adapter.status,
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
        await adapter.start();
        started = true;
        return this.status;
      } catch (error) {
        faulted = true;
        firstFault ??= "pipeline-start-failed";
        await collector.stop();
        throw error;
      }
    },

    async drain() {
      await adapter.drain();
      await collector.drain();
      return this.status;
    },

    async stop() {
      stopped = true;
      await adapter.stop();
      await collector.stop();
      return this.status;
    }
  });
}
