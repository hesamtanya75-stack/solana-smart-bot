"use strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const fs = require("node:fs");
const { verifyRaydiumCpmmPdaVaultEvidence } = require("../raydium-cpmm-pda-evidence.js");
const response = JSON.parse(fs.readFileSync("raydium-cpmm-accounts-response.json", "utf8"));
const values = response?.result?.value;
const result = verifyRaydiumCpmmPdaVaultEvidence({
  poolAddress: "uQSejNKHSTUSxKz3a33G9ZT5F3YFN4HaUG1aYZMkFye",
  ammConfigAddress: "CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ",
  accounts: values,
  rpcContextSlot: response?.result?.context?.slot
});
if (result.ok !== true) throw new Error(result.reason);
const summary = {
  result: "PASS",
  scope: "read-only current confirmed RPC snapshot; not historical transaction-time state and not execution approval",
  rpcContextSlot: result.rpcContextSlot,
  poolAddress: result.poolAddress,
  ammConfigAddress: result.ammConfigAddress,
  authority: result.authority,
  derivedPdas: result.derivedPdas,
  poolFields: result.poolFields,
  vaults: result.vaults,
  mints: result.mints,
  lpMint: result.lpMint,
  observation: result.observation,
  executionApproved: false
};
fs.writeFileSync("raydium-cpmm-pda-vault-validation.json", JSON.stringify(summary, null, 2) + "\n");
console.log("CPMM_PDA_VAULT_VALIDATION=PASS");
