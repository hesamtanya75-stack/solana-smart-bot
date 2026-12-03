import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReadOnlyGeyserCollector } from "../geyser-readonly-collector.mjs";
import { createSqliteGeyserStore } from "../geyser-readonly-sqlite-store.mjs";
import { normalizeHeliusLaserstreamV2Update } from "../helius-laserstream-event-normalizer.mjs";

const EPOCH = "helius-devnet-session-fixture-1";
const pubkey = Buffer.alloc(32, 1);
const owner = Buffer.alloc(32, 2);
const signature = Buffer.alloc(64, 3);

function accountUpdate(overrides = {}) {
  return {
    filters: ["watched-accounts"],
    account: {
      account: {
        pubkey,
        lamports: "9007199254740993",
        owner,
        executable: false,
        rentEpoch: "0",
        data: Buffer.from([1, 2, 3]),
        writeVersion: "77",
        txnSignature: signature
      },
      slot: "120",
      isStartup: false,
      bankId: "44",
      ...overrides
    },
    slot: undefined,
    transaction: undefined,
    transactionStatus: undefined,
    block: undefined,
    blockMeta: undefined,
    entry: undefined,
    ping: undefined,
    pong: undefined,
    blockFooter: undefined,
    entryUpdateParent: undefined,
    createdAt: new Date("2026-12-03T00:00:00.000Z")
  };
}

test("normalizes SDK v2 account updates using pubkey, slot, writeVersion and bankId identity", () => {
  const result = normalizeHeliusLaserstreamV2Update(accountUpdate(), { streamEpoch: EPOCH });
  assert.equal(result.eventKind, "account");
  assert.equal(result.slot, 120);
  assert.equal(result.streamEpoch, EPOCH);
  assert.equal(result.sourceIdentity.scheme, "helius.laserstream.v2.account-write.v1");
  assert.deepEqual(JSON.parse(result.sourceIdentity.key), [
    result.payload.pubkey, "120", "77", "44"
  ]);
  assert.equal(result.payload.account.lamports, "9007199254740993");
  assert.equal(result.payload.account.data, Buffer.from([1, 2, 3]).toString("base64"));
  assert.match(result.payload.txnSignature, /^[1-9A-HJ-NP-Za-km-z]{80,90}$/);
  assert.equal(result.payload.account.pubkey, undefined);
  assert.equal(result.payload.account.owner, undefined);
  assert.equal(result.payload.isStartup, false);
  assert.equal(Object.isFrozen(result), true);
});

test("rejects account data larger than Solana's 10 MiB runtime limit before copying it", () => {
  const update = accountUpdate();
  update.account.account.data = Buffer.alloc(10 * 1024 * 1024 + 1);
  assert.throws(
    () => normalizeHeliusLaserstreamV2Update(update, { streamEpoch: EPOCH }),
    /exceeds the Solana account data limit/
  );
});

test("accepts account data exactly at Solana's 10 MiB runtime limit", () => {
  const update = accountUpdate();
  update.account.account.data = Buffer.alloc(10 * 1024 * 1024, 0x5a);
  const result = normalizeHeliusLaserstreamV2Update(update, { streamEpoch: EPOCH });
  assert.equal(typeof result.payload.account.data, "string");
  assert.equal(result.payload.account.data.length, Math.ceil((10 * 1024 * 1024) / 3) * 4);
});

test("normalizes SDK v2 transaction identity from exact signature, slot, index and bankId", () => {
  const result = normalizeHeliusLaserstreamV2Update({
    filters: ["watched-transactions"],
    transaction: {
      slot: "121",
      bankId: "45",
      transaction: {
        signature,
        isVote: false,
        index: "9",
        transaction: { message: { accountKeys: [pubkey] } },
        meta: { fee: "5000", err: null }
      }
    },
    account: undefined,
    slot: undefined,
    transactionStatus: undefined,
    block: undefined,
    blockMeta: undefined,
    entry: undefined,
    ping: undefined,
    pong: undefined,
    blockFooter: undefined,
    entryUpdateParent: undefined,
    createdAt: null
  }, { streamEpoch: EPOCH });

  assert.equal(result.eventKind, "transaction");
  assert.equal(result.slot, 121);
  assert.equal(result.sourceIdentity.scheme, "helius.laserstream.v2.transaction.v1");
  const identityParts = JSON.parse(result.sourceIdentity.key);
  assert.match(identityParts[0], /^[1-9A-HJ-NP-Za-km-z]{80,90}$/);
  assert.notEqual(identityParts[0], signature.toString("base64"));
  assert.deepEqual(identityParts.slice(1), ["121", "9", "45"]);
  assert.equal(result.payload.transaction.index, "9");
  assert.equal(result.payload.transaction.transaction.message.accountKeys[0], pubkey.toString("base64"));
});

test("normalizes slot statuses and advances only explicit FINALIZED status", () => {
  const finalized = normalizeHeliusLaserstreamV2Update({
    slot: { slot: "122", parent: "121", status: 2, bankId: "46" },
    account: undefined,
    transaction: undefined,
    transactionStatus: undefined,
    block: undefined,
    blockMeta: undefined,
    entry: undefined,
    ping: undefined,
    pong: undefined,
    blockFooter: undefined,
    entryUpdateParent: undefined,
    filters: [],
    createdAt: null
  }, { streamEpoch: EPOCH });

  assert.equal(finalized.eventKind, "slot");
  assert.equal(finalized.finalized, true);
  assert.equal(finalized.parentSlot, 121);
  assert.equal(finalized.slot, 122);

  const confirmed = normalizeHeliusLaserstreamV2Update({
    slot: { slot: "123", parent: "122", status: 1, bankId: "47" },
    account: undefined,
    transaction: undefined,
    transactionStatus: undefined,
    block: undefined,
    blockMeta: undefined,
    entry: undefined,
    ping: undefined,
    pong: undefined,
    blockFooter: undefined,
    entryUpdateParent: undefined,
    filters: [],
    createdAt: null
  }, { streamEpoch: EPOCH });
  assert.equal(confirmed.finalized, false);
  assert.equal(confirmed.parentSlot, 122);
});

test("rejects missing or ambiguous identity fields rather than inventing IDs", () => {
  const missingSignature = {
    transaction: { slot: "120", transaction: { signature: undefined, index: "1" } },
    account: undefined,
    slot: undefined
  };
  assert.throws(
    () => normalizeHeliusLaserstreamV2Update(missingSignature, { streamEpoch: EPOCH }),
    /missing source field|Uint8Array/
  );

  const missingWriteVersion = accountUpdate();
  delete missingWriteVersion.account.account.writeVersion;
  assert.throws(
    () => normalizeHeliusLaserstreamV2Update(missingWriteVersion, { streamEpoch: EPOCH }),
    /missing source field/
  );

  const ambiguous = { account: {}, transaction: {}, slot: undefined };
  assert.throws(
    () => normalizeHeliusLaserstreamV2Update(ambiguous, { streamEpoch: EPOCH }),
    /exactly one/
  );
});

test("rejects unknown envelope fields, invalid uint64 values, startup slot claims and bad finality", () => {
  assert.throws(
    () => normalizeHeliusLaserstreamV2Update({ ...accountUpdate(), surprise: true }, { streamEpoch: EPOCH }),
    /unknown field/
  );

  const badSlot = accountUpdate();
  badSlot.account.slot = "01";
  assert.throws(
    () => normalizeHeliusLaserstreamV2Update(badSlot, { streamEpoch: EPOCH }),
    /canonical decimal/
  );

  const tooLarge = accountUpdate();
  tooLarge.account.slot = "9007199254740992";
  assert.throws(
    () => normalizeHeliusLaserstreamV2Update(tooLarge, { streamEpoch: EPOCH }),
    /safe integer/
  );

  assert.throws(
    () => normalizeHeliusLaserstreamV2Update({
      slot: { slot: "130", status: 2 },
      account: undefined,
      transaction: undefined
    }, { streamEpoch: EPOCH }),
    /requires a source parent/
  );
});

test("bounds decimal uint64 input before BigInt while preserving the full uint64 range", () => {
  const maxU64 = "18446744073709551615";
  const valid = accountUpdate();
  valid.account.account.lamports = maxU64;
  valid.account.account.rentEpoch = maxU64;
  const normalized = normalizeHeliusLaserstreamV2Update(valid, { streamEpoch: EPOCH });
  assert.equal(normalized.payload.account.lamports, maxU64);
  assert.equal(normalized.payload.account.rentEpoch, maxU64);

  const oversizedLamports = accountUpdate();
  oversizedLamports.account.account.lamports = "9".repeat(100_000);
  assert.throws(
    () => normalizeHeliusLaserstreamV2Update(oversizedLamports, { streamEpoch: EPOCH }),
    /exceeds uint64/
  );

  const oversizedSlot = accountUpdate();
  oversizedSlot.account.slot = "9".repeat(100_000);
  assert.throws(
    () => normalizeHeliusLaserstreamV2Update(oversizedSlot, { streamEpoch: EPOCH }),
    /exceeds uint64/
  );
});

test("converts source bytes to stable base58 identity and base64 payload without mutating input", () => {
  const update = accountUpdate();
  const before = Buffer.from(update.account.account.pubkey);
  const result = normalizeHeliusLaserstreamV2Update(update, { streamEpoch: EPOCH });
  assert.deepEqual(update.account.account.pubkey, before);
  assert.equal(typeof result.sourceIdentity.key, "string");
  assert.equal(result.payload.pubkey.length > 0, true);
  assert.equal(result.payload.owner.length > 0, true);
  assert.equal(typeof result.payload.account.data, "string");
  assert.equal(result.payload.txnSignature.length > 0, true);
});

test("treats absent optional protobuf byte and uint64 fields as absent, not invented values", () => {
  const update = accountUpdate();
  update.account.bankId = null;
  update.account.account.txnSignature = null;
  const result = normalizeHeliusLaserstreamV2Update(update, { streamEpoch: EPOCH });
  assert.deepEqual(JSON.parse(result.sourceIdentity.key), [
    result.payload.pubkey, "120", "77", null
  ]);
  assert.equal(result.payload.txnSignature, undefined);
});

test("rejects unknown nested account fields and accessor-backed source values", () => {
  const update = accountUpdate();
  update.account.account.futureField = "unknown";
  assert.throws(
    () => normalizeHeliusLaserstreamV2Update(update, { streamEpoch: EPOCH }),
    /unknown source field/
  );

  const hostile = accountUpdate();
  Object.defineProperty(hostile.account.account, "writeVersion", {
    enumerable: true,
    get() { throw new Error("must not invoke getter"); }
  });
  assert.throws(
    () => normalizeHeliusLaserstreamV2Update(hostile, { streamEpoch: EPOCH }),
    /accessor/
  );
});

test("normalized provider identities flow through durable collector replay without synthetic IDs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "laserstream-normalizer-"));
  const databasePath = join(directory, "events.sqlite");
  let store;
  try {
    store = createSqliteGeyserStore({ databasePath, streamEpoch: EPOCH });
    await store.initializeCheckpoint({ lastFinalizedSlot: 119 });
    const collector = createReadOnlyGeyserCollector({ store, streamEpoch: EPOCH });
    await collector.start();

    const finalizedSlot = normalizeHeliusLaserstreamV2Update({
      slot: { slot: "120", parent: "119", status: 2, bankId: "44" },
      account: undefined,
      transaction: undefined,
      transactionStatus: undefined,
      block: undefined,
      blockMeta: undefined,
      entry: undefined,
      ping: undefined,
      pong: undefined,
      blockFooter: undefined,
      entryUpdateParent: undefined,
      filters: [],
      createdAt: null
    }, { streamEpoch: EPOCH });
    const slotResult = await collector.ingest(finalizedSlot);
    assert.equal(slotResult.inserted, true);
    assert.equal(slotResult.checkpoint.lastFinalizedSlot, 120);

    const accountEvent = normalizeHeliusLaserstreamV2Update(accountUpdate(), { streamEpoch: EPOCH });
    const accountResult = await collector.ingest(accountEvent);
    assert.equal(accountResult.inserted, true);
    assert.equal(accountResult.sourceIdentity.scheme, "helius.laserstream.v2.account-write.v1");

    const replay = await collector.ingest(accountEvent);
    assert.equal(replay.duplicate, true);
    assert.deepEqual(replay.sourceIdentity, accountResult.sourceIdentity);
    assert.equal(replay.checkpoint.lastFinalizedSlot, 120);
  } finally {
    if (store) await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
