"use strict";

/*
 * V29 program identity manifest.
 *
 * This is an authoritative inventory of program identities and implemented
 * evidence scope, NOT an execution allowlist. No entry is approved for swap
 * execution. Promotion requires independent review of instruction schemas,
 * account metas, CPI behavior, and the exact signing-boundary integration.
 */

const PROGRAM_IDS = Object.freeze({
  system: "11111111111111111111111111111111",
  jupiterV6: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
  classicToken: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  token2022: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  associatedToken: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  addressLookupTable: "AddressLookupTab1e1111111111111111111111111",
  raydiumClmm: "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK",
  raydiumCpmm: "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C",
  meteoraDlmm: "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo",
  orcaWhirlpool: "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc",
  pumpFun: "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",
  pumpSwap: "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA"
});

const entries = [
  {
    name: "Solana System Program",
    programId: PROGRAM_IDS.system,
    evidenceScope: "partial-instruction-decoder",
    implementation: "tx-guard.js",
    supportedInstructionDiscriminators: ["02000000", "0b000000"],
    executionApproved: false,
    blocker: "The guard does not authorize a Jupiter swap; the System Program parser covers only a narrow transfer subset."
  },
  {
    name: "Jupiter Aggregator V6",
    programId: PROGRAM_IDS.jupiterV6,
    evidenceScope: "instruction-data-plus-compiled-message-inspection-bound-to-fail-closed-transaction-guard",
    implementation: "jupiter-v6-instruction-decoder.js + tx-guard.js",
    transactionGuardDecoderBinding: "fail-closed-inspection-only",
    accountBindingInstructions: ["route"],
    routeV2AccountBindingInstructions: ["route_v2"],
    routeV2AccountBindingScope: "ten pinned base account roles checked against compiled message keys and privileges; remaining accounts are explicitly unbound",
    routeV2RemainingAccountsBoundOnlyWhenExactTen: true,
    routeV2OutputEvidenceRejectsUnboundRemainingAccounts: true,
    routeV2ExecutionApproval: "BLOCKED-inspection-only",
    messagePrivilegeDerivation: "compiled-header-and-v0-alt-ordering",
    walletAtaEvidenceBinding: "legacy-route-source-and-user-destination-only",
    destinationVaultEvidenceBinding: "BLOCKED-independent-AMM-vault-authority-provenance-not-implemented",
    ammPoolIdentityEvidence: "PARTIAL-protocol-specific-Raydium-CLMM-Meteora-DLMM-Orca-Whirlpool-and-Raydium-CPMM-evidence-adapters-exist; aggregate-identity-remains-BLOCKED-pending-deployed-program-provenance-and-transaction-time-state-proof",
    poolIdentityVerified: false,
    legacyRouteEventAuthority: "pinned-derived-PDA-D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf",
    writablePrivilegesVerified: true,
    schemaSource: {
      repository: "jup-ag/jupiter-cpi",
      path: "idl.json",
      commit: "12bc5f67b94a2c3edc74d6e721a19442124a0bad"
    },
    supportedInstructions: [
      "route",
      "route_with_token_ledger",
      "shared_accounts_route",
      "shared_accounts_route_with_token_ledger",
      "shared_accounts_exact_out_route"
    ],
    executionApproved: false,
    blocker: "The legacy route account-binding profile remains limited to the pinned IDL. Direct route_v2 inspection binds ten pinned base account roles; additional remaining accounts and nested AMM/RFQ account-slice semantics are not fully bound. Protocol-specific Raydium CLMM, Meteora DLMM, Orca Whirlpool, and Raydium CPMM evidence adapters now provide bounded current-account/PDA/route-hop checks, but aggregate pool identity remains false because deployed-program provenance and historical transaction-time state are not proven for every adapter. CPI occurrence and caller-supplied allowlists do not prove pool identity. Jupiter route and route_v2 remain inspection-only; deployed minimum-output arithmetic and Token-2022 fee ordering remain unverified. minimumOutputVerified=false, token2022FeeSemanticsVerified=false, and signing-boundary execution approval remains BLOCKED."
  },
  {
    name: "Classic SPL Token Program",
    programId: PROGRAM_IDS.classicToken,
    evidenceScope: "classic-account-layout-evidence-only",
    implementation: "solana-account-evidence.js",
    executionApproved: false,
    blocker: "Classic Token instruction decoding and transaction account binding are not implemented; this entry is account-layout evidence only."
  },
  {
    name: "Token-2022 Program",
    programId: PROGRAM_IDS.token2022,
    evidenceScope: "read-only-raw-rpc-ata-mint-and-supported-transfer-fee-tlv-evidence-only",
    implementation: "solana-account-evidence.js + token-2022-extension-policy.js",
    baseLayoutSupported: true,
    supportedExtensions: Object.freeze(["TransferFeeConfig", "TransferFeeAmount", "ImmutableOwner", "self-referential MetadataPointer+TokenMetadata"]),
    unsupportedExtensions: Object.freeze(["external-or-unpaired-metadata", "unknown-or-unimplemented"]),
    transactionGuardSourceEvidenceBinding: "opaque-pre-sign-balance-check-only",
    transactionGuardNetOutputEvidenceBinding: "route-v2-token-2022-fee-aware-inspection-only",
    minimumNetOutputThresholdSource: "caller-supplied-not-authenticated-to-deployed-route-v2-semantics",
    minimumOutputVerified: false,
    token2022FeeSemanticsVerified: false,
    executionApproved: false,
    blocker: "Read-only raw RPC ATA/mint ownership, wallet, amount, and supported TransferFeeConfig/TransferFeeAmount TLV evidence are validated; opaque source evidence is bound to the pre-sign balance check. For Jupiter route_v2, opaque Token-2022 output ATA/mint/epoch evidence is bound in Transaction Guard to a conservative slippage-adjusted gross-output candidate, then the epoch-selected transfer fee is calculated and checked against caller-supplied minNetOutAmount. This remains inspection-only: the route_v2 minimum-output formula and deployed processor fee semantics are not independently verified, so minimumOutputVerified and token2022FeeSemanticsVerified remain false. Full Token-2022 instruction/CPI binding, external or unpaired metadata, unknown extensions, and execution authorization remain unsupported and fail-closed."
  },
  {
    name: "Associated Token Account Program",
    programId: PROGRAM_IDS.associatedToken,
    evidenceScope: "ATA-derivation-only",
    implementation: "solana-account-evidence.js",
    executionApproved: false,
    blocker: "Associated Token Account instruction decoding and transaction account binding are not implemented."
  },
  {
    name: "Address Lookup Table Program",
    programId: PROGRAM_IDS.addressLookupTable,
    evidenceScope: "ALT-account-evidence-only",
    implementation: "solana-alt-evidence.js",
    executionApproved: false,
    blocker: "On-chain table evidence is not yet bound to a fully approved compiled-message account manifest."
  },
  {
    name: "Raydium CPMM",
    programId: PROGRAM_IDS.raydiumCpmm,
    evidenceScope: "confirmed-direct-transaction-instruction-cpi-and-current-pool-pda-vault-evidence-only",
    swapAccountContract: Object.freeze({
      sourceRepository: "raydium-io/raydium-cp-swap",
      sourceCommit: "3d69122790e97cd6aff24e8ba95940793773f58c",
      swapContextAccountCount: 13,
      swapContextRemainingAccounts: false,
      transferCheckedCpiForwardsDynamicRemainingAccounts: false,
      token2022TransferHookSupported: false,
      unsupportedTransferHookExtensionType: 14,
      unsupportedAccountsPolicy: "reject-and-fail-closed"
    }),
    implementation: "docs/RAYDIUM_CPMM_EVIDENCE_V29.md",
    schemaSource: {
      repository: "raydium-io/raydium-cp-swap",
      path: "programs/cp-swap/src/states/pool.rs",
      commit: "b3187ae53a1b95a201f855a59024a12ca8f5b51a"
    },
    transactionPoolIdentityVerified: true,
    poolStateDecodedFromExplorer: true,
    poolStateRawRpcVerified: true,
    ammConfigRawRpcVerified: true,
    rawAccountEvidenceImplementation: "verifyRaydiumCpmmPdaVaultEvidence",
    rawAccountEvidenceWorkflowRunId: 50988316140,
    rawAccountEvidenceWorkflowCommit: "ba59e0b8c1d55821e318f4ce56e57650da6da509",
    ammConfigAndVaultPdaEvidence: "runtime-PDA-and-vault-TLV-validated-from-current-confirmed-RPC-snapshot",
    directTransactionEvidenceImplementation: "evaluateRaydiumCpmmTransactionIdentityBinding",
    directTransactionEvidenceWorkflow: ".github/workflows/raydium-cpmm-transaction-evidence.yml",
    directTransactionEvidence: Object.freeze({
      signature: "4y9wM2cukoYRJnoS3vNNai9CJmrcdXWjaQNMuRx8rKrDyizFvWPmyBJtGSE8RWyMTgaZkrVD8EejaJwfPwjtFMEg",
      workflowRunId: 50988316140,
      workflowCommit: "ba59e0b8c1d55821e318f4ce56e57650da6da509",
      artifactId: 17517775689,
      summarySha256: "8971e77736091394a8aad434d330731b54414c08295eb36fbb8073af225ad9b7",
      transactionSlot: 484262363,
      instructionIndex: 2,
      instruction: "swap_base_output",
      accountSnapshotSlot: 484496324,
      lookupTablesPresent: false,
      jupiterV6Route: false,
      result: "PASS",
      historicalPoolStateVerified: false
    }),
    historicalRawAccountEvidenceImplementation: "fetchAndVerifyHistoricalRaydiumCpmmRawAccountEvidence",
    historicalRawAccountEvidenceProvider: "Helius getHistoricalAccountInfo",
    historicalTransactionIndexSource: "Helius getTransactionsForAddress",
    historicalRawAccountEvidencePosition: "immediately-after-transaction",
    historicalRawAccountEvidencePlanRequirement: "Business-or-higher",
    historicalRawAccountEvidenceLiveResponseVerified: false,
    deploymentSourceCommit: "3d69122790e97cd6aff24e8ba95940793773f58c",
    externalBuildHashMatchObserved: true,
    externalRebuildEvidence: Object.freeze({
      provider: "Proof of Audits",
      observedSlot: 472718301,
      observationFinalized: true,
      rpcEndpointAgreement: "2-of-2-identical-account-bytes",
      executableHash: "7e691824f591590ed44f5716ffc5e1040914e3aaa9ee4effdc47f50951a4f83e",
      buildToolchain: "Solana 3.1.10; solana-verify 0.5.2",
      buildLogSha256: "34cc3f7f57b69ae409c71990c59c46510da3df578ea473ab761330a9055f0a66",
      result: "EXTERNAL_REBUILD_HASH_MATCH"
    }),
    projectReproductionVerified: true,
    projectReproductionWorkflow: ".github/workflows/raydium-cpmm-source-equivalence.yml",
    projectReproductionEvidence: Object.freeze({
      runId: 50985034520,
      runCommit: "ae1c3b04acf3f69525087bbb2b22ccdcdc40a76a",
      branch: "v29-completion-isolated",
      sourceCommit: "3d69122790e97cd6aff24e8ba95940793773f58c",
      expectedExecutableHash: "7e691824f591590ed44f5716ffc5e1040914e3aaa9ee4effdc47f50951a4f83e",
      rebuiltExecutableHash: "7e691824f591590ed44f5716ffc5e1040914e3aaa9ee4effdc47f50951a4f83e",
      rebuiltRawElfSha256: "2d9e1c76fd3f760542b19067f3eafaef5febb66bcbfe86bb09f5c7c7b16591de",
      artifactId: 17516651562,
      artifactSha256: "b309ad3a128494cdf8532b74a058bc3440395efae9d7d22bf61d3ed1758892ac",
      result: "PASS"
    }),
    swapHandlerSourceComparison: Object.freeze({
      fromCommit: "b3187ae53a1b95a201f855a59024a12ca8f5b51a",
      toCommit: "3d69122790e97cd6aff24e8ba95940793773f58c",
      identicalFiles: Object.freeze([
        "programs/cp-swap/src/instructions/swap_base_input.rs",
        "programs/cp-swap/src/instructions/swap_base_output.rs"
      ])
    }),
    deployedProgramSourceEquivalenceVerified: false,
    transactionTimeStateVerified: false,
    poolIdentityVerified: false,
    executionApproved: false,
    blocker: "Current confirmed RPC evidence validates raw PoolState/AmmConfig bytes, stored AmmConfig PDA identity, CPMM authority and pool/vault/LP/observation PDA derivations, and both vault token-account mint/authority states including the narrowly supported Token-2022 TransferFeeAmount vault TLV. The supplied confirmed transaction's top-level swap_base_output instruction and same-instruction input/output transferChecked CPI accounts are bound to that pool (workflow run 50988316140). However, the account snapshot is later than the transaction and does not prove historical transaction-time PoolState/vault bytes. A Helius getHistoricalAccountInfo adapter now resolves the exact transactionIndex through getTransactionsForAddress and validates lastUpdatedAt, but no live historical API response has been obtained (Helius Historical Accounts requires Business plan or higher); the published audit-to-live comparison still reports 0/14 instructions matched; deployedProgramSourceEquivalenceVerified remains false at manifest level; this direct CPMM transaction is not a Jupiter V6 route and is not bound to the unsigned Jupiter signing guard. The pinned CPMM swap context has exactly 13 fixed accounts and its transfer_checked CPI helpers do not forward dynamic remaining accounts; TransferHook extension type 14 is outside the pinned source mint-extension allowlist and is rejected by the V29 raw mint evidence parser. The ZOGE mint's MetadataPointer/TokenMetadata extensions and fee-aware net-output calculation remain unsupported in the broader Jupiter net-output evidence path, so gross/minimum output semantics are not fully authenticated. Remain fail-closed."
  },
  {
    name: "Meteora DLMM",
    programId: PROGRAM_IDS.meteoraDlmm,
    evidenceScope: "pinned-idl-sdk-lbpair-pool-reserve-pda-and-classic-token-mint-reserve-account-evidence",
    implementation: "meteora-dlmm-evidence.js",
    schemaSource: {
      repository: "MeteoraAg/dlmm-sdk",
      path: "idls/dlmm.json",
      commit: "d495a3238c740ad40cee668d126efde19a769b8c"
    },
    pdaSource: {
      repository: "MeteoraAg/dlmm-sdk",
      path: "ts-client/src/dlmm/helpers/derive.ts",
      commit: "d495a3238c740ad40cee668d126efde19a769b8c",
      reserveSeeds: ["lb_pair", "mint"],
      customizablePermissionlessPoolSeeds: ["ILM_BASE", "min(token_x_mint, token_y_mint)", "max(token_x_mint, token_y_mint)"],
      ilmBase: "MFGQxwAmB91SwuYX36okv2Qmdc9aMuHTwWGUrp4AtB1"
    },
    schemaVersion: "0.13.1",
    schemaInstructionCount: 75,
    schemaAccountTypeCount: 12,
    schemaTypeDefinitionCount: 88,
    sourceCodeOpenSourced: false,
    poolStateDecoded: true,
    poolPdaVerificationImplemented: true,
    poolPdaSupportedPairTypes: [2],
    reservePdaVerificationImplemented: true,
    mintPairVerificationImplemented: true,
    mintAccountOwnerAndInitializationVerificationImplemented: true,
    reserveAccountMintAndLbPairAuthorityVerificationImplemented: true,
    routeHopCpiProgramAssociationImplemented: true,
    routeHopPoolMintPairBindingImplemented: true,
    routeHopEvidenceImplementation: "verifyMeteoraDlmmRouteHopEvidence",
    vaultPdaAndAuthorityVerificationImplemented: false,
    deployedProgramSourceEquivalenceVerified: false,
    transactionTimeStateVerified: false,
    poolIdentityVerified: false,
    executionApproved: false,
    blocker: "Pool PDA derivation is fixture-tested only for PairType=2 customizable-permissionless pools using the pinned SDK ILM_BASE and sorted mint seeds; PairTypes 0, 1, and 3 remain unsupported and fail-closed. Reserve PDA derivation is fixture-tested against [lb_pair, mint]. Classic SPL mint initialization/owner and reserve mint/LbPair-authority bindings are now validated from one confirmed getMultipleAccounts snapshot; Token-2022 flags/extensions remain fail-closed. Deployed program binary provenance and transaction-time state proof remain unimplemented. The on-chain program source is not open sourced; remain fail-closed."
  },
  {
    name: "Orca Whirlpool",
    programId: PROGRAM_IDS.orcaWhirlpool,
    evidenceScope: "pinned-source-whirlpool-state-pda-config-classic-mint-and-vault-account-evidence",
    implementation: "orca-whirlpool-evidence.js",
    schemaSource: {
      repository: "orca-so/whirlpools",
      path: "programs/whirlpool/src/state/whirlpool.rs",
      commit: "044d08286c12eff1948b78f8cb692bb9e05ebdcd"
    },
    configSource: {
      repository: "orca-so/whirlpools",
      path: "programs/whirlpool/src/state/config.rs",
      commit: "044d08286c12eff1948b78f8cb692bb9e05ebdcd"
    },
    poolStateDecoded: true,
    poolPdaVerificationImplemented: true,
    configDiscriminatorVerificationImplemented: true,
    mintPairVerificationImplemented: true,
    vaultMintAndAuthorityVerificationImplemented: true,
    routeHopCpiProgramAssociationImplemented: true,
    routeHopPoolMintPairBindingImplemented: true,
    routeHopEvidenceImplementation: "verifyOrcaWhirlpoolRouteHopEvidence",
    classicTokenOnly: true,
    token2022Supported: false,
    transactionTimeStateVerified: false,
    poolIdentityVerified: false,
    executionApproved: false,
    blocker: "Whirlpool account, stored fee-tier-index PDA bump, WhirlpoolsConfig discriminator, canonical mint pair, and classic SPL mint/vault authority bindings are verified from one confirmed RPC snapshot. Token-2022, tick-array and oracle evidence, historical transaction-time state, deployed binary provenance, and execution approval remain unsupported and fail-closed."
  },
  {
    name: "Pump.fun",
    programId: PROGRAM_IDS.pumpFun,
    evidenceScope: "explorer-observed-instruction-account-order-only",
    implementation: "docs/PUMPFUN_TRANSACTION_OBSERVATION_V29.md",
    observedInstruction: "buy",
    observedTransactionSignature: "62kqNBVyt2j6EyvuWsyxsWKBy5E5xUjKUNstV2krMNGKF1zMbdbP7M27hoDbXZNHW6m4LXePe2GpchTarP1nhgoE",
    observedTransactionSlot: 484450040,
    bondingCurveAccountIndexOneBased: 4,
    associatedBondingCurveAccountIndexOneBased: 5,
    rawTransactionAccountIndexBase: 0,
    rawRpcTransactionVerified: false,
    instructionDecoderImplemented: false,
    transactionGuardBindingImplemented: false,
    poolIdentityVerified: false,
    transactionTimeStateVerified: false,
    executionApproved: false,
    blocker: "A successful Solscan-decoded Pump.fun Buy transaction records Bonding Curve at explorer account #4 and Associated Bonding Curve at #5. This is an explorer observation only; raw JSON-RPC transaction reconstruction, pinned instruction schema/decoder, account-meta privilege verification, pool-state validation, historical state proof, and Transaction Guard binding are not implemented. Remain fail-closed."
  },
  {
    name: "PumpSwap",
    programId: PROGRAM_IDS.pumpSwap,
    evidenceScope: "explorer-observed-pool-account-order-only",
    implementation: "docs/PUMPFUN_TRANSACTION_OBSERVATION_V29.md",
    observedTransactionSignature: "5rWFmjQJ9FGH1fLnsP7iVANuKcuCCHkhxq5qh3rUB2exU6gXnYAXDMasoNNxDMCS4nNSzBXiGVBEg1dTgSZAVkUu",
    observedTransactionSlot: 484474451,
    observedInstructionPath: "#3.13",
    observedInstruction: "buy_exact_quote_in_v2",
    poolAccountIndexOneBased: 1,
    poolAddress: "4VDz6wr3xeCpdARgbXSxY9G2fYfByzCZodYDYSBvfTCz",
    baseMint: "3Vg9auz3GbPoXSdUsW4eSnYEHT9MvWgUZ6j5Mxx1pump",
    quoteMint: "So11111111111111111111111111111111111111112",
    rawRpcTransactionVerified: false,
    instructionDecoderImplemented: false,
    transactionGuardBindingImplemented: false,
    poolIdentityVerified: false,
    transactionTimeStateVerified: false,
    executionApproved: false,
    blocker: "Solscan displays the PumpSwap Buy_exact_quote_in_v2 inner instruction with RAYC base mint, WSOL quote mint, and Pool at instruction account #1. This is explorer-observed ordering only; raw JSON-RPC reconstruction, pinned PumpSwap schema/decoder, account-meta privilege verification, PDA/state validation, historical state proof, and Transaction Guard binding are not implemented. Remain fail-closed."
  },
  {
    name: "Raydium CLMM",
    programId: PROGRAM_IDS.raydiumClmm,
    evidenceScope: "pinned-source-pool-state-pda-mint-and-classic-or-base-layout-token-2022-vault-account-evidence",
    implementation: "raydium-clmm-evidence.js",
    schemaSource: {
      repository: "raydium-io/raydium-clmm",
      path: "programs/amm/src/states/pool.rs",
      commit: "6d7a0f82d2f293c553c69aaf943377367c6c4cc6"
    },
    poolStateDecoded: true,
    poolPdaVerificationImplemented: true,
    configPdaVerificationImplemented: true,
    mintPairVerificationImplemented: true,
    vaultPdaAndAuthorityVerificationImplemented: true,
    routeHopCpiProgramAssociationImplemented: true,
    routeHopPoolMintPairBindingImplemented: true,
    routeHopEvidenceImplementation: "verifyRaydiumClmmRouteHopEvidence",
    deployedProgramSourceEquivalenceVerified: true,
    sourceEquivalenceEvidence: Object.freeze({
      workflow: "Raydium CLMM source equivalence (isolated)",
      runId: 50757285880,
      runCommit: "74491ae6ddf5053970feab8b57711cdf0816dccc",
      sourceCommit: "6d7a0f82d2f293c553c69aaf943377367c6c4cc6",
      executableHash: "4b96e92b8705b24efe621d75ba4aebb208d708e91ab2aaa66e21d3d7965cb16b",
      result: "PASS"
    }),
    transactionTimeStateVerified: false,
    poolIdentityVerified: false,
    token2022BaseLayoutSupported: true,
    token2022ExtensionsSupported: false,
    executionApproved: false,
    blocker: "Pinned Raydium source-to-recorded Mainnet executable hash equivalence is PASS (isolated reproducible build and independent on-chain hash observation). AmmConfig owner/discriminator, PDA derivation from [amm_config, index.to_be_bytes()], and stored bump/index are validated. Historical transaction-time pool/vault state and complete ProgramData/upgrade-authority provenance also remain unproven. Token-2022 TLV extensions remain rejected fail-closed. Aggregate pool identity, route/vault temporal proof, and execution approval remain blocked."
  }
].map(entry => Object.freeze({
  ...entry,
  supportedInstructionDiscriminators: entry.supportedInstructionDiscriminators
    ? Object.freeze([...entry.supportedInstructionDiscriminators]) : undefined,
  supportedInstructions: entry.supportedInstructions
    ? Object.freeze([...entry.supportedInstructions]) : undefined,
  accountBindingInstructions: entry.accountBindingInstructions
    ? Object.freeze([...entry.accountBindingInstructions]) : undefined,
  schemaSource: entry.schemaSource ? Object.freeze({ ...entry.schemaSource }) : undefined
}));

const PROGRAM_MANIFEST = Object.freeze({
  version: 1,
  status: "BLOCKED_REVIEW_REQUIRED",
  executionApprovalGranted: false,
  transactionBlockTimeEvidence: Object.freeze({
    implementation: "solana-transaction-time-evidence.js",
    chainReportedBlockTimeBindingImplemented: true,
    routeSignatureAndSlotBindingImplemented: true,
    composedIntoTransactionGuard: true,
    independentTrustedTimeVerified: false,
    historicalAccountStateVerified: false,
    executionApproval: "BLOCKED"
  }),
  entries: Object.freeze(entries)
});

const byProgramId = new Map(entries.map(entry => [entry.programId, entry]));

function getProgramManifest() {
  return PROGRAM_MANIFEST;
}

function getProgramEntry(programId) {
  if (typeof programId !== "string") return null;
  return byProgramId.get(programId) || null;
}

function isExecutionApprovedProgram(programId) {
  return getProgramEntry(programId)?.executionApproved === true;
}

module.exports = {
  PROGRAM_IDS,
  PROGRAM_MANIFEST,
  getProgramManifest,
  getProgramEntry,
  isExecutionApprovedProgram
};
