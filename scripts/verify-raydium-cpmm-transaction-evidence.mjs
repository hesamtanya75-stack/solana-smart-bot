"use strict";

import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const fs = require("node:fs");
const { createHash } = require("node:crypto");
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
      maxSupportedTransactionVersion: 1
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
  const targetTransaction = blockTransactions[transactionIndex];

  // Preserve the exact JSON-RPC getTransaction result as a separate raw audit artifact.
  // This is a read-only request to the public Mainnet RPC; it does not sign or submit.
  const rawTransactionResponse = await rpcRequest("getTransaction", [
    SIGNATURE,
    {
      commitment: "finalized",
      encoding: "json",
      maxSupportedTransactionVersion: 1
    }
  ]);
  const rawTransaction = rawTransactionResponse?.result;
  if (!rawTransaction || rawTransaction.slot !== directBinding.transactionSlot ||
      rawTransaction.transaction?.signatures?.[0] !== SIGNATURE ||
      rawTransaction.meta?.err !== null) {
    throw new Error("raw getTransaction response does not match the finalized successful target transaction");
  }
  if (JSON.stringify(rawTransaction.transaction) !== JSON.stringify(targetTransaction.transaction)) {
    throw new Error("raw getTransaction transaction payload differs from the finalized getBlock transaction payload");
  }
  const rawTxJson = JSON.stringify(rawTransactionResponse, null, 2) + "\\n";
  fs.writeFileSync("tx.json", rawTxJson);
  const rawTxSha256 = createHash("sha256").update(rawTxJson).digest("hex");
  const keyString = key => typeof key === "string" ? key : key?.pubkey;
  const resolvedAccountKeys = transaction => {
    const staticKeys = (transaction?.transaction?.message?.accountKeys || []).map(keyString);
    const loaded = transaction?.meta?.loadedAddresses;
    return [
      ...staticKeys,
      ...(Array.isArray(loaded?.writable) ? loaded.writable.map(keyString) : []),
      ...(Array.isArray(loaded?.readonly) ? loaded.readonly.map(keyString) : [])
    ];
  };
  const targetKeys = resolvedAccountKeys(targetTransaction);
  const vaultTokenBalances = {};
  for (const [label, address] of [
    ["inputVault", "7QJKkmssbZDMN9kyTiNyhSzoNTkD1YeAbfWk9zjzkoCZ"],
    ["outputVault", "26QLF4guM2yBdTPrMwhgWQJwo39epbWC9BwSmGC19UP1"]
  ]) {
    const accountIndex = targetKeys.indexOf(address);
    if (accountIndex < 0) throw new Error(label + " is absent from finalized block transaction account keys");
    const selectBalance = entries => {
      const entry = Array.isArray(entries) ? entries.find(item => item.accountIndex === accountIndex) : null;
      if (!entry) return null;
      return {
        mint: entry.mint,
        owner: entry.owner ?? null,
        amount: entry.uiTokenAmount?.amount ?? null,
        decimals: entry.uiTokenAmount?.decimals ?? null
      };
    };
    const pre = selectBalance(targetTransaction?.meta?.preTokenBalances);
    const post = selectBalance(targetTransaction?.meta?.postTokenBalances);
    if (!pre || !post || pre.mint !== post.mint || pre.amount === null || post.amount === null) {
      throw new Error(label + " lacks matching pre/post token-balance metadata in finalized block");
    }
    vaultTokenBalances[label] = { address, accountIndex, pre, post };
  }

  const historicalAccountAddresses = {
    poolState: "uQSejNKHSTUSxKz3a33G9ZT5F3YFN4HaUG1aYZMkFye",
    ammConfig: "CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ",
    inputVault: "7QJKkmssbZDMN9kyTiNyhSzoNTkD1YeAbfWk9zjzkoCZ",
    outputVault: "26QLF4guM2yBdTPrMwhgWQJwo39epbWC9BwSmGC19UP1"
  };
  const sameBlockAccountTouches = Object.fromEntries(
    Object.entries(historicalAccountAddresses).map(([label, address]) => [
      label,
      blockTransactions.flatMap((transaction, index) =>
        resolvedAccountKeys(transaction).includes(address)
          ? [{ transactionIndex: index, signature: transaction?.transaction?.signatures?.[0] ?? null }]
          : []
      )
    ])
  );

  const summary = {
    result: "PASS",
    scope: "read-only confirmed transaction evidence with separately preserved raw getTransaction JSON; later current-state PoolState/AmmConfig/vault snapshot only; historical transaction-time pool bytes are not established",
    rawTransactionFile: "tx.json",
    rawTransactionSha256: rawTxSha256,
    rawTransactionEncoding: "json",
    rawTransactionSlot: rawTransaction.slot,
    rawTransactionSignature: rawTransaction.transaction.signatures[0],
    signature: SIGNATURE,
    transactionSlot: directBinding.transactionSlot,
    transactionIndex,
    transactionIndexBase: 0,
    blockTransactionCount: blockTransactions.length,
    blockCommitment: "finalized",
    instructionIndex: directBinding.instructionIndex,
    vaultTokenBalances,
    sameBlockAccountTouches,
    historicalPoolStateRawBytesVerified: false,
    historicalAmmConfigRawBytesVerified: false,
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
