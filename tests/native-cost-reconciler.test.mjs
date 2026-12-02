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
