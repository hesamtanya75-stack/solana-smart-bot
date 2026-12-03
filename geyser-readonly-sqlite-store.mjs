import { DatabaseSync, backup as sqliteBackup } from "node:sqlite";

function canonicalJson(value, ancestors = new WeakSet(), depth = 0) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return JSON.stringify(value);
  }
  if (depth > 32 || !value || typeof value !== "object" || ancestors.has(value)) {
    throw new TypeError("observation must contain bounded acyclic JSON-compatible data");
  }

  const array = Array.isArray(value);
  if (!array) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("observation must contain only plain objects and arrays");
    }
  }
  const keys = Reflect.ownKeys(value);
  if (keys.length > 4096 || keys.some(key => typeof key !== "string")) {
    throw new TypeError("observation contains unsupported keys");
  }

  ancestors.add(value);
  if (array) {
    const length = Object.getOwnPropertyDescriptor(value, "length")?.value;
    if (!Number.isSafeInteger(length) || length < 0 || length > 100_000 ||
        keys.length !== length + 1) {
      throw new TypeError("observation arrays must be dense and bounded");
    }
    const entries = [];
    for (let index = 0; index < length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
        throw new TypeError("observation arrays cannot contain holes or accessors");
      }
      entries.push(canonicalJson(descriptor.value, ancestors, depth + 1));
    }
    ancestors.delete(value);
    return `[${entries.join(",")}]`;
  }

  const entries = [];
  for (const key of keys.sort()) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      throw new TypeError("observation objects cannot contain accessors or hidden fields");
    }
    entries.push(`${JSON.stringify(key)}:${canonicalJson(descriptor.value, ancestors, depth + 1)}`);
  }
  ancestors.delete(value);
  return `{${entries.join(",")}}`;
}

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58FromCanonicalBase64(value) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("stored transaction payload is missing its signature bytes");
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 64 || bytes.toString("base64") !== value) {
    throw new Error("stored transaction signature is not canonical 64-byte base64");
  }
  let leadingZeroes = 0;
  while (leadingZeroes < bytes.length && bytes[leadingZeroes] === 0) leadingZeroes++;
  let number = BigInt(`0x${bytes.toString("hex")}`);
  let encoded = "";
  while (number > 0n) {
    const remainder = Number(number % 58n);
    encoded = BASE58_ALPHABET[remainder] + encoded;
    number /= 58n;
  }
  return "1".repeat(leadingZeroes) + encoded;
}

function validCheckpoint(value, streamEpoch) {
  return value && typeof value === "object" &&
    value.streamEpoch === streamEpoch &&
    Number.isSafeInteger(value.lastFinalizedSlot) &&
    value.lastFinalizedSlot >= 0;
}

/**
 * SQLite-backed implementation of the read-only Geyser collector store contract.
 * Requires Node.js 22.16+ (node:sqlite online backup API). The caller must explicitly initialize a
 * new database with a trusted starting checkpoint; this module never invents one.
 */
export function createSqliteGeyserStore({
  databasePath,
  streamEpoch,
  busyTimeoutMs = 5000,
  maxPageCount = null
}) {
  if (typeof databasePath !== "string" || databasePath.length === 0) {
    throw new TypeError("databasePath is required");
  }
  if (typeof streamEpoch !== "string" || streamEpoch.length < 1 || streamEpoch.length > 128) {
    throw new TypeError("a pinned streamEpoch is required");
  }
  if (!Number.isSafeInteger(busyTimeoutMs) || busyTimeoutMs < 0 || busyTimeoutMs > 60_000) {
    throw new RangeError("busyTimeoutMs is outside the supported range");
  }
  if (maxPageCount !== null && (!Number.isSafeInteger(maxPageCount) || maxPageCount < 5 || maxPageCount > 4_294_967_294)) {
    throw new RangeError("maxPageCount must be null or a supported SQLite page limit");
  }

  if (databasePath === ":memory:") {
    throw new TypeError("durable SQLite store requires a file-backed database; :memory: is not supported");
  }

  const db = new DatabaseSync(databasePath);
  let closed = false;
  let durabilitySettings;
  try {
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = ${busyTimeoutMs};
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA wal_autocheckpoint = 1000;
      CREATE TABLE IF NOT EXISTS geyser_checkpoints (
        stream_epoch TEXT PRIMARY KEY,
        last_finalized_slot INTEGER NOT NULL CHECK (last_finalized_slot >= 0)
      );
      CREATE TABLE IF NOT EXISTS geyser_observations (
        stream_epoch TEXT NOT NULL,
        identity_scheme TEXT NOT NULL,
        identity_key TEXT NOT NULL,
        canonical_json TEXT NOT NULL,
        event_kind TEXT NOT NULL CHECK (event_kind IN ('account', 'transaction', 'slot')),
        slot INTEGER NOT NULL CHECK (slot >= 1),
        PRIMARY KEY (stream_epoch, identity_scheme, identity_key),
        FOREIGN KEY (stream_epoch) REFERENCES geyser_checkpoints(stream_epoch)
      );
    `);

    const journalModeRow = db.prepare("PRAGMA journal_mode").get();
    const journalMode = String(Object.values(journalModeRow ?? {})[0] ?? "").toLowerCase();
    const synchronousRow = db.prepare("PRAGMA synchronous").get();
    const synchronous = Number(Object.values(synchronousRow ?? {})[0]);
    if (journalMode !== "wal") {
      throw new Error(`SQLite durable store requires WAL journal mode; effective mode is ${journalMode || "unknown"}`);
    }
    if (synchronous !== 2) {
      throw new Error(`SQLite durable store requires FULL synchronous mode (2); effective mode is ${Number.isFinite(synchronous) ? synchronous : "unknown"}`);
    }
    durabilitySettings = Object.freeze({ journalMode, synchronous });

    if (maxPageCount !== null) db.exec(`PRAGMA max_page_count = ${maxPageCount};`);
  } catch (error) {
    try { db.close(); } catch {}
    closed = true;
    throw error;
  }

  const selectCheckpoint = db.prepare(
    "SELECT stream_epoch AS streamEpoch, last_finalized_slot AS lastFinalizedSlot FROM geyser_checkpoints WHERE stream_epoch = ?"
  );
  const insertCheckpoint = db.prepare(
    "INSERT INTO geyser_checkpoints (stream_epoch, last_finalized_slot) VALUES (?, ?)"
  );
  const selectObservation = db.prepare(
    "SELECT canonical_json AS canonicalJson FROM geyser_observations WHERE stream_epoch = ? AND identity_scheme = ? AND identity_key = ?"
  );
  const insertObservation = db.prepare(
    "INSERT INTO geyser_observations (stream_epoch, identity_scheme, identity_key, canonical_json, event_kind, slot) VALUES (?, ?, ?, ?, ?, ?)"
  );
  const updateCheckpoint = db.prepare(
    "UPDATE geyser_checkpoints SET last_finalized_slot = ? WHERE stream_epoch = ? AND last_finalized_slot = ?"
  );

  const selectSlotObservations = db.prepare(
    "SELECT identity_scheme AS identityScheme, identity_key AS identityKey, canonical_json AS canonicalJson FROM geyser_observations WHERE stream_epoch = ? AND event_kind = 'slot' AND slot = ?"
  );
  const selectTransactionObservations = db.prepare(
    "SELECT identity_scheme AS identityScheme, identity_key AS identityKey, canonical_json AS canonicalJson FROM geyser_observations WHERE stream_epoch = ? AND event_kind = 'transaction' AND slot = ?"
  );

  function assertOpen() {
    if (closed) throw new Error("SQLite Geyser store is closed");
  }

  function readCheckpoint() {
    const row = selectCheckpoint.get(streamEpoch);
    return row ? Object.freeze({
      streamEpoch: row.streamEpoch,
      lastFinalizedSlot: row.lastFinalizedSlot
    }) : null;
  }

  function immediateTransaction(callback) {
    assertOpen();
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = callback();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  return Object.freeze({
    durability: durabilitySettings,
    async loadCheckpoint() {
      assertOpen();
      return readCheckpoint();
    },

    async initializeCheckpoint({ streamEpoch: requestedEpoch = streamEpoch, lastFinalizedSlot }) {
      if (requestedEpoch !== streamEpoch) throw new Error("checkpoint epoch does not match store epoch");
      if (!Number.isSafeInteger(lastFinalizedSlot) || lastFinalizedSlot < 0) {
        throw new TypeError("initial checkpoint slot must be a non-negative safe integer");
      }
      return immediateTransaction(() => {
        const current = readCheckpoint();
        if (current) {
          if (current.lastFinalizedSlot !== lastFinalizedSlot) {
            throw new Error("checkpoint already initialized with a different anchor");
          }
          return current;
        }
        insertCheckpoint.run(streamEpoch, lastFinalizedSlot);
        return readCheckpoint();
      });
    },

    async commitObservation({
      observation,
      expectedCheckpoint,
      nextCheckpoint,
      expectedParentSlot
    }) {
      if (!validCheckpoint(expectedCheckpoint, streamEpoch) ||
          !validCheckpoint(nextCheckpoint, streamEpoch)) {
        throw new TypeError("expected and next checkpoints must match the pinned stream epoch");
      }
      // Canonicalize before reading any caller-controlled property. Parsing the
      // validated canonical JSON gives this store an owned, getter-free snapshot.
      const bytes = canonicalJson(observation);
      const safeObservation = JSON.parse(bytes);
      if (safeObservation.streamEpoch !== streamEpoch ||
          !safeObservation.sourceIdentity ||
          typeof safeObservation.sourceIdentity.scheme !== "string" ||
          !/^[a-z][a-z0-9._-]{0,63}$/.test(safeObservation.sourceIdentity.scheme) ||
          typeof safeObservation.sourceIdentity.key !== "string" ||
          safeObservation.sourceIdentity.key.length < 1 || safeObservation.sourceIdentity.key.length > 512 ||
          !["account", "transaction", "slot"].includes(safeObservation.eventKind) ||
          !Number.isSafeInteger(safeObservation.slot) || safeObservation.slot < 1 ||
          !safeObservation.payload || typeof safeObservation.payload !== "object" ||
          Array.isArray(safeObservation.payload)) {
        throw new TypeError("observation is missing its validated source identity, slot, or plain payload");
      }
      if (safeObservation.eventKind === "slot" &&
          (typeof safeObservation.finalized !== "boolean" ||
           (safeObservation.finalized && (!Number.isSafeInteger(safeObservation.parentSlot) ||
            safeObservation.parentSlot < 0 || safeObservation.parentSlot >= safeObservation.slot)))) {
        throw new TypeError("slot observation requires explicit finalized and valid parentSlot fields");
      }
      if (safeObservation.eventKind !== "slot" &&
          (Object.hasOwn(safeObservation, "finalized") || Object.hasOwn(safeObservation, "parentSlot"))) {
        throw new TypeError("only slot observations may carry finalized or parentSlot");
      }

      const identity = safeObservation.sourceIdentity;
      return immediateTransaction(() => {
        const previous = selectObservation.get(streamEpoch, identity.scheme, identity.key);
        const current = readCheckpoint();

        // Identity-first replay handling: an old finalized slot can be replayed
        // after the durable cursor has moved beyond its original parent.
        if (previous) {
          if (previous.canonicalJson !== bytes) {
            throw new Error("source identity collision: previously stored bytes differ");
          }
          if (!current) throw new Error("durable checkpoint is missing");
          return Object.freeze({ inserted: false, checkpoint: current });
        }

        if (!current ||
            current.lastFinalizedSlot !== expectedCheckpoint.lastFinalizedSlot) {
          throw new Error("durable checkpoint compare-and-swap conflict");
        }

        const advances = safeObservation.eventKind === "slot" && safeObservation.finalized === true;
        if (advances) {
          if (!Number.isSafeInteger(expectedParentSlot) ||
              expectedParentSlot !== current.lastFinalizedSlot ||
              safeObservation.parentSlot !== expectedParentSlot ||
              safeObservation.slot <= current.lastFinalizedSlot ||
              nextCheckpoint.lastFinalizedSlot !== safeObservation.slot) {
            throw new Error("finalized slot parent continuity or checkpoint transition failed");
          }
        } else if (expectedParentSlot !== null ||
                   nextCheckpoint.lastFinalizedSlot !== current.lastFinalizedSlot) {
          throw new Error("non-finalized observation cannot advance the checkpoint");
        }

        insertObservation.run(
          streamEpoch,
          identity.scheme,
          identity.key,
          bytes,
          safeObservation.eventKind,
          safeObservation.slot
        );

        if (advances) {
          const changed = updateCheckpoint.run(
            nextCheckpoint.lastFinalizedSlot,
            streamEpoch,
            current.lastFinalizedSlot
          );
          if (Number(changed.changes) !== 1) {
            throw new Error("durable checkpoint compare-and-swap failed");
          }
        }

        return Object.freeze({
          inserted: true,
          checkpoint: advances
            ? Object.freeze({ streamEpoch, lastFinalizedSlot: nextCheckpoint.lastFinalizedSlot })
            : current
        });
      });
    },

    /**
     * Read the persisted LaserStream v2 transaction observations for one slot.
     * Requires exactly one finalized slot marker and a contiguous transaction
     * index sequence. This is evidence extraction only: a stream can still be
     * incomplete, and the result never attests provider completeness or trust.
     */
    async loadFinalizedSlotTransactions(slot) {
      assertOpen();
      if (!Number.isSafeInteger(slot) || slot < 1) {
        throw new TypeError("slot must be a positive safe integer");
      }

      const slotRows = selectSlotObservations.all(streamEpoch, slot);
      const finalizedMarkers = [];
      for (const row of slotRows) {
        let observation;
        try { observation = JSON.parse(row.canonicalJson); } catch {
          throw new Error("stored slot observation contains malformed JSON");
        }
        if (observation?.finalized !== true) continue;
        if (row.identityScheme !== "helius.laserstream.v2.slot-status.v1" ||
            observation.eventKind !== "slot" ||
            observation.streamEpoch !== streamEpoch ||
            observation.slot !== slot ||
            !observation.sourceIdentity ||
            observation.sourceIdentity.scheme !== row.identityScheme ||
            observation.sourceIdentity.key !== row.identityKey ||
            !Number.isSafeInteger(observation.parentSlot) ||
            observation.parentSlot < 0 || observation.parentSlot >= slot) {
          throw new Error("stored finalized slot observation has an invalid identity or parent");
        }

        // Bind the persisted source identity and payload to the exact
        // slot-status fields. The finalized convenience flag alone is not
        // sufficient if stored bytes are corrupted independently of the key.
        let markerIdentity;
        try { markerIdentity = JSON.parse(row.identityKey); } catch {
          throw new Error("stored finalized slot identity is malformed");
        }
        const markerPayload = observation.payload;
        if (!Array.isArray(markerIdentity) || markerIdentity.length !== 4 ||
            markerIdentity[0] !== String(slot) ||
            markerIdentity[1] !== 2 ||
            markerIdentity[2] !== String(observation.parentSlot) ||
            !(markerIdentity[3] === null ||
              (typeof markerIdentity[3] === "string" && /^(0|[1-9][0-9]*)$/.test(markerIdentity[3]))) ||
            !markerPayload || typeof markerPayload !== "object" ||
            markerPayload.slot !== String(slot) ||
            markerPayload.parent !== String(observation.parentSlot) ||
            markerPayload.status !== 2 ||
            (markerIdentity[3] === null
              ? markerPayload.bankId !== undefined && markerPayload.bankId !== null
              : markerPayload.bankId !== markerIdentity[3])) {
          throw new Error("stored finalized slot identity does not match its finalized payload");
        }
        finalizedMarkers.push(observation);
      }
      if (finalizedMarkers.length !== 1) {
        throw new Error("exactly one persisted finalized slot marker is required");
      }

      const transactionRows = selectTransactionObservations.all(streamEpoch, slot);
      const transactions = transactionRows.map(row => {
        if (row.identityScheme !== "helius.laserstream.v2.transaction.v1") {
          throw new Error("stored slot contains a transaction observation with an unsupported identity scheme");
        }
        let observation;
        try { observation = JSON.parse(row.canonicalJson); } catch {
          throw new Error("stored transaction observation contains malformed JSON");
        }
        if (!observation || observation.eventKind !== "transaction" ||
            observation.streamEpoch !== streamEpoch || observation.slot !== slot ||
            !observation.sourceIdentity ||
            observation.sourceIdentity.scheme !== "helius.laserstream.v2.transaction.v1" ||
            observation.sourceIdentity.key !== row.identityKey) {
          throw new Error("stored transaction observation identity does not match its row");
        }
        let identityParts;
        try { identityParts = JSON.parse(row.identityKey); } catch {
          throw new Error("stored transaction identity is malformed");
        }
        if (!Array.isArray(identityParts) || identityParts.length !== 4 ||
            typeof identityParts[0] !== "string" ||
            identityParts[1] !== String(slot) ||
            typeof identityParts[2] !== "string" ||
            !/^(0|[1-9][0-9]*)$/.test(identityParts[2]) ||
            !(identityParts[3] === null || typeof identityParts[3] === "string")) {
          throw new Error("stored transaction identity fields are invalid");
        }
        const index = Number(identityParts[2]);
        if (!Number.isSafeInteger(index)) {
          throw new Error("stored transaction index exceeds the safe integer range");
        }
        const payload = observation.payload;
        const transaction = payload && typeof payload === "object" ? payload.transaction : null;
        if (!transaction || typeof transaction !== "object" ||
            transaction.index !== identityParts[2] ||
            base58FromCanonicalBase64(transaction.signature) !== identityParts[0] ||
            (identityParts[3] === null
              ? payload.bankId !== undefined && payload.bankId !== null
              : payload.bankId !== identityParts[3])) {
          throw new Error("stored transaction payload does not match its signature, index, or bank identity");
        }
        return Object.freeze({ signature: identityParts[0], slot, index });
      }).sort((left, right) => left.index - right.index);

      for (let index = 0; index < transactions.length; index++) {
        if (transactions[index].index !== index) {
          throw new Error("stored transaction indices are not contiguous from zero");
        }
      }

      const parentSlot = finalizedMarkers[0].parentSlot;
      return Object.freeze({
        slot,
        parentSlot,
        transactions: Object.freeze(transactions),
        transactionCount: transactions.length,
        providerEventCompletenessVerified: false,
        historicalAccountStateVerified: false,
        verified: false
      });
    },

    async backupTo(targetPath) {
      assertOpen();
      if (typeof targetPath !== "string" || targetPath.length === 0) {
        throw new TypeError("backup target path is required");
      }
      const { resolve } = await import("node:path");
      const { lstat } = await import("node:fs/promises");
      const target = resolve(targetPath);
      if (target === resolve(databasePath)) {
        throw new Error("backup target must differ from the live database path");
      }
      try {
        await lstat(target);
        throw new Error("backup target already exists; refusing to overwrite it");
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      return sqliteBackup(db, target);
    },

    async close() {
      if (!closed) {
        db.close();
        closed = true;
      }
    }
  });
}
