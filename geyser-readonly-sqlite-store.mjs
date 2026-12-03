import { DatabaseSync, backup as sqliteBackup } from "node:sqlite";

function canonicalJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (!value || typeof value !== "object") throw new TypeError("observation must be JSON-compatible data");
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("observation must contain only plain objects");
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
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

  const db = new DatabaseSync(databasePath);
  let closed = false;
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
  if (maxPageCount !== null) db.exec(`PRAGMA max_page_count = ${maxPageCount};`);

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
      if (!observation || typeof observation !== "object" ||
          observation.streamEpoch !== streamEpoch ||
          !observation.sourceIdentity ||
          typeof observation.sourceIdentity.scheme !== "string" ||
          typeof observation.sourceIdentity.key !== "string" ||
          !["account", "transaction", "slot"].includes(observation.eventKind) ||
          !Number.isSafeInteger(observation.slot) || observation.slot < 1) {
        throw new TypeError("observation is missing its validated source identity or slot");
      }

      const identity = observation.sourceIdentity;
      const bytes = canonicalJson(observation);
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

        const advances = observation.eventKind === "slot" && observation.finalized === true;
        if (advances) {
          if (!Number.isSafeInteger(expectedParentSlot) ||
              expectedParentSlot !== current.lastFinalizedSlot ||
              observation.parentSlot !== expectedParentSlot ||
              observation.slot <= current.lastFinalizedSlot ||
              nextCheckpoint.lastFinalizedSlot !== observation.slot) {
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
          observation.eventKind,
          observation.slot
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
