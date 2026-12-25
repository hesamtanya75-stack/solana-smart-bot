import test from "node:test";
import assert from "node:assert/strict";
import manifest from "../program-manifest.js";

test("V29 manifest pins unique canonical program identities", () => {
  const entries = manifest.getProgramManifest().entries;
  assert.equal(entries.length, 12);
  assert.equal(new Set(entries.map(entry => entry.programId)).size, entries.length);
  assert.equal(manifest.PROGRAM_IDS.system, "11111111111111111111111111111111");
  assert.equal(manifest.PROGRAM_IDS.jupiterV6, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
});

test("manifest records the pinned Jupiter V6 schema and narrow decoder scope", () => {
  const entry = manifest.getProgramEntry(manifest.PROGRAM_IDS.jupiterV6);
  assert.ok(entry);
  assert.equal(entry.schemaSource.repository, "jup-ag/jupiter-cpi");
  assert.equal(entry.schemaSource.path, "idl.json");
  assert.equal(entry.schemaSource.commit, "12bc5f67b94a2c3edc74d6e721a19442124a0bad");
  assert.equal(entry.supportedInstructions.length, 5);
  assert.equal(entry.evidenceScope, "instruction-data-plus-compiled-message-inspection-bound-to-fail-closed-transaction-guard");
  assert.equal(entry.transactionGuardDecoderBinding, "fail-closed-inspection-only");
  assert.deepEqual(entry.accountBindingInstructions, ["route"]);
  assert.deepEqual(entry.routeV2AccountBindingInstructions, ["route_v2"]);
  assert.equal(entry.routeV2AccountBindingScope, "ten pinned base account roles checked against compiled message keys and privileges; remaining accounts are explicitly unbound");
  assert.equal(entry.routeV2RemainingAccountsBoundOnlyWhenExactTen, true);
  assert.equal(entry.routeV2OutputEvidenceRejectsUnboundRemainingAccounts, true);
  assert.equal(entry.routeV2ExecutionApproval, "BLOCKED-inspection-only");
  assert.equal(entry.messagePrivilegeDerivation, "compiled-header-and-v0-alt-ordering");
  assert.equal(entry.walletAtaEvidenceBinding, "legacy-route-source-and-user-destination-only");
  assert.equal(entry.destinationVaultEvidenceBinding, "BLOCKED-independent-AMM-vault-authority-provenance-not-implemented");
  assert.equal(entry.ammPoolIdentityEvidence, "PARTIAL-protocol-specific-Raydium-CLMM-Meteora-DLMM-Orca-Whirlpool-and-Raydium-CPMM-evidence-adapters-exist; aggregate-identity-remains-BLOCKED-pending-deployed-program-provenance-and-transaction-time-state-proof");
  assert.equal(entry.poolIdentityVerified, false);
  assert.equal(entry.legacyRouteEventAuthority, "pinned-derived-PDA-D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf");
  assert.equal(entry.writablePrivilegesVerified, true);
});

test("Raydium CPMM identity is recorded but remains blocked and fail-closed", () => {
  const id = "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C";
  assert.equal(manifest.PROGRAM_IDS.raydiumCpmm, id);
  const entry = manifest.getProgramEntry(id);
  assert.ok(entry);
  assert.equal(entry.name, "Raydium CPMM");
  assert.equal(entry.schemaSource.repository, "raydium-io/raydium-cp-swap");
  assert.equal(entry.schemaSource.commit, "b3187ae53a1b95a201f855a59024a12ca8f5b51a");
  assert.equal(entry.transactionPoolIdentityVerified, true);
  assert.equal(entry.poolStateDecodedFromExplorer, true);
  assert.equal(entry.poolStateRawRpcVerified, true);
  assert.equal(entry.ammConfigRawRpcVerified, true);
  assert.equal(entry.rawAccountEvidenceImplementation, "verifyRaydiumCpmmPdaVaultEvidence");
  assert.equal(entry.historicalRawAccountEvidenceImplementation, "fetchAndVerifyHistoricalRaydiumCpmmRawAccountEvidence");
  assert.equal(entry.historicalRawAccountEvidenceProvider, "Helius getHistoricalAccountInfo");
  assert.equal(entry.historicalTransactionIndexSource, "Helius getTransactionsForAddress");
  assert.equal(entry.historicalRawAccountEvidencePosition, "immediately-after-transaction");
  assert.equal(entry.historicalRawAccountEvidencePlanRequirement, "Business-or-higher");
  assert.equal(entry.historicalRawAccountEvidenceLiveResponseVerified, false);

  assert.equal(entry.rawAccountEvidenceWorkflowRunId, 50988316140);
  assert.equal(entry.ammConfigAndVaultPdaEvidence, "runtime-PDA-and-vault-TLV-validated-from-current-confirmed-RPC-snapshot");
  assert.equal(entry.directTransactionEvidenceImplementation, "evaluateRaydiumCpmmTransactionIdentityBinding");
  assert.equal(entry.directTransactionEvidence.workflowRunId, 50988316140);
  assert.equal(entry.directTransactionEvidence.artifactId, 17517775689);
  assert.equal(entry.directTransactionEvidence.result, "PASS");
  assert.equal(entry.directTransactionEvidence.transactionSlot, 484262363);
  assert.equal(entry.directTransactionEvidence.accountSnapshotSlot, 484496324);
  assert.equal(entry.directTransactionEvidence.lookupTablesPresent, false);
  assert.equal(entry.directTransactionEvidence.jupiterV6Route, false);
  assert.equal(entry.directTransactionEvidence.historicalPoolStateVerified, false);
  assert.equal(entry.deploymentSourceCommit, "3d69122790e97cd6aff24e8ba95940793773f58c");
  assert.equal(entry.externalBuildHashMatchObserved, true);
  assert.equal(entry.externalRebuildEvidence.provider, "Proof of Audits");
  assert.equal(entry.externalRebuildEvidence.observedSlot, 472718301);
  assert.equal(entry.externalRebuildEvidence.executableHash, "7e691824f591590ed44f5716ffc5e1040914e3aaa9ee4effdc47f50951a4f83e");
  assert.equal(entry.externalRebuildEvidence.result, "EXTERNAL_REBUILD_HASH_MATCH");
  assert.equal(entry.projectReproductionVerified, true);
  assert.equal(entry.projectReproductionWorkflow, ".github/workflows/raydium-cpmm-source-equivalence.yml");
  assert.equal(entry.projectReproductionEvidence.runId, 50985034520);
  assert.equal(entry.projectReproductionEvidence.runCommit, "ae1c3b04acf3f69525087bbb2b22ccdcdc40a76a");
  assert.equal(entry.projectReproductionEvidence.sourceCommit, "3d69122790e97cd6aff24e8ba95940793773f58c");
  assert.equal(entry.projectReproductionEvidence.expectedExecutableHash, entry.projectReproductionEvidence.rebuiltExecutableHash);
  assert.equal(entry.projectReproductionEvidence.rebuiltRawElfSha256, "2d9e1c76fd3f760542b19067f3eafaef5febb66bcbfe86bb09f5c7c7b16591de");
  assert.equal(entry.projectReproductionEvidence.artifactId, 17516651562);
  assert.equal(entry.projectReproductionEvidence.artifactSha256, "b309ad3a128494cdf8532b74a058bc3440395efae9d7d22bf61d3ed1758892ac");
  assert.equal(entry.projectReproductionEvidence.result, "PASS");
  assert.equal(entry.swapHandlerSourceComparison.fromCommit, "b3187ae53a1b95a201f855a59024a12ca8f5b51a");
  assert.equal(entry.swapHandlerSourceComparison.toCommit, "3d69122790e97cd6aff24e8ba95940793773f58c");
  assert.deepEqual(entry.swapHandlerSourceComparison.identicalFiles, [
    "programs/cp-swap/src/instructions/swap_base_input.rs",
    "programs/cp-swap/src/instructions/swap_base_output.rs"
  ]);
  assert.equal(entry.deployedProgramSourceEquivalenceVerified, false);
  assert.equal(entry.transactionTimeStateVerified, false);
  assert.equal(entry.poolIdentityVerified, false);
  assert.equal(entry.executionApproved, false);
  assert.equal(manifest.isExecutionApprovedProgram(id), false);
});

test("Raydium CPMM direct transaction evidence does not establish historical state or execution approval", () => {
  const entry = manifest.getProgramEntry(manifest.PROGRAM_IDS.raydiumCpmm);
  assert.ok(entry);
  assert.equal(entry.transactionPoolIdentityVerified, true);
  assert.equal(entry.poolStateDecodedFromExplorer, true);
  assert.equal(entry.poolStateRawRpcVerified, true);
  assert.equal(entry.ammConfigAndVaultPdaEvidence, "runtime-PDA-and-vault-TLV-validated-from-current-confirmed-RPC-snapshot");
  assert.equal(entry.projectReproductionVerified, true);
  assert.equal(entry.deployedProgramSourceEquivalenceVerified, false);
  assert.equal(entry.transactionTimeStateVerified, false);
  assert.equal(entry.poolIdentityVerified, false);
  assert.equal(entry.executionApproved, false);
  assert.equal(manifest.isExecutionApprovedProgram(entry.programId), false);
  assert.match(entry.blocker, /historical transaction-time PoolState\/vault bytes/);
  assert.match(entry.blocker, /0\/14 instructions matched/);
  assert.match(entry.blocker, /not a Jupiter V6 route/);
});

test("Meteora DLMM evidence is pinned and extended but remains fail-closed", () => {
  const entry = manifest.getProgramEntry("LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo");
  assert.ok(entry);
  assert.equal(entry.name, "Meteora DLMM");
  assert.equal(entry.schemaSource.repository, "MeteoraAg/dlmm-sdk");
  assert.equal(entry.schemaSource.path, "idls/dlmm.json");
  assert.equal(entry.schemaSource.commit, "d495a3238c740ad40cee668d126efde19a769b8c");
  assert.equal(entry.implementation, "meteora-dlmm-evidence.js");
  assert.equal(entry.pdaSource.repository, "MeteoraAg/dlmm-sdk");
  assert.equal(entry.pdaSource.path, "ts-client/src/dlmm/helpers/derive.ts");
  assert.equal(entry.pdaSource.commit, "d495a3238c740ad40cee668d126efde19a769b8c");
  assert.deepEqual(entry.pdaSource.reserveSeeds, ["lb_pair", "mint"]);
  assert.deepEqual(entry.pdaSource.customizablePermissionlessPoolSeeds, ["ILM_BASE", "min(token_x_mint, token_y_mint)", "max(token_x_mint, token_y_mint)"]);
  assert.equal(entry.pdaSource.ilmBase, "MFGQxwAmB91SwuYX36okv2Qmdc9aMuHTwWGUrp4AtB1");
  assert.equal(entry.schemaVersion, "0.13.1");
  assert.equal(entry.schemaInstructionCount, 75);
  assert.equal(entry.schemaAccountTypeCount, 12);
  assert.equal(entry.schemaTypeDefinitionCount, 88);
  assert.equal(entry.sourceCodeOpenSourced, false);
  assert.equal(entry.poolStateDecoded, true);
  assert.equal(entry.poolPdaVerificationImplemented, true);
  assert.deepEqual(entry.poolPdaSupportedPairTypes, [2]);
  assert.equal(entry.reservePdaVerificationImplemented, true);
  assert.equal(entry.mintPairVerificationImplemented, true);
  assert.equal(entry.mintAccountOwnerAndInitializationVerificationImplemented, true);
  assert.equal(entry.reserveAccountMintAndLbPairAuthorityVerificationImplemented, true);
  assert.equal(entry.routeHopCpiProgramAssociationImplemented, true);
  assert.equal(entry.routeHopPoolMintPairBindingImplemented, true);
  assert.equal(entry.routeHopEvidenceImplementation, "verifyMeteoraDlmmRouteHopEvidence");
  assert.equal(entry.vaultPdaAndAuthorityVerificationImplemented, false);
  assert.equal(entry.deployedProgramSourceEquivalenceVerified, false);
  assert.equal(entry.transactionTimeStateVerified, false);
  assert.equal(entry.poolIdentityVerified, false);
  assert.equal(entry.executionApproved, false);
});


test("Orca Whirlpool evidence is registered and remains fail-closed", () => {
  const entry = manifest.getProgramEntry(manifest.PROGRAM_IDS.orcaWhirlpool);
  assert.ok(entry);
  assert.equal(entry.name, "Orca Whirlpool");
  assert.equal(entry.schemaSource.repository, "orca-so/whirlpools");
  assert.equal(entry.schemaSource.commit, "044d08286c12eff1948b78f8cb692bb9e05ebdcd");
  assert.equal(entry.configSource.repository, "orca-so/whirlpools");
  assert.equal(entry.configSource.path, "programs/whirlpool/src/state/config.rs");
  assert.equal(entry.configSource.commit, "044d08286c12eff1948b78f8cb692bb9e05ebdcd");
  assert.equal(entry.implementation, "orca-whirlpool-evidence.js");
  assert.equal(entry.poolPdaVerificationImplemented, true);
  assert.equal(entry.configDiscriminatorVerificationImplemented, true);
  assert.equal(entry.mintPairVerificationImplemented, true);
  assert.equal(entry.vaultMintAndAuthorityVerificationImplemented, true);
  assert.equal(entry.routeHopCpiProgramAssociationImplemented, true);
  assert.equal(entry.routeHopPoolMintPairBindingImplemented, true);
  assert.equal(entry.token2022Supported, false);
  assert.equal(entry.transactionTimeStateVerified, false);
  assert.equal(entry.poolIdentityVerified, false);
  assert.equal(entry.executionApproved, false);
  assert.equal(manifest.isExecutionApprovedProgram(entry.programId), false);
});

test("Pump.fun account #4 observation is recorded but not treated as runtime proof", () => {
  const id = manifest.PROGRAM_IDS.pumpFun;
  assert.equal(id, "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
  const entry = manifest.getProgramEntry(id);
  assert.ok(entry);
  assert.equal(entry.name, "Pump.fun");
  assert.equal(entry.evidenceScope, "explorer-observed-instruction-account-order-only");
  assert.equal(entry.observedTransactionSlot, 484450040);
  assert.equal(entry.bondingCurveAccountIndexOneBased, 4);
  assert.equal(entry.associatedBondingCurveAccountIndexOneBased, 5);
  assert.equal(entry.rawTransactionAccountIndexBase, 0);
  assert.equal(entry.rawRpcTransactionVerified, false);
  assert.equal(entry.instructionDecoderImplemented, false);
  assert.equal(entry.transactionGuardBindingImplemented, false);
  assert.equal(entry.poolIdentityVerified, false);
  assert.equal(entry.executionApproved, false);
  assert.equal(manifest.isExecutionApprovedProgram(id), false);
});

test("PumpSwap RAYC pool account #1 observation remains blocked", () => {
  const id = manifest.PROGRAM_IDS.pumpSwap;
  assert.equal(id, "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
  const entry = manifest.getProgramEntry(id);
  assert.ok(entry);
  assert.equal(entry.name, "PumpSwap");
  assert.equal(entry.observedTransactionSlot, 484474451);
  assert.equal(entry.observedInstructionPath, "#3.13");
  assert.equal(entry.observedInstruction, "buy_exact_quote_in_v2");
  assert.equal(entry.poolAccountIndexOneBased, 1);
  assert.equal(entry.poolAddress, "4VDz6wr3xeCpdARgbXSxY9G2fYfByzCZodYDYSBvfTCz");
  assert.equal(entry.baseMint, "3Vg9auz3GbPoXSdUsW4eSnYEHT9MvWgUZ6j5Mxx1pump");
  assert.equal(entry.rawRpcTransactionVerified, false);
  assert.equal(entry.instructionDecoderImplemented, false);
  assert.equal(entry.transactionGuardBindingImplemented, false);
  assert.equal(entry.poolIdentityVerified, false);
  assert.equal(entry.executionApproved, false);
  assert.equal(manifest.isExecutionApprovedProgram(id), false);
});

test("no program is approved for transaction execution before independent review", () => {
  const snapshot = manifest.getProgramManifest();
  assert.equal(snapshot.status, "BLOCKED_REVIEW_REQUIRED");
  assert.equal(snapshot.executionApprovalGranted, false);
  assert.equal(snapshot.transactionBlockTimeEvidence.implementation, "solana-transaction-time-evidence.js");
  assert.equal(snapshot.transactionBlockTimeEvidence.chainReportedBlockTimeBindingImplemented, true);
  assert.equal(snapshot.transactionBlockTimeEvidence.routeSignatureAndSlotBindingImplemented, true);
  assert.equal(snapshot.transactionBlockTimeEvidence.composedIntoTransactionGuard, true);
  assert.equal(snapshot.transactionBlockTimeEvidence.independentTrustedTimeVerified, false);
  assert.equal(snapshot.transactionBlockTimeEvidence.historicalAccountStateVerified, false);
  assert.equal(snapshot.transactionBlockTimeEvidence.executionApproval, "BLOCKED");
  for (const entry of snapshot.entries) {
    assert.equal(entry.executionApproved, false, entry.name);
    assert.equal(manifest.isExecutionApprovedProgram(entry.programId), false, entry.name);
  }
  assert.equal(manifest.isExecutionApprovedProgram("11111111111111111111111111111111"), false);
  assert.equal(manifest.isExecutionApprovedProgram("11111111111111111111111111111112"), false);
});


test("Raydium CLMM evidence is registered but remains fail-closed", () => {
  const entry = manifest.getProgramEntry(manifest.PROGRAM_IDS.raydiumClmm);
  assert.ok(entry);
  assert.equal(entry.schemaSource.repository, "raydium-io/raydium-clmm");
  assert.equal(entry.schemaSource.commit, "6d7a0f82d2f293c553c69aaf943377367c6c4cc6");
  assert.equal(entry.poolStateDecoded, true);
  assert.equal(entry.poolPdaVerificationImplemented, true);
  assert.equal(entry.configPdaVerificationImplemented, true);
  assert.equal(entry.mintPairVerificationImplemented, true);
  assert.equal(entry.vaultPdaAndAuthorityVerificationImplemented, true);
  assert.equal(entry.routeHopCpiProgramAssociationImplemented, true);
  assert.equal(entry.routeHopPoolMintPairBindingImplemented, true);
  assert.equal(entry.routeHopEvidenceImplementation, "verifyRaydiumClmmRouteHopEvidence");
  assert.equal(entry.deployedProgramSourceEquivalenceVerified, true);
  assert.equal(entry.sourceEquivalenceEvidence.runId, 50757285880);
  assert.equal(entry.sourceEquivalenceEvidence.runCommit, "74491ae6ddf5053970feab8b57711cdf0816dccc");
  assert.equal(entry.sourceEquivalenceEvidence.sourceCommit, entry.schemaSource.commit);
  assert.equal(entry.sourceEquivalenceEvidence.executableHash, "4b96e92b8705b24efe621d75ba4aebb208d708e91ab2aaa66e21d3d7965cb16b");
  assert.equal(entry.sourceEquivalenceEvidence.result, "PASS");
  assert.equal(entry.transactionTimeStateVerified, false);
  assert.equal(entry.poolIdentityVerified, false);
  assert.equal(entry.token2022BaseLayoutSupported, true);
  assert.equal(entry.token2022ExtensionsSupported, false);
  assert.equal(entry.executionApproved, false);
  const token2022 = manifest.getProgramEntry(manifest.PROGRAM_IDS.token2022);
  assert.ok(token2022);
  assert.equal(token2022.baseLayoutSupported, true);
  assert.deepEqual(token2022.supportedExtensions, ["TransferFeeConfig", "TransferFeeAmount", "ImmutableOwner", "self-referential MetadataPointer+TokenMetadata"]);
  assert.deepEqual(token2022.unsupportedExtensions, ["external-or-unpaired-metadata", "unknown-or-unimplemented"]);
  assert.equal(token2022.transactionGuardSourceEvidenceBinding, "opaque-pre-sign-balance-check-only");
  assert.equal(token2022.executionApproved, false);
});

test("manifest and entries are immutable", () => {
  const snapshot = manifest.getProgramManifest();
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.entries), true);
  for (const entry of snapshot.entries) assert.equal(Object.isFrozen(entry), true);
});
