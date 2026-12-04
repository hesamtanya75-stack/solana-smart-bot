import { createHash } from "node:crypto";

const TOKEN_PROGRAM_IDS = new Set([
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
]);
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const ACCOUNT_STATE_KEYS = [
  "ownerProgramId", "lamports", "executable", "rentEpoch", "dataHex", "sha256"
];

function isBase58(value, decodedLength) {
  const maxEncodedLength = Math.ceil(decodedLength * Math.log(256) / Math.log(58));
  if (typeof value !== "string" || value.length > maxEncodedLength ||
      !/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) return false;
  let number = 0n;
  for (const character of value) {
    const digit = BASE58.indexOf(character);
    if (digit < 0) return false;
    number = number * 58n + BigInt(digit);
  }
  const bytes = [];
  while (number > 0n) {
    bytes.unshift(Number(number & 255n));
    number >>= 8n;
  }
  for (let index = 0; index < value.length && value[index] === "1"; index++) bytes.unshift(0);
  return bytes.length === decodedLength;
}

function hasExactKeys(value, expected) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype &&
       Object.getPrototypeOf(value) !== null)) return false;
  const keys = Reflect.ownKeys(value);
  return keys.length === expected.length &&
    keys.every(key => typeof key === "string" && expected.includes(key)) &&
    expected.every(key => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor && "value" in descriptor && descriptor.enumerable;
    });
}


function isDenseDataArray(value, maxLength = Number.MAX_SAFE_INTEGER) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length > maxLength) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== value.length + 1 || !keys.includes("length")) return false;
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) return false;
  }
  return true;
}

function hasOnlyDataKeys(value, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Reflect.ownKeys(value);
  return (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null) &&
    keys.every(key => typeof key === "string" && allowed.includes(key)) &&
    keys.every(key => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor && "value" in descriptor && descriptor.enumerable;
    });
}

function validStateShape(state) {
  if (!hasExactKeys(state, ACCOUNT_STATE_KEYS) ||
      !TOKEN_PROGRAM_IDS.has(state.ownerProgramId) ||
      !Number.isSafeInteger(state.lamports) || state.lamports < 0 ||
      typeof state.executable !== "boolean" ||
      !Number.isSafeInteger(state.rentEpoch) || state.rentEpoch < 0 ||
      typeof state.dataHex !== "string" || state.dataHex.length > 32768 ||
      state.dataHex.length % 2 !== 0 || !/^(?:[0-9a-f]{2})*$/i.test(state.dataHex) ||
      typeof state.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(state.sha256)) return false;
  return createHash("sha256").update(Buffer.from(state.dataHex, "hex")).digest("hex") === state.sha256;
}

function sameState(left, right) {
  return ACCOUNT_STATE_KEYS.every(key => left[key] === right[key]);
}

/**
 * Checks the shape, account-state digests, and transaction/write ordering of
 * a Geyser-derived historical evidence bundle. It deliberately does not
 * authenticate the capture operator, prove stream completeness, or verify
 * ledger finality. A successful result is structural validation only.
 */
function validateHistoricalTokenAccountStateEvidenceUnchecked(evidence, expected = {}) {
  const maxTotalWrites = 512;
  const fail = reason => Object.freeze({
    schema: "solana-historical-token-account-state-evidence/v1",
    status: "rejected",
    verified: false,
    structuralValidation: false,
    reason
  });
  if (!hasOnlyDataKeys(expected, ["signature", "slot", "transactionIndex"])) {
    return fail("invalid-expected-transaction-binding");
  }
  const topKeys = ["schema", "transaction", "capture", "accounts"];
  if (!hasExactKeys(evidence, topKeys) ||
      evidence.schema !== "solana-historical-token-account-state-evidence/v1") {
    return fail("invalid-evidence-envelope");
  }
  const transactionKeys = ["signature", "slot", "transactionIndex", "blockhash"];
  const tx = evidence.transaction;
  if (!hasExactKeys(tx, transactionKeys) ||
      !isBase58(tx.signature, 64) || !Number.isSafeInteger(tx.slot) || tx.slot < 1 ||
      !Number.isSafeInteger(tx.transactionIndex) || tx.transactionIndex < 0 ||
      !isBase58(tx.blockhash, 32)) return fail("invalid-target-transaction-binding");
  if ((expected.signature !== undefined && expected.signature !== tx.signature) ||
      (expected.slot !== undefined && expected.slot !== tx.slot) ||
      (expected.transactionIndex !== undefined && expected.transactionIndex !== tx.transactionIndex)) {
    return fail("target-transaction-binding-mismatch");
  }

  const captureKeys = ["providerId", "streamId", "startupSnapshotComplete",
    "accountUpdatesComplete", "transactionNotificationsComplete",
    "rootedSlot", "rootedBlockhash", "gaps"];
  const capture = evidence.capture;
  if (!hasExactKeys(capture, captureKeys) ||
      typeof capture.providerId !== "string" || capture.providerId.length < 1 ||
      capture.providerId.length > 128 ||
      typeof capture.streamId !== "string" || capture.streamId.length < 1 ||
      capture.streamId.length > 128 ||
      capture.startupSnapshotComplete !== true ||
      capture.accountUpdatesComplete !== true ||
      capture.transactionNotificationsComplete !== true ||
      !Number.isSafeInteger(capture.rootedSlot) || capture.rootedSlot < tx.slot ||
      !isBase58(capture.rootedBlockhash, 32) ||
      !isDenseDataArray(capture.gaps, 0) || capture.gaps.length !== 0) {
    return fail("capture-coverage-or-root-attestation-incomplete");
  }

  if (!isDenseDataArray(evidence.accounts, 64) || evidence.accounts.length < 1) return fail("invalid-account-state-set");
  const seenAccounts = new Set();
  let totalWrites = 0;
  for (const account of evidence.accounts) {
    if (!hasExactKeys(account, ["pubkey", "preState", "writes", "postState"]) ||
        !isBase58(account.pubkey, 32) || seenAccounts.has(account.pubkey) ||
        !validStateShape(account.preState) || !validStateShape(account.postState) ||
        !isDenseDataArray(account.writes, 128)) {
      return fail("invalid-or-duplicate-account-state");
    }
    totalWrites += account.writes.length;
    if (totalWrites > maxTotalWrites) return fail("account-state-write-limit-exceeded");
    seenAccounts.add(account.pubkey);
    let previousWriteVersion = -1;
    let expectedPostState = account.preState;
    for (const write of account.writes) {
      if (!hasExactKeys(write, ["slot", "transactionSignature", "transactionIndex",
        "writeVersion", "state"]) ||
          write.slot !== tx.slot || write.transactionSignature !== tx.signature ||
          write.transactionIndex !== tx.transactionIndex ||
          !Number.isSafeInteger(write.writeVersion) || write.writeVersion <= previousWriteVersion ||
          !validStateShape(write.state)) {
        return fail("invalid-or-ambiguous-target-transaction-write");
      }
      previousWriteVersion = write.writeVersion;
      expectedPostState = write.state;
    }
    if (!sameState(expectedPostState, account.postState)) {
      return fail("post-state-does-not-match-ordered-transaction-writes");
    }
  }
  return Object.freeze({
    schema: "solana-historical-token-account-state-evidence/v1",
    status: "structurally-valid-unauthenticated",
    verified: false,
    structuralValidation: true,
    transactionSlot: tx.slot,
    transactionIndex: tx.transactionIndex,
    accountCount: evidence.accounts.length,
    captureProviderId: capture.providerId,
    limitations: Object.freeze([
      "capture-attestations-are-untrusted-input",
      "provider-identity-and-stream-completeness-not-cryptographically-authenticated",
      "rooted-ledger-lineage-not-independently-verified",
      "transaction-index-and-write-version-correlation-not-independently-verified",
      "account-data-digests-prove-integrity-only-not-provenance"
    ])
  });
}


/**
 * Converts hostile Proxy/descriptor inspection failures into a stable rejected
 * result. The inner validator still performs structural checks only; this
 * wrapper does not authenticate capture provenance or ledger completeness.
 */
export function validateHistoricalTokenAccountStateEvidence(evidence, expected = {}) {
  try {
    return validateHistoricalTokenAccountStateEvidenceUnchecked(evidence, expected);
  } catch {
    return Object.freeze({
      schema: "solana-historical-token-account-state-evidence/v1",
      status: "rejected",
      verified: false,
      structuralValidation: false,
      reason: "evidence-inspection-failed"
    });
  }
}
