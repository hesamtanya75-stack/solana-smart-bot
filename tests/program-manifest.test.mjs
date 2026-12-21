import test from "node:test";
import assert from "node:assert/strict";
import manifest from "../program-manifest.js";

test("V29 manifest pins unique canonical program identities", () => {
  const entries = manifest.getProgramManifest().entries;
  assert.equal(entries.length, 5);
  assert.equal(new Set(entries.map(entry => entry.programId)).size, entries.length);
  assert.equal(manifest.PROGRAM_IDS.system, "11111111111111111111111111111111");
  assert.equal(manifest.PROGRAM_IDS.jupiterV6, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
});

test("manifest records the pinned Jupiter V6 schema and narrow decoder scope", () => {
  const entry = manifest.getProgramEntry(manifest.PROGRAM_IDS.jupiterV6);
  assert.ok(entry);
  assert.equal(entry.schemaSource.repository, "jup-ag/jupiter-cpi");
  assert.equal(entry.schemaSource.path, "idl.json");
  assert.equal(entry.schemaSource.commit, "12bc5f67b94a2c3edc74d6e721a19442124a0bad");
  assert.equal(entry.supportedInstructions.length, 5);
  assert.equal(entry.evidenceScope, "instruction-data-plus-route-key-signer-and-message-privilege-derivation");
  assert.deepEqual(entry.accountBindingInstructions, ["route"]);
  assert.equal(entry.messagePrivilegeDerivation, "compiled-header-and-v0-alt-ordering");
  assert.equal(entry.walletAtaEvidenceBinding, "legacy-route-source-and-user-destination-only");
  assert.equal(entry.destinationVaultEvidenceBinding, "BLOCKED-independent-AMM-vault-authority-provenance-not-implemented");
  assert.equal(entry.ammPoolIdentityEvidence, "BLOCKED-no-AMM-specific-pool-state-decoder-or-independent-PDA-authority-verifier");
  assert.equal(entry.poolIdentityVerified, false);
  assert.equal(entry.legacyRouteEventAuthority, "pinned-derived-PDA-D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf");
  assert.equal(entry.writablePrivilegesVerified, true);
});

test("no program is approved for transaction execution before independent review", () => {
  const snapshot = manifest.getProgramManifest();
  assert.equal(snapshot.status, "BLOCKED_REVIEW_REQUIRED");
  assert.equal(snapshot.executionApprovalGranted, false);
  for (const entry of snapshot.entries) {
    assert.equal(entry.executionApproved, false, entry.name);
    assert.equal(manifest.isExecutionApprovedProgram(entry.programId), false, entry.name);
  }
  assert.equal(manifest.isExecutionApprovedProgram("11111111111111111111111111111111"), false);
  assert.equal(manifest.isExecutionApprovedProgram("11111111111111111111111111111112"), false);
});

test("manifest and entries are immutable", () => {
  const snapshot = manifest.getProgramManifest();
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.entries), true);
  for (const entry of snapshot.entries) assert.equal(Object.isFrozen(entry), true);
});
