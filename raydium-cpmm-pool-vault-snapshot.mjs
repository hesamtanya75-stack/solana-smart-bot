import { decodeRaydiumCpmmPoolState } from "./raydium-cpmm-pool-state.mjs";
import { decodeSplTokenVaultAccount } from "./spl-token-vault-layout.mjs";
import { decodeSplTokenMintAccount } from "./spl-token-mint-layout.mjs";
import { decodeRaydiumCpmmObservationState } from "./raydium-cpmm-observation-state.mjs";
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
    "token0VaultAddress", "token1VaultAddress", "token0MintAddress",
    "token1MintAddress", "lpMintAddress", "observationAddress", "poolStateResponse",
    "token0VaultResponse", "token1VaultResponse", "token0MintResponse",
    "token1MintResponse", "lpMintResponse", "observationResponse"
  ];
  const descriptors = Object.getOwnPropertyDescriptors(input);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== "string" || !allowed.includes(key)) ||
      allowed.some(key => !Object.hasOwn(descriptors, key))) {
    throw new Error("Raydium CPMM snapshot input has missing or unsupported fields");
  }
  const values = Object.create(null);
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error("Raydium CPMM snapshot input cannot contain accessors or hidden fields");
    }
    values[key] = descriptor.value;
  }
  if (values.cluster !== "mainnet-beta" && values.cluster !== "devnet") {
    throw new Error("Raydium CPMM snapshot requires an explicit supported cluster");
  }
  if (values.requestedCommitment !== "finalized") {
    throw new Error("Raydium CPMM snapshot requires requested commitment finalized");
  }

  const poolAccount = normalizeRaydiumCpmmFinalizedAccountInfo({
    cluster: values.cluster,
    requestedCommitment: values.requestedCommitment,
    response: values.poolStateResponse
  });
  const pool = decodeRaydiumCpmmPoolState({
    cluster: values.cluster,
    accountOwnerProgramId: poolAccount.accountOwnerProgramId,
    dataBase64: poolAccount.dataBase64
  });
  if (values.token0VaultAddress !== pool.token0Vault ||
      values.token1VaultAddress !== pool.token1Vault ||
      values.token0MintAddress !== pool.token0Mint ||
      values.token1MintAddress !== pool.token1Mint ||
      values.lpMintAddress !== pool.lpMint ||
      values.observationAddress !== pool.observation) {
    throw new Error("Caller-declared vault and mint addresses must match the decoded PoolState keys");
  }

  const token0Account = normalizeSolanaAccountInfo({
    cluster: values.cluster,
    requestedCommitment: values.requestedCommitment,
    expectedOwnerProgramId: pool.token0Program,
    response: values.token0VaultResponse
  });
  const token1Account = normalizeSolanaAccountInfo({
    cluster: values.cluster,
    requestedCommitment: values.requestedCommitment,
    expectedOwnerProgramId: pool.token1Program,
    response: values.token1VaultResponse
  });

  const token0MintAccount = normalizeSolanaAccountInfo({
    cluster: values.cluster,
    requestedCommitment: values.requestedCommitment,
    expectedOwnerProgramId: pool.token0Program,
    response: values.token0MintResponse
  });
  const token1MintAccount = normalizeSolanaAccountInfo({
    cluster: values.cluster,
    requestedCommitment: values.requestedCommitment,
    expectedOwnerProgramId: pool.token1Program,
    response: values.token1MintResponse
  });
  const lpMintAccount = normalizeSolanaAccountInfo({
    cluster: values.cluster,
    requestedCommitment: values.requestedCommitment,
    expectedOwnerProgramId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    response: values.lpMintResponse
  });

  const observationAccount = normalizeRaydiumCpmmFinalizedAccountInfo({
    cluster: values.cluster,
    requestedCommitment: values.requestedCommitment,
    response: values.observationResponse
  });

  const pda = await deriveRaydiumCpmmPdaEvidence({
    cluster: values.cluster,
    poolStateAddress: values.poolStateAddress,
    ammConfig: pool.ammConfig,
    token0Mint: pool.token0Mint,
    token1Mint: pool.token1Mint,
    token0Vault: pool.token0Vault,
    token1Vault: pool.token1Vault,
    lpMint: pool.lpMint,
    observation: pool.observation,
    authBump: pool.authBump
  });

  const slots = [poolAccount.contextSlot, token0Account.contextSlot, token1Account.contextSlot, token0MintAccount.contextSlot, token1MintAccount.contextSlot, lpMintAccount.contextSlot, observationAccount.contextSlot];
  if (slots.some(slot => slot !== slots[0])) {
    throw new Error("PoolState, vault, mint, and observation snapshots must share the same RPC context slot");
  }

  if (!pda.authBumpMatchesDerivedAuthority) {
    throw new Error("PoolState authority bump does not match the derived Raydium authority PDA");
  }
  if (!pda.token0VaultAddressMatches || !pda.token1VaultAddressMatches ||
      !pda.lpMintAddressMatches || !pda.observationAddressMatches) {
    throw new Error("One or more mandatory Raydium vault, LP mint, or observation PDAs do not match");
  }

  const observation = decodeRaydiumCpmmObservationState({
    cluster: values.cluster,
    accountOwnerProgramId: observationAccount.accountOwnerProgramId,
    dataBase64: observationAccount.dataBase64,
    expectedPoolId: values.poolStateAddress
  });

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

  const token0Mint = decodeSplTokenMintAccount({
    accountOwnerProgramId: token0MintAccount.accountOwnerProgramId,
    dataBase64: token0MintAccount.dataBase64
  });
  const token1Mint = decodeSplTokenMintAccount({
    accountOwnerProgramId: token1MintAccount.accountOwnerProgramId,
    dataBase64: token1MintAccount.dataBase64
  });
  const lpMint = decodeSplTokenMintAccount({
    accountOwnerProgramId: lpMintAccount.accountOwnerProgramId,
    dataBase64: lpMintAccount.dataBase64
  });
  if (token0Mint.decimals !== pool.mint0Decimals) {
    throw new Error("Token-0 mint decimals do not match the decoded PoolState");
  }
  if (token1Mint.decimals !== pool.mint1Decimals) {
    throw new Error("Token-1 mint decimals do not match the decoded PoolState");
  }
  if (lpMint.decimals !== pool.lpMintDecimals) {
    throw new Error("LP mint decimals do not match the decoded PoolState");
  }
  if (lpMint.mintAuthority !== pda.authorityAddress) {
    throw new Error("LP mint authority does not match the derived Raydium pool authority");
  }
  if (lpMint.freezeAuthority !== null) {
    throw new Error("Raydium LP mint must not have a freeze authority");
  }

  const vaultPdasMatch = pda.token0VaultAddressMatches && pda.token1VaultAddressMatches;
  const vaultContentsMatch = token0Vault.mintMatchesExpected &&
    token0Vault.authorityMatchesExpected &&
    token1Vault.mintMatchesExpected &&
    token1Vault.authorityMatchesExpected;

  return Object.freeze({
    status: "raydium-cpmm-pool-vault-snapshot-consistent-unverified",
    cluster: values.cluster,
    poolStateAddress: values.poolStateAddress,
    contextSlot: slots[0],
    poolStateLayoutDecoded: pool.poolStateLayoutDecoded,
    authorityPdaMatches: pda.authBumpMatchesDerivedAuthority,
    token0VaultPdaMatches: pda.token0VaultAddressMatches,
    token1VaultPdaMatches: pda.token1VaultAddressMatches,
    lpMintPdaMatches: pda.lpMintAddressMatches,
    observationPdaMatches: pda.observationAddressMatches,
    observationAccountContentsDecoded: true,
    observationPoolIdMatches: observation.poolIdMatchesExpected,
    observationInitialized: observation.initialized,
    observationIndex: observation.observationIndex,
    observationLastUpdateTimestamp: observation.lastUpdateTimestamp,
    latestObservation: observation.latestObservation,
    token0VaultContentsMatch: token0Vault.mintMatchesExpected && token0Vault.authorityMatchesExpected,
    token1VaultContentsMatch: token1Vault.mintMatchesExpected && token1Vault.authorityMatchesExpected,
    token0VaultAmountAtomic: token0Vault.amountAtomic,
    token1VaultAmountAtomic: token1Vault.amountAtomic,
    token0MintDecimals: token0Mint.decimals,
    token1MintDecimals: token1Mint.decimals,
    lpMintDecimals: lpMint.decimals,
    lpMintSupplyAtomic: lpMint.supplyAtomic,
    lpMintAuthority: lpMint.mintAuthority,
    lpMintAuthorityMatchesDerivedAuthority: true,
    lpMintFreezeAuthorityAbsent: true,
    lpMintFreezeAuthority: lpMint.freezeAuthority,
    token2022MintExtensionsPresent: token0Mint.extensionsPresent || token1Mint.extensionsPresent || lpMint.extensionsPresent,
    deterministicPoolAddressMatches: pda.deterministicPoolAddressMatches,
    poolAddressMayBeSignerCreated: true,
    allDerivedVaultPdasMatch: vaultPdasMatch,
    allVaultBaseContentsMatch: vaultContentsMatch,
    sameContextSlot: true,
    finalizedCommitmentIndependentlyVerified: false,
    rpcProviderAuthenticated: false,
    token2022ExtensionsSemanticallyVerified: false,
    mintAccountContentsStructurallyDecoded: true,
    mintAccountContentsVerified: false,
    lpMintAccountContentsVerified: false,
    observationAccountContentsStructurallyDecoded: true,
    observationAccountContentsVerified: false,
    cpiVerification: false,
    semanticInstructionVerification: false,
    approved: false
  });
}
