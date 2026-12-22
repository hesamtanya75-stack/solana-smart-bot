import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import artifactBuilder from "../raydium-cpmm-historical-artifact.js";

const { buildHistoricalArtifact } = artifactBuilder;
const SLOT = 484262363;
const lengths = { poolStateRaw: 637, ammConfigRaw: 236, vault0Raw: 178, vault1Raw: 165 };

function raw(length, fill) {
  const bytes = Buffer.alloc(length, fill);
  return {
    base64: bytes.toString("base64"),
    byteLength: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex")
  };
}

function evidence() {
  const value = {
    ok: true,
    source: "helius-getHistoricalAccountInfo",
    historicalSlot: SLOT,
    transactionSignature: "4y9wM2cukoYRJnoS3vNNai9CJmrcdXWjaQNMuRx8rKrDyizFvWPmyBJtGSE8RWyMTgaZkrVD8EejaJwfPwjtFMEg",
    transactionIndex: 42,
    historicalPosition: "immediately-after-transaction",
    commitment: "finalized",
    programId: "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C",
    poolAddress: "uQSejNKHSTUSxKz3a33G9ZT5F3YFN4HaUG1aYZMkFye",
    ammConfigAddress: "CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ",
    historicalContextSlot: SLOT + 10,
    poolLastUpdatedAt: { slot: SLOT - 1, transactionIndex: 5 },
    ammConfigLastUpdatedAt: { slot: SLOT - 20, transactionIndex: 1 },
    vault0LastUpdatedAt: { slot: SLOT, transactionIndex: 42 },
    vault1LastUpdatedAt: { slot: SLOT - 3, transactionIndex: 2 },
    poolFields: { authBump: 253 },
    configFields: { index: 11 },
    vault0Fields: { amount: "123", authority: "vault-authority", transferFeeAmount: { withheldAmount: "7" } },
    vault1Fields: { amount: "456", authority: "vault-authority", transferFeeAmount: null },
    historicalPoolStateVerified: true,
    historicalAmmConfigVerified: true,
    historicalVault0Verified: true,
    historicalVault1Verified: true
  };
  for (const [field, length] of Object.entries(lengths)) value[field] = raw(length, Object.keys(lengths).indexOf(field) + 1);
  return value;
}

test("historical CPMM artifact preserves all four raw accounts, cursors, and decoded fields", () => {
  const artifact = buildHistoricalArtifact(evidence());
  for (const field of Object.keys(lengths)) {
    assert.equal(artifact[field].byteLength, lengths[field]);
    assert.match(artifact[field].sha256, /^[a-f0-9]{64}$/);
    assert.equal(Buffer.from(artifact[field].base64, "base64").length, lengths[field]);
  }
  assert.equal(artifact.historicalSlot, SLOT);
  assert.equal(artifact.transactionIndex, 42);
  assert.deepEqual(artifact.vault0LastUpdatedAt, { slot: SLOT, transactionIndex: 42 });
  assert.equal(artifact.vault0Fields.transferFeeAmount.withheldAmount, "7");
  assert.equal(artifact.vault1Fields.amount, "456");
  assert.equal(artifact.executionApproval, "BLOCKED");
  assert.equal(artifact.signingAllowed, false);
  assert.equal(artifact.submissionAllowed, false);
});

test("historical CPMM artifact rejects a missing vault raw account", () => {
  const value = evidence();
  delete value.vault1Raw;
  assert.throws(() => buildHistoricalArtifact(value), /vault1Raw raw bytes or SHA-256 evidence is missing/);
});

test("historical CPMM artifact rejects raw bytes with a mismatched SHA-256", () => {
  const value = evidence();
  value.vault0Raw.sha256 = "0".repeat(64);
  assert.throws(() => buildHistoricalArtifact(value), /vault0Raw raw bytes do not match the recorded SHA-256/);
});

test("historical CPMM artifact rejects a last-write cursor after the target transaction", () => {
  const value = evidence();
  value.vault1LastUpdatedAt = { slot: SLOT, transactionIndex: 43 };
  assert.throws(() => buildHistoricalArtifact(value), /vault1LastUpdatedAt historical last-write cursor is after the target transaction/);
});
