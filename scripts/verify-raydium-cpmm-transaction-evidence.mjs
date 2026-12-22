"use strict";

import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const fs = require("node:fs");
const cpmm = require("../raydium-cpmm-pda-evidence.js");
const stage11 = require("../solana-stage11-binding.js");
const stage16 = require("../solana-stage16-route-binding.js");

const SIGNATURE = "4y9wM2cukoYRJnoS3vNNai9CJmrcdXWjaQNMuRx8rKrDyizFvWPmyBJtGSE8RWyMTgaZkrVD8EejaJwfPwjtFMEg";
const RPC_URL = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const ACCOUNT_KEYS = [
  cpmm.PROGRAM_ID,
  "uQSejNKHSTUSxKz3a33G9ZT5F3YFN4HaUG1aYZMkFye",
  "CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ",
  "61ZExsqwkQdbSBDjkPYya4UFHGvCtDCTAzz34iYuf4A4",
  "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS",
  "26QLF4guM2yBdTPrMwhgWQJwo39epbWC9BwSmGC19UP1",
  "7QJKkmssbZDMN9kyTiNyhSzoNTkD1YeAbfWk9zjzkoCZ",
  "2HP36ZxoXu2WysGmYJUVo7P9ZDNNoJgovxbcwVNmUf6h",
  "6PZzXCQX33vAM8zD5ZdLapVTZyMMVHpiNDptpsTPSvAd"
];
let requestId = 1;
async function rpcRequest(method, params) {
  const response = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: requestId++, method, params })
  });
  if (!response.ok) throw new Error("Solana RPC HTTP " + response.status + " for " + method);
  const payload = await response.json();
  if (payload.error) throw new Error("Solana RPC " + method + " failed: " + JSON.stringify(payload.error));
  return payload;
}

async function main() {
  const snapshot = await rpcRequest("getMultipleAccounts", [
    ACCOUNT_KEYS, { encoding: "base64", commitment: "confirmed" }
  ]);
  const values = snapshot?.result?.value;
  if (!Number.isSafeInteger(snapshot?.result?.context?.slot) ||
      !Array.isArray(values) || values.length !== 9 || values.some(value => value === null)) {
    throw new Error("confirmed CPMM nine-account RPC snapshot is incomplete");
  }
  const cpmmEvidence = cpmm.verifyRaydiumCpmmPdaVaultEvidence({
    poolAddress: ACCOUNT_KEYS[1],
    ammConfigAddress: ACCOUNT_KEYS[2],
    accounts: values,
    rpcContextSlot: snapshot.result.context.slot
  });
  if (cpmmEvidence.ok !== true) throw new Error("CPMM account evidence rejected: " + cpmmEvidence.reason);

  const stage11Evidence = await stage11.fetchAndVerifyStage11Evidence({
    rpcRequest,
    signature: SIGNATURE,
    allowedCpiProgramIds: [cpmm.TOKEN, cpmm.TOKEN_2022, "11111111111111111111111111111111"],
    expectedCpiProgramIds: [cpmm.TOKEN, cpmm.TOKEN_2022]
  });
  if (stage11Evidence.ok !== true) throw new Error("Stage 11 confirmed CPI evidence rejected: " + stage11Evidence.reason);
  if (stage11Evidence.alt.lookupTablesPresent !== false ||
      stage11Evidence.alt.tableBindings.length !== 0) {
    throw new Error("the pinned direct CPMM transaction was expected to contain no address lookup tables");
  }

  const directBinding = stage16.evaluateRaydiumCpmmTransactionIdentityBinding({
    stage11Evidence,
    cpmmPdaVaultEvidence: cpmmEvidence
  });
  if (directBinding.ok !== true ||
      !stage16.isVerifiedRaydiumCpmmTransactionIdentityBinding(directBinding)) {
    throw new Error("direct CPMM transaction-to-pool binding rejected: " + directBinding.reason);
  }

  // Solana getBlock returns the full transaction list in canonical block order.
  // The zero-based array position is the transaction's block index.
  const blockResponse = await rpcRequest("getBlock", [
    directBinding.transactionSlot,
    {
      commitment: "finalized",
      encoding: "json",
      transactionDetails: "full",
      rewards: false,
      maxSupportedTransactionVersion: 0
    }
  ]);
  const blockTransactions = blockResponse?.result?.transactions;
  if (!Array.isArray(blockTransactions) || blockTransactions.length === 0) {
    throw new Error("finalized getBlock returned no transaction list for the verified transaction slot");
  }
  const matchingIndexes = [];
  for (let index = 0; index < blockTransactions.length; index += 1) {
    const signatures = blockTransactions[index]?.transaction?.signatures;
    if (Array.isArray(signatures) && signatures[0] === SIGNATURE) matchingIndexes.push(index);
  }
  if (matchingIndexes.length !== 1) {
    throw new Error("expected exactly one matching transaction in finalized block; found " + matchingIndexes.length);
  }
  const transactionIndex = matchingIndexes[0];

  const summary = {
    result: "PASS",
    scope: "read-only confirmed historical transaction instruction/CPI identity plus a later current-state PoolState/AmmConfig/vault snapshot; historical transaction-time pool bytes are not established",
    signature: SIGNATURE,
    transactionSlot: directBinding.transactionSlot,
    transactionIndex,
    transactionIndexBase: 0,
    blockTransactionCount: blockTransactions.length,
    blockCommitment: "finalized",
    instructionIndex: directBinding.instructionIndex,
    instruction: directBinding.instruction,
    poolAddress: directBinding.poolAddress,
    ammConfigAddress: directBinding.ammConfigAddress,
    inputMint: directBinding.inputMint,
    outputMint: directBinding.outputMint,
    inputVault: directBinding.inputVault,
    outputVault: directBinding.outputVault,
    userInputTokenAccount: directBinding.userInputTokenAccount,
    userOutputTokenAccount: directBinding.userOutputTokenAccount,
    maxAmountIn: directBinding.maxAmountIn,
    actualInputAmount: directBinding.actualInputAmount,
    instructionAmountOut: directBinding.instructionAmountOut,
    grossOutputTransferAmount: directBinding.grossOutputTransferAmount,
    rpcContextSlot: directBinding.rpcContextSlot,
    lookupTablesPresent: stage11Evidence.alt.lookupTablesPresent,
    observedCpiPrograms: stage11Evidence.cpi.observedProgramIds,
    historicalPoolStateVerified: false,
    executionApproval: "BLOCKED"
  };
  fs.writeFileSync("raydium-cpmm-transaction-evidence.json", JSON.stringify(summary, null, 2) + "\n");
  console.log("RAYDIUM_CPMM_TRANSACTION_EVIDENCE=PASS");
  console.log("EXECUTION_APPROVAL=BLOCKED");
}

main().catch(error => {
  console.error(error?.stack || error);
  process.exitCode = 1;
});
