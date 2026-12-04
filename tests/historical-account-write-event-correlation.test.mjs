import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { correlateHistoricalAccountWriteEvents } from "../historical-account-write-event-correlation.mjs";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function encodeBase58(bytes) {
  let number = 0n;
  for (const byte of bytes) number = number * 256n + BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    encoded = ALPHABET[Number(number % 58n)] + encoded;
    number /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    encoded = "1" + encoded;
  }
  return encoded;
}
const signature = "1".repeat(64);
const pubkey = "So11111111111111111111111111111111111111112";
const owner = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const data = Buffer.from("01020304", "hex");

function makeEvidence() {
  const state = {
    ownerProgramId: owner,
    lamports: 2039280,
    executable: false,
    rentEpoch: 0,
    dataHex: data.toString("hex"),
    sha256: createHash("sha256").update(data).digest("hex")
  };
  return {
    schema: "solana-historical-token-account-state-evidence/v1",
    transaction: { signature, slot: 101, transactionIndex: 4, blockhash: encodeBase58(new Uint8Array(32).fill(2)) },
    accounts: [{
      pubkey,
      preState: state,
      writes: [{
        slot: 101,
        transactionSignature: signature,
        transactionIndex: 4,
        writeVersion: 9,
        state
      }],
      postState: state
    }]
  };
}
function makeEvents() {
  return [{
    schema: "solana-historical-capture-event/v1",
    clusterGenesisHash: "3".repeat(32),
    providerId: "provider-a",
    streamId: "stream-a",
    streamEpoch: "epoch-a",
    sequence: 8,
    eventKind: "account.update",
    slot: 101,
    transactionSignature: signature,
    transactionIndex: 4,
    writeVersion: 9,
    payload: {
      accountPubkey: pubkey,
      ownerProgramId: owner,
      lamports: 2039280,
      executable: false,
      rentEpoch: 0,
      dataBase64: data.toString("base64"),
      isStartup: false
    },
    sourceContext: { commitment: "confirmed" }
  }];
}

test("correlates an exact transaction-bound account update to its retained write bytes", () => {
  const result = correlateHistoricalAccountWriteEvents(makeEvents(), makeEvidence());
  assert.equal(result.accountWriteEventsCorrelated, true);
  assert.equal(result.correlatedWriteCount, 1);
  assert.equal(result.historicalAccountStateVerified, false);
  assert.equal(result.providerEventCompletenessVerified, false);
  assert.equal(result.verified, false);
});

test("rejects account event data that differs from retained write state", () => {
  const events = makeEvents();
  events[0].payload.dataBase64 = Buffer.from("05060708", "hex").toString("base64");
  const result = correlateHistoricalAccountWriteEvents(events, makeEvidence());
  assert.equal(result.status, "rejected");
  assert.equal(result.reason, "account-update-event-does-not-match-retained-write-state");
  assert.equal(result.verified, false);
});

test("rejects an event inventory that omits a retained transaction write", () => {
  const result = correlateHistoricalAccountWriteEvents([], makeEvidence());
  assert.equal(result.status, "rejected");
  assert.equal(result.reason, "account-write-event-and-evidence-inventory-is-not-one-to-one");
});

test("rejects startup snapshots attributed to a transaction", () => {
  const events = makeEvents();
  events[0].payload.isStartup = true;
  const result = correlateHistoricalAccountWriteEvents(events, makeEvidence());
  assert.equal(result.status, "rejected");
  assert.equal(result.reason, "target-account-update-payload-is-incomplete-or-unsupported");
});

test("rejects duplicate account write events", () => {
  const events = makeEvents();
  events.push({ ...events[0], sequence: 9 });
  const result = correlateHistoricalAccountWriteEvents(events, makeEvidence());
  assert.equal(result.status, "rejected");
  assert.equal(result.reason, "account-update-event-has-no-unique-evidence-write");
});

test("rejects hostile accessors without executing them", () => {
  const events = makeEvents();
  let invoked = false;
  Object.defineProperty(events[0].payload, "dataBase64", {
    enumerable: true,
    get() { invoked = true; throw new Error("must not execute"); }
  });
  const result = correlateHistoricalAccountWriteEvents(events, makeEvidence());
  assert.equal(result.status, "rejected");
  assert.equal(result.reason, "account-event-correlation-input-inspection-failed");
  assert.equal(invoked, false);
});


test("ignores same-transaction account writes outside the tracked token-account inventory", () => {
  const events = makeEvents();
  events.push({
    ...events[0],
    sequence: 9,
    writeVersion: 10,
    payload: { ...events[0].payload, accountPubkey: "11111111111111111111111111111111" }
  });
  const result = correlateHistoricalAccountWriteEvents(events, makeEvidence());
  assert.equal(result.accountWriteEventsCorrelated, true);
  assert.equal(result.correlatedWriteCount, 1);
  assert.equal(result.verified, false);
});

test("rejects a target-signature account update with a conflicting slot or transaction index", () => {
  const events = makeEvents();
  events[0].transactionIndex = 5;
  const result = correlateHistoricalAccountWriteEvents(events, makeEvidence());
  assert.equal(result.status, "rejected");
  assert.equal(result.reason, "target-transaction-account-update-binding-mismatch");
  assert.equal(result.verified, false);
});


test("rejects malformed transaction signatures and blockhashes at the helper boundary", () => {
  for (const field of ["signature", "blockhash"]) {
    const evidence = makeEvidence();
    evidence.transaction[field] = "not-base58";
    const result = correlateHistoricalAccountWriteEvents(makeEvents(), evidence);
    assert.equal(result.status, "rejected");
    assert.equal(result.reason, "invalid-target-transaction-binding");
    assert.equal(result.verified, false);
  }
});

test("rejects oversized Base58 transaction identities before integer decoding", () => {
  for (const field of ["signature", "blockhash"]) {
    const evidence = makeEvidence();
    evidence.transaction[field] = "1".repeat(100000);
    const result = correlateHistoricalAccountWriteEvents(makeEvents(), evidence);
    assert.equal(result.status, "rejected");
    assert.equal(result.reason, "invalid-target-transaction-binding");
    assert.equal(result.verified, false);
  }
});

test("rejects negative transaction slots and indexes at the helper boundary", () => {
  for (const [field, value] of [["slot", -1], ["transactionIndex", -1]]) {
    const evidence = makeEvidence();
    evidence.transaction[field] = value;
    const result = correlateHistoricalAccountWriteEvents(makeEvents(), evidence);
    assert.equal(result.status, "rejected");
    assert.equal(result.reason, "invalid-target-transaction-binding");
    assert.equal(result.verified, false);
  }
});


test("rejects unsupported event and evidence schemas", () => {
  const evidence = makeEvidence();
  evidence.schema = "solana-historical-token-account-state-evidence/v999";
  const badEvidence = correlateHistoricalAccountWriteEvents(makeEvents(), evidence);
  assert.equal(badEvidence.status, "rejected");
  assert.equal(badEvidence.reason, "invalid-event-or-account-evidence-envelope");

  const events = makeEvents();
  events[0].schema = "solana-historical-capture-event/v999";
  const badEvent = correlateHistoricalAccountWriteEvents(events, makeEvidence());
  assert.equal(badEvent.status, "rejected");
  assert.equal(badEvent.reason, "unsupported-event-schema");
});
