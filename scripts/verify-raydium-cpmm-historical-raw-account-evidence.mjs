"use strict";

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const fs = require("node:fs");
const {
  HISTORICAL_SLOT,
  fetchAndVerifyHistoricalRaydiumCpmmRawAccountEvidence
} = require("../raydium-cpmm-historical-account-evidence.js");

const EXPECTED_RAW_LENGTHS = Object.freeze({
  poolStateRaw: 637,
  ammConfigRaw: 236,
  vault0Raw: 178,
  vault1Raw: 165
});

function verifiedRawArtifact(raw, label, expectedLength) {
  if (!raw || typeof raw.base64 !== "string" ||
      typeof raw.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(raw.sha256)) {
    throw new Error(label + " raw bytes or SHA-256 evidence is missing");
  }
  const bytes = Buffer.from(raw.base64, "base64");
  if (bytes.toString("base64") !== raw.base64 || bytes.length !== expectedLength ||
      raw.byteLength !== expectedLength) {
    throw new Error(label + " raw Base64 or pinned byte length is invalid");
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== raw.sha256) throw new Error(label + " raw bytes do not match the recorded SHA-256");
  return Object.freeze({ base64: raw.base64, byteLength: bytes.length, sha256 });
}

export function buildHistoricalArtifact(evidence) {
  if (!evidence || evidence.ok !== true ||
      evidence.historicalSlot !== HISTORICAL_SLOT ||
      evidence.commitment !== "finalized" ||
      evidence.historicalPosition !== "immediately-after-transaction" ||
      !Number.isSafeInteger(evidence.transactionIndex) || evidence.transactionIndex < 0) {
    throw new Error("verified finalized historical CPMM transaction-position evidence is required");
  }
  for (const flag of [
    "historicalPoolStateVerified",
    "historicalAmmConfigVerified",
    "historicalVault0Verified",
    "historicalVault1Verified"
  ]) {
    if (evidence[flag] !== true) throw new Error(flag + " must be true before artifact creation");
  }
  const raw = {};
  for (const [field, length] of Object.entries(EXPECTED_RAW_LENGTHS)) {
    raw[field] = verifiedRawArtifact(evidence[field], field, length);
  }
  for (const field of ["poolLastUpdatedAt", "ammConfigLastUpdatedAt", "vault0LastUpdatedAt", "vault1LastUpdatedAt"]) {
    const cursor = evidence[field];
    if (!cursor || !Number.isSafeInteger(cursor.slot) || cursor.slot > HISTORICAL_SLOT) {
      throw new Error(field + " historical last-write cursor is missing or invalid");
    }
    if (cursor.slot === HISTORICAL_SLOT &&
        (!Number.isSafeInteger(cursor.transactionIndex) || cursor.transactionIndex > evidence.transactionIndex)) {
      throw new Error(field + " historical last-write cursor is after the target transaction");
    }
  }
  return {
    result: "PASS",
    scope: "read-only historical finalized PoolState, AmmConfig, Vault0, and Vault1 raw account bytes immediately after the exact successful transaction",
    source: evidence.source,
    historicalSlot: evidence.historicalSlot,
    transactionSignature: evidence.transactionSignature,
    transactionIndex: evidence.transactionIndex,
    historicalPosition: evidence.historicalPosition,
    commitment: evidence.commitment,
    programId: evidence.programId,
    poolAddress: evidence.poolAddress,
    ammConfigAddress: evidence.ammConfigAddress,
    historicalContextSlot: evidence.historicalContextSlot,
    poolLastUpdatedAt: evidence.poolLastUpdatedAt,
    ammConfigLastUpdatedAt: evidence.ammConfigLastUpdatedAt,
    vault0LastUpdatedAt: evidence.vault0LastUpdatedAt,
    vault1LastUpdatedAt: evidence.vault1LastUpdatedAt,
    ...raw,
    poolFields: evidence.poolFields,
    configFields: evidence.configFields,
    vault0Fields: evidence.vault0Fields,
    vault1Fields: evidence.vault1Fields,
    historicalPoolStateVerified: true,
    historicalAmmConfigVerified: true,
    historicalVault0Verified: true,
    historicalVault1Verified: true,
    executionApproval: "BLOCKED",
    signingAllowed: false,
    submissionAllowed: false
  };
}

let requestId = 1;
async function rpcRequest(method, params) {
  const endpoint = process.env.SOLANA_ARCHIVE_RPC_URL;
  if (typeof endpoint !== "string" || !/^https:\/\//.test(endpoint)) {
    throw new Error("SOLANA_ARCHIVE_RPC_URL must contain an HTTPS historical-account archive endpoint");
  }
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: requestId++, method, params })
  });
  if (!response.ok) throw new Error("historical archive RPC HTTP " + response.status);
  return response.json();
}

async function main() {
  const evidence = await fetchAndVerifyHistoricalRaydiumCpmmRawAccountEvidence({
    rpcRequest,
    slot: HISTORICAL_SLOT
  });
  if (evidence.ok !== true) throw new Error(evidence.reason);

  const artifact = buildHistoricalArtifact(evidence);
  fs.writeFileSync(
    "raydium-cpmm-historical-raw-account-evidence.json",
    JSON.stringify(artifact, null, 2) + "\n"
  );
  console.log("HISTORICAL_POOLSTATE_RAW_BYTES=PASS");
  console.log("HISTORICAL_AMMCONFIG_RAW_BYTES=PASS");
  console.log("HISTORICAL_VAULT0_RAW_BYTES=PASS");
  console.log("HISTORICAL_VAULT1_RAW_BYTES=PASS");
  console.log("HISTORICAL_SLOT=" + evidence.historicalSlot);
  console.log("POOLSTATE_SHA256=" + evidence.poolStateRaw.sha256);
  console.log("AMMCONFIG_SHA256=" + evidence.ammConfigRaw.sha256);
  console.log("VAULT0_SHA256=" + evidence.vault0Raw.sha256);
  console.log("VAULT1_SHA256=" + evidence.vault1Raw.sha256);
  console.log("EXECUTION_APPROVAL=BLOCKED");
}

main().catch(error => {
  console.error(error?.message || error);
  process.exitCode = 1;
});
