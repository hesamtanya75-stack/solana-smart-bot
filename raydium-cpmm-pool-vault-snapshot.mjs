import { decodeRaydiumCpmmPoolState } from "./raydium-cpmm-pool-state.mjs";
import { decodeSplTokenVaultAccount } from "./spl-token-vault-layout.mjs";
import { deriveRaydiumCpmmPdaEvidence } from "./raydium-cpmm-pda.mjs";
import {
  normalizeRaydiumCpmmFinalizedAccountInfo,
  normalizeSolanaAccountInfo
} from "./raydium-cpmm-rpc-snapshot.mjs";

/**
 * Cross-checks a caller-supplied PoolState and its two vault account responses.
 *
 * No RPC requests are made. All three responses must report the same context
 * slot, but the module cannot prove that the requests used finalized commitment
 * or that the provider is authentic. This is structural/address consistency
 * evidence only and never an approval or trading authorization.
 */
export async function verifyRaydiumCpmmPoolVaultSnapshot(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.getPrototypeOf(input) !== Object.prototype) {
    throw new Error("Raydium CPMM snapshot input must be a plain object");
  }
  const allowed = [
    "cluster", "requestedCommitment", "poolStateAddress",
    "poolStateResponse", "token0VaultResponse", "token1VaultResponse"
  ];
  const descriptors = Object.getOwnPropertyDescriptors(input);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== "string" || !allowed.includes(key)) ||
      allowed.some(key => !Object.hasOwn(descriptors, key))) {
    throw new Error("Raydium CPMM snapshot input has missing or unsupported fields");
  }
  for (const key of keys) {
    if (!Object.hasOwn(descriptors[key], "value") || descriptors[key].enumerable !== true) {
      throw new Error("Raydium CPMM snapshot input cannot contain accessors or hidden fields");
    }
  }
  if (input.cluster !== "mainnet-beta" && input.cluster !== "devnet") {
    throw new Error("Raydium CPMM snapshot requires an explicit supported cluster");
  }
  if (input.requestedCommitment !== "finalized") {
    throw new Error("Raydium CPMM snapshot requires requested commitment finalized");
  }

  const poolAccount = normalizeRaydiumCpmmFinalizedAccountInfo({
    cluster: input.cluster,
    requestedCommitment: input.requestedCommitment,
    response: input.poolStateResponse
  });
  const pool = decodeRaydiumCpmmPoolState({
    cluster: input.cluster,
    accountOwnerProgramId: poolAccount.accountOwnerProgramId,
    dataBase64: poolAccount.dataBase64
  });
  const pda = await deriveRaydiumCpmmPdaEvidence({
    cluster: input.cluster,
    poolStateAddress: input.poolStateAddress,
    ammConfig: pool.ammConfig,
    token0Mint: pool.token0Mint,
    token1Mint: pool.token1Mint,
    token0Vault: pool.token0Vault,
    token1Vault: pool.token1Vault,
    lpMint: pool.lpMint,
    observation: pool.observation,
    authBump: pool.authBump
  });

  const token0Account = normalizeSolanaAccountInfo({
    cluster: input.cluster,
    requestedCommitment: input.requestedCommitment,
    expectedOwnerProgramId: pool.token0Program,
    response: input.token0VaultResponse
  });
  const token1Account = normalizeSolanaAccountInfo({
    cluster: input.cluster,
    requestedCommitment: input.requestedCommitment,
    expectedOwnerProgramId: pool.token1Program,
    response: input.token1VaultResponse
  });

  const slots = [poolAccount.contextSlot, token0Account.contextSlot, token1Account.contextSlot];
  if (slots.some(slot => slot !== slots[0])) {
    throw new Error("PoolState and vault snapshots must share the same RPC context slot");
  }

  const token0Vault = decodeSplTokenVaultAccount({
    accountOwnerProgramId: token0Account.accountOwnerProgramId,
    dataBase64: token0Account.dataBase64,
    expectedMint: pool.token0Mint,
    expectedAuthority: pda.authorityAddress
  });
  const token1Vault = decodeSplTokenVaultAccount({
    accountOwnerProgramId: token1Account.accountOwnerProgramId,
    dataBase64: token1Account.dataBase64,
    expectedMint: pool.token1Mint,
    expectedAuthority: pda.authorityAddress
  });

  const vaultPdasMatch = pda.token0VaultAddressMatches && pda.token1VaultAddressMatches;
  const vaultContentsMatch = token0Vault.mintMatchesExpected &&
    token0Vault.authorityMatchesExpected &&
    token1Vault.mintMatchesExpected &&
    token1Vault.authorityMatchesExpected;

  return Object.freeze({
    status: "raydium-cpmm-pool-vault-snapshot-consistent-unverified",
    cluster: input.cluster,
    poolStateAddress: input.poolStateAddress,
    contextSlot: slots[0],
    poolStateLayoutDecoded: pool.poolStateLayoutDecoded,
    authorityPdaMatches: pda.authBumpMatchesDerivedAuthority,
    token0VaultPdaMatches: pda.token0VaultAddressMatches,
    token1VaultPdaMatches: pda.token1VaultAddressMatches,
    lpMintPdaMatches: pda.lpMintAddressMatches,
    observationPdaMatches: pda.observationAddressMatches,
    token0VaultContentsMatch: token0Vault.mintMatchesExpected && token0Vault.authorityMatchesExpected,
    token1VaultContentsMatch: token1Vault.mintMatchesExpected && token1Vault.authorityMatchesExpected,
    token0VaultAmountAtomic: token0Vault.amountAtomic,
    token1VaultAmountAtomic: token1Vault.amountAtomic,
    deterministicPoolAddressMatches: pda.deterministicPoolAddressMatches,
    poolAddressMayBeSignerCreated: true,
    allDerivedVaultPdasMatch: vaultPdasMatch,
    allVaultBaseContentsMatch: vaultContentsMatch,
    sameContextSlot: true,
    finalizedCommitmentIndependentlyVerified: false,
    rpcProviderAuthenticated: false,
    token2022ExtensionsSemanticallyVerified: false,
    mintAccountContentsVerified: false,
    lpMintAccountContentsVerified: false,
    observationAccountContentsVerified: false,
    cpiVerification: false,
    semanticInstructionVerification: false,
    approved: false
  });
}
