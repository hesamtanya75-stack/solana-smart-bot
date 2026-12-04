import { createHash } from "node:crypto";

const TOKEN_ACCOUNT_EVENT_KEYS = [
  "accountPubkey", "ownerProgramId", "lamports", "executable",
  "rentEpoch", "dataBase64", "isStartup"
];
const TOKEN_STATE_KEYS = [
  "ownerProgramId", "lamports", "executable", "rentEpoch", "dataHex", "sha256"
];

function canonicalBase58Bytes(value, expectedLength) {
  const maxEncodedLength = Math.ceil(expectedLength * Math.log(256) / Math.log(58));
  if (typeof value !== "string" || value.length < 1 ||
      value.length > maxEncodedLength ||
      !/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) return false;
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const character of value) number = number * 58n + BigInt(alphabet.indexOf(character));
  let bytes = 0;
  while (number > 0n) { number >>= 8n; bytes++; }
  let leading = 0;
  while (value[leading] === "1") leading++;
  return leading + bytes === expectedLength;
}

function canonicalPublicKey(value) {
  return typeof value === "string" && value.length >= 32 && value.length <= 44 &&
    canonicalBase58Bytes(value, 32);
}

function plainDataRecord(value, requiredKeys, optionalKeys = []) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== "string" ||
      (!requiredKeys.includes(key) && !optionalKeys.includes(key))) ||
      !requiredKeys.every(key => Object.hasOwn(value, key))) return false;
  return keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && "value" in descriptor && descriptor.enumerable === true;
  });
}

function snapshot(value, budget = { nodes: 0, stringBytes: 0 }) {
  function visit(input, depth) {
    if (++budget.nodes > 100000 || depth > 16) throw new Error("account event correlation exceeds structural limits");
    if (input === null || typeof input === "boolean") return input;
    if (typeof input === "string") {
      budget.stringBytes += Buffer.byteLength(input, "utf8");
      if (budget.stringBytes > 4 * 1024 * 1024) throw new Error("account event correlation exceeds string limit");
      return input;
    }
    if (typeof input === "number") {
      if (!Number.isSafeInteger(input)) throw new Error("account event correlation requires safe integers");
      return input;
    }
    if (!input || typeof input !== "object") throw new Error("account event correlation contains unsupported values");
    if (Array.isArray(input)) {
      if (Object.getPrototypeOf(input) !== Array.prototype) throw new Error("account event array is not plain");
      const length = Object.getOwnPropertyDescriptor(input, "length")?.value;
      if (!Number.isSafeInteger(length) || length < 0 || length > 65536) throw new Error("account event array length is invalid");
      const keys = Reflect.ownKeys(input);
      if (keys.length !== length + 1 || !keys.includes("length")) throw new Error("account event array is sparse or decorated");
      const output = [];
      for (let i = 0; i < length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(input, String(i));
        if (!descriptor || !("value" in descriptor) || descriptor.enumerable !== true) {
          throw new Error("account event array contains an accessor or hole");
        }
        output.push(visit(descriptor.value, depth + 1));
      }
      return output;
    }
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) throw new Error("account event record is not plain");
    const keys = Reflect.ownKeys(input);
    if (keys.length > 256 || keys.some(key => typeof key !== "string")) throw new Error("account event record has unsupported keys");
    const output = Object.create(null);
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor || !("value" in descriptor) || descriptor.enumerable !== true) {
        throw new Error("account event record contains an accessor or hidden field");
      }
      output[key] = visit(descriptor.value, depth + 1);
    }
    return output;
  }
  return visit(value, 0);
}

function reject(reason) {
  return Object.freeze({
    schema: "solana-historical-account-write-event-correlation/v1",
    status: "rejected",
    accountWriteEventsCorrelated: false,
    historicalAccountStateVerified: false,
    verified: false,
    reason
  });
}

/**
 * Performs a one-to-one consistency join between transaction-bound normalized
 * Geyser account.update records and the write rows retained in account evidence.
 * It does not derive missing pre-state, prove event delivery completeness, or
 * establish canonical ledger provenance.
 */
export function correlateHistoricalAccountWriteEvents(events, evidence) {
  try {
    const safeEvents = snapshot(events);
    const safeEvidence = snapshot(evidence);
    if (!Array.isArray(safeEvents) ||
        safeEvidence.schema !== "solana-historical-token-account-state-evidence/v1" ||
        !Array.isArray(safeEvidence.accounts) ||
        !plainDataRecord(safeEvidence.transaction, [
          "signature", "slot", "transactionIndex", "blockhash"
        ])) return reject("invalid-event-or-account-evidence-envelope");

    const tx = safeEvidence.transaction;
    if (!canonicalBase58Bytes(tx.signature, 64) || !canonicalBase58Bytes(tx.blockhash, 32) ||
        !Number.isSafeInteger(tx.slot) || tx.slot < 1 ||
        !Number.isSafeInteger(tx.transactionIndex) || tx.transactionIndex < 0) {
      return reject("invalid-target-transaction-binding");
    }

    const evidenceWrites = new Map();
    const evidenceAccountPubkeys = new Set();
    for (const account of safeEvidence.accounts) {
      if (!plainDataRecord(account, ["pubkey", "preState", "writes", "postState"]) ||
          !Array.isArray(account.writes) ||
          !canonicalPublicKey(account.pubkey) ||
          evidenceAccountPubkeys.has(account.pubkey)) return reject("invalid-account-write-evidence");
      evidenceAccountPubkeys.add(account.pubkey);
      for (const write of account.writes) {
        if (!plainDataRecord(write, [
          "slot", "transactionSignature", "transactionIndex", "writeVersion", "state"
        ]) || !plainDataRecord(write.state, TOKEN_STATE_KEYS)) {
          return reject("invalid-account-write-evidence");
        }
        const key = account.pubkey + ":" + write.writeVersion;
        if (evidenceWrites.has(key)) return reject("duplicate-account-write-evidence-key");
        evidenceWrites.set(key, { pubkey: account.pubkey, write });
      }
    }

    const observed = new Set();
    let matched = 0;
    for (const event of safeEvents) {
      if (!plainDataRecord(event, [
        "schema", "clusterGenesisHash", "providerId", "streamId", "streamEpoch",
        "sequence", "eventKind", "payload", "sourceContext"
      ], ["slot", "transactionSignature", "transactionIndex", "writeVersion"])) {
        return reject("invalid-event-envelope");
      }
      if (event.schema !== "solana-historical-capture-event/v1") {
        return reject("unsupported-event-schema");
      }
      if (event.eventKind !== "account.update" ||
          event.transactionSignature !== tx.signature) continue;
      if (event.slot !== tx.slot || event.transactionIndex !== tx.transactionIndex) {
        return reject("target-transaction-account-update-binding-mismatch");
      }
      if (!plainDataRecord(event.payload, TOKEN_ACCOUNT_EVENT_KEYS) ||
          !canonicalPublicKey(event.payload.accountPubkey)) {
        return reject("target-account-update-payload-is-incomplete-or-unsupported");
      }
      if (!evidenceAccountPubkeys.has(event.payload.accountPubkey)) continue;

      if (!Number.isSafeInteger(event.writeVersion) || event.writeVersion < 0 ||
          event.payload.isStartup !== false ||
          !canonicalPublicKey(event.payload.ownerProgramId) ||
          !Number.isSafeInteger(event.payload.lamports) || event.payload.lamports < 0 ||
          typeof event.payload.executable !== "boolean" ||
          !Number.isSafeInteger(event.payload.rentEpoch) || event.payload.rentEpoch < 0 ||
          typeof event.payload.dataBase64 !== "string" ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(event.payload.dataBase64)) {
        return reject("target-account-update-payload-is-incomplete-or-unsupported");
      }
      const bytes = Buffer.from(event.payload.dataBase64, "base64");
      if (bytes.toString("base64") !== event.payload.dataBase64) {
        return reject("target-account-update-data-is-not-canonical-base64");
      }
      const key = event.payload.accountPubkey + ":" + event.writeVersion;
      const retained = evidenceWrites.get(key);
      if (!retained || observed.has(key)) return reject("account-update-event-has-no-unique-evidence-write");
      const state = retained.write.state;
      const digest = createHash("sha256").update(bytes).digest("hex");
      if (retained.write.slot !== tx.slot ||
          retained.write.transactionSignature !== tx.signature ||
          retained.write.transactionIndex !== tx.transactionIndex ||
          retained.write.writeVersion !== event.writeVersion ||
          state.ownerProgramId !== event.payload.ownerProgramId ||
          state.lamports !== event.payload.lamports ||
          state.executable !== event.payload.executable ||
          state.rentEpoch !== event.payload.rentEpoch ||
          state.dataHex !== bytes.toString("hex") ||
          !/^(?:[0-9a-f]{2})*$/.test(state.dataHex) ||
          state.sha256 !== digest ||
          !/^[0-9a-f]{64}$/.test(state.sha256)) {
        return reject("account-update-event-does-not-match-retained-write-state");
      }
      observed.add(key);
      matched++;
    }

    if (matched === 0 || observed.size !== evidenceWrites.size) {
      return reject("account-write-event-and-evidence-inventory-is-not-one-to-one");
    }
    return Object.freeze({
      schema: "solana-historical-account-write-event-correlation/v1",
      status: "transaction-bound-account-write-events-correlated",
      accountWriteEventsCorrelated: true,
      correlatedWriteCount: matched,
      targetTransactionSignature: tx.signature,
      targetTransactionSlot: tx.slot,
      targetTransactionIndex: tx.transactionIndex,
      historicalAccountStateVerified: false,
      providerEventCompletenessVerified: false,
      verified: false,
      limitations: Object.freeze([
        "only-retained-target-transaction-account-writes-are-correlated",
        "pre-state-provenance-and-post-state-completeness-remain-unverified",
        "provider-delivery-completeness-and-canonical-ledger-provenance-remain-unverified"
      ])
    });
  } catch {
    return reject("account-event-correlation-input-inspection-failed");
  }
}
