import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import artifactBuilder from "../raydium-cpmm-historical-artifact.js";

const { buildHistoricalArtifact } = artifactBuilder;
const SLOT = 484262363;

function forgedEvidence() {
  const raw = {};
  for (const [field, length, fill] of [
    ["poolStateRaw", 637, 1],
    ["ammConfigRaw", 236, 2],
    ["vault0Raw", 178, 3],
    ["vault1Raw", 165, 4]
  ]) {
    const bytes = Buffer.alloc(length, fill);
    raw[field] = {
      base64: bytes.toString("base64"),
      byteLength: length,
      sha256: createHash("sha256").update(bytes).digest("hex")
    };
  }
  return {
    ok: true,
    source: "helius-getHistoricalAccountInfo",
    historicalSlot: SLOT,
    transactionSignature: "4y9wM2cukoYRJnoS3vNNai9CJmrcdXWjaQNMuRx8rKrDyizFvWPmyBJtGSE8RWyMTgaZkrVD8EejaJwfPwjtFMEg",
    transactionIndex: 42,
    historicalPosition: "immediately-after-transaction",
    commitment: "finalized",
    poolLastUpdatedAt: { slot: SLOT - 1, transactionIndex: 1 },
    ammConfigLastUpdatedAt: { slot: SLOT - 1, transactionIndex: 1 },
    vault0LastUpdatedAt: { slot: SLOT - 1, transactionIndex: 1 },
    vault1LastUpdatedAt: { slot: SLOT - 1, transactionIndex: 1 },
    historicalPoolStateVerified: true,
    historicalAmmConfigVerified: true,
    historicalVault0Verified: true,
    historicalVault1Verified: true,
    ...raw
  };
}

test("rejects a fully populated but forged historical evidence object", () => {
  const forged = forgedEvidence();
  assert.throws(
    () => buildHistoricalArtifact(forged),
    /must originate from the verified historical RPC adapter/
  );
});

test("rejects a shallow copy of a verified-looking evidence object", () => {
  const forged = forgedEvidence();
  assert.throws(
    () => buildHistoricalArtifact({ ...forged }),
    /must originate from the verified historical RPC adapter/
  );
});

test("rejects partially flagged evidence before inspecting artifact fields", () => {
  const forged = forgedEvidence();
  forged.historicalVault1Verified = false;
  assert.throws(
    () => buildHistoricalArtifact(forged),
    /must originate from the verified historical RPC adapter/
  );
});

test("rejects missing raw account bytes when no verified adapter provenance exists", () => {
  const forged = forgedEvidence();
  delete forged.vault1Raw;
  assert.throws(
    () => buildHistoricalArtifact(forged),
    /must originate from the verified historical RPC adapter/
  );
});
