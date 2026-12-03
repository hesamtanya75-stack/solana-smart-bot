import { DatabaseSync, backup as sqliteBackup } from "node:sqlite";
import { link, mkdtemp, open, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const REQUIRED_COLUMNS = Object.freeze({
  geyser_checkpoints: ["stream_epoch", "last_finalized_slot"],
  geyser_observations: [
    "stream_epoch", "identity_scheme", "identity_key",
    "canonical_json", "event_kind", "slot"
  ]
});

function assertSchemaContract(db) {
  const primaryKey = table => db.prepare("PRAGMA table_info(" + table + ")").all()
    .filter(column => Number(column.pk) > 0)
    .sort((a, b) => Number(a.pk) - Number(b.pk))
    .map(column => column.name);

  const checkpointPrimaryKey = primaryKey("geyser_checkpoints");
  if (checkpointPrimaryKey.length !== 1 || checkpointPrimaryKey[0] !== "stream_epoch") {
    throw new Error("SQLite checkpoint table has an incompatible primary key");
  }

  const observationPrimaryKey = primaryKey("geyser_observations");
  const expectedObservationKey = ["stream_epoch", "identity_scheme", "identity_key"];
  if (observationPrimaryKey.length !== expectedObservationKey.length ||
      observationPrimaryKey.some((column, index) => column !== expectedObservationKey[index])) {
    throw new Error("SQLite observations table is missing its source-identity uniqueness constraint");
  }

  const foreignKeys = db.prepare("PRAGMA foreign_key_list(geyser_observations)").all();
  if (foreignKeys.length !== 1 ||
      foreignKeys[0].table !== "geyser_checkpoints" ||
      foreignKeys[0].from !== "stream_epoch" ||
      foreignKeys[0].to !== "stream_epoch") {
    throw new Error("SQLite observations table has an incompatible checkpoint foreign key");
  }

  const definitions = new Map(db.prepare(
    "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name IN ('geyser_checkpoints', 'geyser_observations')"
  ).all().map(row => [row.name, String(row.sql || "").replace(/\s+/g, " ").toLowerCase()]));
  const checkpointSql = definitions.get("geyser_checkpoints") || "";
  const observationsSql = definitions.get("geyser_observations") || "";
  if (!checkpointSql.includes("check (last_finalized_slot >= 0)") ||
      !observationsSql.includes("check (event_kind in ('account', 'transaction', 'slot'))") ||
      !observationsSql.includes("check (slot >= 1)")) {
    throw new Error("SQLite tables are missing required range or event-kind constraints");
  }

  const triggers = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('geyser_checkpoints', 'geyser_observations')"
  ).all();
  if (triggers.length !== 0) {
    throw new Error("SQLite collector tables contain unexpected triggers");
  }
}

function inspectOpenDatabase(db, streamEpoch) {
  const integrityRows = db.prepare("PRAGMA integrity_check").all();
  const integrity = integrityRows.map(row => row.integrity_check);
  if (integrity.length !== 1 || integrity[0] !== "ok") {
    throw new Error("SQLite integrity_check failed: " + (integrity.join("; ") || "no result"));
  }
  const foreignKeyViolations = db.prepare("PRAGMA foreign_key_check").all();
  if (foreignKeyViolations.length !== 0) {
    throw new Error("SQLite foreign_key_check reported violations");
  }

  const tables = new Set(db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table'"
  ).all().map(row => row.name));
  for (const [table, required] of Object.entries(REQUIRED_COLUMNS)) {
    if (!tables.has(table)) throw new Error("SQLite backup is missing table " + table);
    const columns = new Set(db.prepare("PRAGMA table_info(" + table + ")").all().map(row => row.name));
    if (required.some(column => !columns.has(column))) {
      throw new Error("SQLite table " + table + " has an incompatible schema");
    }
  }

  assertSchemaContract(db);

  const checkpoints = db.prepare(
    "SELECT stream_epoch AS streamEpoch, last_finalized_slot AS lastFinalizedSlot FROM geyser_checkpoints"
  ).all();
  if (checkpoints.length !== 1 ||
      checkpoints[0].streamEpoch !== streamEpoch ||
      !Number.isSafeInteger(checkpoints[0].lastFinalizedSlot) ||
      checkpoints[0].lastFinalizedSlot < 0) {
    throw new Error("SQLite backup must contain exactly one valid checkpoint for the pinned stream epoch");
  }
  const observationCount = Number(db.prepare(
    "SELECT COUNT(*) AS count FROM geyser_observations WHERE stream_epoch = ?"
  ).get(streamEpoch).count);
  const allObservationCount = Number(db.prepare(
    "SELECT COUNT(*) AS count FROM geyser_observations"
  ).get().count);
  if (observationCount !== allObservationCount) {
    throw new Error("SQLite backup contains observations outside the pinned stream epoch");
  }
  return Object.freeze({
    ok: true,
    integrityCheck: "ok",
    foreignKeyViolations: 0,
    observationCount,
    checkpoint: Object.freeze({
      streamEpoch,
      lastFinalizedSlot: checkpoints[0].lastFinalizedSlot
    })
  });
}

export function verifySqliteGeyserDatabase(databasePath, { streamEpoch }) {
  if (typeof databasePath !== "string" || databasePath.length === 0 ||
      typeof streamEpoch !== "string" || streamEpoch.length === 0) {
    throw new TypeError("databasePath and pinned streamEpoch are required");
  }
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return inspectOpenDatabase(db, streamEpoch);
  } finally {
    db.close();
  }
}

async function syncFile(path) {
  const handle = await open(path, "r+");
  try { await handle.sync(); } finally { await handle.close(); }
}

async function syncDirectory(path) {
  const handle = await open(path, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}

/**
 * Produce a consistent online SQLite backup, verify its schema/integrity, then
 * publish it atomically without overwriting an existing backup.
 */
export async function createSqliteGeyserBackup({ store, backupPath, streamEpoch }) {
  if (!store || typeof store.backupTo !== "function") {
    throw new TypeError("store must expose backupTo()");
  }
  if (typeof backupPath !== "string" || backupPath.length === 0 ||
      typeof streamEpoch !== "string" || streamEpoch.length === 0) {
    throw new TypeError("backupPath and pinned streamEpoch are required");
  }
  const target = resolve(backupPath);
  const parent = dirname(target);
  const tempDir = await mkdtemp(join(parent, ".geyser-backup-"));
  const tempFile = join(tempDir, "snapshot.sqlite");
  try {
    const pagesCopied = await store.backupTo(tempFile);
    const report = verifySqliteGeyserDatabase(tempFile, { streamEpoch });
    await syncFile(tempFile);
    await link(tempFile, target);
    await syncDirectory(parent);
    return Object.freeze({ path: target, pagesCopied, ...report });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

/**
 * Restore a WAL-aware SQLite snapshot into a new path, validate it, then
 * publish via an atomic hard-link so a crash cannot expose a partial database.
 */
export async function restoreSqliteGeyserDatabase({ backupPath, databasePath, streamEpoch }) {
  if (typeof backupPath !== "string" || backupPath.length === 0 ||
      typeof databasePath !== "string" || databasePath.length === 0 ||
      typeof streamEpoch !== "string" || streamEpoch.length === 0) {
    throw new TypeError("backupPath, databasePath, and pinned streamEpoch are required");
  }
  const source = resolve(backupPath);
  const target = resolve(databasePath);
  if (source === target) throw new Error("restore target must differ from backup source");
  const parent = dirname(target);
  const tempDir = await mkdtemp(join(parent, ".geyser-restore-"));
  const tempFile = join(tempDir, "restored.sqlite");
  try {
    // Use SQLite's online backup API rather than copying only the main file.
    // A valid WAL-mode source may contain committed pages that are not yet
    // checkpointed into the main database file.
    const sourceDb = new DatabaseSync(source, { readOnly: true });
    try {
      await sqliteBackup(sourceDb, tempFile);
    } finally {
      sourceDb.close();
    }
    await syncFile(tempFile);
    const copiedReport = verifySqliteGeyserDatabase(tempFile, { streamEpoch });
    await link(tempFile, target);
    await syncDirectory(parent);
    return Object.freeze({ path: target, ...copiedReport, sourceCheckpoint: copiedReport.checkpoint });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
