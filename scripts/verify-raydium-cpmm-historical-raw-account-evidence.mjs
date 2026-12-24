"use strict";

import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const fs = require("node:fs");
const {
  HISTORICAL_SLOT,
  fetchAndVerifyHistoricalRaydiumCpmmRawAccountEvidence
} = require("../raydium-cpmm-historical-account-evidence.js");
const { buildHistoricalArtifact } = require("../raydium-cpmm-historical-artifact.js");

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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error?.message || error);
    process.exitCode = 1;
  });
}
