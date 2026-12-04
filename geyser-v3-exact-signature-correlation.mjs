const MAX_EVENTS = 4096;

function validBase58(value, bytes) {
  if (typeof value !== "string" || value.length < 1 ||
      value.length > Math.ceil(bytes * Math.log(256) / Math.log(58)) ||
      !/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) return false;
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const character of value) number = number * 58n + BigInt(alphabet.indexOf(character));
  let length = 0;
  while (number > 0n) { length++; number >>= 8n; }
  for (let index = 0; index < value.length && value[index] === "1"; index++) length++;
  return length === bytes;
}

function snapshotRecord(value, required, optional = []) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("event record is not an object");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new Error("event record is not plain");
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== "string" ||
      (!required.includes(key) && !optional.includes(key))) ||
      !required.every(key => keys.includes(key))) {
    throw new Error("event record has missing or unsupported fields");
  }
  const output = Object.create(null);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
      throw new Error("event record contains an accessor or hidden field");
    }
    output[key] = descriptor.value;
  }
  return output;
}

function snapshotArray(value, label) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw new Error(label + " must be a plain array");
  }
  const length = Object.getOwnPropertyDescriptor(value, "length")?.value;
  if (!Number.isSafeInteger(length) || length < 1 || length > MAX_EVENTS) {
    throw new Error(label + " length is invalid");
  }
  const keys = Reflect.ownKeys(value);
  if (keys.length !== length + 1 || !keys.includes("length")) {
    throw new Error(label + " is sparse or decorated");
  }
  const output = [];
  for (let index = 0; index < length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
      throw new Error(label + " contains an accessor or hole");
    }
    output.push(descriptor.value);
  }
  return output;
}

function reject(reason) {
  return Object.freeze({
    schema: "solana-geyser-v3-exact-signature-correlation/v1",
    status: "rejected",
    correlated: false,
    providerEventCompletenessVerified: false,
    historicalAccountStateVerified: false,
    verified: false,
    reason
  });
}

/**
 * Joins caller-supplied Yellowstone V3 account observations to transaction
 * notifications by exact signature and slot, using an explicit bank identity
 * to distinguish fork observations when supplied. The transaction notification
 * is the sole source of transactionIndex. This is a local correlation check,
 * not a provider ingestion, completeness, or historical-ledger verifier.
 */
export function correlateGeyserV3AccountUpdates(accountUpdates, transactionUpdates) {
  try {
    const rawAccounts = snapshotArray(accountUpdates, "account updates");
    const rawTransactions = snapshotArray(transactionUpdates, "transaction updates");
    if (rawAccounts.length + rawTransactions.length > MAX_EVENTS) {
      return reject("combined-event-count-exceeds-limit");
    }

    const accounts = rawAccounts.map(value => snapshotRecord(value, [
      "accountPubkey", "slot", "isStartup", "transactionSignature", "writeVersion"
    ], ["bankIdentity"]));
    const transactions = rawTransactions.map(value => snapshotRecord(value, [
      "signature", "slot", "transactionIndex"
    ], ["bankIdentity"]));

    const transactionByKey = new Map();
    const transactionIndexBySlot = new Map();
    for (const transaction of transactions) {
      if (!validBase58(transaction.signature, 64) ||
          !Number.isSafeInteger(transaction.slot) || transaction.slot < 1 ||
          !Number.isSafeInteger(transaction.transactionIndex) || transaction.transactionIndex < 0 ||
          (Object.hasOwn(transaction, "bankIdentity") &&
            (typeof transaction.bankIdentity !== "string" ||
             transaction.bankIdentity.length < 1 || transaction.bankIdentity.length > 128))) {
        return reject("transaction-notification-fields-invalid");
      }
      const key = transaction.signature + ":" + transaction.slot;
      const hasBankIdentity = Object.hasOwn(transaction, "bankIdentity");
      const bankIdentity = hasBankIdentity ? transaction.bankIdentity : null;
      let transactionsForFork = transactionByKey.get(key);
      if (!transactionsForFork) {
        transactionsForFork = new Map();
        transactionByKey.set(key, transactionsForFork);
      }
      if (transactionsForFork.has(bankIdentity) ||
          (transactionsForFork.size > 0 &&
            (transactionsForFork.has(null) || bankIdentity === null))) {
        return reject("duplicate-transaction-signature-slot-or-ambiguous-bank-identity");
      }
      let indexes = transactionIndexBySlot.get(transaction.slot);
      if (!indexes) {
        indexes = new Map();
        transactionIndexBySlot.set(transaction.slot, indexes);
      }
      const identities = indexes.get(transaction.transactionIndex);
      if (identities) {
        // Reused indexes are only distinguishable across explicitly identified forks.
        if (!hasBankIdentity || identities.has(null) || identities.has(bankIdentity)) {
          return reject("duplicate-transaction-index-within-slot");
        }
        identities.add(bankIdentity);
      } else {
        indexes.set(transaction.transactionIndex, new Set([bankIdentity]));
      }
      transactionsForFork.set(bankIdentity, transaction);
    }

    const lastWriteVersionByAccountSlot = new Map();
    const correlated = [];
    for (const account of accounts) {
      if (account.isStartup === true) return reject("startup-snapshot-is-not-a-transaction-write");
      if (account.isStartup !== false ||
          !validBase58(account.accountPubkey, 32) ||
          !validBase58(account.transactionSignature, 64) ||
          !Number.isSafeInteger(account.slot) || account.slot < 1 ||
          !Number.isSafeInteger(account.writeVersion) || account.writeVersion < 0 ||
          (Object.hasOwn(account, "bankIdentity") &&
            (typeof account.bankIdentity !== "string" ||
             account.bankIdentity.length < 1 || account.bankIdentity.length > 128))) {
        return reject("account-notification-fields-invalid");
      }

      const writeKey = account.accountPubkey + ":" + account.slot + ":" +
        (Object.hasOwn(account, "bankIdentity") ? account.bankIdentity : "");
      const previousWriteVersion = lastWriteVersionByAccountSlot.get(writeKey);
      if (previousWriteVersion !== undefined && account.writeVersion <= previousWriteVersion) {
        return reject("account-write-version-is-duplicate-or-out-of-order");
      }
      lastWriteVersionByAccountSlot.set(writeKey, account.writeVersion);

      const transactionsForSlot = transactionByKey.get(
        account.transactionSignature + ":" + account.slot
      );
      if (!transactionsForSlot) return reject("matching-transaction-notification-missing");
      const accountHasBank = Object.hasOwn(account, "bankIdentity");
      const accountBankIdentity = accountHasBank ? account.bankIdentity : null;
      if (accountHasBank !== !transactionsForSlot.has(null)) {
        return reject("bank-identity-presence-mismatch");
      }
      const transaction = transactionsForSlot.get(accountBankIdentity);
      if (!transaction) return reject("bank-identity-mismatch");

      correlated.push(Object.freeze({
        accountPubkey: account.accountPubkey,
        slot: account.slot,
        transactionSignature: account.transactionSignature,
        transactionIndex: transaction.transactionIndex,
        writeVersion: account.writeVersion,
        ...(accountHasBank ? { bankIdentity: account.bankIdentity } : {})
      }));
    }

    return Object.freeze({
      schema: "solana-geyser-v3-exact-signature-correlation/v1",
      status: "correlated-v3-source-observations-not-authenticated",
      correlationMode: "exact-signature-slot-with-explicit-bank-fork-disambiguation",
      correlated: true,
      accountUpdateCount: accounts.length,
      transactionNotificationCount: transactions.length,
      correlatedAccountUpdateCount: correlated.length,
      accountUpdates: Object.freeze(correlated),
      transactionIndexSource: "matching-transaction-notification",
      providerEventCompletenessVerified: false,
      historicalAccountStateVerified: false,
      verified: false,
      limitations: Object.freeze([
        "caller-supplied-records-only-no-provider-ingestion-or-authentication",
        "exact-signature-slot-join-does-not-prove-provider-delivery-completeness",
        "transaction-index-is-copied-from-the-matching-transaction-notification",
        "no-finalized-ledger-or-historical-account-state-corroboration"
      ])
    });
  } catch {
    return reject("event-input-inspection-failed");
  }
}
