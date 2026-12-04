import test from "node:test";
import assert from "node:assert/strict";
import { correlateGeyserV3AccountUpdates } from "../geyser-v3-exact-signature-correlation.mjs";

const signature = "1".repeat(64);
const otherSignature = "1".repeat(63) + "2";
const account = "1".repeat(32);

function accountUpdate(overrides = {}) {
  return {
    accountPubkey: account,
    slot: 101,
    isStartup: false,
    transactionSignature: signature,
    writeVersion: 8,
    ...overrides
  };
}
function transactionUpdate(overrides = {}) {
  return {
    signature,
    slot: 101,
    transactionIndex: 4,
    ...overrides
  };
}

test("joins V3 account notifications by exact signature and slot", () => {
  const result = correlateGeyserV3AccountUpdates(
    [accountUpdate()],
    [transactionUpdate()]
  );
  assert.equal(result.correlated, true);
  assert.equal(result.correlationMode, "exact-signature-slot-with-explicit-bank-fork-disambiguation");
  assert.equal(result.accountUpdates[0].transactionIndex, 4);
  assert.equal(result.transactionIndexSource, "matching-transaction-notification");
  assert.equal(result.providerEventCompletenessVerified, false);
  assert.equal(result.historicalAccountStateVerified, false);
  assert.equal(result.verified, false);
});

test("supports multiple account writes in increasing write-version order", () => {
  const result = correlateGeyserV3AccountUpdates(
    [accountUpdate({ writeVersion: 8 }), accountUpdate({ writeVersion: 9 })],
    [transactionUpdate()]
  );
  assert.equal(result.correlated, true);
  assert.deepEqual(result.accountUpdates.map(item => item.writeVersion), [8, 9]);
});

test("rejects missing exact signature or slot matches", () => {
  const cases = [
    [[accountUpdate()], [transactionUpdate({ signature: otherSignature })]],
    [[accountUpdate()], [transactionUpdate({ slot: 102 })]]
  ];
  for (const [accounts, transactions] of cases) {
    const result = correlateGeyserV3AccountUpdates(accounts, transactions);
    assert.equal(result.correlated, false);
    assert.equal(result.reason, "matching-transaction-notification-missing");
  }
});

test("rejects duplicate transaction notifications for the same signature and slot", () => {
  const result = correlateGeyserV3AccountUpdates(
    [accountUpdate()],
    [transactionUpdate(), transactionUpdate({ transactionIndex: 5 })]
  );
  assert.equal(result.correlated, false);
  assert.equal(result.reason, "duplicate-transaction-signature-slot-or-ambiguous-bank-identity");
});

test("rejects two different signatures claiming the same transaction index in one bank slot", () => {
  const result = correlateGeyserV3AccountUpdates(
    [accountUpdate(), accountUpdate({ accountPubkey: "1".repeat(31) + "2", transactionSignature: otherSignature, writeVersion: 3 })],
    [
      transactionUpdate({ bankIdentity: "bank-a" }),
      transactionUpdate({ signature: otherSignature, transactionIndex: 4, bankIdentity: "bank-a" })
    ]
  );
  assert.equal(result.correlated, false);
  assert.equal(result.reason, "duplicate-transaction-index-within-slot");
});

test("rejects reused indexes when either transaction lacks an explicit bank identity", () => {
  const transactions = [
    transactionUpdate(),
    transactionUpdate({ signature: otherSignature, transactionIndex: 4, bankIdentity: "bank-a" })
  ];
  for (const ordered of [transactions, [...transactions].reverse()]) {
    const result = correlateGeyserV3AccountUpdates(
      [
        accountUpdate(),
        accountUpdate({ accountPubkey: "1".repeat(31) + "2", transactionSignature: otherSignature, writeVersion: 3 })
      ],
      ordered
    );
    assert.equal(result.correlated, false);
    assert.equal(result.reason, "duplicate-transaction-index-within-slot");
  }
});

test("rejects reused indexes when neither transaction has a bank identity", () => {
  const result = correlateGeyserV3AccountUpdates(
    [
      accountUpdate(),
      accountUpdate({ accountPubkey: "1".repeat(31) + "2", transactionSignature: otherSignature, writeVersion: 3 })
    ],
    [
      transactionUpdate(),
      transactionUpdate({ signature: otherSignature, transactionIndex: 4 })
    ]
  );
  assert.equal(result.correlated, false);
  assert.equal(result.reason, "duplicate-transaction-index-within-slot");
});

test("allows the same transaction index in distinct explicitly identified bank forks", () => {
  const result = correlateGeyserV3AccountUpdates(
    [
      accountUpdate({ bankIdentity: "bank-a" }),
      accountUpdate({ accountPubkey: "1".repeat(31) + "2", transactionSignature: otherSignature, writeVersion: 3, bankIdentity: "bank-b" })
    ],
    [
      transactionUpdate({ bankIdentity: "bank-a" }),
      transactionUpdate({ signature: otherSignature, transactionIndex: 4, bankIdentity: "bank-b" })
    ]
  );
  assert.equal(result.correlated, true);
  assert.deepEqual(result.accountUpdates.map(item => item.transactionIndex), [4, 4]);
});

test("rejects startup snapshots as transaction-caused writes", () => {
  const result = correlateGeyserV3AccountUpdates(
    [accountUpdate({ isStartup: true, transactionSignature: null })],
    [transactionUpdate()]
  );
  assert.equal(result.correlated, false);
  assert.equal(result.reason, "startup-snapshot-is-not-a-transaction-write");
});

test("rejects conflicting or one-sided bank identity", () => {
  const mismatch = correlateGeyserV3AccountUpdates(
    [accountUpdate({ bankIdentity: "bank-a" })],
    [transactionUpdate({ bankIdentity: "bank-b" })]
  );
  assert.equal(mismatch.reason, "bank-identity-mismatch");

  const missing = correlateGeyserV3AccountUpdates(
    [accountUpdate({ bankIdentity: "bank-a" })],
    [transactionUpdate()]
  );
  assert.equal(missing.reason, "bank-identity-presence-mismatch");
});

test("rejects duplicate or out-of-order write versions per account and slot", () => {
  for (const versions of [[8, 8], [9, 8]]) {
    const result = correlateGeyserV3AccountUpdates(
      versions.map(writeVersion => accountUpdate({ writeVersion })),
      [transactionUpdate()]
    );
    assert.equal(result.correlated, false);
    assert.equal(result.reason, "account-write-version-is-duplicate-or-out-of-order");
  }
});

test("correlates the same transaction signature independently across distinct bank forks", () => {
  const result = correlateGeyserV3AccountUpdates(
    [
      accountUpdate({ writeVersion: 9, bankIdentity: "bank-a" }),
      accountUpdate({ writeVersion: 3, bankIdentity: "bank-b" })
    ],
    [
      transactionUpdate({ bankIdentity: "bank-a", transactionIndex: 4 }),
      transactionUpdate({ bankIdentity: "bank-b", transactionIndex: 5 })
    ]
  );
  assert.equal(result.correlated, true);
  assert.deepEqual(result.accountUpdates.map(item => item.writeVersion), [9, 3]);
  assert.deepEqual(result.accountUpdates.map(item => item.transactionIndex), [4, 5]);
  assert.deepEqual(result.accountUpdates.map(item => item.bankIdentity), ["bank-a", "bank-b"]);
});

test("allows a transaction index to repeat only across distinct explicit bank forks", () => {
  const result = correlateGeyserV3AccountUpdates(
    [
      accountUpdate({ writeVersion: 9, bankIdentity: "bank-a" }),
      accountUpdate({ writeVersion: 3, bankIdentity: "bank-b" })
    ],
    [
      transactionUpdate({ bankIdentity: "bank-a", transactionIndex: 4 }),
      transactionUpdate({ bankIdentity: "bank-b", transactionIndex: 4 })
    ]
  );
  assert.equal(result.correlated, true);
  assert.deepEqual(result.accountUpdates.map(item => item.transactionIndex), [4, 4]);
  assert.deepEqual(result.accountUpdates.map(item => item.bankIdentity), ["bank-a", "bank-b"]);
});

test("rejects duplicate signature-slot observations within the same bank fork", () => {
  const result = correlateGeyserV3AccountUpdates(
    [accountUpdate({ bankIdentity: "bank-a" })],
    [
      transactionUpdate({ bankIdentity: "bank-a", transactionIndex: 4 }),
      transactionUpdate({ bankIdentity: "bank-a", transactionIndex: 5 })
    ]
  );
  assert.equal(result.correlated, false);
  assert.equal(result.reason, "duplicate-transaction-signature-slot-or-ambiguous-bank-identity");
});

test("rejects mixed bank-identity presence for a repeated signature and slot", () => {
  const result = correlateGeyserV3AccountUpdates(
    [accountUpdate({ bankIdentity: "bank-a" })],
    [
      transactionUpdate({ bankIdentity: "bank-a" }),
      transactionUpdate()
    ]
  );
  assert.equal(result.correlated, false);
  assert.equal(result.reason, "duplicate-transaction-signature-slot-or-ambiguous-bank-identity");
});

test("still rejects out-of-order write versions within the same bank fork", () => {
  const result = correlateGeyserV3AccountUpdates(
    [
      accountUpdate({ writeVersion: 9, bankIdentity: "bank-a" }),
      accountUpdate({ writeVersion: 3, bankIdentity: "bank-a" })
    ],
    [transactionUpdate({ bankIdentity: "bank-a" })]
  );
  assert.equal(result.correlated, false);
  assert.equal(result.reason, "account-write-version-is-duplicate-or-out-of-order");
});

test("rejects invalid source transaction index instead of inferring one", () => {
  const result = correlateGeyserV3AccountUpdates(
    [accountUpdate()],
    [transactionUpdate({ transactionIndex: -1 })]
  );
  assert.equal(result.correlated, false);
  assert.equal(result.reason, "transaction-notification-fields-invalid");
});

test("rejects malformed public keys and signatures", () => {
  const badAccount = correlateGeyserV3AccountUpdates(
    [accountUpdate({ accountPubkey: "not-base58-0" })],
    [transactionUpdate()]
  );
  assert.equal(badAccount.reason, "account-notification-fields-invalid");

  const badSignature = correlateGeyserV3AccountUpdates(
    [accountUpdate({ transactionSignature: "2".repeat(63) })],
    [transactionUpdate()]
  );
  assert.equal(badSignature.reason, "account-notification-fields-invalid");
});

test("rejects hostile accessors without invoking getters", () => {
  const event = accountUpdate();
  let invoked = false;
  Object.defineProperty(event, "transactionSignature", {
    enumerable: true,
    get() { invoked = true; throw new Error("must not execute"); }
  });
  const result = correlateGeyserV3AccountUpdates([event], [transactionUpdate()]);
  assert.equal(result.correlated, false);
  assert.equal(result.reason, "event-input-inspection-failed");
  assert.equal(invoked, false);
});
