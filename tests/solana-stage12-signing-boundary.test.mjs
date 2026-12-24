import test from "node:test";
import assert from "node:assert/strict";
import policy from "../solana-stage12-signing-boundary.js";
import manifest from "../program-manifest.js";

test("Stage 12 keeps execution blocked while the Program Manifest is unapproved", () => {
  const result = policy.evaluatePreSignBoundary({
    transactionGuardResult: { ok: true },
    preSignEvidence: { phase: "pre-sign" }
  });
  assert.equal(result.ok, false);
  assert.equal(result.executionApproval, "BLOCKED");
  assert.match(result.reason, /Program Manifest is not independently approved/);
});

test("Stage 12 never treats confirmed CPI or ALT evidence as pre-sign authorization", () => {
  const result = policy.evaluatePreSignBoundary({
    transactionGuardResult: { ok: true },
    preSignEvidence: {
      phase: "pre-sign",
      signature: "1".repeat(64),
      confirmation: "confirmed",
      cpiTrace: [],
      loadedAddresses: { writable: [], readonly: [] }
    },
    manifestSnapshot: {
      status: "APPROVED",
      executionApprovalGranted: true,
      entries: [{ programId: "program", executionApproved: true }]
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.executionApproval, "BLOCKED");
  assert.match(result.reason, /cannot authorize a pre-sign decision/);
});

test("Stage 12 rejects a failed transaction guard even with a nominally approved manifest", () => {
  const result = policy.evaluatePreSignBoundary({
    transactionGuardResult: { ok: false },
    preSignEvidence: { phase: "pre-sign" },
    manifestSnapshot: {
      status: "APPROVED",
      executionApprovalGranted: true,
      entries: [{ programId: "program", executionApproved: true }]
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /unsigned transaction guard/);
});

test("Stage 12 remains blocked even if all supplied policy inputs appear approved", () => {
  const result = policy.evaluatePreSignBoundary({
    transactionGuardResult: { ok: true },
    preSignEvidence: { phase: "pre-sign" },
    manifestSnapshot: {
      status: "APPROVED",
      executionApprovalGranted: true,
      entries: [{ programId: "program", executionApproved: true }]
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.executionApproval, "BLOCKED");
  assert.match(result.reason, /no signing authorization capability/);
});

test("Stage 12 fails closed on malformed inputs and preserves the repository manifest block", () => {
  assert.equal(policy.evaluatePreSignBoundary(null).ok, false);
  const snapshot = manifest.getProgramManifest();
  assert.equal(snapshot.status, "BLOCKED_REVIEW_REQUIRED");
  assert.equal(snapshot.executionApprovalGranted, false);
  assert.ok(snapshot.entries.every(entry => entry.executionApproved === false));
});
