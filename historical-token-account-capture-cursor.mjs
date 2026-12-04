import { loadHistoricalCaptureTrustAnchorsFromWorkerEnv } from "./historical-token-account-capture-trust.mjs";
import { authenticateHistoricalTokenAccountCaptureManifest } from "./historical-token-account-capture-manifest.mjs";
import { recomputeHistoricalCaptureEventRange } from "./historical-token-account-event-range.mjs";
import {
  appendHistoricalCaptureEventBatch,
  readHistoricalCaptureEventBatch
} from "./historical-token-account-event-store.mjs";

const CURSOR_SCHEMA = "solana-historical-capture-manifest-cursor/v1";
const MAX_BODY_BYTES = 5 * 1024 * 1024;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

async function constantTimeTokenEqual(candidate, expected) {
  if (typeof candidate !== "string" || typeof expected !== "string" ||
      candidate.length === 0 || candidate.length > 256) return false;
  const encoder = new TextEncoder();
  const [candidateDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(candidate)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected))
  ]);
  const left = new Uint8Array(candidateDigest);
  const right = new Uint8Array(expectedDigest);
  let mismatch = 0;
  for (let index = 0; index < 32; index++) {
    mismatch |= left[index] ^ right[index];
  }
  return mismatch === 0;
}

function rejectDuplicateJsonKeys(source) {
  let index = 0;
  let nodes = 0;
  const maxNodes = 120000;
  const maxDepth = 64;
  const backslash = String.fromCharCode(92);

  function whitespace() {
    while (index < source.length) {
      const code = source.charCodeAt(index);
      if (code !== 9 && code !== 10 && code !== 13 && code !== 32) break;
      index++;
    }
  }

  function stringValue() {
    const start = index;
    if (source[index] !== '"') throw new Error("JSON string expected");
    index++;
    while (index < source.length) {
      const character = source[index++];
      if (character === '"') return JSON.parse(source.slice(start, index));
      if (character === backslash) index++;
    }
    throw new Error("Unterminated JSON string");
  }

  function value(depth) {
    if (depth > maxDepth || ++nodes > maxNodes) {
      throw new Error("JSON structure exceeds parser limits");
    }
    whitespace();
    const character = source[index];
    if (character === "{") {
      index++;
      whitespace();
      const keys = new Set();
      if (source[index] === "}") { index++; return; }
      while (index < source.length) {
        whitespace();
        const key = stringValue();
        if (keys.has(key)) throw new Error("Duplicate JSON object key");
        keys.add(key);
        whitespace();
        if (source[index++] !== ":") throw new Error("JSON object colon expected");
        value(depth + 1);
        whitespace();
        const separator = source[index++];
        if (separator === "}") return;
        if (separator !== ",") throw new Error("JSON object separator expected");
      }
      throw new Error("Unterminated JSON object");
    }
    if (character === "[") {
      index++;
      whitespace();
      if (source[index] === "]") { index++; return; }
      while (index < source.length) {
        value(depth + 1);
        whitespace();
        const separator = source[index++];
        if (separator === "]") return;
        if (separator !== ",") throw new Error("JSON array separator expected");
      }
      throw new Error("Unterminated JSON array");
    }
    if (character === '"') {
      stringValue();
      return;
    }
    const start = index;
    while (index < source.length) {
      const code = source.charCodeAt(index);
      const current = source[index];
      if (code === 9 || code === 10 || code === 13 || code === 32 ||
          current === "," || current === "]" || current === "}") break;
      index++;
    }
    if (index === start) throw new Error("JSON value expected");
    // The complete JSON.parse call below validates literals and number grammar.
  }

  value(0);
  whitespace();
  if (index !== source.length) throw new Error("Trailing JSON content");
}

async function readBoundedJson(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Request body required");
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      try { await reader.cancel(); } catch { /* preserve the size-limit response */ }
      const error = new Error("Request body too large");
      error.status = 413;
      throw error;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  rejectDuplicateJsonKeys(source);
  const value = JSON.parse(source);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("JSON object required");
  }
  return value;
}

function validCursorRecord(record, anchors) {
  const expectedKeys = [
    "schema", "streamId", "operatorKeyId", "pinnedOperatorPublicKey",
    "rootAnchorId", "rootAnchorSlot", "rootAnchorBlockhash",
    "nextSequence", "previousManifestSha256", "revision"
  ];
  if (!record || typeof record !== "object" || Array.isArray(record) ||
      (Object.getPrototypeOf(record) !== Object.prototype &&
       Object.getPrototypeOf(record) !== null)) return false;
  const keys = Reflect.ownKeys(record);
  if (keys.length !== expectedKeys.length ||
      !keys.every(key => typeof key === "string" && expectedKeys.includes(key)) ||
      !expectedKeys.every(key => {
        const descriptor = Object.getOwnPropertyDescriptor(record, key);
        return descriptor && "value" in descriptor && descriptor.enumerable;
      })) return false;
  return record.schema === CURSOR_SCHEMA &&
    record.streamId === anchors.expectedStreamId &&
    record.operatorKeyId === anchors.operatorKeyId &&
    record.pinnedOperatorPublicKey === anchors.pinnedOperatorPublicKey &&
    record.rootAnchorId === anchors.rootAnchor.id &&
    record.rootAnchorSlot === anchors.rootAnchor.slot &&
    record.rootAnchorBlockhash === anchors.rootAnchor.blockhash &&
    Number.isSafeInteger(record.nextSequence) && record.nextSequence >= 0 &&
    typeof record.previousManifestSha256 === "string" &&
    /^[0-9a-f]{64}$/.test(record.previousManifestSha256) &&
    Number.isSafeInteger(record.revision) && record.revision >= 0 &&
    record.revision < Number.MAX_SAFE_INTEGER;
}

function cursorView(record) {
  return Object.freeze({
    schema: CURSOR_SCHEMA,
    streamId: record.streamId,
    operatorKeyId: record.operatorKeyId,
    rootAnchorId: record.rootAnchorId,
    nextSequence: record.nextSequence,
    previousManifestSha256: record.previousManifestSha256,
    revision: record.revision
  });
}

/**
 * Isolated Durable Object for a single stream's accepted-manifest cursor.
 *
 * It is intentionally not bound in wrangler.jsonc or called by worker.js yet.
 * A future integration must address this DO by a stable stream-specific ID
 * and call it only from trusted server-side code.
 */
export class HistoricalCaptureManifestCursor {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  getAnchors() {
    const anchors = loadHistoricalCaptureTrustAnchorsFromWorkerEnv(this.env);
    if (!anchors.configured) throw new Error("Historical capture trust anchors are not configured");

    // Snapshot remaining Worker bindings using own data descriptors only.
    // Never invoke accessors or accept inherited values at this trust boundary.
    let descriptors;
    try {
      descriptors = Object.getOwnPropertyDescriptors(this.env);
    } catch {
      throw new Error("Historical capture cursor environment inspection failed");
    }
    const binding = key => {
      const descriptor = descriptors[key];
      return descriptor && Object.hasOwn(descriptor, "value") && descriptor.enumerable === true
        ? descriptor.value
        : undefined;
    };
    const internalToken = binding("HISTORICAL_CAPTURE_CURSOR_INTERNAL_TOKEN");
    const eventIngestToken = binding("HISTORICAL_CAPTURE_EVENT_INGEST_TOKEN");
    if (typeof internalToken !== "string" || internalToken.length < 32 ||
        internalToken.length > 256 ||
        typeof eventIngestToken !== "string" || eventIngestToken.length < 32 ||
        eventIngestToken.length > 256 || eventIngestToken === internalToken) {
      throw new Error("Historical capture cursor or event-ingest authentication is not configured");
    }
    const initialSequenceText = binding("HISTORICAL_CAPTURE_INITIAL_SEQUENCE");
    const initialDigest = binding("HISTORICAL_CAPTURE_INITIAL_PREVIOUS_MANIFEST_SHA256");
    if (typeof initialSequenceText !== "string" ||
        !/^(0|[1-9][0-9]{0,15})$/.test(initialSequenceText) ||
        !Number.isSafeInteger(Number(initialSequenceText)) ||
        Number(initialSequenceText) >= Number.MAX_SAFE_INTEGER ||
        typeof initialDigest !== "string" || !/^[0-9a-f]{64}$/.test(initialDigest)) {
      throw new Error("Historical capture initial cursor anchor is invalid");
    }
    return {
      ...anchors,
      initialSequence: Number(initialSequenceText),
      initialPreviousManifestSha256: initialDigest,
      internalToken,
      eventIngestToken
    };
  }

  async readCursor(anchors) {
    const existing = await this.ctx.storage.get("historical_capture_manifest_cursor_v1");
    if (!validCursorRecord(existing, anchors)) {
      throw new Error("Historical capture cursor is uninitialized or invalid");
    }
    return existing;
  }

  async ensureCursor(anchors) {
    const existing = await this.ctx.storage.get("historical_capture_manifest_cursor_v1");
    if (existing !== undefined) {
      if (!validCursorRecord(existing, anchors)) {
        throw new Error("Persisted historical capture cursor does not match trusted configuration");
      }
      return existing;
    }

    return this.ctx.storage.transaction(async txn => {
      const current = await txn.get("historical_capture_manifest_cursor_v1");
      if (current !== undefined) {
        if (!validCursorRecord(current, anchors)) {
          throw new Error("Persisted historical capture cursor does not match trusted configuration");
        }
        return current;
      }
      const initial = {
        schema: CURSOR_SCHEMA,
        streamId: anchors.expectedStreamId,
        operatorKeyId: anchors.operatorKeyId,
        pinnedOperatorPublicKey: anchors.pinnedOperatorPublicKey,
        rootAnchorId: anchors.rootAnchor.id,
        rootAnchorSlot: anchors.rootAnchor.slot,
        rootAnchorBlockhash: anchors.rootAnchor.blockhash,
        nextSequence: anchors.initialSequence,
        previousManifestSha256: anchors.initialPreviousManifestSha256,
        revision: 0
      };
      await txn.put("historical_capture_manifest_cursor_v1", initial);
      return initial;
    });
  }

  async fetch(request) {
    const method = request.method.toUpperCase();
    const url = new URL(request.url);
    if (!["/cursor", "/initialize", "/ingest", "/commit"].includes(url.pathname)) {
      return json({ error: "Not found" }, 404);
    }
    const allowedMethod = url.pathname === "/cursor" ? method === "GET" :
      method === "POST";
    if (!allowedMethod) return json({ error: "Method not allowed" }, 405);

    let anchors;
    try {
      anchors = this.getAnchors();
    } catch {
      return json({ error: "Historical capture cursor is not configured" }, 503);
    }

    const authorization = request.headers.get("Authorization") || "";
    const match = /^Bearer (\S+)$/.exec(authorization);
    const expectedToken = url.pathname === "/ingest" ? anchors.eventIngestToken : anchors.internalToken;
    try {
      if (!match || !(await constantTimeTokenEqual(match[1], expectedToken))) {
        return json({ error: "Unauthorized" }, 401);
      }
    } catch {
      return json({ error: "Internal authentication unavailable" }, 503);
    }

    if (url.pathname === "/cursor" && method === "GET") {
      try {
        const record = await this.readCursor(anchors);
        return json({ ok: true, cursor: cursorView(record) });
      } catch {
        return json({ error: "Cursor unavailable or uninitialized; fail closed" }, 503);
      }
    }

    if (url.pathname === "/initialize" && method === "POST") {
      if (request.body !== null) {
        return json({ error: "Initialization request must not contain a body" }, 400);
      }
      try {
        const record = await this.ensureCursor(anchors);
        return json({ ok: true, initialized: true, cursor: cursorView(record) });
      } catch {
        return json({ error: "Cursor initialization failed; fail closed" }, 503);
      }
    }

    if (!["/commit", "/ingest"].includes(url.pathname) || method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }

    const contentType = request.headers.get("Content-Type") || "";
    if (contentType.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
      return json({ error: "Content-Type must be application/json" }, 415);
    }

    const declaredLength = request.headers.get("Content-Length");
    if (declaredLength !== null) {
      if (!/^(0|[1-9][0-9]*)$/.test(declaredLength)) {
        return json({ error: "Invalid Content-Length" }, 400);
      }
      if (Number(declaredLength) > MAX_BODY_BYTES) {
        return json({ error: "Request body too large" }, 413);
      }
    }

    let body;
    try {
      body = await readBoundedJson(request);
    } catch (error) {
      return json({ error: error.status === 413 ? "Request body too large" : "Invalid JSON" }, error.status || 400);
    }
    if (url.pathname === "/ingest") {
      if (Object.keys(body).length !== 2 ||
          !Object.prototype.hasOwnProperty.call(body, "batchId") ||
          !Object.prototype.hasOwnProperty.call(body, "events") ||
          !Array.isArray(body.events)) {
        return json({ error: "Exactly batchId and events are required" }, 400);
      }
      const stored = await appendHistoricalCaptureEventBatch(
        this.ctx.storage, body.events, anchors.eventTrust, anchors.initialSequence, body.batchId
      );
      if (stored.ok !== true) {
        const status = stored.status === "unavailable" ? 503 : 422;
        return json({ error: "Historical event ingestion rejected", reason: stored.reason }, status);
      }
      return json({
        ok: true,
        ingested: true,
        duplicate: stored.duplicate === true,
        acceptedCount: stored.acceptedCount,
        sequenceStart: stored.sequenceStart,
        sequenceEnd: stored.sequenceEnd,
        events: stored.events,
        nextSequence: stored.nextSequence,
        revision: stored.revision,
        providerEventCompletenessVerified: false,
        verified: false
      });
    }

    if (Object.keys(body).length !== 1 ||
        !Object.prototype.hasOwnProperty.call(body, "manifest")) {
      return json({ error: "Exactly one manifest field is required" }, 400);
    }

    try {
      // Initialization is an explicit, separate operation; commits never create cursor state.
      const snapshot = await this.readCursor(anchors);
      const payload = body.manifest?.payload;
      if (!payload || !Number.isSafeInteger(payload.sequenceStart) ||
          !Number.isSafeInteger(payload.sequenceEnd)) {
        return json({ error: "Manifest event range is invalid; cursor unchanged" }, 422);
      }
      const storedRange = await readHistoricalCaptureEventBatch(
        this.ctx.storage, payload.sequenceStart, payload.sequenceEnd,
        anchors.eventTrust, anchors.initialSequence
      );
      if (storedRange.ok !== true) {
        return json({
          error: "Stored historical event range unavailable; cursor unchanged",
          reason: storedRange.reason
        }, 422);
      }

      // Recompute the event digest from the append-only server-owned store
      // before either a normal commit or an idempotent replay is acknowledged.
      const eventRange = recomputeHistoricalCaptureEventRange(
        storedRange.events, payload, anchors.eventTrust
      );
      if (eventRange.eventRangeDigestRecomputed !== true ||
          eventRange.verified !== false ||
          eventRange.eventRangeDigest !== body.manifest?.payload?.eventRangeDigest) {
        return json({
          error: "Historical event range rejected; cursor unchanged",
          reason: eventRange.reason || "event-range-digest-not-recomputed"
        }, 422);
      }

      // Recover a lost successful response without advancing storage again.
      // Authenticate the signed manifest against its own predecessor digest,
      // then require its exact end sequence and content digest to match cursor.
      const replayPayload = body.manifest?.payload;
      if (replayPayload && Number.isSafeInteger(replayPayload.sequenceStart) &&
          typeof replayPayload.previousManifestSha256 === "string") {
        const replay = authenticateHistoricalTokenAccountCaptureManifest(body.manifest, {
          pinnedOperatorPublicKey: anchors.pinnedOperatorPublicKey,
          expectedStreamId: anchors.expectedStreamId,
          expectedNextSequence: replayPayload.sequenceStart,
          expectedPreviousManifestSha256: replayPayload.previousManifestSha256,
          rootAnchor: {
            slot: anchors.rootAnchor.slot,
            blockhash: anchors.rootAnchor.blockhash
          }
        });
        if (replay.manifestAuthenticated === true &&
            replay.rootedSlotContinuityVerified === true &&
            replay.verified === false) {
          // Re-read under the storage transaction lock so a concurrent later
          // commit cannot make a stale pre-transaction snapshot look current.
          const duplicateRecord = await this.ctx.storage.transaction(async txn => {
            const current = await txn.get("historical_capture_manifest_cursor_v1");
            if (!validCursorRecord(current, anchors) ||
                replay.sequenceEnd + 1 !== current.nextSequence ||
                replay.manifestSha256 !== current.previousManifestSha256) {
              return null;
            }
            return current;
          });
          if (duplicateRecord) {
            return json({
              ok: true,
              committed: true,
              duplicate: true,
              manifestAuthenticated: true,
              rootedSlotContinuityVerified: true,
              verified: false,
              manifestSha256: replay.manifestSha256,
              eventRangeDigestRecomputed: true,
              eventCount: eventRange.eventCount,
              cursor: cursorView(duplicateRecord)
            });
          }
        }
      }

      if (snapshot.revision >= Number.MAX_SAFE_INTEGER - 1 ||
          snapshot.nextSequence >= Number.MAX_SAFE_INTEGER - 1) {
        return json({ error: "Cursor sequence or revision space exhausted; no state changed" }, 503);
      }
      const authentication = authenticateHistoricalTokenAccountCaptureManifest(body.manifest, {
        pinnedOperatorPublicKey: anchors.pinnedOperatorPublicKey,
        expectedStreamId: anchors.expectedStreamId,
        expectedNextSequence: snapshot.nextSequence,
        expectedPreviousManifestSha256: snapshot.previousManifestSha256,
        rootAnchor: {
          slot: anchors.rootAnchor.slot,
          blockhash: anchors.rootAnchor.blockhash
        }
      });
      if (authentication.manifestAuthenticated !== true ||
          authentication.rootedSlotContinuityVerified !== true ||
          authentication.verified !== false ||
          authentication.sequenceEnd >= Number.MAX_SAFE_INTEGER) {
        return json({
          error: "Manifest authentication rejected; cursor unchanged",
          reason: authentication.reason || "sequence-exhausted-or-unexpected-verifier-result"
        }, 422);
      }

      let committedAsDuplicate = false;
      const nextRecord = await this.ctx.storage.transaction(async txn => {
        const current = await txn.get("historical_capture_manifest_cursor_v1");
        if (!validCursorRecord(current, anchors)) return null;
        // If another request committed this exact manifest while we were
        // authenticating, acknowledge it idempotently inside the same lock.
        if (authentication.sequenceEnd + 1 === current.nextSequence &&
            authentication.manifestSha256 === current.previousManifestSha256) {
          committedAsDuplicate = true;
          return current;
        }
        if (current.revision >= Number.MAX_SAFE_INTEGER - 1 ||
            current.nextSequence >= Number.MAX_SAFE_INTEGER - 1 ||
            current.revision !== snapshot.revision ||
            current.nextSequence !== snapshot.nextSequence ||
            current.previousManifestSha256 !== snapshot.previousManifestSha256) {
          return null;
        }
        const next = {
          ...current,
          nextSequence: authentication.sequenceEnd + 1,
          previousManifestSha256: authentication.manifestSha256,
          revision: current.revision + 1
        };
        await txn.put("historical_capture_manifest_cursor_v1", next);
        return next;
      });

      if (!nextRecord) {
        // A concurrent request carrying the exact same signed manifest may
        // have committed after our initial replay check. Re-read atomically
        // and acknowledge only that exact latest commit; never advance twice.
        const duplicateRecord = await this.ctx.storage.transaction(async txn => {
          const current = await txn.get("historical_capture_manifest_cursor_v1");
          if (!validCursorRecord(current, anchors) ||
              authentication.sequenceEnd + 1 !== current.nextSequence ||
              authentication.manifestSha256 !== current.previousManifestSha256) {
            return null;
          }
          return current;
        });
        if (duplicateRecord) {
          return json({
            ok: true,
            committed: true,
            duplicate: true,
            manifestAuthenticated: true,
            rootedSlotContinuityVerified: true,
            verified: false,
            manifestSha256: authentication.manifestSha256,
            eventRangeDigestRecomputed: true,
            eventCount: eventRange.eventCount,
            cursor: cursorView(duplicateRecord)
          });
        }
        return json({ error: "Cursor changed concurrently; retry from the latest cursor" }, 409);
      }
      return json({
        ok: true,
        committed: true,
        manifestAuthenticated: true,
        rootedSlotContinuityVerified: true,
        verified: false,
        ...(committedAsDuplicate ? { duplicate: true } : {}),
        manifestSha256: authentication.manifestSha256,
        eventRangeDigestRecomputed: true,
        eventCount: eventRange.eventCount,
        cursor: cursorView(nextRecord)
      });
    } catch {
      return json({ error: "Cursor commit failed; state unchanged or outcome unknown" }, 503);
    }
  }
}
