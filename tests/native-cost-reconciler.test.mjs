import test from "node:test";
import assert from "node:assert/strict";
import { reconcileNativeCosts } from "../native-cost-reconciler.mjs";

const FEE_PAYER = "11111111111111111111111111111111";
const SOURCE_TOKEN_ACCOUNT = "So11111111111111111111111111111111111111112";
const DESTINATION_TOKEN_ACCOUNT = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

const COVERAGE_REQUIREMENTS = [
  "instructionCoverageComplete",
  "accountRolesVerified",
  "accountOwnershipVerified",
  "wrappedSolLifecycleVerified",
  "rentLifecycleVerified",
  "tipClassificationVerified",
  "otherOutflowsClassified",
  "baseFeeRateVerified",
  "computeBudgetVerified",
  "semanticCpiVerified",
  "routeValueFlowVerified",
  "noUnknownInstructions"
];

function validReconciliationInput(coverage = {}) {
  return {
    amountLamports: "1000",
    feePayer: FEE_PAYER,
    transactionFeeLamports: "5000",
    baseFeeLamports: "5000",
    priorityFeeLamports: "0",
    computeUnitPriceMicroLamports: "0",
    computeUnitLimit: 1,
    transactionAccountCount: 3,
    resolvedAccountKeys: [FEE_PAYER, SOURCE_TOKEN_ACCOUNT, DESTINATION_TOKEN_ACCOUNT],
    nativeBalanceDeltas: [
      { accountIndex: 0, pubkey: FEE_PAYER, deltaLamports: "-6000" },
      { accountIndex: 1, pubkey: SOURCE_TOKEN_ACCOUNT, deltaLamports: "1000" },
      { accountIndex: 2, pubkey: DESTINATION_TOKEN_ACCOUNT, deltaLamports: "0" }
    ],
    movements: [
      {
        evidenceId: "principal-1",
        kind: "token-principal",
        sourcePubkey: SOURCE_TOKEN_ACCOUNT,
        destinationPubkey: DESTINATION_TOKEN_ACCOUNT,
        amountLamports: "1000",
        verified: true
      },
      {
        evidenceId: "wsol-funding-1",
        kind: "wsol-funding",
        sourcePubkey: FEE_PAYER,
        destinationPubkey: SOURCE_TOKEN_ACCOUNT,
        amountLamports: "1000",
        verified: true
      }
    ],
    principalEvidence: {
      evidenceId: "principal-1",
      inputMint: "So11111111111111111111111111111111111111112",
      sourceTokenAccountPubkey: SOURCE_TOKEN_ACCOUNT,
      destinationTokenAccountPubkey: DESTINATION_TOKEN_ACCOUNT,
      ownerPubkey: FEE_PAYER,
      amountLamports: "1000",
      verified: true,
      semanticVerification: true
    },
    coverage
  };
}

test("native cost reconciliation handles V1 absolute priority fees without CU-price arithmetic", () => {
  const coverage = Object.fromEntries(COVERAGE_REQUIREMENTS.map(key => [key, true]));
  const input = validReconciliationInput(coverage);
  input.transactionFeeLamports = "5017";
  input.priorityFeeLamports = "17";
  input.priorityFeeSource = "v1-message-config";
  input.computeUnitPriceMicroLamports = null;
  input.nativeBalanceDeltas[0].deltaLamports = "-6017";
  const result = reconcileNativeCosts(input);
  assert.equal(result.nativeCostReconciliationComplete, true);
  assert.equal(result.allInCostsVerified, true);
  assert.deepEqual(result.costs, {
    priorityFeeSource: "v1-message-config",
    computeUnitPriceMicroLamports: null,
    computeUnitLimit: 1,
    maxPriorityFeeLamports: 17,
    baseFeeLamports: 5000,
    tipLamports: 0,
    rentLamports: 0,
    otherOutflowLamports: 0,
    totalFeeLamports: 5017,
    totalLamports: 6017
  });
});

test("native cost reconciliation rejects V1 priority fees represented as a CU price", () => {
  const input = validReconciliationInput();
  input.priorityFeeSource = "v1-message-config";
  input.computeUnitPriceMicroLamports = "17";
  assert.throws(() => reconcileNativeCosts(input), /must not be represented as a compute-unit price/);
});

test("native cost reconciliation rejects non-enumerable wrapped SOL principal evidence fields", () => {
  const input = validReconciliationInput();
  delete input.principalEvidence.verified;
  Object.defineProperty(input.principalEvidence, "verified", {
    value: true,
    enumerable: false,
    configurable: true
  });

  assert.throws(
    () => reconcileNativeCosts(input),
    /Wrapped-SOL principal evidence/
  );
});

test("native cost reconciliation validates principal evidence keys from the same descriptor snapshot", () => {
  const input = validReconciliationInput();
  const target = { ...input.principalEvidence, hiddenFromSecondOwnKeysCall: "unexpected" };
  const requiredKeys = Object.keys(input.principalEvidence);
  let ownKeysCalls = 0;
  input.principalEvidence = new Proxy(target, {
    ownKeys(object) {
      ownKeysCalls++;
      return ownKeysCalls === 1 ? Reflect.ownKeys(object) : requiredKeys;
    }
  });

  assert.throws(
    () => reconcileNativeCosts(input),
    /Wrapped-SOL principal evidence/
  );
  assert.equal(ownKeysCalls, 1);
});

test("native cost reconciliation fails closed when independent coverage attestations are absent", () => {
  const result = reconcileNativeCosts(validReconciliationInput());

  assert.equal(result.nativeCostReconciliationComplete, false);
  assert.equal(result.allInCostsVerified, false);
  assert.equal(result.costs, null);
  assert.deepEqual(
    result.blockers,
    COVERAGE_REQUIREMENTS.map(key => "missing-" + key)
  );
});

test("native cost reconciliation fails closed when any required coverage attestation is false", () => {
  const coverage = Object.fromEntries(COVERAGE_REQUIREMENTS.map(key => [key, true]));
  coverage.semanticCpiVerified = false;

  const result = reconcileNativeCosts(validReconciliationInput(coverage));

  assert.equal(result.nativeCostReconciliationComplete, false);
  assert.equal(result.allInCostsVerified, false);
  assert.equal(result.costs, null);
  assert.deepEqual(result.blockers, ["missing-semanticCpiVerified"]);
});


test("native cost reconciliation does not execute accessor-backed coverage attestations", () => {
  const coverage = Object.fromEntries(COVERAGE_REQUIREMENTS.map(key => [key, true]));
  let getterCalls = 0;
  delete coverage.semanticCpiVerified;
  Object.defineProperty(coverage, "semanticCpiVerified", {
    enumerable: true,
    configurable: true,
    get() {
      getterCalls++;
      return true;
    }
  });

  const result = reconcileNativeCosts(validReconciliationInput(coverage));

  assert.equal(getterCalls, 0);
  assert.equal(result.nativeCostReconciliationComplete, false);
  assert.equal(result.allInCostsVerified, false);
  assert.equal(result.costs, null);
  assert.deepEqual(result.blockers, ["missing-semanticCpiVerified"]);
});


test("native cost reconciliation rejects non-enumerable coverage attestations", () => {
  const coverage = Object.fromEntries(COVERAGE_REQUIREMENTS.map(key => [key, true]));
  delete coverage.semanticCpiVerified;
  Object.defineProperty(coverage, "semanticCpiVerified", {
    value: true,
    enumerable: false,
    configurable: true
  });

  const result = reconcileNativeCosts(validReconciliationInput(coverage));

  assert.equal(result.nativeCostReconciliationComplete, false);
  assert.equal(result.allInCostsVerified, false);
  assert.equal(result.costs, null);
  assert.deepEqual(result.blockers, ["missing-semanticCpiVerified"]);
});


test("native cost reconciliation binds each balance row to its finalized transaction account index", () => {
  const input = validReconciliationInput(Object.fromEntries(COVERAGE_REQUIREMENTS.map(key => [key, true])));
  input.nativeBalanceDeltas[1] = { ...input.nativeBalanceDeltas[1], pubkey: DESTINATION_TOKEN_ACCOUNT };
  assert.throws(() => reconcileNativeCosts(input), /does not match the finalized transaction account key/);
});

test("native cost reconciliation rejects duplicate or incomplete finalized account-key inventories", () => {
  const duplicate = validReconciliationInput();
  duplicate.resolvedAccountKeys[2] = SOURCE_TOKEN_ACCOUNT;
  assert.throws(() => reconcileNativeCosts(duplicate), /duplicated/);

  const incomplete = validReconciliationInput();
  incomplete.resolvedAccountKeys.pop();
  assert.throws(() => reconcileNativeCosts(incomplete), /do not cover every finalized transaction account/);
});

test("native cost reconciliation returns costs only after exact indexed balance and movement reconciliation", () => {
  const coverage = Object.fromEntries(COVERAGE_REQUIREMENTS.map(key => [key, true]));
  const result = reconcileNativeCosts(validReconciliationInput(coverage));
  assert.equal(result.nativeCostReconciliationComplete, true);
  assert.equal(result.allInCostsVerified, true);
  assert.deepEqual(result.blockers, []);
  assert.equal(result.costs.totalFeeLamports, 5000);
  assert.equal(result.costs.totalLamports, 6000);
});

test("native cost reconciliation counts rent refunds, tips and other outflows without netting unrelated inflows", () => {
  const coverage = Object.fromEntries(COVERAGE_REQUIREMENTS.map(key => [key, true]));
  const rentAccount = "Vote111111111111111111111111111111111111111";
  const tipRecipient = "Stake11111111111111111111111111111111111111";
  const otherRecipient = "ComputeBudget111111111111111111111111111111";
  const unrelatedSender = "AddressLookupTab1e1111111111111111111111111";
  const input = validReconciliationInput(coverage);
  input.transactionFeeLamports = "5001";
  input.baseFeeLamports = "5000";
  input.priorityFeeLamports = "1";
  input.computeUnitPriceMicroLamports = "1000";
  input.computeUnitLimit = 500;
  input.transactionAccountCount = 7;
  input.resolvedAccountKeys = [
    FEE_PAYER, SOURCE_TOKEN_ACCOUNT, DESTINATION_TOKEN_ACCOUNT,
    rentAccount, tipRecipient, otherRecipient, unrelatedSender
  ];
  input.nativeBalanceDeltas = [
    { accountIndex: 0, pubkey: FEE_PAYER, deltaLamports: "-5686" },
    { accountIndex: 1, pubkey: SOURCE_TOKEN_ACCOUNT, deltaLamports: "1000" },
    { accountIndex: 2, pubkey: DESTINATION_TOKEN_ACCOUNT, deltaLamports: "0" },
    { accountIndex: 3, pubkey: rentAccount, deltaLamports: "150" },
    { accountIndex: 4, pubkey: tipRecipient, deltaLamports: "25" },
    { accountIndex: 5, pubkey: otherRecipient, deltaLamports: "10" },
    { accountIndex: 6, pubkey: unrelatedSender, deltaLamports: "-500" }
  ];
  input.movements.push(
    {
      evidenceId: "rent-deposit-1", kind: "rent-deposit",
      sourcePubkey: FEE_PAYER, destinationPubkey: rentAccount,
      amountLamports: "200", rentId: "ata-1", verified: true
    },
    {
      evidenceId: "rent-refund-1", kind: "rent-refund",
      sourcePubkey: rentAccount, destinationPubkey: FEE_PAYER,
      amountLamports: "50", rentId: "ata-1", verified: true
    },
    {
      evidenceId: "tip-1", kind: "tip",
      sourcePubkey: FEE_PAYER, destinationPubkey: tipRecipient,
      amountLamports: "25", verified: true
    },
    {
      evidenceId: "other-outflow-1", kind: "other-outflow",
      sourcePubkey: FEE_PAYER, destinationPubkey: otherRecipient,
      amountLamports: "10", verified: true
    },
    {
      evidenceId: "unrelated-inflow-1", kind: "unrelated-inflow",
      sourcePubkey: unrelatedSender, destinationPubkey: FEE_PAYER,
      amountLamports: "500", verified: true
    }
  );

  const result = reconcileNativeCosts(input);

  assert.equal(result.nativeCostReconciliationComplete, true);
  assert.equal(result.allInCostsVerified, true);
  assert.deepEqual(result.costs, {
    priorityFeeSource: "compute-unit-price",
    computeUnitPriceMicroLamports: "1000",
    computeUnitLimit: 500,
    maxPriorityFeeLamports: 1,
    baseFeeLamports: 5000,
    tipLamports: 25,
    rentLamports: 150,
    otherOutflowLamports: 10,
    totalFeeLamports: 5186,
    totalLamports: 6186
  });
});

test("native cost reconciliation accepts a verified rent refund to a distinct close destination", () => {
  const coverage = Object.fromEntries(COVERAGE_REQUIREMENTS.map(key => [key, true]));
  const rentAccount = "Vote111111111111111111111111111111111111111";
  const closeDestination = "Stake11111111111111111111111111111111111111";
  const input = validReconciliationInput(coverage);
  input.transactionAccountCount = 5;
  input.resolvedAccountKeys.push(rentAccount, closeDestination);
  input.nativeBalanceDeltas = [
    { accountIndex: 0, pubkey: FEE_PAYER, deltaLamports: "-6200" },
    { accountIndex: 1, pubkey: SOURCE_TOKEN_ACCOUNT, deltaLamports: "1000" },
    { accountIndex: 2, pubkey: DESTINATION_TOKEN_ACCOUNT, deltaLamports: "0" },
    { accountIndex: 3, pubkey: rentAccount, deltaLamports: "150" },
    { accountIndex: 4, pubkey: closeDestination, deltaLamports: "50" }
  ];
  input.movements.push(
    {
      evidenceId: "rent-deposit-distinct-destination",
      kind: "rent-deposit",
      sourcePubkey: FEE_PAYER,
      destinationPubkey: rentAccount,
      amountLamports: "200",
      rentId: "closed-token-account",
      verified: true
    },
    {
      evidenceId: "rent-refund-distinct-destination",
      kind: "rent-refund",
      sourcePubkey: rentAccount,
      destinationPubkey: closeDestination,
      amountLamports: "50",
      rentId: "closed-token-account",
      verified: true
    }
  );

  const result = reconcileNativeCosts(input);
  assert.equal(result.nativeCostReconciliationComplete, true);
  assert.equal(result.allInCostsVerified, true);
  assert.equal(result.costs.rentLamports, 150);
  assert.equal(result.costs.totalFeeLamports, 5150);
});

test("native cost reconciliation rejects a rent refund routed outside the finalized account inventory", () => {
  const coverage = Object.fromEntries(COVERAGE_REQUIREMENTS.map(key => [key, true]));
  const input = validReconciliationInput(coverage);
  const rentAccount = "Vote111111111111111111111111111111111111111";
  const wrongRefundDestination = "Stake11111111111111111111111111111111111111";
  input.transactionAccountCount = 4;
  input.resolvedAccountKeys.push(rentAccount);
  input.nativeBalanceDeltas.push({
    accountIndex: 3, pubkey: rentAccount, deltaLamports: "200"
  });
  input.movements.push({
    evidenceId: "rent-deposit-1", kind: "rent-deposit",
    sourcePubkey: FEE_PAYER, destinationPubkey: rentAccount,
    amountLamports: "200", rentId: "ata-1", verified: true
  });
  input.movements.push({
    evidenceId: "rent-refund-1", kind: "rent-refund",
    sourcePubkey: rentAccount, destinationPubkey: wrongRefundDestination,
    amountLamports: "50", rentId: "ata-1", verified: true
  });

  assert.throws(() => reconcileNativeCosts(input), /Native movement accounts are absent/);
});



test("native cost reconciliation rejects top-level accessor-backed request fields without executing them", () => {
  const input = validReconciliationInput();
  let getterCalls = 0;
  delete input.amountLamports;
  Object.defineProperty(input, "amountLamports", {
    enumerable: true,
    configurable: true,
    get() {
      getterCalls++;
      return "1000";
    }
  });

  assert.throws(() => reconcileNativeCosts(input), /must contain only enumerable own data fields/);
  assert.equal(getterCalls, 0);
});


test("native cost reconciliation rejects oversized signed balance deltas before BigInt parsing", () => {
  const input = validReconciliationInput();
  input.nativeBalanceDeltas[0].deltaLamports = "-" + "9".repeat(10000);
  assert.throws(() => reconcileNativeCosts(input), /oversized string field|invalid delta or duplicate account/);
});

test("native cost reconciliation rejects signed balance deltas outside the u64 balance range", () => {
  const input = validReconciliationInput();
  input.nativeBalanceDeltas[0].deltaLamports = "18446744073709551616";
  assert.throws(() => reconcileNativeCosts(input), /invalid delta or duplicate account/);
});


test("native cost reconciliation rejects oversized movement evidence identifiers", () => {
  const input = validReconciliationInput();
  input.movements[0].evidenceId = "e".repeat(513);
  assert.throws(() => reconcileNativeCosts(input), /oversized string field/);
});

test("native cost reconciliation rejects oversized rent identifiers", () => {
  const coverage = Object.fromEntries(COVERAGE_REQUIREMENTS.map(key => [key, true]));
  const input = validReconciliationInput(coverage);
  input.movements.push({
    evidenceId: "rent-deposit", kind: "rent-deposit", sourcePubkey: FEE_PAYER,
    destinationPubkey: "Vote111111111111111111111111111111111111111",
    amountLamports: "1", verified: true, rentId: "r".repeat(513)
  });
  assert.throws(() => reconcileNativeCosts(input), /oversized string field/);
});
