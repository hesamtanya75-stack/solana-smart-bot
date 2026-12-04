import test from "node:test";
import { reconcileNativeCosts } from "../native-cost-reconciler.mjs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { fetchTrustedSolUsdQuote, fetchTrustedTokenRisk, fetchTrustedLiveEvidence, validateJupiterBuildResponse, compareJupiterBuildInstructionsToTransaction, decodeJupiterV6ExactInInstruction, validateUnsignedJupiterTransaction, resolveJupiterAddressLookupTables, validateAndResolveUnsignedJupiterTransaction, verifyFinalizedJupiterSettlement, countPrecompileSignatureVerifications, inspectFinalizedBpfProgramBinaryIdentities, inspectLatestFinalizedTokenAccountSnapshots, collectObservedNativeTransferEvidence, compareObservedNativeTransfersToBalanceDeltas, compareObservedNativeAccountCreationFundingToBalanceDeltas, compareObservedAssociatedTokenAccountCreationToBalanceDeltas, collectObservedComputeBudgetEvidence, decodeComputeBudgetInstructionData, collectObservedNativeAccountCreationEvidence, decodeSystemCreateAccountInstructionData, decodeSystemSeededInstructionData, decodeSystemNonceWithdrawalInstructionData, decodeStakeWithdrawalInstructionData, decodeStakeSplitInstructionData, decodeStakeMergeInstructionData, decodeStakeMoveStakeInstructionData, decodeStakeMoveLamportsInstructionData, decodeVoteWithdrawalInstructionData, decodeToken2022TransferCheckedWithFeeInstructionData, collectObservedToken2022TransferFeeEvidence, collectObservedSeededNativeEvidence, collectObservedTokenCloseAccountEvidence, compareObservedTokenCloseDestinationsToBalanceDeltas, collectObservedTopLevelInstructionProgramInventory, collectObservedTokenTransferAccountUseCounts, compareObservedToken2022TransferFeeBalanceFlow, scopeObservedToken2022TransferFeeBalanceFlow, compareObservedSyncNativeToBalanceDeltas, decodeAssociatedTokenAccountCreationInstructionData, collectObservedAssociatedTokenAccountCreationEvidence, decodeSyncNativeInstructionData, collectObservedSyncNativeEvidence, decodeToken2022TransferFeeManagementInstructionData, collectObservedToken2022TransferFeeManagementEvidence, verifyTransferWithSeedSourceAddress, verifyCreateAccountWithSeedAddress } from "../trusted-live-evidence.mjs";
import { deriveUpgradeableProgramDataAddress } from "../solana-programdata-evidence.mjs";

const BOT_WALLET = "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy";
const PRECOMPILE_ED25519 = "Ed25519SigVerify111111111111111111111111111";
const PRECOMPILE_SECP256K1 = "KeccakSecp256k11111111111111111111111111111";
const PRECOMPILE_SECP256R1 = "Secp256r1SigVerify1111111111111111111111111";

test("latest finalized token account snapshots expose base layout without historical or authority verification", async () => {
  const tokenAccount = publicKey(201);
  const mint = publicKey(202);
  const authority = publicKey(203);
  const delegate = publicKey(204);
  const closeAuthority = publicKey(205);
  const bytes = Buffer.alloc(165);
  Buffer.from(decodeBase58(mint)).copy(bytes, 0);
  Buffer.from(decodeBase58(authority)).copy(bytes, 32);
  bytes.writeBigUInt64LE(123456789n, 64);
  bytes.writeUInt32LE(1, 72);
  Buffer.from(decodeBase58(delegate)).copy(bytes, 76);
  bytes[108] = 1;
  bytes.writeUInt32LE(1, 129);
  Buffer.from(decodeBase58(closeAuthority)).copy(bytes, 133);
  const mockFetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    assert.equal(request.method, "getMultipleAccounts");
    assert.deepEqual(request.params[0], [tokenAccount]);
    assert.deepEqual(request.params[1], { commitment: "finalized", encoding: "base64" });
    return Response.json({
      jsonrpc: "2.0", id: 1,
      result: { context: { slot: 900 }, value: [{
        owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
        executable: false, lamports: 2039280,
        data: [bytes.toString("base64"), "base64"]
      }] }
    });
  };
  const snapshot = await inspectLatestFinalizedTokenAccountSnapshots([tokenAccount], mockFetch);
  assert.equal(snapshot.contextSlot, 900);
  assert.equal(snapshot.verified, false);
  assert.equal(snapshot.historicalAtTransactionSlotVerified, false);
  assert.equal(snapshot.rows[0].mint, mint);
  assert.equal(snapshot.rows[0].tokenAuthority, authority);
  assert.equal(snapshot.rows[0].delegate, delegate);
  assert.equal(snapshot.rows[0].closeAuthority, closeAuthority);
  assert.equal(snapshot.rows[0].amountRaw, "123456789");
  assert.equal(snapshot.rows[0].delegatedAmountRaw, "0");
  assert.equal(snapshot.rows[0].isNativeReserveLamports, null);
  assert.equal(snapshot.rows[0].accountOwnerVerified, false);
  assert.equal(snapshot.rows[0].authorityVerified, false);
  assert.equal(snapshot.rows[0].roleVerified, false);
  assert.ok(Object.isFrozen(snapshot));
  assert.ok(Object.isFrozen(snapshot.rows));
  assert.ok(Object.isFrozen(snapshot.rows[0]));
});

test("latest finalized token account snapshots fail closed for Token-2022 extensions and malformed RPC context", async () => {
  const tokenAccount = publicKey(211);
  const extended = Buffer.alloc(171);
  extended[165] = 2;
  extended.writeUInt16LE(7, 166);
  extended.writeUInt16LE(1, 168);
  extended[170] = 1;
  const response = result => async (_url, options) => {
    const request = JSON.parse(options.body);
    assert.equal(request.method, "getMultipleAccounts");
    return Response.json({ jsonrpc: "2.0", id: 1, result });
  };
  const unsupported = await inspectLatestFinalizedTokenAccountSnapshots([tokenAccount],
    response({ context: { slot: 901 }, value: [{
      owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
      executable: false, lamports: 1, data: [extended.toString("base64"), "base64"]
    }] }));
  assert.equal(unsupported.rows[0].status, "unsupported-token-account-layout");
  assert.equal(unsupported.verified, false);
  const malformedOption = Buffer.alloc(165);
  malformedOption[76] = 1; // Delegate key bytes cannot be nonzero when COption is None.
  const invalidOption = await inspectLatestFinalizedTokenAccountSnapshots([tokenAccount],
    response({ context: { slot: 901 }, value: [{
      owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      executable: false, lamports: 1, data: [malformedOption.toString("base64"), "base64"]
    }] }));
  assert.equal(invalidOption.rows[0].status, "invalid-token-account-layout");
  await assert.rejects(
    inspectLatestFinalizedTokenAccountSnapshots([tokenAccount],
      response({ context: { slot: 0 }, value: [null] })),
    /RPC context or account count is invalid/
  );
  await assert.rejects(
    inspectLatestFinalizedTokenAccountSnapshots([tokenAccount, tokenAccount],
      response({ context: { slot: 902 }, value: [null, null] })),
    /unique canonical public keys/
  );
});

test("TransferWithSeed source address is verified with the canonical create_with_seed SHA-256 recipe", async () => {
  const basePubkey = publicKey(141);
  const sourceOwnerProgramId = publicKey(143);
  const seed = "vault-seed-01";
  const expectedSource = encodeBase58(createHash("sha256").update(Buffer.concat([
    Buffer.from(decodeBase58(basePubkey)),
    Buffer.from(seed, "utf8"),
    Buffer.from(decodeBase58(sourceOwnerProgramId))
  ])).digest());
  const verified = await verifyTransferWithSeedSourceAddress({
    sourcePubkey: expectedSource, basePubkey, seed, sourceOwnerProgramId
  });
  assert.equal(verified.verified, true);
  assert.equal(verified.derivedSourcePubkey, expectedSource);
  assert.equal(verified.verification, "solana-create-with-seed-sha256");
  assert.ok(Object.isFrozen(verified));
  const mismatch = await verifyTransferWithSeedSourceAddress({
    sourcePubkey: publicKey(144), basePubkey, seed, sourceOwnerProgramId
  });
  assert.equal(mismatch.verified, false,
    "a source meta that does not match the derived address must fail verification");
  await assert.rejects(() => verifyTransferWithSeedSourceAddress({
    sourcePubkey: expectedSource, basePubkey, seed: "x".repeat(33), sourceOwnerProgramId
  }), /32-byte limit/);
  await assert.rejects(() => verifyTransferWithSeedSourceAddress({
    sourcePubkey: "not-a-pubkey", basePubkey, seed, sourceOwnerProgramId
  }), /source address is malformed/);
});

test("CreateAccountWithSeed new account address is derived from base, seed, and owner program", async () => {
  const basePubkey = publicKey(151);
  const newAccountOwnerProgramId = publicKey(152);
  const seed = "account-seed-02";
  const expectedAddress = encodeBase58(createHash("sha256").update(Buffer.concat([
    Buffer.from(decodeBase58(basePubkey)),
    Buffer.from(seed, "utf8"),
    Buffer.from(decodeBase58(newAccountOwnerProgramId))
  ])).digest());
  const verified = await verifyCreateAccountWithSeedAddress({
    newAccountPubkey: expectedAddress, basePubkey, seed, newAccountOwnerProgramId
  });
  assert.equal(verified.verified, true);
  assert.equal(verified.derivedNewAccountPubkey, expectedAddress);
  const mismatch = await verifyCreateAccountWithSeedAddress({
    newAccountPubkey: publicKey(153), basePubkey, seed, newAccountOwnerProgramId
  });
  assert.equal(mismatch.verified, false);
});

test("Vote Program Withdraw is reconciled as an observed native SOL outflow", () => {
  const voteAccount = publicKey(200);
  const recipient = publicKey(201);
  const withdrawAuthority = publicKey(202);
  const programId = "Vote111111111111111111111111111111111111111";
  const bytes = Buffer.alloc(12);
  bytes.writeUInt32LE(3, 0);
  bytes.writeBigUInt64LE(1_750_000n, 4);
  const encoded = encodeBase58(bytes);
  const decoded = decodeVoteWithdrawalInstructionData(encoded, 3);
  assert.equal(decoded.instruction, "WithdrawVote");
  assert.equal(decoded.lamports, "1750000");
  assert.equal(decoded.semanticVerification, false);
  assert.deepEqual(decoded.accountLayout, {
    observedAccountCount: 3, minimumAccountCount: 3, minimumSatisfied: true
  });
  const observations = collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 12, programId,
    accountPubkeys: [voteAccount, recipient, withdrawAuthority],
    decoded
  }], []);
  assert.equal(observations.length, 1);
  assert.equal(observations[0].instruction, "WithdrawVote");
  assert.equal(observations[0].sourcePubkey, voteAccount);
  assert.equal(observations[0].destinationPubkey, recipient);
  const comparison = compareObservedNativeTransfersToBalanceDeltas(observations, [
    { accountIndex: 0, pubkey: voteAccount, preBalanceLamports: "9000000",
      postBalanceLamports: "7250000", deltaLamports: "-1750000" },
    { accountIndex: 1, pubkey: recipient, preBalanceLamports: "2500000",
      postBalanceLamports: "4250000", deltaLamports: "1750000" }
  ]);
  assert.deepEqual(comparison.map(row => row.residualLamports), ["0", "0"]);
  assert.equal(decodeVoteWithdrawalInstructionData(encodeBase58(Buffer.from([2, 0, 0, 0])), 3), null);
  assert.equal(decodeVoteWithdrawalInstructionData(encodeBase58(Buffer.from([3, 0, 0, 0])), 3), null);
  assert.throws(() => decodeVoteWithdrawalInstructionData(encoded, 4), /account count is invalid/);
  assert.equal(decodeVoteWithdrawalInstructionData(encoded, 2).accountLayout.minimumSatisfied, false);
  assert.throws(() => collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 13, programId: "11111111111111111111111111111111",
    accountPubkeys: [voteAccount, recipient, withdrawAuthority], decoded
  }], []), /malformed or bound/);
});

test("Stake Program Split is included in native SOL movement observations", () => {
  const sourceStake = publicKey(181);
  const destinationStake = publicKey(182);
  const authority = publicKey(183);
  const programId = "Stake11111111111111111111111111111111111111";
  const bytes = Buffer.alloc(12);
  bytes.writeUInt32LE(3, 0);
  bytes.writeBigUInt64LE(1_250_000n, 4);
  const encoded = encodeBase58(bytes);
  const decoded = decodeStakeSplitInstructionData(encoded, 3);
  assert.equal(decoded.instruction, "Split");
  assert.equal(decoded.lamports, "1250000");
  assert.equal(decoded.semanticVerification, false);
  assert.deepEqual(decoded.accountLayout, {
    observedAccountCount: 3, minimumAccountCount: 3, minimumSatisfied: true
  });
  const observations = collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 1, programId,
    accountPubkeys: [sourceStake, destinationStake, authority],
    decoded
  }], []);
  assert.equal(observations.length, 1);
  assert.equal(observations[0].instruction, "Split");
  assert.equal(observations[0].sourcePubkey, sourceStake);
  assert.equal(observations[0].destinationPubkey, destinationStake);
  const comparison = compareObservedNativeTransfersToBalanceDeltas(observations, [
    { accountIndex: 0, pubkey: sourceStake, preBalanceLamports: "5000000",
      postBalanceLamports: "3750000", deltaLamports: "-1250000" },
    { accountIndex: 1, pubkey: destinationStake, preBalanceLamports: "1000000",
      postBalanceLamports: "2250000", deltaLamports: "1250000" }
  ]);
  assert.deepEqual(comparison.map(row => row.residualLamports), ["0", "0"]);
  assert.equal(decodeStakeSplitInstructionData(encodeBase58(Buffer.from([3, 0, 0, 0])), 3), null);
  assert.throws(() => decodeStakeSplitInstructionData(encoded, 4), /account count is invalid/);
  const withdrawBytes = Buffer.alloc(12);
  withdrawBytes.writeUInt32LE(4, 0);
  assert.equal(decodeStakeSplitInstructionData(encodeBase58(withdrawBytes), 4), null);
  const incomplete = collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 2, programId,
    accountPubkeys: [sourceStake, destinationStake],
    decoded: decodeStakeSplitInstructionData(encoded, 2)
  }], []);
  assert.equal(incomplete[0].sourcePubkey, null);
});

test("Stake Program Withdraw is included in native SOL outflow observations without authority or rent claims", () => {
  const stakeAccount = publicKey(171);
  const destination = publicKey(172);
  const clockSysvar = "SysvarC1ock11111111111111111111111111111111";
  const stakeHistorySysvar = "SysvarStakeHistory1111111111111111111111111";
  const withdrawAuthority = publicKey(173);
  const lockupAuthority = publicKey(174);
  const programId = "Stake11111111111111111111111111111111111111";
  const bytes = Buffer.alloc(12);
  bytes.writeUInt32LE(4, 0);
  bytes.writeBigUInt64LE(925000n, 4);
  const encoded = encodeBase58(bytes);

  const compact = decodeStakeWithdrawalInstructionData(encoded, 4);
  assert.deepEqual(compact.accountLayout, {
    observedAccountCount: 4, layoutVariant: "compact",
    minimumAccountCount: 3, minimumSatisfied: true
  });
  const compactObservations = collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 1, programId,
    accountPubkeys: [stakeAccount, destination, withdrawAuthority, lockupAuthority],
    decoded: compact
  }], []);
  assert.equal(compactObservations[0].sourcePubkey, stakeAccount);
  assert.equal(compactObservations[0].destinationPubkey, destination);
  assert.throws(() => collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 2, programId,
    accountPubkeys: [stakeAccount, destination, clockSysvar, withdrawAuthority, lockupAuthority],
    decoded: decodeStakeWithdrawalInstructionData(encoded, 5)
  }], []), /malformed or bound/);

  const decoded = decodeStakeWithdrawalInstructionData(encoded, 6);
  assert.equal(decoded.instruction, "Withdraw");
  assert.equal(decoded.lamports, "925000");
  assert.equal(decoded.semanticVerification, false);
  assert.deepEqual(decoded.accountLayout, {
    observedAccountCount: 6, layoutVariant: "legacy-sysvars",
    minimumAccountCount: 5, minimumSatisfied: true
  });
  const observations = collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 2, programId,
    accountPubkeys: [stakeAccount, destination, clockSysvar, stakeHistorySysvar,
      withdrawAuthority, lockupAuthority],
    decoded
  }], []);
  assert.equal(observations.length, 1);
  assert.equal(observations[0].instruction, "Withdraw");
  assert.equal(observations[0].sourcePubkey, stakeAccount);
  assert.equal(observations[0].destinationPubkey, destination);
  assert.equal(observations[0].lamports, "925000");
  const comparison = compareObservedNativeTransfersToBalanceDeltas(observations, [
    { accountIndex: 0, pubkey: stakeAccount, preBalanceLamports: "2000000",
      postBalanceLamports: "1075000", deltaLamports: "-925000" },
    { accountIndex: 1, pubkey: destination, preBalanceLamports: "5000",
      postBalanceLamports: "930000", deltaLamports: "925000" }
  ]);
  assert.deepEqual(comparison.map(row => row.residualLamports), ["0", "0"]);

  const withoutLockupAuthority = decodeStakeWithdrawalInstructionData(encoded, 5);
  assert.equal(withoutLockupAuthority.accountLayout.minimumSatisfied, true);
  assert.equal(decodeStakeWithdrawalInstructionData(encoded, 3).accountLayout.minimumSatisfied, true);
  assert.equal(decodeStakeWithdrawalInstructionData(encoded, 2).accountLayout.minimumSatisfied, false);
  assert.throws(() => decodeStakeWithdrawalInstructionData(encoded, 7), /account count is invalid/);
  const splitBytes = Buffer.alloc(12);
  splitBytes.writeUInt32LE(3, 0);
  assert.equal(decodeStakeWithdrawalInstructionData(encodeBase58(splitBytes), 5), null);
  assert.equal(decodeStakeWithdrawalInstructionData(encodeBase58(Buffer.from([4, 0, 0, 0])), 5), null);
  assert.equal(decodeStakeWithdrawalInstructionData(encodeBase58(Buffer.from([5, 0, 0, 0, ...bytes.subarray(4)])), 5), null);
  assert.throws(() => decodeStakeWithdrawalInstructionData(encoded, 7), /account count is invalid/);

  const incomplete = collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 3, programId,
    accountPubkeys: [stakeAccount, destination],
    decoded: decodeStakeWithdrawalInstructionData(encoded, 2)
  }], []);
  assert.equal(incomplete[0].sourcePubkey, null);
  assert.throws(() => compareObservedNativeTransfersToBalanceDeltas(incomplete, []), /incomplete or absent/);
  assert.throws(() => collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 4, programId: "11111111111111111111111111111111",
    accountPubkeys: [stakeAccount, destination, clockSysvar, stakeHistorySysvar, withdrawAuthority],
    decoded: decodeStakeWithdrawalInstructionData(encoded, 5)
  }], []), /unexpected program/);
});

test("Stake Program MoveStake is reconciled as an observed native balance movement", () => {
  const sourceStake = publicKey(197);
  const destinationStake = publicKey(198);
  const authority = publicKey(199);
  const programId = "Stake11111111111111111111111111111111111111";
  const bytes = Buffer.alloc(12);
  bytes.writeUInt32LE(16, 0);
  bytes.writeBigUInt64LE(2_400_000n, 4);
  const encoded = encodeBase58(bytes);
  const decoded = decodeStakeMoveStakeInstructionData(encoded, 3);
  assert.equal(decoded.instruction, "MoveStake");
  assert.equal(decoded.lamports, "2400000");
  assert.equal(decoded.semanticVerification, false);
  assert.deepEqual(decoded.accountLayout, {
    observedAccountCount: 3, minimumAccountCount: 3, minimumSatisfied: true
  });
  const observations = collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 11, programId,
    accountPubkeys: [sourceStake, destinationStake, authority],
    decoded
  }], []);
  assert.equal(observations.length, 1);
  assert.equal(observations[0].instruction, "MoveStake");
  assert.equal(observations[0].sourcePubkey, sourceStake);
  assert.equal(observations[0].destinationPubkey, destinationStake);
  const comparison = compareObservedNativeTransfersToBalanceDeltas(observations, [
    { accountIndex: 0, pubkey: sourceStake, preBalanceLamports: "8000000",
      postBalanceLamports: "5600000", deltaLamports: "-2400000" },
    { accountIndex: 1, pubkey: destinationStake, preBalanceLamports: "4000000",
      postBalanceLamports: "6400000", deltaLamports: "2400000" }
  ]);
  assert.deepEqual(comparison.map(row => row.residualLamports), ["0", "0"]);
  assert.equal(decodeStakeMoveStakeInstructionData(encodeBase58(Buffer.from([17, 0, 0, 0])), 3), null);
  assert.equal(decodeStakeMoveStakeInstructionData(encodeBase58(Buffer.from([16, 0, 0, 0])), 3), null);
  assert.throws(() => decodeStakeMoveStakeInstructionData(encoded, 4), /account count is invalid/);
  assert.equal(decodeStakeMoveStakeInstructionData(encoded, 2).accountLayout.minimumSatisfied, false);
  assert.throws(() => collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 12, programId,
    accountPubkeys: [sourceStake, sourceStake, authority], decoded
  }], []), /source and destination accounts must differ/);
});

test("Stake Program MoveLamports is reconciled as an observed native SOL movement", () => {
  const sourceStake = publicKey(194);
  const destinationStake = publicKey(195);
  const authority = publicKey(196);
  const programId = "Stake11111111111111111111111111111111111111";
  const bytes = Buffer.alloc(12);
  bytes.writeUInt32LE(17, 0);
  bytes.writeBigUInt64LE(640000n, 4);
  const encoded = encodeBase58(bytes);
  const decoded = decodeStakeMoveLamportsInstructionData(encoded, 3);
  assert.equal(decoded.instruction, "MoveLamports");
  assert.equal(decoded.lamports, "640000");
  assert.equal(decoded.semanticVerification, false);
  assert.deepEqual(decoded.accountLayout, {
    observedAccountCount: 3, minimumAccountCount: 3, minimumSatisfied: true
  });
  const observations = collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 9, programId,
    accountPubkeys: [sourceStake, destinationStake, authority],
    decoded
  }], []);
  assert.equal(observations.length, 1);
  assert.equal(observations[0].instruction, "MoveLamports");
  assert.equal(observations[0].sourcePubkey, sourceStake);
  assert.equal(observations[0].destinationPubkey, destinationStake);
  const comparison = compareObservedNativeTransfersToBalanceDeltas(observations, [
    { accountIndex: 0, pubkey: sourceStake, preBalanceLamports: "4000000",
      postBalanceLamports: "3360000", deltaLamports: "-640000" },
    { accountIndex: 1, pubkey: destinationStake, preBalanceLamports: "1000000",
      postBalanceLamports: "1640000", deltaLamports: "640000" }
  ]);
  assert.deepEqual(comparison.map(row => row.residualLamports), ["0", "0"]);
  assert.equal(decodeStakeMoveLamportsInstructionData(encodeBase58(Buffer.from([16, 0, 0, 0])), 3), null);
  assert.equal(decodeStakeMoveLamportsInstructionData(encodeBase58(Buffer.from([17, 0, 0, 0])), 3), null);
  assert.throws(() => decodeStakeMoveLamportsInstructionData(encoded, 4), /account count is invalid/);
  assert.equal(decodeStakeMoveLamportsInstructionData(encoded, 2).accountLayout.minimumSatisfied, false);
  assert.throws(() => collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 10, programId: "11111111111111111111111111111111",
    accountPubkeys: [sourceStake, destinationStake, authority], decoded
  }], []), /malformed or bound/);
});

test("Stake Program Merge observes compact and legacy source-drain layouts", () => {
  const destination = publicKey(191);
  const sourceStake = publicKey(192);
  const authority = publicKey(193);
  const clockSysvar = "SysvarC1ock11111111111111111111111111111111";
  const stakeHistorySysvar = "SysvarStakeHistory1111111111111111111111111";
  const programId = "Stake11111111111111111111111111111111111111";
  const encoded = encodeBase58(Buffer.from([7, 0, 0, 0]));

  const compact = decodeStakeMergeInstructionData(encoded, 3);
  assert.equal(compact.instruction, "Merge");
  assert.equal(compact.amountEncoding, "source-account-full-drain");
  const compactObservation = collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 1, programId,
    accountPubkeys: [destination, sourceStake, authority],
    decoded: compact
  }], [])[0];
  assert.equal(compactObservation.sourcePubkey, sourceStake);
  assert.equal(compactObservation.destinationPubkey, destination);
  assert.equal(compactObservation.lamports, null);
  assert.throws(() => collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 2, programId,
    accountPubkeys: [destination, sourceStake, authority],
    decoded: { ...compact, amountEncoding: "caller-supplied-amount" }
  }], []), /malformed or bound/);
  assert.throws(() => collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 2, programId,
    accountPubkeys: [destination, destination, authority],
    decoded: compact
  }], []), /malformed or bound/);

  const legacy = decodeStakeMergeInstructionData(encoded, 5);
  const legacyObservation = collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 2, programId,
    accountPubkeys: [destination, sourceStake, clockSysvar, stakeHistorySysvar, authority],
    decoded: legacy
  }], [])[0];
  const comparison = compareObservedNativeTransfersToBalanceDeltas([legacyObservation], [
    { accountIndex: 0, pubkey: destination, preBalanceLamports: "2000000",
      postBalanceLamports: "3000000", deltaLamports: "1000000" },
    { accountIndex: 1, pubkey: sourceStake, preBalanceLamports: "1000000",
      postBalanceLamports: "0", deltaLamports: "-1000000" }
  ]);
  assert.deepEqual(comparison.map(row => row.residualLamports), ["0", "0"]);
  assert.throws(() => compareObservedNativeTransfersToBalanceDeltas([legacyObservation], [
    { accountIndex: 0, pubkey: destination, preBalanceLamports: "2000000",
      postBalanceLamports: "3000000", deltaLamports: "1000000" },
    { accountIndex: 1, pubkey: sourceStake, preBalanceLamports: "1000000",
      postBalanceLamports: "1", deltaLamports: "-999999" }
  ]), /complete finalized account drain/);
  assert.throws(() => collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 3, programId,
    accountPubkeys: [destination, sourceStake, clockSysvar, stakeHistorySysvar],
    decoded: decodeStakeMergeInstructionData(encoded, 4)
  }], []), /malformed or bound/);
  assert.equal(decodeStakeMergeInstructionData(encodeBase58(Buffer.from([3, 0, 0, 0])), 3), null);
  assert.throws(() => decodeStakeMergeInstructionData(encoded, 6), /account count is invalid/);
});

test("System WithdrawNonceAccount is included in native transfer observations without authority or rent claims", () => {
  const nonce = publicKey(161);
  const destination = publicKey(162);
  const recentBlockhashes = "SysvarRecentB1ockHashes11111111111111111111";
  const rentSysvar = "SysvarRent111111111111111111111111111111111";
  const authority = publicKey(163);
  const programId = "11111111111111111111111111111111";
  const bytes = Buffer.alloc(12);
  bytes.writeUInt32LE(5, 0);
  bytes.writeBigUInt64LE(750000n, 4);
  const encoded = encodeBase58(bytes);
  const decoded = decodeSystemNonceWithdrawalInstructionData(encoded, 5);
  assert.equal(decoded.instruction, "WithdrawNonceAccount");
  assert.equal(decoded.lamports, "750000");
  assert.equal(decoded.semanticVerification, false);
  assert.deepEqual(decoded.accountLayout, {
    observedAccountCount: 5, minimumAccountCount: 5, minimumSatisfied: true
  });
  const observations = collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 1, programId,
    accountPubkeys: [nonce, destination, recentBlockhashes, rentSysvar, authority],
    decoded
  }], []);
  assert.equal(observations.length, 1);
  assert.equal(observations[0].instruction, "WithdrawNonceAccount");
  assert.equal(observations[0].sourcePubkey, nonce);
  assert.equal(observations[0].destinationPubkey, destination);
  assert.equal(observations[0].lamports, "750000");
  const comparison = compareObservedNativeTransfersToBalanceDeltas(observations, [
    { accountIndex: 0, pubkey: nonce, preBalanceLamports: "1000000",
      postBalanceLamports: "250000", deltaLamports: "-750000" },
    { accountIndex: 1, pubkey: destination, preBalanceLamports: "1000",
      postBalanceLamports: "751000", deltaLamports: "750000" }
  ]);
  assert.deepEqual(comparison.map(row => row.residualLamports), ["0", "0"]);
  assert.throws(() => decodeSystemNonceWithdrawalInstructionData(encoded, 6), /account count is invalid/);
  const transferBytes = Buffer.alloc(12);
  transferBytes.writeUInt32LE(2, 0);
  assert.equal(decodeSystemNonceWithdrawalInstructionData(encodeBase58(transferBytes), 6), null);
  assert.equal(decodeSystemNonceWithdrawalInstructionData(encoded, 4).accountLayout.minimumSatisfied, false);
  const incomplete = collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 2, programId,
    accountPubkeys: [nonce, destination, recentBlockhashes, rentSysvar],
    decoded: decodeSystemNonceWithdrawalInstructionData(encoded, 4)
  }], []);
  assert.equal(incomplete[0].sourcePubkey, null);
  assert.throws(() => compareObservedNativeTransfersToBalanceDeltas(incomplete, []),
    /incomplete or absent/);
  assert.equal(decodeSystemNonceWithdrawalInstructionData(encodeBase58(Buffer.from([5, 0, 0, 0])), 5), null);
});

test("seeded System transfer observations bind source and destination before finalized balance comparison", () => {
  const base = publicKey(141);
  const source = BOT_WALLET;
  const destination = publicKey(142);
  const programId = "11111111111111111111111111111111";
  const seed = "vault-seed-01";
  const decoded = {
    decoder: "solana-system-transfer-with-seed-v1",
    instruction: "TransferWithSeed",
    lamports: "777000",
    seed,
    sourceOwnerProgramId: publicKey(143),
    accountLayout: {
      observedAccountCount: 3,
      minimumAccountCount: 3,
      minimumSatisfied: true
    },
    semanticVerification: false
  };
  const observations = collectObservedNativeTransferEvidence([
    { outerInstructionIndex: 2, programId,
      accountPubkeys: [source, base, destination], decoded }
  ], []);
  assert.equal(observations.length, 1);
  assert.deepEqual({
    scope: observations[0].scope,
    instruction: observations[0].instruction,
    sourcePubkey: observations[0].sourcePubkey,
    destinationPubkey: observations[0].destinationPubkey,
    lamports: observations[0].lamports
  }, {
    scope: "outer",
    instruction: "TransferWithSeed",
    sourcePubkey: source,
    destinationPubkey: destination,
    lamports: "777000"
  });
  const comparison = compareObservedNativeTransfersToBalanceDeltas(observations, [
    { accountIndex: 0, pubkey: source, preBalanceLamports: "5000000",
      postBalanceLamports: "4223000", deltaLamports: "-777000" },
    { accountIndex: 2, pubkey: destination, preBalanceLamports: "1000",
      postBalanceLamports: "778000", deltaLamports: "777000" }
  ]);
  assert.deepEqual(comparison.map(row => row.residualLamports), ["0", "0"]);
  assert.equal(observations[0].seed, seed);
  assert.equal(observations[0].sourceOwnerProgramId, decoded.sourceOwnerProgramId);
  assert.equal(observations[0].basePubkey, base);
  assert.equal(Object.hasOwn(observations[0], "semanticVerification"), false,
    "a decoder flag must not be promoted into semantic verification");
  assert.equal(Object.hasOwn(observations[0], "authorityVerified"), false,
    "observed seeded-transfer keys do not prove source authority");
  assert.ok(Object.isFrozen(observations));
  assert.ok(Object.isFrozen(observations[0]));
});

test("native transfer comparison binds instruction flows to finalized account deltas without claiming cost completeness", () => {
  const destination = publicKey(61);
  const observations = [
    { sourcePubkey: BOT_WALLET, destinationPubkey: destination, lamports: "2500" },
    { sourcePubkey: BOT_WALLET, destinationPubkey: destination, lamports: "500" }
  ];
  const deltas = [
    { accountIndex: 0, pubkey: BOT_WALLET, deltaLamports: "-3005" },
    { accountIndex: 1, pubkey: destination, deltaLamports: "3000" }
  ];
  const comparison = compareObservedNativeTransfersToBalanceDeltas(observations, deltas);
  assert.deepEqual(comparison, [
    { accountIndex: 0, pubkey: BOT_WALLET, observedTransferNetLamports: "-3000",
      nativeBalanceDeltaLamports: "-3005", residualLamports: "-5" },
    { accountIndex: 1, pubkey: destination, observedTransferNetLamports: "3000",
      nativeBalanceDeltaLamports: "3000", residualLamports: "0" }
  ]);
  assert.ok(Object.isFrozen(comparison));
  assert.ok(comparison.every(Object.isFrozen));
  assert.deepEqual(compareObservedNativeTransfersToBalanceDeltas([], deltas), []);
  assert.throws(() => compareObservedNativeTransfersToBalanceDeltas(
    [{ sourcePubkey: BOT_WALLET, destinationPubkey: publicKey(62), lamports: "1" }], deltas
  ), /absent from finalized balance keys/);
  assert.throws(() => compareObservedNativeTransfersToBalanceDeltas(observations, [
    ...deltas, { accountIndex: 2, pubkey: BOT_WALLET, deltaLamports: "0" }
  ]), /duplicate accounts/);
  assert.throws(() => compareObservedNativeTransfersToBalanceDeltas([
    { sourcePubkey: BOT_WALLET, destinationPubkey: BOT_WALLET, lamports: "3000" }
  ], [{ accountIndex: 0, pubkey: BOT_WALLET, deltaLamports: "0" }]),
  /incomplete or absent from finalized balance keys/,
  "self-transfer aliases cannot cancel to a misleading zero net movement");
  assert.throws(() => compareObservedNativeTransfersToBalanceDeltas([], [
    { accountIndex: 0, pubkey: BOT_WALLET, deltaLamports: "0" },
    { accountIndex: 0, pubkey: destination, deltaLamports: "0" }
  ]), /malformed or contains duplicate accounts/,
  "distinct pubkeys cannot claim the same transaction account index");
  assert.throws(() => compareObservedNativeTransfersToBalanceDeltas([], [
    { accountIndex: 256, pubkey: BOT_WALLET, deltaLamports: "0" }
  ]), /malformed or contains duplicate accounts/,
  "transaction account indexes are bounded to the u8 index space");
  assert.throws(() => compareObservedNativeTransfersToBalanceDeltas([], [
    { accountIndex: 0, pubkey: BOT_WALLET, deltaLamports: "-0" }
  ]), /malformed or contains duplicate accounts/);
  assert.throws(() => compareObservedNativeTransfersToBalanceDeltas([], [
    { accountIndex: 0, pubkey: BOT_WALLET, preBalanceLamports: "100",
      postBalanceLamports: "90", deltaLamports: "-9" }
  ]), /malformed or contains duplicate accounts/,
  "the reported delta must equal post balance minus pre balance");
  assert.throws(() => compareObservedNativeTransfersToBalanceDeltas([], [
    { accountIndex: 0, pubkey: BOT_WALLET, preBalanceLamports: "100",
      deltaLamports: "-10" }
  ]), /malformed or contains duplicate accounts/,
  "pre/post balance evidence must be supplied as a pair");
  assert.deepEqual(compareObservedNativeTransfersToBalanceDeltas([], [
    { accountIndex: 0, pubkey: BOT_WALLET, preBalanceLamports: "100",
      postBalanceLamports: "90", deltaLamports: "-10" }
  ]), []);
  assert.throws(() => compareObservedNativeTransfersToBalanceDeltas(null, deltas), /must be arrays/);
});

test("native transfer comparison does not classify CreateAccount funding as a transfer or rent", () => {
  const createdAccount = publicKey(151);
  const creationOnlyBalanceDeltas = [
    { accountIndex: 1, pubkey: createdAccount,
      preBalanceLamports: "0", postBalanceLamports: "2039280",
      deltaLamports: "2039280" }
  ];
  const comparison = compareObservedNativeTransfersToBalanceDeltas(
    [], creationOnlyBalanceDeltas
  );
  assert.deepEqual(comparison, [],
    "an account-creation balance increase is outside the recognized transfer-flow comparison");
  assert.equal(creationOnlyBalanceDeltas[0].deltaLamports, "2039280");
  assert.equal(Object.hasOwn(creationOnlyBalanceDeltas[0], "rentLamports"), false);
  assert.equal(Object.hasOwn(creationOnlyBalanceDeltas[0], "rentDebitVerified"), false);
});

test("precompile signature fee counter validates fixed-width layouts", () => {
  const encodeOffsets = (count, width, header = 1, padding = 0) =>
    encodeBase58(Uint8Array.from([count, ...(header === 2 ? [padding] : []),
      ...new Array(count * width).fill(0)]));
  assert.equal(countPrecompileSignatureVerifications([
    { programId: PRECOMPILE_ED25519, dataBase58: encodeOffsets(2, 14, 2) },
    { programId: PRECOMPILE_SECP256K1, dataBase58: encodeOffsets(3, 11) },
    { programId: PRECOMPILE_SECP256R1, dataBase58: encodeOffsets(1, 14, 2) }
  ]), 6);
  assert.equal(countPrecompileSignatureVerifications([
    { programId: PRECOMPILE_ED25519, dataBase58: encodeBase58(Uint8Array.from([1, 0, ...new Array(13).fill(0)])) }
  ]), null);
  assert.equal(countPrecompileSignatureVerifications([
    { programId: PRECOMPILE_SECP256R1, dataBase58: encodeOffsets(9, 14, 2) }
  ]), null);
  const appendPayload = (offsetTable, payload) =>
    encodeBase58(Uint8Array.from([...decodeBase58(offsetTable), ...payload]));
  assert.equal(countPrecompileSignatureVerifications([
    { programId: PRECOMPILE_ED25519,
      dataBase58: appendPayload(encodeOffsets(1, 14, 2, 7), [1, 2, 3, 4]) },
    { programId: PRECOMPILE_SECP256K1,
      dataBase58: appendPayload(encodeOffsets(1, 11), [5, 6, 7]) },
    { programId: PRECOMPILE_SECP256R1,
      dataBase58: appendPayload(encodeOffsets(1, 14, 2, 9), [8, 9, 10]) }
  ]), 3, "precompile instruction data may contain signature/key/message payload after the offset table and nonzero ignored padding");
  assert.equal(countPrecompileSignatureVerifications([
    { programId: PRECOMPILE_ED25519, dataBase58: encodeBase58(Uint8Array.from([0, 4])) },
    { programId: PRECOMPILE_SECP256K1, dataBase58: encodeBase58(Uint8Array.from([0])) }
  ]), 0, "zero-signature Ed25519 and Secp256k1 records permit only their exact prefix length");
  assert.equal(countPrecompileSignatureVerifications([
    { programId: PRECOMPILE_SECP256R1, dataBase58: encodeBase58(Uint8Array.from([0, 8])) }
  ]), null, "Secp256r1 rejects zero signatures even when its two-byte prefix is present");
  assert.equal(countPrecompileSignatureVerifications([
    { programId: "11111111111111111111111111111111", dataBase58: "1" }
  ]), 0);
  assert.equal(countPrecompileSignatureVerifications(null), null);
});

const publicKey = byte => encodeBase58(new Uint8Array(32).fill(byte));
function decodeBase58(value) {
  let number = 0n;
  for (const char of value) number = number * 58n +
    BigInt("123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz".indexOf(char));
  const bytes = [];
  while (number > 0n) { bytes.unshift(Number(number & 255n)); number >>= 8n; }
  for (let i = 0; i < value.length && value[i] === "1"; i++) bytes.unshift(0);
  return Uint8Array.from(bytes);
}
function encodeBase58(bytes) {
  let number = 0n;
  for (const byte of bytes) number = number * 256n + BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    const remainder = Number(number % 58n);
    encoded = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"[remainder] + encoded;
    number /= 58n;
  }
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) encoded = "1" + encoded;
  return encoded || "1";
}

function mockLookupTableAccount({ owner = "AddressLookupTab1e1111111111111111111111111", deactivationSlot = 0xffffffffffffffffn, lastExtendedSlot = 90n, startIndex = 2, addressCount = 2 } = {}) {
  const data = Buffer.alloc(56 + addressCount * 32);
  data.writeUInt32LE(1, 0);
  data.writeBigUInt64LE(deactivationSlot, 4);
  data.writeBigUInt64LE(lastExtendedSlot, 12);
  data[20] = startIndex;
  data[21] = 0; // no authority
  for (let i = 0; i < addressCount; i++) data.fill(i + 7, 56 + i * 32, 56 + (i + 1) * 32);
  return { owner, data: [data.toString("base64"), "base64"], executable: false, lamports: 1 };
}
function validUnsignedV0TransactionWithLookup() {
  const signer = decodeBase58(BOT_WALLET);
  const message = Uint8Array.from([
    0x80, 1, 0, 1,
    2, ...signer, ...new Array(32).fill(17),
    ...new Array(32).fill(0),
    1, 1, 1, 2, 0,
    1, ...new Array(32).fill(42),
    1, 0,
    1, 1
  ]);
  return Buffer.from(Uint8Array.from([
    1, ...new Array(64).fill(0), ...message
  ])).toString("base64");
}
function validUnsignedV1Transaction() {
  const signer = decodeBase58(BOT_WALLET);
  const message = Uint8Array.from([
    0x81, // v1 version prefix
    1, 0, 1, // one required signer, writable signer, one readonly unsigned address
    0x0c, 0, 0, 0, // compute-unit and loaded-account-data limits are required
    ...new Array(32).fill(0), // recent blockhash
    1, 2, // one instruction, two inline addresses
    ...signer,
    ...new Array(32).fill(17), // instruction program
    0x20, 0x4e, 0, 0, // 20,000 compute units
    0, 0, 0x40, 0, // 4 MiB loaded-account data limit
    1, 1, 1, 0, // program index, account count, u16 data length
    0, 0, // account index, one-byte instruction data
    ...new Array(64).fill(0) // signatures are at the tail in v1
  ]);
  return Buffer.from(message).toString("base64");
}
function unsignedV1TransactionWithHeap(heapSize) {
  const bytes = Buffer.from(validUnsignedV1Transaction(), "base64");
  // Set config-mask bit 4 (heap size) and insert its u32 LE value after inline addresses.
  bytes[4] = 0x1c;
  const heap = Buffer.alloc(4);
  heap.writeUInt32LE(heapSize, 0);
  return Buffer.concat([bytes.subarray(0, 114), heap, bytes.subarray(114)]).toString("base64");
}
function unsignedV1TransactionWithPriorityFee(priorityFeeLamports) {
  const bytes = Buffer.from(validUnsignedV1Transaction(), "base64");
  // Bits 0-1 jointly encode the optional total priority fee (u64 LE).
  bytes[4] = 0x0f;
  const fee = Buffer.alloc(8);
  fee.writeBigUInt64LE(BigInt(priorityFeeLamports), 0);
  return Buffer.concat([bytes.subarray(0, 106), fee, bytes.subarray(106)]).toString("base64");
}
function unsignedV1TransactionWithPriorityFeeAndHeap(priorityFeeLamports, heapSize) {
  const bytes = Buffer.from(unsignedV1TransactionWithPriorityFee(priorityFeeLamports), "base64");
  // Add heap-size bit and value after priority fee, compute limit and loaded-data limit.
  bytes[4] = 0x1f;
  const heap = Buffer.alloc(4);
  heap.writeUInt32LE(heapSize, 0);
  return Buffer.concat([bytes.subarray(0, 122), heap, bytes.subarray(122)]).toString("base64");
}
function validUnsignedTransaction(programIdBytes = new Array(32).fill(0), signatureByte = 0) {
  const key = decodeBase58(BOT_WALLET);
  const systemProgram = new Array(32).fill(0);
  const message = Uint8Array.from([
    1, 0, 1, 2, ...key, ...programIdBytes,
    ...new Array(32).fill(0),
    1, 1, 1, 0, 0
  ]);
  return Buffer.from(Uint8Array.from([1, ...new Array(64).fill(signatureByte), ...message])).toString("base64");
}

test("Token-2022 TransferCheckedWithFee decoder preserves raw token fee without semantic claims", () => {
  const data = Buffer.alloc(19);
  data[0] = 26; // TransferFeeExtension
  data[1] = 1; // TransferCheckedWithFee
  data.writeBigUInt64LE(1_000_000n, 2);
  data[10] = 6;
  data.writeBigUInt64LE(1_500n, 11);
  const encoded = encodeBase58(data);
  assert.deepEqual(decodeToken2022TransferCheckedWithFeeInstructionData(encoded, 4), {
    decoder: "token-2022-transfer-checked-with-fee-v1",
    instruction: "TransferCheckedWithFee",
    amountRaw: "1000000",
    decimals: 6,
    transferFeeRaw: "1500",
    accountLayout: { observedAccountCount: 4, minimumAccountCount: 4, minimumSatisfied: true },
    semanticVerification: false
  });
  const incomplete = decodeToken2022TransferCheckedWithFeeInstructionData(encoded, 3);
  assert.equal(incomplete.accountLayout.minimumSatisfied, false);
  assert.equal(incomplete.transferFeeRaw, "1500");
  assert.equal(decodeToken2022TransferCheckedWithFeeInstructionData(encodeBase58(data.subarray(0, 18)), 4), null);
  assert.equal(decodeToken2022TransferCheckedWithFeeInstructionData(encodeBase58(Buffer.from([26, 2, ...data.subarray(2)])), 4), null);
  assert.throws(() => decodeToken2022TransferCheckedWithFeeInstructionData(encoded, 257), /account count is invalid/);
  assert.equal(Object.isFrozen(decodeToken2022TransferCheckedWithFeeInstructionData(encoded, 4)), true);
});

test("Token-2022 TransferCheckedWithFee collection records declared fee without clearance claims", () => {
  const token2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  const source = publicKey(203);
  const mint = publicKey(204);
  const destination = publicKey(205);
  const authority = publicKey(206);
  const multisig = publicKey(207);
  const parent = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
  const bytes = Buffer.alloc(19);
  bytes[0] = 26;
  bytes[1] = 1;
  bytes.writeBigUInt64LE(3_500_000n, 2);
  bytes[10] = 6;
  bytes.writeBigUInt64LE(7_500n, 11);
  const decoded = decodeToken2022TransferCheckedWithFeeInstructionData(encodeBase58(bytes), 5);
  const rows = collectObservedToken2022TransferFeeEvidence([{
    outerInstructionIndex: 14, programId: token2022,
    accountPubkeys: [source, mint, destination, authority, multisig],
    decoded: {
      ...decoded,
      // Bind decoded endpoints and indexes to the canonical instruction layout.
      mintPubkey: mint,
      sourceTokenAccountPubkey: source,
      destinationTokenAccountPubkey: destination,
      sourceAccountIndex: 4,
      destinationAccountIndex: 5,
      tokenAccountBalanceEvidence: [
        {
          accountIndex: 4, pubkey: source, balanceDeltaAvailable: true,
          mintMatchesInstruction: true, decimalsMatchInstruction: true,
          preTokenBalances: [{ mint, owner: publicKey(208), programId: token2022, amount: "5000000", decimals: 6 }],
          postTokenBalances: [{ mint, owner: publicKey(208), programId: token2022, amount: "1500000", decimals: 6 }]
        },
        {
          accountIndex: 5, pubkey: destination, balanceDeltaAvailable: true,
          mintMatchesInstruction: true, decimalsMatchInstruction: true,
          preTokenBalances: [{ mint, owner: publicKey(209), programId: token2022, amount: "1000000", decimals: 6 }],
          postTokenBalances: [{ mint, owner: publicKey(209), programId: token2022, amount: "4492500", decimals: 6 }]
        }
      ]
    }
  }], [{
    index: 6, outerInstructionIndex: 15, parentProgramId: parent,
    // This is a separate invocation: do not reuse either endpoint from the
    // outer transfer when asserting an unambiguous transaction-wide delta.
    programId: token2022, accountPubkeys: [publicKey(210), mint, publicKey(211), authority],
    decoded: { ...decoded, accountLayout: {
      observedAccountCount: 4, minimumAccountCount: 4, minimumSatisfied: true
    } }
  }]);
  assert.equal(rows[0].sourceTokenAccountPubkey, source);
  assert.equal(rows[0].mintPubkey, mint);
  assert.equal(rows[0].destinationTokenAccountPubkey, destination);
  assert.equal(rows[0].authorityPubkey, authority);
  assert.equal(rows[0].amountRaw, "3500000");
  assert.equal(rows[0].declaredTransferFeeRaw, "7500");
  assert.equal(rows[0].decimals, 6);
  assert.equal(rows[0].balanceFlowObservation.matchesDeclaredTransferAndFee, true);
  assert.equal(rows[0].balanceFlowObservation.sourceDeltaRaw, "-3500000");
  assert.equal(rows[0].balanceFlowObservation.destinationDeltaRaw, "3492500");
  assert.equal(rows[0].balanceFlowObservation.verified, false);
  assert.equal(rows[1].scope, "cpi");
  assert.equal(rows[1].invocationIndex, 6);
  assert.ok(rows.every(row =>
    row.tokenAccountRolesVerified === false &&
    row.authorityVerified === false &&
    row.transferFeeChargedVerified === false &&
    row.withheldFeeCreditedVerified === false &&
    row.withheldTransferFeeClearanceVerified === false &&
    row.nativeLamportCost === null &&
    row.semanticVerification === false
  ));
  assert.ok(Object.isFrozen(rows));
  assert.ok(rows.every(Object.isFrozen));
  const incomplete = collectObservedToken2022TransferFeeEvidence([{
    outerInstructionIndex: 16, programId: token2022,
    accountPubkeys: [source, mint, destination],
    decoded: { ...decoded, accountLayout: {
      observedAccountCount: 3, minimumAccountCount: 4, minimumSatisfied: false
    } }
  }], []);
  assert.equal(incomplete[0].sourceTokenAccountPubkey, null);
  assert.equal(incomplete[0].mintPubkey, null);
  assert.equal(incomplete[0].destinationTokenAccountPubkey, null);
  assert.equal(incomplete[0].declaredTransferFeeRaw, "7500");
  assert.equal(incomplete[0].withheldTransferFeeClearanceVerified, false);
  assert.throws(() => collectObservedToken2022TransferFeeEvidence([{
    outerInstructionIndex: 17, programId: "11111111111111111111111111111111",
    accountPubkeys: [source, mint, destination, authority], decoded
  }], []), /unexpected program/);
  assert.throws(() => collectObservedToken2022TransferFeeEvidence([{
    outerInstructionIndex: 18, programId: token2022,
    accountPubkeys: [source, mint, destination, authority, "invalid"], decoded
  }], []), /malformed or bound/);
  assert.throws(() => collectObservedToken2022TransferFeeEvidence([{
    outerInstructionIndex: 19, programId: token2022,
    accountPubkeys: [source, mint, destination, authority],
    decoded: { ...decoded, accountLayout: {
      observedAccountCount: 4, minimumAccountCount: 3, minimumSatisfied: true
    } }
  }], []), /malformed or bound/);
});

test("Token-2022 TransferCheckedWithFee balance flow accounts for declared withheld fee", () => {
  const mint = publicKey(241);
  const source = publicKey(242);
  const destination = publicKey(243);
  const tokenProgramId = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  const ownerA = publicKey(244);
  const ownerB = publicKey(245);
  const balance = (accountIndex, pubkey, owner, amount) => ({
    accountIndex, pubkey, balanceDeltaAvailable: true,
    mintMatchesInstruction: true, decimalsMatchInstruction: true,
    preTokenBalances: [{ mint, owner, programId: tokenProgramId, amount,
      decimals: 6 }],
    postTokenBalances: [{ mint, owner, programId: tokenProgramId, amount,
      decimals: 6 }]
  });
  const evidence = {
    instruction: "TransferCheckedWithFee",
    mintPubkey: mint,
    sourceTokenAccountPubkey: source,
    destinationTokenAccountPubkey: destination,
    sourceAccountIndex: 4,
    destinationAccountIndex: 5,
    amountRaw: "1000000",
    transferFeeRaw: "2500",
    decimals: 6,
    tokenAccountBalanceEvidence: [
      balance(4, source, ownerA, "5000000"),
      balance(5, destination, ownerB, "2000000")
    ]
  };
  evidence.tokenAccountBalanceEvidence[0].postTokenBalances[0].amount = "4000000";
  evidence.tokenAccountBalanceEvidence[1].postTokenBalances[0].amount = "2997500";
  const result = compareObservedToken2022TransferFeeBalanceFlow(evidence);
  assert.equal(result.matchesDeclaredTransferAndFee, true);
  assert.equal(result.sourceDeltaRaw, "-1000000");
  assert.equal(result.destinationDeltaRaw, "997500");
  assert.equal(result.declaredTransferFeeRaw, "2500");
  assert.equal(result.verified, false);
  assert.equal(result.tokenProgramId, tokenProgramId);
  const wrongSourceKey = { ...evidence,
    sourceTokenAccountPubkey: publicKey(246) };
  assert.equal(compareObservedToken2022TransferFeeBalanceFlow(wrongSourceKey).matchesDeclaredTransferAndFee, false);
  const wrongSourceIndex = { ...evidence, sourceAccountIndex: 7 };
  assert.equal(compareObservedToken2022TransferFeeBalanceFlow(wrongSourceIndex).matchesDeclaredTransferAndFee, false);
  const classicProgram = structuredClone(evidence);
  classicProgram.tokenAccountBalanceEvidence[0].preTokenBalances[0].programId =
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  assert.equal(compareObservedToken2022TransferFeeBalanceFlow(classicProgram).matchesDeclaredTransferAndFee, false);
  evidence.tokenAccountBalanceEvidence[1].postTokenBalances[0].amount = "2997499";
  assert.equal(
    compareObservedToken2022TransferFeeBalanceFlow(evidence).matchesDeclaredTransferAndFee,
    false
  );
  evidence.transferFeeRaw = "1000001";
  assert.equal(
    compareObservedToken2022TransferFeeBalanceFlow(evidence).matchesDeclaredTransferAndFee,
    false
  );
});

test("Token-2022 fee transfers count as shared endpoints for transaction-wide SPL balance deltas", () => {
  const source = publicKey(231);
  const destination = publicKey(232);
  const other = publicKey(233);
  const standardRows = [{
    decoded: {
      tokenAccountBalanceEvidence: [
        { accountIndex: 4, pubkey: source },
        { accountIndex: 5, pubkey: destination }
      ]
    }
  }];
  const feeRows = [{
    sourceTokenAccountPubkey: source,
    destinationTokenAccountPubkey: other
  }];
  const counts = collectObservedTokenTransferAccountUseCounts(standardRows, feeRows);
  assert.equal(counts[source], 2);
  assert.equal(counts[destination], 1);
  assert.equal(counts[other], 1);
  assert.equal(Object.isFrozen(counts), true);
  const feeObservation = {
    tokenAccountBalanceEvidence: [{ pubkey: source }, { pubkey: other }],
    balanceFlowObservation: {
      scope: "rpc-pre-post-token-balance-delta-observation-only",
      matchesDeclaredTransferAndFee: true,
      verified: false
    }
  };
  const scoped = scopeObservedToken2022TransferFeeBalanceFlow([feeObservation], counts);
  assert.equal(scoped[0].balanceFlowObservation.matchesDeclaredTransferAndFee, false);
  assert.equal(scoped[0].balanceFlowObservation.ambiguity,
    "token-account-is-used-by-multiple-observed-transfer-instructions");
  assert.equal(scoped[0].balanceFlowObservation.verified, false);
  assert.equal(Object.isFrozen(scoped), true);
  assert.throws(() => scopeObservedToken2022TransferFeeBalanceFlow({}, counts),
    /inputs are invalid/);
  assert.throws(
    () => collectObservedTokenTransferAccountUseCounts({}, []),
    /inventories must be arrays/
  );
});

test("SyncNative compares exact WSOL token and native lamport account deltas", () => {
  const account = publicKey(251);
  const observation = {
    scope: "cpi",
    tokenAccountPubkey: account,
    tokenAccountIndex: 7,
    tokenAccountBalanceEvidence: [{
      accountIndex: 7,
      pubkey: account,
      balanceDeltaAvailable: true,
      balanceDeltaRaw: "2500000",
      mintMatchesInstruction: true,
      decimalsMatchInstruction: true
    }]
  };
  const nativeRows = [{
    accountIndex: 7, pubkey: account,
    deltaLamports: "2500000"
  }];
  const result = compareObservedSyncNativeToBalanceDeltas([observation], nativeRows);
  assert.equal(result[0].tokenAndLamportDeltasMatch, true);
  assert.equal(result[0].tokenAmountDeltaRaw, "2500000");
  assert.equal(result[0].nativeLamportDelta, "2500000");
  assert.equal(result[0].verified, false);
  assert.equal(result[0].rentExemptReserveVerified, false);
  assert.equal(result[0].wsolPrincipalFlowVerified, false);
  assert.equal(compareObservedSyncNativeToBalanceDeltas([observation], [{
    ...nativeRows[0], deltaLamports: "2499999"
  }])[0].tokenAndLamportDeltasMatch, false);
  assert.equal(compareObservedSyncNativeToBalanceDeltas([observation], [{
    ...nativeRows[0], accountIndex: 8
  }])[0].tokenAndLamportDeltasMatch, false);
  assert.equal(compareObservedSyncNativeToBalanceDeltas([observation], [])[0]
    .tokenAndLamportDeltasMatch, false);
  assert.throws(() => compareObservedSyncNativeToBalanceDeltas([observation], [
    nativeRows[0], { ...nativeRows[0], pubkey: publicKey(252) }
  ]), /malformed or duplicated/);
  assert.throws(() => compareObservedSyncNativeToBalanceDeltas({}, []),
    /inputs must be arrays/);
});

test("Associated Token Create and CreateIdempotent observations do not claim rent", () => {
  const ataProgram = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
  const funder = publicKey(101);
  const ata = publicKey(102);
  const wallet = publicKey(103);
  const mint = publicKey(104);
  const system = "11111111111111111111111111111111";
  const tokenProgram = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  const create = decodeAssociatedTokenAccountCreationInstructionData(encodeBase58(Uint8Array.from([0])), 6);
  const idempotent = decodeAssociatedTokenAccountCreationInstructionData(encodeBase58(Uint8Array.from([1])), 6);
  assert.equal(create.instruction, "Create");
  assert.equal(idempotent.instruction, "CreateIdempotent");
  assert.equal(idempotent.creationOutcome, "idempotent-outcome-unresolved");
  assert.equal(decodeAssociatedTokenAccountCreationInstructionData(encodeBase58(Uint8Array.from([2])), 6), null);
  assert.equal(decodeAssociatedTokenAccountCreationInstructionData(encodeBase58(Uint8Array.from([0, 0])), 6), null);
  assert.throws(() => decodeAssociatedTokenAccountCreationInstructionData(encodeBase58(Uint8Array.from([0])), 257), /account count is invalid/);
  const rows = collectObservedAssociatedTokenAccountCreationEvidence([{
    outerInstructionIndex: 3, programId: ataProgram,
    accountPubkeys: [funder, ata, wallet, mint, system, tokenProgram],
    decoded: { ...create, accountLayout: { observedAccountCount: 6, minimumAccountCount: 6, minimumSatisfied: true } }
  }], [{
    index: 2, outerInstructionIndex: 3,
    parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
    programId: ataProgram, accountPubkeys: [funder, ata, wallet, mint, system, tokenProgram],
    decoded: { ...idempotent, accountLayout: { observedAccountCount: 6, minimumAccountCount: 6, minimumSatisfied: true } }
  }]);
  assert.equal(rows[0].funderPubkey, funder);
  assert.equal(rows[0].associatedTokenAccountPubkey, ata);
  assert.equal(rows[0].tokenProgramId, tokenProgram);
  assert.equal(rows[1].creationOutcome, "idempotent-outcome-unresolved");
  assert.ok(rows.every(row =>
    row.funderRoleVerified === false &&
    row.associatedTokenAccountVerified === false &&
    row.creationOutcomeVerified === false &&
    row.rentLamports === null &&
    row.rentDebitVerified === false &&
    row.rentRefundVerified === false
  ));
  assert.throws(() => collectObservedAssociatedTokenAccountCreationEvidence([{
    outerInstructionIndex: 3, programId: ataProgram,
    accountPubkeys: [funder, ata, wallet, mint, system, "11111111111111111111111111111111"],
    decoded: create
  }], []), /unexpected System or Token program/);
  assert.throws(() => collectObservedAssociatedTokenAccountCreationEvidence([{
    outerInstructionIndex: 3, programId: ataProgram,
    accountPubkeys: [funder, ata],
    decoded: { ...create, accountLayout: { observedAccountCount: 6, minimumAccountCount: 6, minimumSatisfied: true } }
  }], []), /malformed or bound to an unexpected program/);
  assert.throws(() => collectObservedAssociatedTokenAccountCreationEvidence([{
    outerInstructionIndex: 4, programId: ataProgram,
    accountPubkeys: [funder, ata, wallet, mint, system, tokenProgram],
    decoded: { ...create, accountLayout: { observedAccountCount: 7, minimumAccountCount: 6, minimumSatisfied: true } }
  }], []), /malformed or bound to an unexpected program/);
  assert.throws(() => collectObservedAssociatedTokenAccountCreationEvidence([{
    outerInstructionIndex: 5, programId: ataProgram,
    accountPubkeys: null,
    decoded: create
  }], []), /malformed or bound to an unexpected program/);
  assert.throws(() => collectObservedAssociatedTokenAccountCreationEvidence([{
    outerInstructionIndex: 6, programId: ataProgram,
    accountPubkeys: [funder, ata, wallet, mint, system, tokenProgram, publicKey(105)],
    decoded: { ...create, accountLayout: { observedAccountCount: 7, minimumAccountCount: 6, minimumSatisfied: true } }
  }], []), /malformed or bound to an unexpected program/);
  assert.throws(() => collectObservedAssociatedTokenAccountCreationEvidence([{
    outerInstructionIndex: 7, programId: ataProgram,
    accountPubkeys: [funder, ata, wallet, mint, system, "invalid"],
    decoded: create
  }], []), /malformed or bound to an unexpected program/);
});

test("ATA Create and CreateIdempotent correlate only with matching nested System CreateAccount funding", () => {
  const ataProgram = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
  const ata = publicKey(111);
  const wallet = publicKey(112);
  const mint = publicKey(113);
  const funder = publicKey(114);
  const observations = [
    { scope: "cpi", outerInstructionIndex: 9, invocationIndex: 3,
      parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
      instruction: "Create", associatedTokenAccountPubkey: ata },
    { scope: "cpi", outerInstructionIndex: 10, invocationIndex: 4,
      parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
      instruction: "CreateIdempotent", associatedTokenAccountPubkey: wallet }
  ];
  const systemCreates = [
    { scope: "cpi", outerInstructionIndex: 9, invocationIndex: 5,
      parentProgramId: ataProgram, instruction: "CreateAccount",
      newAccountPubkey: ata, lamports: "2039280", newAccountRoleVerified: false }
  ];
  const deltas = [
    { accountIndex: 6, pubkey: ata, preBalanceLamports: "0",
      postBalanceLamports: "2039280", deltaLamports: "2039280" },
    { accountIndex: 7, pubkey: wallet, preBalanceLamports: "0",
      postBalanceLamports: "0", deltaLamports: "0" }
  ];
  const rows = compareObservedAssociatedTokenAccountCreationToBalanceDeltas(
    observations, systemCreates, deltas
  );
  assert.deepEqual(rows, [
    {
      scope: "cpi", outerInstructionIndex: 9, invocationIndex: 3,
      instruction: "Create", associatedTokenAccountPubkey: ata,
      creationOutcome: "unique-matching-system-create-account-cpi-observed",
      matchingAtaObservationCount: 1,
      matchingSystemCreateAccountCpiCount: 1,
      matchingSystemCreateAccountLamports: "2039280",
      associatedTokenAccountBalanceDeltaLamports: "2039280",
      associatedTokenAccountBalanceDeltaObserved: true,
      associatedTokenAccountBalanceDeltaMatchesSingleCreateFunding: true,
      creationOutcomeVerified: false, rentLamports: null,
      rentDebitVerified: false, rentExemptionVerified: false
    },
    {
      scope: "cpi", outerInstructionIndex: 10, invocationIndex: 4,
      instruction: "CreateIdempotent", associatedTokenAccountPubkey: wallet,
      creationOutcome: "idempotent-outcome-unresolved",
      matchingAtaObservationCount: 1,
      matchingSystemCreateAccountCpiCount: 0,
      matchingSystemCreateAccountLamports: null,
      associatedTokenAccountBalanceDeltaLamports: "0",
      associatedTokenAccountBalanceDeltaObserved: true,
      associatedTokenAccountBalanceDeltaMatchesSingleCreateFunding: false,
      creationOutcomeVerified: false, rentLamports: null,
      rentDebitVerified: false, rentExemptionVerified: false
    }
  ]);
  assert.ok(rows.every(Object.isFrozen));
  const preexistingAccount = compareObservedAssociatedTokenAccountCreationToBalanceDeltas(
    [observations[0]], systemCreates, [{
      accountIndex: 6, pubkey: ata, preBalanceLamports: "100",
      postBalanceLamports: "2039380", deltaLamports: "2039280"
    }]
  );
  assert.equal(preexistingAccount[0].associatedTokenAccountBalanceDeltaMatchesSingleCreateFunding, false,
    "a matching delta is insufficient when the ATA had a pre-transaction balance");
  const duplicatedAtaObservation = compareObservedAssociatedTokenAccountCreationToBalanceDeltas(
    [observations[0], observations[0]], systemCreates, deltas
  );
  assert.ok(duplicatedAtaObservation.every(row =>
    row.creationOutcome === "multiple-matching-create-observations-ambiguous" &&
    row.associatedTokenAccountBalanceDeltaMatchesSingleCreateFunding === false
  ), "duplicate ATA observations cannot each claim the same System CreateAccount CPI");
  assert.throws(() => compareObservedAssociatedTokenAccountCreationToBalanceDeltas(
    observations, systemCreates, [{
      accountIndex: 6, pubkey: ata, preBalanceLamports: "0",
      postBalanceLamports: "2039281", deltaLamports: "2039280"
    }]
  ), /inventory is malformed or duplicated/,
  "balance delta must equal post minus pre balance");
  assert.throws(() => compareObservedAssociatedTokenAccountCreationToBalanceDeltas(
    observations, systemCreates, [
      deltas[0],
      { ...deltas[1], accountIndex: deltas[0].accountIndex }
    ]
  ), /inventory is malformed or duplicated/,
  "different account keys cannot share one finalized transaction account index");
  assert.doesNotThrow(() => compareObservedAssociatedTokenAccountCreationToBalanceDeltas(
    observations, systemCreates, [
      ...deltas, { accountIndex: 8, pubkey: publicKey(115), deltaLamports: "0" }
    ]
  ), "without a declared full transaction account count, an additional unique inventory row is not malformed");
  assert.throws(() => compareObservedAssociatedTokenAccountCreationToBalanceDeltas(
    [{ ...observations[0], associatedTokenAccountPubkey: "bad" }], systemCreates, deltas
  ), /observation is malformed/);
});

test("Token-2022 withheld-fee withdraw and harvest instructions remain token-only observations", () => {
  const token2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  const mint = publicKey(121);
  const destination = publicKey(122);
  const authority = publicKey(123);
  const sourceA = publicKey(124);
  const sourceB = publicKey(125);
  const parent = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
  const decode = (tag, count) => decodeToken2022TransferFeeManagementInstructionData(
    encodeBase58(Uint8Array.from(tag)), count
  );
  assert.equal(decode([26, 2], 3).instruction, "WithdrawWithheldTokensFromMint");
  assert.equal(decode([26, 3, 2], 5).declaredSourceAccountCount, 2);
  assert.equal(decode([26, 4], 3).instruction, "HarvestWithheldTokensToMint");
  assert.equal(decode([26, 3, 2], 4).accountLayout.minimumSatisfied, false);
  assert.equal(decode([26, 2, 0], 3), null);
  assert.equal(decode([26, 3], 5), null);
  assert.equal(decode([26, 4, 0], 3), null);
  assert.throws(() => decode([26, 2], 257), /account count is invalid/);
  const rows = collectObservedToken2022TransferFeeManagementEvidence([
    { outerInstructionIndex: 5, programId: token2022, accountPubkeys: [mint, destination, authority],
      decoded: decode([26, 2], 3) },
    { outerInstructionIndex: 6, programId: token2022, accountPubkeys: [mint, destination, authority, sourceA, sourceB],
      decoded: decode([26, 3, 2], 5) }
  ], [{
    index: 9, outerInstructionIndex: 7, parentProgramId: parent,
    programId: token2022, accountPubkeys: [mint, sourceA, sourceB],
    decoded: decode([26, 4], 3)
  }]);
  assert.equal(rows[0].mintPubkey, mint);
  assert.equal(rows[0].destinationTokenAccountPubkey, destination);
  assert.deepEqual(rows[1].sourceTokenAccountPubkeys, [sourceA, sourceB]);
  assert.deepEqual(rows[2].sourceTokenAccountPubkeys, [sourceA, sourceB]);
  assert.ok(rows.every(row => row.withheldTokenAmountRaw === null &&
    row.nativeLamportCost === null && row.authorityVerified === false &&
    row.semanticVerification === false));
  assert.ok(Object.isFrozen(rows));
  assert.ok(rows.every(Object.isFrozen));
  const incomplete = collectObservedToken2022TransferFeeManagementEvidence([{
    outerInstructionIndex: 8, programId: token2022,
    accountPubkeys: [mint, destination, authority, sourceA],
    decoded: decode([26, 3, 2], 4)
  }], []);
  assert.equal(incomplete[0].mintPubkey, null);
  assert.equal(incomplete[0].destinationTokenAccountPubkey, null);
  assert.deepEqual(incomplete[0].sourceTokenAccountPubkeys, []);
  assert.equal(incomplete[0].withheldTokenAmountRaw, null);
  assert.equal(incomplete[0].nativeLamportCost, null);
  assert.equal(incomplete[0].authorityVerified, false);
  assert.equal(incomplete[0].semanticVerification, false);
  assert.throws(() => collectObservedToken2022TransferFeeManagementEvidence([{
    outerInstructionIndex: 5, programId: "11111111111111111111111111111111",
    accountPubkeys: [mint, destination, authority], decoded: decode([26, 2], 3)
  }], []), /unexpected program/);
  assert.throws(() => collectObservedToken2022TransferFeeManagementEvidence([{
    outerInstructionIndex: 5, programId: token2022,
    accountPubkeys: [mint, destination, authority, sourceA, sourceB],
    decoded: { ...decode([26, 3, 2], 5), accountLayout: { observedAccountCount: 5, minimumAccountCount: 3, minimumSatisfied: true } }
  }], []), /layout is inconsistent/);
  assert.throws(() => collectObservedToken2022TransferFeeManagementEvidence([{
    outerInstructionIndex: 5, programId: token2022,
    accountPubkeys: [mint, destination, authority, "not-a-public-key"],
    decoded: decode([26, 2], 4)
  }], []), /invalid|layout is inconsistent/);
});

test("SyncNative decoder and collector preserve account observation without WSOL or cost claims", () => {
  const tokenProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const token2022Program = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  const account = publicKey(111);
  const encoded = encodeBase58(Uint8Array.from([17]));
  const decoded = decodeSyncNativeInstructionData(encoded, 1);
  assert.deepEqual(decoded, {
    decoder: "spl-token-sync-native-v1",
    instruction: "SyncNative",
    accountLayout: { observedAccountCount: 1, minimumAccountCount: 1, minimumSatisfied: true },
    semanticVerification: false
  });
  assert.equal(decodeSyncNativeInstructionData(encodeBase58(Uint8Array.from([17, 0])), 1), null);
  assert.equal(decodeSyncNativeInstructionData(encodeBase58(Uint8Array.from([16])), 1), null);
  assert.throws(() => decodeSyncNativeInstructionData(encoded, 257), /account count is invalid/);
  const rows = collectObservedSyncNativeEvidence([{
    outerInstructionIndex: 7, programId: tokenProgram,
    accountPubkeys: [account], decoded
  }], [{
    index: 3, outerInstructionIndex: 7,
    parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
    programId: token2022Program, accountPubkeys: [account], decoded
  }]);
  assert.deepEqual(rows.map(row => ({
    scope: row.scope, tokenProgramKind: row.tokenProgramKind,
    tokenAccountPubkey: row.tokenAccountPubkey,
    nativeMintVerified: row.nativeMintVerified,
    synchronizedLamports: row.synchronizedLamports,
    wrappedSolAmountVerified: row.wrappedSolAmountVerified
  })), [
    { scope: "outer", tokenProgramKind: "spl-token", tokenAccountPubkey: account, nativeMintVerified: false, synchronizedLamports: null, wrappedSolAmountVerified: false },
    { scope: "cpi", tokenProgramKind: "token-2022", tokenAccountPubkey: account, nativeMintVerified: false, synchronizedLamports: null, wrappedSolAmountVerified: false }
  ]);
  assert.ok(Object.isFrozen(rows));
  assert.ok(rows.every(Object.isFrozen));
  assert.deepEqual(collectObservedNativeTransferEvidence([
    { outerInstructionIndex: 7, programId: tokenProgram,
      accountPubkeys: [account], decoded }
  ], [{
    index: 3, outerInstructionIndex: 7,
    parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
    programId: token2022Program, accountPubkeys: [account], decoded
  }]), [], "SyncNative must never be classified as a System Program SOL transfer");
  const incomplete = collectObservedSyncNativeEvidence([{
    outerInstructionIndex: 8, programId: tokenProgram,
    accountPubkeys: [],
    decoded: { ...decoded, accountLayout: { observedAccountCount: 0, minimumAccountCount: 1, minimumSatisfied: false } }
  }], []);
  assert.equal(incomplete[0].tokenAccountPubkey, null);
  assert.equal(incomplete[0].nativeMintVerified, false);
  assert.equal(incomplete[0].synchronizedLamports, null);
  assert.equal(incomplete[0].wrappedSolAmountVerified, false);
  assert.throws(() => collectObservedSyncNativeEvidence([{
    outerInstructionIndex: 9, programId: tokenProgram,
    accountPubkeys: [],
    decoded: { ...decoded, accountLayout: { observedAccountCount: 1, minimumAccountCount: 1, minimumSatisfied: true } }
  }], []), /malformed or bound to an unexpected program/);
  assert.throws(() => collectObservedSyncNativeEvidence([{
    outerInstructionIndex: 7, programId: "11111111111111111111111111111111",
    accountPubkeys: [account], decoded
  }], []), /unexpected program/);
  assert.throws(() => collectObservedSyncNativeEvidence([{
    outerInstructionIndex: 10, programId: tokenProgram,
    accountPubkeys: [account, publicKey(112)],
    decoded: { ...decoded, accountLayout: { observedAccountCount: 2, minimumAccountCount: 1, minimumSatisfied: true } }
  }], []), /malformed or bound to an unexpected program/);
  assert.throws(() => collectObservedSyncNativeEvidence([{
    outerInstructionIndex: 11, programId: tokenProgram,
    accountPubkeys: ["invalid"],
    decoded: { ...decoded, accountLayout: { observedAccountCount: 1, minimumAccountCount: 1, minimumSatisfied: true } }
  }], []), /malformed or bound to an unexpected program/);
});

test("CloseAccount destination balance movement remains an unverified observation", () => {
  const destination = publicKey(95);
  const missing = publicKey(96);
  const rows = compareObservedTokenCloseDestinationsToBalanceDeltas([
    { scope: "outer", outerInstructionIndex: 3, lamportDestinationPubkey: destination },
    { scope: "cpi", outerInstructionIndex: 4, invocationIndex: 0,
      parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
      lamportDestinationPubkey: missing },
    { scope: "outer", outerInstructionIndex: 5, lamportDestinationPubkey: null }
  ], [{ accountIndex: 2, pubkey: destination, preBalanceLamports: "1000",
    postBalanceLamports: "891000", deltaLamports: "890000" }]);
  assert.deepEqual(rows, [
    { scope: "outer", outerInstructionIndex: 3, closedTokenAccountPubkey: null,
      closedAccountBalanceDeltaLamports: null, closedAccountNativeBalanceDeltaObserved: false,
      closedAccountNativeBalanceDrainedToZeroObserved: false, lamportDestinationPubkey: destination,
      matchingCloseObservationCount: 1,
      destinationBalanceDeltaLamports: "890000", destinationBalanceDeltaObserved: true,
      uniqueCloseDestinationBalanceObservation: true,
      rentRefundLamports: null, rentRefundMatchedToBalanceDelta: false, rentRefundVerified: false },
    { scope: "cpi", outerInstructionIndex: 4, closedTokenAccountPubkey: null,
      closedAccountBalanceDeltaLamports: null, closedAccountNativeBalanceDeltaObserved: false,
      closedAccountNativeBalanceDrainedToZeroObserved: false, lamportDestinationPubkey: missing,
      matchingCloseObservationCount: 1,
      destinationBalanceDeltaLamports: null, destinationBalanceDeltaObserved: false,
      uniqueCloseDestinationBalanceObservation: false,
      rentRefundLamports: null, rentRefundMatchedToBalanceDelta: false, rentRefundVerified: false },
    { scope: "outer", outerInstructionIndex: 5, closedTokenAccountPubkey: null,
      closedAccountBalanceDeltaLamports: null, closedAccountNativeBalanceDeltaObserved: false,
      closedAccountNativeBalanceDrainedToZeroObserved: false, lamportDestinationPubkey: null,
      matchingCloseObservationCount: 0,
      destinationBalanceDeltaLamports: null, destinationBalanceDeltaObserved: false,
      uniqueCloseDestinationBalanceObservation: false,
      rentRefundLamports: null, rentRefundMatchedToBalanceDelta: false, rentRefundVerified: false }
  ]);
  assert.ok(Object.isFrozen(rows));
  assert.ok(rows.every(Object.isFrozen));
  const notDrained = compareObservedTokenCloseDestinationsToBalanceDeltas([
    { scope: "outer", outerInstructionIndex: 6,
      closedTokenAccountPubkey: missing, lamportDestinationPubkey: destination }
  ], [
    { accountIndex: 1, pubkey: missing, preBalanceLamports: "1000",
      postBalanceLamports: "1", deltaLamports: "-999" },
    { accountIndex: 2, pubkey: destination, deltaLamports: "890000" }
  ]);
  assert.equal(notDrained[0].closedAccountNativeBalanceDrainedToZeroObserved, false);
  assert.equal(notDrained[0].rentRefundVerified, false);
  const zeroStartingBalance = compareObservedTokenCloseDestinationsToBalanceDeltas([
    { scope: "outer", outerInstructionIndex: 7,
      closedTokenAccountPubkey: missing, lamportDestinationPubkey: destination }
  ], [
    { accountIndex: 1, pubkey: missing, preBalanceLamports: "0",
      postBalanceLamports: "0", deltaLamports: "0" }
  ]);
  assert.equal(zeroStartingBalance[0].closedAccountNativeBalanceDrainedToZeroObserved, false);
  assert.throws(() => compareObservedTokenCloseDestinationsToBalanceDeltas([
    { scope: "outer", outerInstructionIndex: 8,
      closedTokenAccountPubkey: "not-a-public-key", lamportDestinationPubkey: destination }
  ], []), /observation is malformed/);
  assert.throws(() => compareObservedTokenCloseDestinationsToBalanceDeltas([], [
    { accountIndex: 1, pubkey: destination, deltaLamports: "01" }
  ]), /malformed or duplicated/);
  assert.throws(() => compareObservedTokenCloseDestinationsToBalanceDeltas([], [{
    accountIndex: 1, pubkey: destination, preBalanceLamports: "100",
    postBalanceLamports: "500", deltaLamports: "399"
  }]), /malformed or duplicated/,
  "close destination delta must equal post minus pre balance");
  assert.throws(() => compareObservedTokenCloseDestinationsToBalanceDeltas([
    { scope: "cpi", outerInstructionIndex: 4, invocationIndex: -1,
      parentProgramId: publicKey(97), lamportDestinationPubkey: destination }
  ], []), /observation is malformed/);
  assert.throws(() => compareObservedTokenCloseDestinationsToBalanceDeltas([
    { scope: "unknown", outerInstructionIndex: 4, lamportDestinationPubkey: destination }
  ], []), /observation is malformed/);
});

test("SPL Token and Token-2022 CloseAccount evidence records refund destination as observation only", () => {
  const tokenProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const token2022Program = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  const closed = publicKey(91);
  const destination = publicKey(92);
  const authority = publicKey(93);
  const encoded = encodeBase58(Uint8Array.from([9]));
  const decoded = Object.freeze({
    decoder: "spl-token-close-account-v1",
    instruction: "CloseAccount",
    accountLayout: Object.freeze({ observedAccountCount: 3, minimumAccountCount: 3, minimumSatisfied: true }),
    semanticVerification: false
  });
  const rows = collectObservedTokenCloseAccountEvidence([{
    outerInstructionIndex: 8, programId: tokenProgram,
    accountPubkeys: [closed, destination, authority], decoded
  }], [{
    index: 4, outerInstructionIndex: 8,
    parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
    programId: token2022Program, accountPubkeys: [closed, destination, authority], decoded
  }]);
  assert.deepEqual(rows.map(row => ({
    scope: row.scope, tokenProgramKind: row.tokenProgramKind,
    closedTokenAccountPubkey: row.closedTokenAccountPubkey,
    lamportDestinationPubkey: row.lamportDestinationPubkey,
    closeAuthorityPubkey: row.closeAuthorityPubkey,
    instructionObservedOnly: row.instructionObservedOnly,
    closedAccountRoleVerified: row.closedAccountRoleVerified,
    refundRecipientRoleVerified: row.refundRecipientRoleVerified,
    closeAuthorityVerified: row.closeAuthorityVerified,
    accountClosureVerified: row.accountClosureVerified,
    rentRefundLamports: row.rentRefundLamports,
    rentRefundVerified: row.rentRefundVerified,
    withheldTransferFeeClearanceVerified: row.withheldTransferFeeClearanceVerified
  })), [
    { scope: "outer", tokenProgramKind: "spl-token", closedTokenAccountPubkey: closed, lamportDestinationPubkey: destination, closeAuthorityPubkey: authority, instructionObservedOnly: true, closedAccountRoleVerified: false, refundRecipientRoleVerified: false, closeAuthorityVerified: false, accountClosureVerified: false, rentRefundLamports: null, rentRefundVerified: false, withheldTransferFeeClearanceVerified: false },
    { scope: "cpi", tokenProgramKind: "token-2022", closedTokenAccountPubkey: closed, lamportDestinationPubkey: destination, closeAuthorityPubkey: authority, instructionObservedOnly: true, closedAccountRoleVerified: false, refundRecipientRoleVerified: false, closeAuthorityVerified: false, accountClosureVerified: false, rentRefundLamports: null, rentRefundVerified: false, withheldTransferFeeClearanceVerified: false }
  ]);
  assert.equal(encoded, "A");
  assert.ok(Object.isFrozen(rows));
  assert.ok(rows.every(Object.isFrozen));
  const incomplete = collectObservedTokenCloseAccountEvidence([{
    outerInstructionIndex: 9, programId: tokenProgram, accountPubkeys: [closed, destination],
    decoded: { ...decoded, accountLayout: { observedAccountCount: 2, minimumAccountCount: 3, minimumSatisfied: false } }
  }], []);
  assert.equal(incomplete[0].closedTokenAccountPubkey, null);
  assert.equal(incomplete[0].lamportDestinationPubkey, null);
  assert.throws(() => collectObservedTokenCloseAccountEvidence([{
    outerInstructionIndex: 10, programId: tokenProgram,
    accountPubkeys: [closed], decoded
  }], []), /malformed or bound to an unexpected program/);
  assert.throws(() => collectObservedTokenCloseAccountEvidence([{
    outerInstructionIndex: 11, programId: tokenProgram,
    accountPubkeys: null, decoded
  }], []), /malformed or bound to an unexpected program/);
  assert.throws(() => collectObservedTokenCloseAccountEvidence([{
    outerInstructionIndex: 0, programId: "11111111111111111111111111111111",
    accountPubkeys: [closed, destination, authority], decoded
  }], []), /unexpected program/);
  assert.throws(() => collectObservedTokenCloseAccountEvidence([{
    outerInstructionIndex: 256, programId: tokenProgram,
    accountPubkeys: [closed, destination, authority], decoded
  }], []), /malformed or bound to an unexpected program/);
  const multisigSigner = publicKey(94);
  const multisigRows = collectObservedTokenCloseAccountEvidence([{
    outerInstructionIndex: 12, programId: tokenProgram,
    accountPubkeys: [closed, destination, authority, multisigSigner],
    decoded: { ...decoded, accountLayout: { observedAccountCount: 4, minimumAccountCount: 3, minimumSatisfied: true } }
  }], []);
  assert.equal(multisigRows[0].closedTokenAccountPubkey, closed);
  assert.equal(multisigRows[0].lamportDestinationPubkey, destination);
  assert.equal(multisigRows[0].closeAuthorityPubkey, authority);
  assert.deepEqual(multisigRows[0].multisigSignerPubkeys, [multisigSigner]);
  assert.equal(multisigRows[0].closedAccountRoleVerified, false);
  assert.equal(multisigRows[0].refundRecipientRoleVerified, false);
  assert.equal(multisigRows[0].closeAuthorityVerified, false);
  assert.equal(multisigRows[0].rentRefundLamports, null);
  assert.equal(multisigRows[0].accountClosureVerified, false);
  assert.equal(multisigRows[0].rentRefundVerified, false);
  assert.throws(() => collectObservedTokenCloseAccountEvidence([{
    outerInstructionIndex: 13, programId: tokenProgram,
    accountPubkeys: [closed, destination, "invalid"],
    decoded
  }], []), /malformed or bound to an unexpected program/);
});


test("System seeded native instructions preserve amounts and account scope", () => {
  const base = publicKey(81);
  const owner = publicKey(82);
  const payer = BOT_WALLET;
  const created = publicKey(83);
  const destination = publicKey(84);
  const seed = "vault-seed-01";
  const seedBytes = Buffer.from(seed, "utf8");
  const create = Buffer.alloc(4 + 32 + 8 + seedBytes.length + 8 + 8 + 32);
  create.writeUInt32LE(3, 0);
  Buffer.from(decodeBase58(base)).copy(create, 4);
  create.writeBigUInt64LE(BigInt(seedBytes.length), 36);
  seedBytes.copy(create, 44);
  let offset = 44 + seedBytes.length;
  create.writeBigUInt64LE(2_039_280n, offset); offset += 8;
  create.writeBigUInt64LE(165n, offset); offset += 8;
  Buffer.from(decodeBase58(owner)).copy(create, offset);
  const createEncoded = encodeBase58(create);
  const createDecoded = decodeSystemSeededInstructionData(createEncoded, 3);
  const samePayerBaseCreate = Buffer.from(create);
  Buffer.from(decodeBase58(payer)).copy(samePayerBaseCreate, 4);
  const samePayerBaseEncoded = encodeBase58(samePayerBaseCreate);
  const samePayerBaseDecoded = decodeSystemSeededInstructionData(samePayerBaseEncoded, 2);
  const incompleteCreateDecoded = decodeSystemSeededInstructionData(createEncoded, 1);
  assert.equal(samePayerBaseDecoded.accountLayout.minimumAccountCount, 2);
  assert.equal(samePayerBaseDecoded.accountLayout.minimumSatisfied, true,
    "the base may be the payer, so the base account meta is optional");
  assert.equal(incompleteCreateDecoded.accountLayout.minimumAccountCount, 2);
  assert.equal(incompleteCreateDecoded.accountLayout.minimumSatisfied, false,
    "CreateAccountWithSeed still requires payer and new-account metas");
  assert.deepEqual(createDecoded, {
    decoder: "solana-system-create-account-with-seed-v1",
    instruction: "CreateAccountWithSeed",
    basePubkey: base, seed, lamports: "2039280", spaceBytes: "165",
    newAccountOwnerProgramId: owner,
    accountLayout: { observedAccountCount: 3, minimumAccountCount: 2, minimumSatisfied: true },
    semanticVerification: false
  });
  const transfer = Buffer.alloc(4 + 8 + 32 + 8 + seedBytes.length + 32);
  transfer.writeUInt32LE(11, 0);
  transfer.writeBigUInt64LE(777_000n, 4);
  Buffer.from(decodeBase58(base)).copy(transfer, 12);
  transfer.writeBigUInt64LE(BigInt(seedBytes.length), 44);
  seedBytes.copy(transfer, 52);
  Buffer.from(decodeBase58(owner)).copy(transfer, 52 + seedBytes.length);
  const transferEncoded = encodeBase58(transfer);
  const transferDecoded = decodeSystemSeededInstructionData(transferEncoded, 3);
  assert.equal(decodeSystemSeededInstructionData(encodeBase58(transfer.subarray(0, transfer.length - 1)), 3), null,
    "TransferWithSeed must reject truncated owner bytes");
  assert.deepEqual(transferDecoded, {
    decoder: "solana-system-transfer-with-seed-v1",
    instruction: "TransferWithSeed",
    lamports: "777000", basePubkey: base, seed,
    sourceOwnerProgramId: owner,
    accountLayout: { observedAccountCount: 3, minimumAccountCount: 3, minimumSatisfied: true },
    semanticVerification: false
  });
  assert.equal(decodeSystemSeededInstructionData(encodeBase58(create.subarray(0, create.length - 1)), 3), null);
  const oversizedSeed = Buffer.alloc(4 + 32 + 8 + 33 + 8 + 8 + 32);
  oversizedSeed.writeUInt32LE(3, 0);
  oversizedSeed.writeBigUInt64LE(33n, 36);
  assert.equal(decodeSystemSeededInstructionData(encodeBase58(oversizedSeed), 2), null);
  const programId = "11111111111111111111111111111111";
  const rows = collectObservedSeededNativeEvidence([
    { outerInstructionIndex: 6, programId, accountPubkeys: [payer, created, base], decoded: createDecoded },
    { outerInstructionIndex: 7, programId, accountPubkeys: [payer, base, destination], decoded: transferDecoded }
  ], [{
    index: 3, outerInstructionIndex: 7,
    parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
    programId, accountPubkeys: [payer, base],
    decoded: { ...transferDecoded, accountLayout: { observedAccountCount: 2, minimumAccountCount: 3, minimumSatisfied: false } }
  }]);
  assert.deepEqual(rows.map(row => ({
    scope: row.scope, instruction: row.instruction, lamports: row.lamports,
    payerPubkey: row.payerPubkey ?? null,
    sourcePubkey: row.sourcePubkey ?? null, newAccountPubkey: row.newAccountPubkey ?? null,
    payerRoleVerified: row.payerRoleVerified ?? null,
    newAccountRoleVerified: row.newAccountRoleVerified ?? null,
    rentDebitVerified: row.rentDebitVerified ?? null
  })), [
    { scope: "outer", instruction: "CreateAccountWithSeed", lamports: "2039280",
      payerPubkey: payer, sourcePubkey: null, newAccountPubkey: created,
      payerRoleVerified: false, newAccountRoleVerified: false, rentDebitVerified: false },
    { scope: "outer", instruction: "TransferWithSeed", lamports: "777000",
      payerPubkey: null, sourcePubkey: payer, newAccountPubkey: null,
      payerRoleVerified: null, newAccountRoleVerified: null, rentDebitVerified: null },
    { scope: "cpi", instruction: "TransferWithSeed", lamports: "777000",
      payerPubkey: null, sourcePubkey: null, newAccountPubkey: null,
      payerRoleVerified: null, newAccountRoleVerified: null, rentDebitVerified: null }
  ]);
  assert.ok(Object.isFrozen(rows));
  assert.ok(rows.every(Object.isFrozen));
  assert.equal(rows[0].basePubkey, base);
  assert.equal(rows[1].sourcePubkey, payer);
  assert.equal(rows[1].basePubkey, base);
  assert.equal(rows[1].destinationPubkey, destination);
  assert.equal(rows[1].sourceOwnerProgramId, owner);
  assert.throws(() => collectObservedSeededNativeEvidence([{
    outerInstructionIndex: 9, programId,
    accountPubkeys: [payer, destination, base], decoded: transferDecoded
  }], []), /malformed or bound to an unexpected program/,
  "TransferWithSeed account meta 1 must equal the encoded base pubkey");
  const samePayerBaseRows = collectObservedSeededNativeEvidence([{
    outerInstructionIndex: 8, programId,
    accountPubkeys: [payer, created],
    decoded: samePayerBaseDecoded
  }], []);
  assert.equal(samePayerBaseRows.length, 1,
    "two-account CreateAccountWithSeed is valid when payer is the encoded base");
  assert.equal(samePayerBaseRows[0].payerPubkey, payer);
  assert.equal(samePayerBaseRows[0].newAccountPubkey, created);
  assert.equal(samePayerBaseRows[0].basePubkey, payer);
  assert.throws(() => collectObservedSeededNativeEvidence([{
    outerInstructionIndex: 8, programId,
    accountPubkeys: [payer, created],
    decoded: { ...createDecoded, accountLayout: {
      observedAccountCount: 2, minimumAccountCount: 2, minimumSatisfied: true
    } }
  }], []), /malformed or bound to an unexpected program/,
  "two-account CreateAccountWithSeed must bind the encoded base to the payer");
  assert.throws(() => collectObservedSeededNativeEvidence([{
    outerInstructionIndex: 6, programId,
    accountPubkeys: [payer, created, destination], decoded: createDecoded
  }], []), /malformed or bound to an unexpected program/,
  "CreateAccountWithSeed account meta 2 must equal the encoded base pubkey");
  assert.equal(rows[0].spaceBytes, "165");
  assert.equal(rows[0].newAccountOwnerProgramId, owner);
  assert.equal(rows[0].rentDebitVerified, false,
    "CreateAccountWithSeed funding is not proof of rent debit or rent exemption");
  assert.equal(Object.hasOwn(rows[0], "rentLamports"), false,
    "seeded account funding must not be relabeled as measured rent");
  assert.equal(rows[0].payerRoleVerified, false);
  assert.equal(rows[0].newAccountRoleVerified, false);
  assert.throws(() => collectObservedSeededNativeEvidence([{
    outerInstructionIndex: 0, programId: "ComputeBudget111111111111111111111111111111",
    accountPubkeys: [payer, base, destination], decoded: transferDecoded
  }], []), /unexpected program/);
  assert.throws(() => collectObservedSeededNativeEvidence([{
    outerInstructionIndex: 256, programId,
    accountPubkeys: [payer, base, destination], decoded: transferDecoded
  }], []), /malformed or bound to an unexpected program/);
  assert.throws(() => collectObservedSeededNativeEvidence([{
    outerInstructionIndex: 7, programId, accountPubkeys: [payer, base],
    decoded: transferDecoded
  }], []), /malformed or bound to an unexpected program/);
  assert.throws(() => collectObservedSeededNativeEvidence([{
    outerInstructionIndex: 7, programId, accountPubkeys: null,
    decoded: transferDecoded
  }], []), /malformed or bound to an unexpected program/);
  assert.throws(() => collectObservedSeededNativeEvidence([{
    outerInstructionIndex: 7, programId, accountPubkeys: [payer, "bad", destination],
    decoded: transferDecoded
  }], []), /malformed or bound to an unexpected program/);
});

test("System CreateAccount decoder and inventory expose funding without claiming rent", () => {
  const ownerProgram = publicKey(72);
  const data = Buffer.alloc(52);
  data.writeUInt32LE(0, 0);
  data.writeBigUInt64LE(2_039_280n, 4);
  data.writeBigUInt64LE(165n, 12);
  Buffer.from(decodeBase58(ownerProgram)).copy(data, 20);
  const encoded = encodeBase58(data);
  const decoded = decodeSystemCreateAccountInstructionData(encoded, 2);
  assert.deepEqual(decoded, {
    decoder: "solana-system-create-account-v1",
    instruction: "CreateAccount",
    lamports: "2039280",
    spaceBytes: "165",
    newAccountOwnerProgramId: ownerProgram,
    accountLayout: { observedAccountCount: 2, minimumAccountCount: 2, minimumSatisfied: true },
    semanticVerification: false
  });
  assert.equal(decodeSystemCreateAccountInstructionData(encodeBase58(data.subarray(0, 20)), 2), null);
  assert.throws(() => decodeSystemCreateAccountInstructionData(encoded, -1), /account count is invalid/);
  assert.throws(() => decodeSystemCreateAccountInstructionData(encoded, 257), /account count is invalid/);
  assert.throws(() => decodeSystemCreateAccountInstructionData(encoded, 1.5), /account count is invalid/);
  const programId = "11111111111111111111111111111111";
  const observations = collectObservedNativeAccountCreationEvidence([{
    outerInstructionIndex: 4, programId, accountPubkeys: [BOT_WALLET, publicKey(73)],
    decoded
  }], [{
    index: 2, outerInstructionIndex: 4, parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
    programId, accountPubkeys: [BOT_WALLET],
    decoded: { ...decoded, accountLayout: { observedAccountCount: 1, minimumAccountCount: 2, minimumSatisfied: false } }
  }]);
  assert.deepEqual(observations.map(row => ({
    scope: row.scope, lamports: row.lamports, payerPubkey: row.payerPubkey,
    newAccountPubkey: row.newAccountPubkey, payerRoleVerified: row.payerRoleVerified,
    newAccountRoleVerified: row.newAccountRoleVerified, rentDebitVerified: row.rentDebitVerified
  })), [
    { scope: "outer", lamports: "2039280", payerPubkey: BOT_WALLET,
      newAccountPubkey: publicKey(73), payerRoleVerified: false,
      newAccountRoleVerified: false, rentDebitVerified: false },
    { scope: "cpi", lamports: "2039280", payerPubkey: null, newAccountPubkey: null,
      payerRoleVerified: false, newAccountRoleVerified: false, rentDebitVerified: false }
  ]);
  assert.ok(Object.isFrozen(observations));
  assert.ok(observations.every(Object.isFrozen));
  assert.equal(observations[0].lamports, "2039280");
  assert.equal(observations[0].spaceBytes, "165");
  assert.equal(observations[0].rentDebitVerified, false,
    "CreateAccount funding and allocated byte count do not establish rent-exemption debit");
  assert.equal(Object.hasOwn(observations[0], "rentLamports"), false,
    "do not relabel observed funding as a measured rent amount");
  assert.throws(() => collectObservedNativeAccountCreationEvidence([{
    programId: "ComputeBudget111111111111111111111111111111", decoded
  }], []), /unexpected program/);
  assert.throws(() => collectObservedNativeAccountCreationEvidence([{
    outerInstructionIndex: 0, programId: "11111111111111111111111111111111",
    decoded: { ...decoded, accountLayout: { observedAccountCount: 2, minimumAccountCount: 3, minimumSatisfied: false } }
  }], []), /malformed/);
  assert.throws(() => collectObservedNativeAccountCreationEvidence([{
    outerInstructionIndex: 256, programId, decoded
  }], []), /malformed/);
  assert.throws(() => collectObservedNativeAccountCreationEvidence([{
    outerInstructionIndex: 4, programId, accountPubkeys: [BOT_WALLET], decoded
  }], []), /malformed/);
  assert.throws(() => collectObservedNativeAccountCreationEvidence([{
    outerInstructionIndex: 4, programId, accountPubkeys: null, decoded
  }], []), /malformed/);
  assert.throws(() => collectObservedNativeAccountCreationEvidence([{
    outerInstructionIndex: 4, programId, accountPubkeys: [BOT_WALLET, "not-a-public-key"], decoded
  }], []), /malformed/);
});

test("native account creation funding is compared with created-account balance movement without claiming rent", () => {
  const created = publicKey(173);
  const incomplete = {
    scope: "cpi", outerInstructionIndex: 4, invocationIndex: 2,
    parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
    newAccountPubkey: created, lamports: "2039280"
  };
  const missingAccount = {
    scope: "outer", outerInstructionIndex: 5,
    newAccountPubkey: null, lamports: "1000"
  };
  const comparisons = compareObservedNativeAccountCreationFundingToBalanceDeltas(
    [incomplete, missingAccount],
    [{ accountIndex: 7, pubkey: created, deltaLamports: "2039000" }]
  );
  assert.deepEqual(comparisons, [
    {
      scope: "cpi", outerInstructionIndex: 4, invocationIndex: 2,
      newAccountPubkey: created,
      observedFundingLamports: "2039280",
      newAccountBalanceDeltaLamports: "2039000",
      newAccountBalanceDeltaObserved: true,
      matchingCreationObservationCount: 1,
      fundingCorrelationOutcome: "unique-created-account-observation",
      fundingResidualLamports: "-280",
      rentDebitVerified: false,
      rentExemptionVerified: false
    },
    {
      scope: "outer", outerInstructionIndex: 5,
      newAccountPubkey: null,
      observedFundingLamports: "1000",
      newAccountBalanceDeltaLamports: null,
      newAccountBalanceDeltaObserved: false,
      matchingCreationObservationCount: 0,
      fundingCorrelationOutcome: "created-account-key-unavailable",
      fundingResidualLamports: null,
      rentDebitVerified: false,
      rentExemptionVerified: false
    }
  ]);
  assert.ok(Object.isFrozen(comparisons));
  assert.ok(comparisons.every(Object.isFrozen));
  const duplicateCreations = compareObservedNativeAccountCreationFundingToBalanceDeltas(
    [incomplete, { ...incomplete, outerInstructionIndex: 6, invocationIndex: 3 }],
    [{ accountIndex: 7, pubkey: created, deltaLamports: "2039000" }]
  );
  assert.deepEqual(duplicateCreations.map(row => ({
    matchingCreationObservationCount: row.matchingCreationObservationCount,
    fundingCorrelationOutcome: row.fundingCorrelationOutcome,
    fundingResidualLamports: row.fundingResidualLamports
  })), [
    { matchingCreationObservationCount: 2,
      fundingCorrelationOutcome: "multiple-created-account-observations-ambiguous",
      fundingResidualLamports: null },
    { matchingCreationObservationCount: 2,
      fundingCorrelationOutcome: "multiple-created-account-observations-ambiguous",
      fundingResidualLamports: null }
  ], "one finalized balance delta must not be attributed independently to repeated create-account observations");
  assert.throws(() => compareObservedNativeAccountCreationFundingToBalanceDeltas(
    [{ ...incomplete, lamports: "-1" }], []
  ), /observation is malformed/);
  assert.throws(() => compareObservedNativeAccountCreationFundingToBalanceDeltas(
    [incomplete], [
      { accountIndex: 7, pubkey: created, deltaLamports: "1" },
      { accountIndex: 7, pubkey: publicKey(174), deltaLamports: "2" }
    ]
  ), /inventory is malformed or duplicated/);
  assert.throws(() => compareObservedNativeAccountCreationFundingToBalanceDeltas(
    [incomplete], [{
      accountIndex: 7, pubkey: created, preBalanceLamports: "100",
      postBalanceLamports: "500", deltaLamports: "399"
    }]
  ), /inventory is malformed or duplicated/,
  "native account balance delta must equal post minus pre balance");
});

test("Compute Budget wire decoder accepts exact supported layouts only", () => {
  const u32 = (tag, value) => {
    const bytes = Buffer.alloc(5);
    bytes[0] = tag;
    bytes.writeUInt32LE(value, 1);
    return encodeBase58(bytes);
  };
  const price = Buffer.alloc(9);
  price[0] = 3;
  price.writeBigUInt64LE(9_007_199_254_741_123n, 1);
  assert.deepEqual(decodeComputeBudgetInstructionData(u32(2, 1_400_000)), {
    decoder: "solana-compute-budget-v1", instruction: "SetComputeUnitLimit",
    computeUnitLimit: 1_400_000, semanticVerification: false
  });
  assert.deepEqual(decodeComputeBudgetInstructionData(encodeBase58(price)), {
    decoder: "solana-compute-budget-v1", instruction: "SetComputeUnitPrice",
    microLamportsPerComputeUnit: "9007199254741123", semanticVerification: false
  });
  assert.deepEqual(decodeComputeBudgetInstructionData(u32(4, 64 * 1024 * 1024)), {
    decoder: "solana-compute-budget-v1", instruction: "SetLoadedAccountsDataSizeLimit",
    loadedAccountsDataSizeLimit: 64 * 1024 * 1024, semanticVerification: false
  });
  assert.deepEqual(decodeComputeBudgetInstructionData(u32(1, 262_144)), {
    decoder: "solana-compute-budget-v1", instruction: "RequestHeapFrame",
    heapFrameBytes: 262_144, semanticVerification: false
  });
  assert.equal(decodeComputeBudgetInstructionData(encodeBase58(Uint8Array.from([3, 1, 2]))), null);
  assert.equal(decodeComputeBudgetInstructionData(encodeBase58(Uint8Array.from([99, 1, 2, 3, 4]))), null);
});

test("Compute Budget wire decoder enforces exact layouts and preserves u64 precision", () => {
  const encodeInstruction = (tag, payloadBytes, write) => {
    const data = Buffer.alloc(1 + payloadBytes);
    data[0] = tag;
    if (write) write(data);
    return encodeBase58(data);
  };
  const limit = decodeComputeBudgetInstructionData(encodeInstruction(2, 4, data => {
    data.writeUInt32LE(0xffffffff, 1);
  }));
  assert.deepEqual(limit, {
    decoder: "solana-compute-budget-v1",
    instruction: "SetComputeUnitLimit",
    computeUnitLimit: 0xffffffff,
    semanticVerification: false
  });
  const price = decodeComputeBudgetInstructionData(encodeInstruction(3, 8, data => {
    data.writeBigUInt64LE(0xffffffffffffffffn, 1);
  }));
  assert.equal(price.microLamportsPerComputeUnit, "18446744073709551615");
  assert.equal(price.instruction, "SetComputeUnitPrice");
  assert.equal(price.semanticVerification, false);
  const loaded = decodeComputeBudgetInstructionData(encodeInstruction(4, 4, data => {
    data.writeUInt32LE(64 * 1024 * 1024, 1);
  }));
  assert.equal(loaded.instruction, "SetLoadedAccountsDataSizeLimit");
  assert.equal(loaded.loadedAccountsDataSizeLimit, 64 * 1024 * 1024);
  const heap = decodeComputeBudgetInstructionData(encodeInstruction(1, 4, data => {
    data.writeUInt32LE(32 * 1024, 1);
  }));
  assert.equal(heap.instruction, "RequestHeapFrame");
  assert.equal(heap.heapFrameBytes, 32 * 1024);
  assert.ok(Object.isFrozen(limit));
  assert.ok(Object.isFrozen(price));
  for (const tag of [1, 2, 3, 4]) {
    const payloadBytes = tag === 3 ? 8 : 4;
    const malformed = encodeInstruction(tag, payloadBytes + 1, () => {});
    assert.equal(decodeComputeBudgetInstructionData(malformed), null,
      "trailing bytes must not be accepted for a fixed-layout instruction");
    assert.equal(decodeComputeBudgetInstructionData(encodeInstruction(tag, payloadBytes - 1, () => {})), null,
      "truncated payloads must not be accepted");
  }
  assert.equal(decodeComputeBudgetInstructionData(encodeInstruction(9, 4, () => {})), null);
  assert.throws(() => decodeComputeBudgetInstructionData("0OIl"), /Invalid base58/);
});

test("Compute Budget inventory preserves raw settings without resolving effective fees", () => {
  const programId = "ComputeBudget111111111111111111111111111111";
  const observed = collectObservedComputeBudgetEvidence([
    {
      outerInstructionIndex: 0, programId,
      decoded: { decoder: "solana-compute-budget-v1", instruction: "SetComputeUnitLimit", computeUnitLimit: 1_200_000 }
    },
    {
      outerInstructionIndex: 1, programId,
      decoded: { decoder: "solana-compute-budget-v1", instruction: "SetComputeUnitPrice", microLamportsPerComputeUnit: "25000" }
    },
    {
      outerInstructionIndex: 2, programId,
      decoded: { decoder: "solana-compute-budget-v1", instruction: "SetLoadedAccountsDataSizeLimit", loadedAccountsDataSizeLimit: 1_048_576 }
    },
    {
      outerInstructionIndex: 3, programId,
      decoded: { decoder: "solana-compute-budget-v1", instruction: "RequestHeapFrame", heapFrameBytes: 65_536 }
    }
  ], [{
    index: 5, outerInstructionIndex: 0, parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
    programId,
    decoded: { decoder: "solana-compute-budget-v1", instruction: "SetComputeUnitPrice", microLamportsPerComputeUnit: "0" }
  }], 0);
  assert.deepEqual(observed, [
    { scope: "outer", outerInstructionIndex: 0, programId, instruction: "SetComputeUnitLimit", computeUnitLimit: 1_200_000, configurationValueValid: true, duplicateTopLevelSetting: false, effectiveTransactionConfigCandidate: true },
    { scope: "outer", outerInstructionIndex: 1, programId, instruction: "SetComputeUnitPrice", microLamportsPerComputeUnit: "25000", configurationValueValid: true, duplicateTopLevelSetting: false, effectiveTransactionConfigCandidate: true },
    { scope: "outer", outerInstructionIndex: 2, programId, instruction: "SetLoadedAccountsDataSizeLimit", loadedAccountsDataSizeLimit: 1_048_576, configurationValueValid: true, duplicateTopLevelSetting: false, effectiveTransactionConfigCandidate: true },
    { scope: "outer", outerInstructionIndex: 3, programId, instruction: "RequestHeapFrame", heapFrameBytes: 65_536, configurationValueValid: true, duplicateTopLevelSetting: false, effectiveTransactionConfigCandidate: true },
    {
      scope: "cpi", outerInstructionIndex: 0, invocationIndex: 5,
      parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
      programId, instruction: "SetComputeUnitPrice", microLamportsPerComputeUnit: "0",
      configurationValueValid: true, duplicateTopLevelSetting: false, effectiveTransactionConfigCandidate: false
    }
  ]);
  assert.equal(observed.slice(0, 4).every(row => row.effectiveTransactionConfigCandidate), true);
  assert.equal(observed[4].effectiveTransactionConfigCandidate, false,
    "CPI Compute Budget observations must not be treated as effective transaction settings");
  const duplicatePrice = collectObservedComputeBudgetEvidence([
    { outerInstructionIndex: 0, programId, decoded: {
      decoder: "solana-compute-budget-v1", instruction: "SetComputeUnitPrice",
      microLamportsPerComputeUnit: "1000"
    } },
    { outerInstructionIndex: 1, programId, decoded: {
      decoder: "solana-compute-budget-v1", instruction: "SetComputeUnitPrice",
      microLamportsPerComputeUnit: "2000"
    } }
  ], [], 0);
  assert.equal(duplicatePrice.every(row => row.duplicateTopLevelSetting), true);
  assert.equal(duplicatePrice.every(row => !row.effectiveTransactionConfigCandidate), true,
    "duplicate top-level settings must not be selected as an effective candidate");
  const duplicateLimit = collectObservedComputeBudgetEvidence([
    { outerInstructionIndex: 0, programId, decoded: {
      decoder: "solana-compute-budget-v1", instruction: "SetComputeUnitLimit",
      computeUnitLimit: 200_000
    } },
    { outerInstructionIndex: 1, programId, decoded: {
      decoder: "solana-compute-budget-v1", instruction: "SetComputeUnitLimit",
      computeUnitLimit: 300_000
    } }
  ], [], 0);
  assert.equal(duplicateLimit.every(row => row.duplicateTopLevelSetting), true);
  assert.equal(duplicateLimit.every(row => !row.effectiveTransactionConfigCandidate), true);
  const versionOneNoop = collectObservedComputeBudgetEvidence([{
    outerInstructionIndex: 0, programId, decoded: {
      decoder: "solana-compute-budget-v1", instruction: "SetComputeUnitPrice",
      microLamportsPerComputeUnit: "25000"
    }
  }], [], 1);
  assert.equal(versionOneNoop[0].effectiveTransactionConfigCandidate, false,
    "v1 Compute Budget instructions are retained as no-op observations only");
  const unknownVersion = collectObservedComputeBudgetEvidence([{
    outerInstructionIndex: 0, programId, decoded: {
      decoder: "solana-compute-budget-v1", instruction: "SetComputeUnitPrice",
      microLamportsPerComputeUnit: "25000"
    }
  }], []);
  assert.equal(unknownVersion[0].effectiveTransactionConfigCandidate, false,
    "unknown transaction versions must not infer Compute Budget instruction effect");
  const invalidHeap = collectObservedComputeBudgetEvidence([{
    outerInstructionIndex: 0, programId, decoded: {
      decoder: "solana-compute-budget-v1", instruction: "RequestHeapFrame",
      heapFrameBytes: 32 * 1024 + 1
    }
  }], [], 0);
  assert.equal(invalidHeap[0].configurationValueValid, false);
  assert.equal(invalidHeap[0].effectiveTransactionConfigCandidate, false,
    "heap requests must be within runtime bounds and aligned to 1024 bytes");
  const zeroLoadedAccountsLimit = collectObservedComputeBudgetEvidence([{
    outerInstructionIndex: 0, programId, decoded: {
      decoder: "solana-compute-budget-v1", instruction: "SetLoadedAccountsDataSizeLimit",
      loadedAccountsDataSizeLimit: 0
    }
  }], [], 0);
  assert.equal(zeroLoadedAccountsLimit[0].configurationValueValid, false);
  assert.equal(zeroLoadedAccountsLimit[0].effectiveTransactionConfigCandidate, false,
    "a zero loaded-accounts data limit is rejected by the runtime");
  assert.ok(Object.isFrozen(observed));
  assert.ok(observed.every(Object.isFrozen));
  assert.throws(() => collectObservedComputeBudgetEvidence(null, []), /must be arrays/);
  assert.throws(() => collectObservedComputeBudgetEvidence([{
    outerInstructionIndex: 0, programId,
    decoded: { decoder: "solana-compute-budget-v1", microLamportsPerComputeUnit: "01" }
  }], []), /fields are malformed/);
  assert.throws(() => collectObservedComputeBudgetEvidence([{
    programId,
    decoded: { decoder: "solana-compute-budget-v1", microLamportsPerComputeUnit: "1" }
  }], []), /instruction location is malformed/);
  assert.throws(() => collectObservedComputeBudgetEvidence([], [{
    index: 0, outerInstructionIndex: 0, parentProgramId: "not-a-public-key",
    programId,
    decoded: { decoder: "solana-compute-budget-v1", microLamportsPerComputeUnit: "1" }
  }]), /instruction location is malformed/);
  assert.throws(() => collectObservedComputeBudgetEvidence([{
    programId: "11111111111111111111111111111111",
    decoded: { decoder: "solana-compute-budget-v1", computeUnitLimit: 1 }
  }], []), /unexpected program/);
});

test("top-level instruction program inventory preserves all programs without guessing builtin status", () => {
  const systemProgram = "11111111111111111111111111111111";
  const computeBudgetProgram = "ComputeBudget111111111111111111111111111111";
  const userProgram = "BPFLoaderUpgradeab1e11111111111111111111111";
  const observed = collectObservedTopLevelInstructionProgramInventory([
    { outerInstructionIndex: 0, programId: systemProgram },
    { outerInstructionIndex: 1, programId: computeBudgetProgram },
    { outerInstructionIndex: 2, programId: userProgram },
    { outerInstructionIndex: 3, programId: systemProgram }
  ]);
  assert.equal(observed.instructionCount, 4);
  assert.deepEqual(observed.programCounts, [
    { programId: systemProgram, count: 2, builtinClassification: "unresolved" },
    { programId: computeBudgetProgram, count: 1, builtinClassification: "unresolved" },
    { programId: userProgram, count: 1, builtinClassification: "unresolved" }
  ]);
  assert.equal(observed.builtinClassificationComplete, false);
  assert.equal(observed.defaultComputeUnitLimitDerivable, false);
  assert.ok(observed.instructions.every(row => row.builtinClassification === "unresolved"));
  assert.ok(Object.isFrozen(observed));
  assert.throws(() => collectObservedTopLevelInstructionProgramInventory(null), /bounded array/);
  assert.throws(() => collectObservedTopLevelInstructionProgramInventory([
    { outerInstructionIndex: 1, programId: systemProgram }
  ]), /malformed or out of order/);
  assert.throws(() => collectObservedTopLevelInstructionProgramInventory([
    { outerInstructionIndex: 0, programId: "not-a-public-key" }
  ]), /malformed or out of order/);
});

test("native transfer inventory is observation-only and preserves outer/CPI scope", () => {
  const observed = collectObservedNativeTransferEvidence([
    {
      outerInstructionIndex: 2,
      programId: "11111111111111111111111111111111",
      accountPubkeys: [BOT_WALLET, encodeBase58(new Uint8Array(32).fill(61))],
      decoded: {
        decoder: "solana-system-transfer-v1",
        lamports: "2500",
        accountLayout: { observedAccountCount: 2, minimumAccountCount: 2, minimumSatisfied: true }
      }
    },
    {
      outerInstructionIndex: 3,
      programId: "11111111111111111111111111111111",
      accountPubkeys: [BOT_WALLET],
      decoded: {
        decoder: "solana-system-transfer-v1",
        lamports: "7",
        accountLayout: { observedAccountCount: 1, minimumAccountCount: 2, minimumSatisfied: false }
      }
    },
    {
      outerInstructionIndex: 4,
      programId: "ComputeBudget111111111111111111111111111111",
      accountPubkeys: [],
      decoded: { decoder: "unrecognized", instruction: null }
    },
    {
      outerInstructionIndex: 5,
      programId: "11111111111111111111111111111111",
      accountPubkeys: [BOT_WALLET, encodeBase58(new Uint8Array(32).fill(64)), encodeBase58(new Uint8Array(32).fill(65))],
      decoded: {
        decoder: "solana-system-transfer-with-seed-v1",
        instruction: "TransferWithSeed", lamports: "777000", seed: "seed",
        sourceOwnerProgramId: "BPFLoaderUpgradeab1e11111111111111111111111",
        accountLayout: { observedAccountCount: 3, minimumAccountCount: 3, minimumSatisfied: true }
      }
    }
  ], [{
    index: 8,
    outerInstructionIndex: 0,
    parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
    programId: "11111111111111111111111111111111",
    accountPubkeys: [encodeBase58(new Uint8Array(32).fill(62)), encodeBase58(new Uint8Array(32).fill(63))],
    decoded: {
      decoder: "solana-system-transfer-v1",
      lamports: "900",
      accountLayout: { observedAccountCount: 2, minimumAccountCount: 2, minimumSatisfied: true }
    }
  }, {
    index: 9,
    outerInstructionIndex: 6,
    parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
    programId: "11111111111111111111111111111111",
    accountPubkeys: [
      encodeBase58(new Uint8Array(32).fill(66)),
      encodeBase58(new Uint8Array(32).fill(67)),
      encodeBase58(new Uint8Array(32).fill(68))
    ],
    decoded: {
      decoder: "solana-system-transfer-with-seed-v1",
      instruction: "TransferWithSeed", lamports: "888000", seed: "seed-cpi",
      sourceOwnerProgramId: "BPFLoaderUpgradeab1e11111111111111111111111",
      accountLayout: { observedAccountCount: 3, minimumAccountCount: 3, minimumSatisfied: true }
    }
  }]);

  assert.deepEqual(observed, [
    {
      scope: "outer", outerInstructionIndex: 2,
      instruction: "Transfer",
      programId: "11111111111111111111111111111111",
      sourcePubkey: BOT_WALLET, destinationPubkey: encodeBase58(new Uint8Array(32).fill(61)),
      lamports: "2500",
      accountLayout: { observedAccountCount: 2, minimumAccountCount: 2, minimumSatisfied: true }
    },
    {
      scope: "outer", outerInstructionIndex: 3,
      instruction: "Transfer",
      programId: "11111111111111111111111111111111",
      sourcePubkey: null, destinationPubkey: null, lamports: "7",
      accountLayout: { observedAccountCount: 1, minimumAccountCount: 2, minimumSatisfied: false }
    },
    {
      scope: "outer", outerInstructionIndex: 5,
      programId: "11111111111111111111111111111111",
      instruction: "TransferWithSeed",
      basePubkey: encodeBase58(new Uint8Array(32).fill(64)),
      seed: "seed",
      sourceOwnerProgramId: "BPFLoaderUpgradeab1e11111111111111111111111",
      sourcePubkey: BOT_WALLET,
      destinationPubkey: encodeBase58(new Uint8Array(32).fill(65)),
      lamports: "777000",
      accountLayout: { observedAccountCount: 3, minimumAccountCount: 3, minimumSatisfied: true }
    },
    {
      scope: "cpi", outerInstructionIndex: 0, invocationIndex: 8,
      instruction: "Transfer",
      parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
      programId: "11111111111111111111111111111111",
      sourcePubkey: encodeBase58(new Uint8Array(32).fill(62)), destinationPubkey: encodeBase58(new Uint8Array(32).fill(63)),
      lamports: "900",
      accountLayout: { observedAccountCount: 2, minimumAccountCount: 2, minimumSatisfied: true }
    },
    {
      scope: "cpi", outerInstructionIndex: 6, invocationIndex: 9,
      parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
      programId: "11111111111111111111111111111111",
      instruction: "TransferWithSeed",
      basePubkey: encodeBase58(new Uint8Array(32).fill(67)),
      seed: "seed-cpi",
      sourceOwnerProgramId: "BPFLoaderUpgradeab1e11111111111111111111111",
      sourcePubkey: encodeBase58(new Uint8Array(32).fill(66)),
      destinationPubkey: encodeBase58(new Uint8Array(32).fill(68)),
      lamports: "888000",
      accountLayout: { observedAccountCount: 3, minimumAccountCount: 3, minimumSatisfied: true }
    }
  ]);
  const seededComparison = compareObservedNativeTransfersToBalanceDeltas(
    [observed[2]],
    [
      { accountIndex: 0, pubkey: BOT_WALLET, deltaLamports: "-777000" },
      { accountIndex: 1, pubkey: encodeBase58(new Uint8Array(32).fill(65)), deltaLamports: "777000" }
    ]
  );
  assert.deepEqual(seededComparison.map(row => row.residualLamports), ["0", "0"]);
  assert.ok(Object.isFrozen(observed));
  assert.ok(observed.every(Object.isFrozen));
  assert.throws(() => collectObservedNativeTransferEvidence(null, []), /must be arrays/);
  assert.throws(() => collectObservedNativeTransferEvidence([{
    programId: "11111111111111111111111111111111",
    decoded: {
      decoder: "solana-system-transfer-v1", lamports: "01",
      accountLayout: { minimumSatisfied: true }
    }
  }], []), /malformed or bound to an unexpected program/);
  assert.throws(() => collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 0,
    programId: "11111111111111111111111111111111",
    decoded: {
      decoder: "solana-system-transfer-v1", lamports: "1",
      accountLayout: { observedAccountCount: 2, minimumAccountCount: 3, minimumSatisfied: false }
    }
  }], []), /malformed or bound to an unexpected program/);
  assert.throws(() => collectObservedNativeTransferEvidence([], [{
    index: 0, outerInstructionIndex: 0, parentProgramId: "invalid",
    programId: "11111111111111111111111111111111",
    decoded: {
      decoder: "solana-system-transfer-v1", lamports: "1",
      accountLayout: { observedAccountCount: 2, minimumAccountCount: 2, minimumSatisfied: true }
    }
  }]), /malformed or bound to an unexpected program/);
  assert.throws(() => collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 5, programId: "11111111111111111111111111111111",
    accountPubkeys: null,
    decoded: { decoder: "solana-system-transfer-v1", lamports: "1",
      accountLayout: { observedAccountCount: 2, minimumAccountCount: 2, minimumSatisfied: true } }
  }], []), /malformed or bound to an unexpected program/);
  assert.throws(() => collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 6, programId: "11111111111111111111111111111111",
    accountPubkeys: [BOT_WALLET, "invalid"],
    decoded: { decoder: "solana-system-transfer-v1", lamports: "1",
      accountLayout: { observedAccountCount: 2, minimumAccountCount: 2, minimumSatisfied: true } }
  }], []), /malformed or bound to an unexpected program/);
  assert.throws(() => collectObservedNativeTransferEvidence([{
    outerInstructionIndex: 7, programId: "11111111111111111111111111111111",
    accountPubkeys: [BOT_WALLET, encodeBase58(new Uint8Array(32).fill(61)), encodeBase58(new Uint8Array(32).fill(62))],
    decoded: { decoder: "solana-system-transfer-v1", lamports: "1",
      accountLayout: { observedAccountCount: 3, minimumAccountCount: 2, minimumSatisfied: true } }
  }], []), /malformed or bound to an unexpected program/);
});

test("v1 transaction rejects duplicate inline account addresses", () => {
  const bytes = Buffer.from(validUnsignedV1Transaction(), "base64");
  bytes.copy(bytes, 74, 42, 74);
  assert.throws(
    () => validateUnsignedJupiterTransaction(bytes.toString("base64"), BOT_WALLET),
    /duplicate account addresses/
  );
});

test("legacy transaction rejects duplicate static account keys", () => {
  const bytes = Buffer.from(validUnsignedTransaction(), "base64");
  bytes.copy(bytes, 101, 69, 101);
  assert.throws(
    () => validateUnsignedJupiterTransaction(bytes.toString("base64"), BOT_WALLET),
    /duplicate static account keys/
  );
});

test("v0 transaction rejects duplicate static account keys", () => {
  const bytes = Buffer.from(validUnsignedV0TransactionWithLookup(), "base64");
  bytes.copy(bytes, 102, 70, 102);
  assert.throws(
    () => validateUnsignedJupiterTransaction(bytes.toString("base64"), BOT_WALLET),
    /duplicate static account keys/
  );
});

test("legacy and v0 transactions reject fee payer as instruction program", () => {
  const legacy = Buffer.from(validUnsignedTransaction(), "base64");
  legacy[legacy.length - 4] = 0;
  assert.throws(
    () => validateUnsignedJupiterTransaction(legacy.toString("base64"), BOT_WALLET),
    /program index is invalid/
  );

  const v0 = Buffer.from(validUnsignedV0TransactionWithLookup(), "base64");
  v0[167] = 0;
  assert.throws(
    () => validateUnsignedJupiterTransaction(v0.toString("base64"), BOT_WALLET),
    /program index is invalid/
  );
});

test("legacy and v0 transactions reject a readonly sole signer fee payer", () => {
  const legacy = Buffer.from(validUnsignedTransaction(), "base64");
  legacy[66] = 1;
  assert.throws(
    () => validateUnsignedJupiterTransaction(legacy.toString("base64"), BOT_WALLET),
    /signer header is inconsistent/
  );

  const v0 = Buffer.from(validUnsignedV0TransactionWithLookup(), "base64");
  v0[67] = 1;
  assert.throws(
    () => validateUnsignedJupiterTransaction(v0.toString("base64"), BOT_WALLET),
    /signer header is inconsistent/
  );
});

test("v1 transaction rejects a readonly sole signer fee payer", () => {
  const bytes = Buffer.from(validUnsignedV1Transaction(), "base64");
  bytes[2] = 1;
  assert.throws(
    () => validateUnsignedJupiterTransaction(bytes.toString("base64"), BOT_WALLET),
    /signer header is inconsistent/
  );
});

test("v1 transaction rejects program id index zero", () => {
  const bytes = Buffer.from(validUnsignedV1Transaction(), "base64");
  bytes[114] = 0;
  assert.throws(
    () => validateUnsignedJupiterTransaction(bytes.toString("base64"), BOT_WALLET),
    /instruction header is invalid/
  );
});

test("v1 heap-size config accepts a valid 32 KiB multiple", () => {
  const parsed = validateUnsignedJupiterTransaction(unsignedV1TransactionWithHeap(32768), BOT_WALLET);
  assert.equal(parsed.messageVersion, 1);
  assert.equal(parsed.semanticInstructionVerification, false);
});

test("v1 heap-size config rejects values outside the protocol bounds or alignment", () => {
  for (const heapSize of [0, 32767, 32769, 262145, 300000]) {
    assert.throws(
      () => validateUnsignedJupiterTransaction(unsignedV1TransactionWithHeap(heapSize), BOT_WALLET),
      /heap size is outside the valid range/
    );
  }
});

test("unknown instruction program is parsed structurally but never semantically trusted", () => {
  const unknownProgram = new Array(32).fill(17);
  const parsed = validateUnsignedJupiterTransaction(
    validUnsignedTransaction(unknownProgram),
    BOT_WALLET
  );
  assert.equal(parsed.instructionCount, 1);
  assert.equal(parsed.compiledInstructions.length, 1);
  assert.equal(parsed.compiledInstructions[0].programIdIndex, 1);
  assert.deepEqual(parsed.compiledInstructions[0].accountIndexes, [0]);
  assert.equal(parsed.compiledInstructions[0].dataBase64, "");
  assert.equal(parsed.semanticInstructionVerification, false);
});

test("transaction pinned to a different wallet is rejected", () => {
  const differentWallet = "11111111111111111111111111111111";
  assert.throws(
    () => validateUnsignedJupiterTransaction(validUnsignedTransaction(), differentWallet),
    /not pinned to the expected bot wallet/
  );
});

test("non-canonical base64 transaction is rejected", () => {
  assert.throws(
    () => validateUnsignedJupiterTransaction("not base64!", BOT_WALLET),
    /not canonical base64/
  );
});

test("oversized legacy/v0 transaction is rejected before full-buffer canonicalization", () => {
  const oversized = Buffer.alloc(1233).toString("base64");
  assert.throws(
    () => validateUnsignedJupiterTransaction(oversized, BOT_WALLET),
    /exceeds the 1,232-byte size limit/
  );
});

test("non-canonical padded base64 encoding is rejected", () => {
  // "AB==" decodes to the same byte as canonical "AA==" but has non-zero pad bits.
  assert.throws(
    () => validateUnsignedJupiterTransaction("AB==", BOT_WALLET),
    /base64 encoding is non-canonical/
  );
});

test("pre-signed Jupiter transaction is rejected", () => {
  assert.throws(
    () => validateUnsignedJupiterTransaction(validUnsignedTransaction(undefined, 1), BOT_WALLET),
    /must be unsigned/
  );
});

test("malformed Jupiter instruction program index is rejected", () => {
  const encoded = validUnsignedTransaction();
  const bytes = Buffer.from(encoded, "base64");
  // The final five bytes are the one-instruction header and its indexes/data.
  bytes[bytes.length - 4] = 250;
  assert.throws(
    () => validateUnsignedJupiterTransaction(bytes.toString("base64"), BOT_WALLET),
    /program index is invalid/
  );
});


test("legacy instruction evidence resolves program IDs, account roles, and raw data without trusting semantics", async () => {
  const unknownProgram = new Array(32).fill(17);
  const parsed = await validateAndResolveUnsignedJupiterTransaction(
    validUnsignedTransaction(unknownProgram), BOT_WALLET
  );
  assert.equal(parsed.lookupTableResolution, "not-required");
  assert.equal(parsed.recentBlockhash, encodeBase58(new Uint8Array(32).fill(0)));
  assert.equal(parsed.resolvedAccountKeys.length, 2);
  assert.equal(parsed.compiledInstructions.length, 1);
  assert.equal(parsed.compiledInstructions[0].programId, encodeBase58(Uint8Array.from(unknownProgram)));
  assert.equal(parsed.compiledInstructions[0].accounts[0].pubkey, BOT_WALLET);
  assert.equal(parsed.compiledInstructions[0].accounts[0].isSigner, true);
  assert.equal(parsed.compiledInstructions[0].accounts[0].isWritable, true);
  assert.equal(parsed.compiledInstructions[0].dataBase64, "");
  assert.equal(parsed.semanticInstructionVerification, false);
});

test("legacy and v1 instruction program accounts must be readonly and nonsigner", async () => {
  const legacy = Buffer.from(validUnsignedTransaction(), "base64");
  legacy[67] = 0; // Mark the second static key (the invoked program) writable.
  await assert.rejects(
    validateAndResolveUnsignedJupiterTransaction(legacy.toString("base64"), BOT_WALLET),
    /program account must be readonly and nonsigner/
  );

  const v1 = Buffer.from(validUnsignedV1Transaction(), "base64");
  v1[3] = 0; // Mark the second inline key (the invoked program) writable.
  await assert.rejects(
    validateAndResolveUnsignedJupiterTransaction(v1.toString("base64"), BOT_WALLET),
    /program account must be readonly and nonsigner/
  );
});

test("combined transaction validation resolves ALT and keeps instruction semantics untrusted", async () => {
  const parsed = await validateAndResolveUnsignedJupiterTransaction(
    validUnsignedV0TransactionWithLookup(), BOT_WALLET,
    async () => Response.json({ jsonrpc: "2.0", id: 1, result: {
      context: { slot: 100 }, value: [mockLookupTableAccount()]
    } })
  );
  assert.equal(parsed.messageVersion, 0);
  assert.equal(parsed.recentBlockhash, encodeBase58(new Uint8Array(32).fill(0)));
  assert.equal(parsed.lookupTableResolution, "finalized-resolved");
  assert.equal(parsed.lookupContextSlot, 100);
  assert.equal(parsed.resolvedWritableAddresses[0], encodeBase58(new Uint8Array(32).fill(7)));
  assert.equal(parsed.resolvedReadonlyAddresses[0], encodeBase58(new Uint8Array(32).fill(8)));
  assert.equal(parsed.compiledInstructions.length, 1);
  assert.equal(parsed.compiledInstructions[0].programId, encodeBase58(new Uint8Array(32).fill(17)));
  assert.equal(parsed.compiledInstructions[0].accounts[0].pubkey, encodeBase58(new Uint8Array(32).fill(7)));
  assert.equal(parsed.compiledInstructions[0].accounts[0].isWritable, true);
  assert.equal(parsed.compiledInstructions[0].accounts[0].source, "lookup-writable");
  assert.equal(parsed.resolvedAccountMetas[0].isSigner, true);
  assert.equal(parsed.resolvedAccountMetas[0].isWritable, true);
  assert.equal(parsed.semanticInstructionVerification, false);
});

test("ALT resolver fetches finalized tables and resolves writable/readonly addresses", async () => {
  const tableKey = encodeBase58(new Uint8Array(32).fill(42));
  const account = mockLookupTableAccount();
  const result = await resolveJupiterAddressLookupTables([{
    accountKey: tableKey, writableIndexes: [0], readonlyIndexes: [1]
  }], async (url, options) => {
    assert.equal(options.redirect, "error");
    assert.match(String(url), /api\.mainnet-beta\.solana\.com/);
    const request = JSON.parse(options.body);
    assert.equal(request.method, "getMultipleAccounts");
    assert.deepEqual(request.params[0], [tableKey]);
    assert.equal(request.params[1].commitment, "finalized");
    assert.equal(request.params[1].encoding, "base64");
    return Response.json({ jsonrpc: "2.0", id: 1, result: {
      context: { slot: 100 }, value: [account]
    } });
  });
  assert.equal(result.contextSlot, 100);
  assert.equal(result.tables[0].writable[0], encodeBase58(new Uint8Array(32).fill(7)));
  assert.equal(result.tables[0].readonly[0], encodeBase58(new Uint8Array(32).fill(8)));
  assert.deepEqual(result.writableAddresses, [encodeBase58(new Uint8Array(32).fill(7))]);
  assert.deepEqual(result.readonlyAddresses, [encodeBase58(new Uint8Array(32).fill(8))]);
});

test("ALT resolver rejects more than 256 aggregate loaded addresses", async () => {
  const tableKeys = [42, 43].map(value => encodeBase58(new Uint8Array(32).fill(value)));
  const makeAccount = (start) => {
    const data = Buffer.alloc(56 + 129 * 32);
    data.writeUInt32LE(1, 0);
    data.writeBigUInt64LE(0xffffffffffffffffn, 4);
    data.writeBigUInt64LE(90n, 12);
    data[20] = 129;
    for (let i = 0; i < 129; i++) data.fill(start + i, 56 + i * 32, 56 + (i + 1) * 32);
    return { owner: "AddressLookupTab1e1111111111111111111111111", executable: false, lamports: 1, data: [data.toString("base64"), "base64"] };
  };
  await assert.rejects(resolveJupiterAddressLookupTables(tableKeys.map(accountKey => ({
    accountKey,
    writableIndexes: Array.from({ length: 129 }, (_, index) => index),
    readonlyIndexes: []
  })), async () => Response.json({ jsonrpc: "2.0", id: 1, result: {
    context: { slot: 100 }, value: [makeAccount(1), makeAccount(130)]
  } })), /exceeds the 256-account message key limit/);
});

test("ALT resolver rejects duplicate addresses across loaded writable and readonly keys", async () => {
  const tableKey = encodeBase58(new Uint8Array(32).fill(42));
  const account = mockLookupTableAccount();
  const data = Buffer.from(account.data[0], "base64");
  data.copy(data, 56 + 32, 56, 56 + 32);
  account.data = [data.toString("base64"), "base64"];
  await assert.rejects(resolveJupiterAddressLookupTables([{
    accountKey: tableKey, writableIndexes: [0], readonlyIndexes: [1]
  }], async () => Response.json({ jsonrpc: "2.0", id: 1, result: {
    context: { slot: 100 }, value: [account]
  } })), /duplicate account addresses/);
});

test("resolved ALT addresses cannot duplicate a static transaction account key", async () => {
  const tableKey = encodeBase58(new Uint8Array(32).fill(42));
  const account = mockLookupTableAccount();
  const data = Buffer.from(account.data[0], "base64");
  data.fill(17, 56, 88); // Duplicate the second inline static account key.
  account.data = [data.toString("base64"), "base64"];
  await assert.rejects(validateAndResolveUnsignedJupiterTransaction(
    validUnsignedV0TransactionWithLookup(), BOT_WALLET,
    async () => Response.json({ jsonrpc: "2.0", id: 1, result: {
      context: { slot: 100 }, value: [account]
    } })
  ), /duplicate a static transaction account key/);
});

test("ALT resolver rejects sparse lookup descriptor arrays before RPC", async () => {
  let called = false;
  const sparseLookups = new Array(2);
  sparseLookups[0] = {
    accountKey: encodeBase58(new Uint8Array(32).fill(42)),
    writableIndexes: [], readonlyIndexes: []
  };
  await assert.rejects(
    resolveJupiterAddressLookupTables(sparseLookups, async () => {
      called = true;
      throw new Error("RPC should not be called");
    }),
    /lookup table keys are invalid or duplicated/
  );
  assert.equal(called, false);
});

test("ALT resolver rejects duplicate indexes before making an RPC request", async () => {
  let called = false;
  await assert.rejects(resolveJupiterAddressLookupTables([{
    accountKey: encodeBase58(new Uint8Array(32).fill(42)),
    writableIndexes: [0], readonlyIndexes: [0]
  }], async () => { called = true; throw new Error("RPC should not be called"); }),
  /indexes are invalid or duplicated/);
  assert.equal(called, false);
});

test("ALT resolver rejects tables not owned by the Address Lookup Table program", async () => {
  const tableKey = encodeBase58(new Uint8Array(32).fill(42));
  await assert.rejects(resolveJupiterAddressLookupTables([{
    accountKey: tableKey, writableIndexes: [0], readonlyIndexes: []
  }], async () => Response.json({ jsonrpc: "2.0", id: 1, result: {
    context: { slot: 100 }, value: [mockLookupTableAccount({ owner: "TokenkegQfeZyiNwAJNbGKPFXCWuBvf9Ss623VQ5DA" })]
  } })), /unexpected program/);
});

test("ALT resolver rejects executable, unfunded, and malformed account metadata", async () => {
  const tableKey = encodeBase58(new Uint8Array(32).fill(42));
  const invalidAccounts = [
    { ...mockLookupTableAccount(), executable: true },
    { ...mockLookupTableAccount(), lamports: 0 },
    { ...mockLookupTableAccount(), lamports: Number.MAX_SAFE_INTEGER + 1 },
    { ...mockLookupTableAccount(), data: [...mockLookupTableAccount().data, "unexpected"] }
  ];
  for (const account of invalidAccounts) {
    await assert.rejects(resolveJupiterAddressLookupTables([{
      accountKey: tableKey, writableIndexes: [0], readonlyIndexes: []
    }], async () => Response.json({ jsonrpc: "2.0", id: 1, result: {
      context: { slot: 100 }, value: [account]
    } })), /malformed, or owned by an unexpected program/);
  }
});

test("ALT resolver rejects oversized encoded account data before decoding", async () => {
  const tableKey = encodeBase58(new Uint8Array(32).fill(42));
  const oversized = mockLookupTableAccount();
  oversized.data = ["A".repeat(11004), "base64"];
  await assert.rejects(resolveJupiterAddressLookupTables([{
    accountKey: tableKey, writableIndexes: [0], readonlyIndexes: []
  }], async () => Response.json({ jsonrpc: "2.0", id: 1, result: {
    context: { slot: 100 }, value: [oversized]
  } })), /exceeds the maximum encoded size/);
});


test("ALT resolver rejects non-canonical base64 account data", async () => {
  const tableKey = encodeBase58(new Uint8Array(32).fill(42));
  const malformed = mockLookupTableAccount();
  malformed.data = [malformed.data[0] + String.fromCharCode(10), "base64"];
  await assert.rejects(resolveJupiterAddressLookupTables([{
    accountKey: tableKey, writableIndexes: [0], readonlyIndexes: []
  }], async () => Response.json({ jsonrpc: "2.0", id: 1, result: {
    context: { slot: 100 }, value: [malformed]
  } })), /not canonical base64/);
});

test("ALT resolver rejects nonzero reserved authority bytes when authority is absent", async () => {
  const tableKey = encodeBase58(new Uint8Array(32).fill(42));
  const malformed = mockLookupTableAccount();
  const bytes = Buffer.from(malformed.data[0], "base64");
  bytes[22] = 1;
  malformed.data = [bytes.toString("base64"), "base64"];
  await assert.rejects(resolveJupiterAddressLookupTables([{
    accountKey: tableKey, writableIndexes: [0], readonlyIndexes: []
  }], async () => Response.json({ jsonrpc: "2.0", id: 1, result: {
    context: { slot: 100 }, value: [malformed]
  } })), /metadata is invalid/);
});

test("ALT resolver rejects deactivated lookup tables", async () => {
  const tableKey = encodeBase58(new Uint8Array(32).fill(42));
  await assert.rejects(resolveJupiterAddressLookupTables([{
    accountKey: tableKey, writableIndexes: [0], readonlyIndexes: []
  }], async () => Response.json({ jsonrpc: "2.0", id: 1, result: {
    context: { slot: 100 }, value: [mockLookupTableAccount({ deactivationSlot: 99n })]
  } })), /Deactivated/);
});

test("ALT resolver rejects addresses still in the same-slot warmup window", async () => {
  const tableKey = encodeBase58(new Uint8Array(32).fill(42));
  await assert.rejects(resolveJupiterAddressLookupTables([{
    accountKey: tableKey, writableIndexes: [1], readonlyIndexes: []
  }], async () => Response.json({ jsonrpc: "2.0", id: 1, result: {
    context: { slot: 100 }, value: [mockLookupTableAccount({ lastExtendedSlot: 100n, startIndex: 1 })]
  } })), /not warmed up/);
});

test("ALT resolver accepts only pre-existing indexes during same-slot warmup and all indexes next slot", async () => {
  const tableKey = encodeBase58(new Uint8Array(32).fill(42));
  const sameSlot = await resolveJupiterAddressLookupTables([{
    accountKey: tableKey, writableIndexes: [0], readonlyIndexes: []
  }], async () => Response.json({ jsonrpc: "2.0", id: 1, result: {
    context: { slot: 100 },
    value: [mockLookupTableAccount({ lastExtendedSlot: 100n, startIndex: 1 })]
  } }));
  assert.equal(sameSlot.writableAddresses[0], encodeBase58(new Uint8Array(32).fill(7)));

  const nextSlot = await resolveJupiterAddressLookupTables([{
    accountKey: tableKey, writableIndexes: [1], readonlyIndexes: []
  }], async () => Response.json({ jsonrpc: "2.0", id: 1, result: {
    context: { slot: 101 },
    value: [mockLookupTableAccount({ lastExtendedSlot: 100n, startIndex: 1 })]
  } }));
  assert.equal(nextSlot.writableAddresses[0], encodeBase58(new Uint8Array(32).fill(8)));
});

test("ALT resolver rejects out-of-range lookup indexes", async () => {
  const tableKey = encodeBase58(new Uint8Array(32).fill(42));
  await assert.rejects(resolveJupiterAddressLookupTables([{
    accountKey: tableKey, writableIndexes: [2], readonlyIndexes: []
  }], async () => Response.json({ jsonrpc: "2.0", id: 1, result: {
    context: { slot: 100 }, value: [mockLookupTableAccount()]
  } })), /outside the resolved address range/);
});

test("v1 transaction is structurally parsed but never semantically trusted", () => {
  const parsed = validateUnsignedJupiterTransaction(validUnsignedV1Transaction(), BOT_WALLET);
  assert.equal(parsed.messageVersion, 1);
  assert.equal(parsed.signatureCount, 1);
  assert.equal(parsed.staticAccountCount, 2);
  assert.equal(parsed.instructionCount, 1);
  assert.equal(parsed.addressLookupCount, 0);
  assert.equal(parsed.compiledInstructions.length, 1);
  assert.equal(parsed.compiledInstructions[0].programIdIndex, 1);
  assert.deepEqual(parsed.compiledInstructions[0].accountIndexes, [0]);
  assert.equal(parsed.compiledInstructions[0].dataBase64, "AA==");
  assert.equal(parsed.semanticInstructionVerification, false);
});

test("v1 instruction evidence resolves inline keys and fee-payer privileges without trusting semantics", async () => {
  const parsed = await validateAndResolveUnsignedJupiterTransaction(
    validUnsignedV1Transaction(), BOT_WALLET
  );
  assert.equal(parsed.compiledInstructions[0].programId, encodeBase58(new Uint8Array(32).fill(17)));
  assert.equal(parsed.compiledInstructions[0].accounts[0].pubkey, BOT_WALLET);
  assert.equal(parsed.compiledInstructions[0].accounts[0].isSigner, true);
  assert.equal(parsed.compiledInstructions[0].accounts[0].isWritable, true);
  assert.equal(parsed.semanticInstructionVerification, false);
});

test("v1 priority fee requires both mask bits and preserves config offsets", () => {
  const parsed = validateUnsignedJupiterTransaction(
    unsignedV1TransactionWithPriorityFee(5000), BOT_WALLET
  );
  assert.equal(parsed.messageVersion, 1);
  assert.deepEqual(parsed.transactionConfig, {
    priorityFeeLamports: "5000",
    computeUnitLimit: 20000,
    loadedAccountsDataSizeLimit: 4 * 1024 * 1024,
    heapSize: null
  });
  assert.equal(parsed.semanticInstructionVerification, false);
  const bytes = Buffer.from(validUnsignedV1Transaction(), "base64");
  bytes[4] = 0x0d; // only one of the two priority-fee mask bits
  assert.throws(
    () => validateUnsignedJupiterTransaction(bytes.toString("base64"), BOT_WALLET),
    /config mask is unsupported/
  );
});

test("v1 priority fee and heap config values are parsed in wire order", () => {
  const parsed = validateUnsignedJupiterTransaction(
    unsignedV1TransactionWithPriorityFeeAndHeap(5000, 32768), BOT_WALLET
  );
  assert.equal(parsed.messageVersion, 1);
  assert.deepEqual(parsed.transactionConfig, {
    priorityFeeLamports: "5000",
    computeUnitLimit: 20000,
    loadedAccountsDataSizeLimit: 4 * 1024 * 1024,
    heapSize: 32768
  });
  assert.equal(parsed.semanticInstructionVerification, false);
});

test("v1 compute and loaded-data limits accept their supported upper boundaries", () => {
  const computeMax = Buffer.from(validUnsignedV1Transaction(), "base64");
  computeMax.writeUInt32LE(1_400_000, 106);
  const computeParsed = validateUnsignedJupiterTransaction(computeMax.toString("base64"), BOT_WALLET);
  assert.equal(computeParsed.messageVersion, 1);
  assert.equal(computeParsed.semanticInstructionVerification, false);

  const loadedDataMax = Buffer.from(validUnsignedV1Transaction(), "base64");
  loadedDataMax.writeUInt32LE(64 * 1024 * 1024, 110);
  const loadedDataParsed = validateUnsignedJupiterTransaction(loadedDataMax.toString("base64"), BOT_WALLET);
  assert.equal(loadedDataParsed.messageVersion, 1);
  assert.equal(loadedDataParsed.semanticInstructionVerification, false);
});

test("v1 heap-size config accepts the inclusive 256 KiB upper boundary", () => {
  const parsed = validateUnsignedJupiterTransaction(
    unsignedV1TransactionWithHeap(262144), BOT_WALLET
  );
  assert.equal(parsed.messageVersion, 1);
  assert.equal(parsed.semanticInstructionVerification, false);
});

test("v1 transaction without explicit compute and loaded-data limits is rejected", () => {
  const bytes = Buffer.from(validUnsignedV1Transaction(), "base64");
  bytes[4] = 0;
  assert.throws(
    () => validateUnsignedJupiterTransaction(bytes.toString("base64"), BOT_WALLET),
    /must explicitly set compute and loaded-data limits/
  );
});

test("v1 transaction rejects zero compute-unit or loaded-data limits", () => {
  for (const offset of [106, 110]) {
    const bytes = Buffer.from(validUnsignedV1Transaction(), "base64");
    bytes.fill(0, offset, offset + 4);
    assert.throws(
      () => validateUnsignedJupiterTransaction(bytes.toString("base64"), BOT_WALLET),
      offset === 106
        ? /compute-unit limit is outside the supported range/
        : /loaded-data limit is outside the supported range/
    );
  }
});

test("v1 transaction with unknown config bits is rejected", () => {
  const bytes = Buffer.from(validUnsignedV1Transaction(), "base64");
  bytes[4] = 0x20; // config mask bit 5 is not defined
  assert.throws(
    () => validateUnsignedJupiterTransaction(bytes.toString("base64"), BOT_WALLET),
    /config mask is unsupported/
  );
});

test("v1 transaction with a nonzero signature is rejected", () => {
  const bytes = Buffer.from(validUnsignedV1Transaction(), "base64");
  bytes[bytes.length - 1] = 1;
  assert.throws(
    () => validateUnsignedJupiterTransaction(bytes.toString("base64"), BOT_WALLET),
    /must be unsigned/
  );
});

test("oversized Jupiter base64 input is rejected before decoding", () => {
  assert.throws(
    () => validateUnsignedJupiterTransaction("A".repeat(5468), BOT_WALLET),
    /empty or not canonical base64/
  );
});

test("v1 transaction exceeding its protocol size limit is rejected", () => {
  const bytes = Buffer.alloc(4097);
  bytes[0] = 0x81;
  assert.throws(
    () => validateUnsignedJupiterTransaction(bytes.toString("base64"), BOT_WALLET),
    /exceeds the 4,096-byte size limit/
  );
});

test("out-of-range Jupiter instruction account index is rejected", () => {
  const bytes = Buffer.from(validUnsignedTransaction(), "base64");
  bytes[bytes.length - 2] = 250;
  assert.throws(
    () => validateUnsignedJupiterTransaction(bytes.toString("base64"), BOT_WALLET),
    /instruction account index is invalid/
  );
});

test("unparsed trailing Jupiter transaction bytes are rejected", () => {
  const bytes = Buffer.from(validUnsignedTransaction(), "base64");
  const extended = Buffer.concat([bytes, Buffer.from([0, 0, 0])]);
  assert.throws(
    () => validateUnsignedJupiterTransaction(extended.toString("base64"), BOT_WALLET),
    /trailing or unparsed bytes/
  );
});

test("non-canonical compact instruction count is rejected", () => {
  const bytes = Buffer.from(validUnsignedTransaction(), "base64");
  // Message begins after the one-byte signature count and 64-byte signature.
  // The instruction count follows the three-byte message header, account
  // count, two 32-byte keys, and the 32-byte recent blockhash.
  const instructionCountOffset = 65 + 3 + 1 + 64 + 32;
  const malformed = Buffer.concat([
    bytes.subarray(0, instructionCountOffset),
    Buffer.from([0x81, 0x00]),
    bytes.subarray(instructionCountOffset + 1)
  ]);
  assert.throws(
    () => validateUnsignedJupiterTransaction(malformed.toString("base64"), BOT_WALLET),
    /compact length is non-canonical/
  );
});

test("compact instruction count exceeding u16 is rejected", () => {
  const bytes = Buffer.from(validUnsignedTransaction(), "base64");
  const instructionCountOffset = 65 + 3 + 1 + 64 + 32;
  const malformed = Buffer.concat([
    bytes.subarray(0, instructionCountOffset),
    Buffer.from([0xff, 0xff, 0x04]),
    bytes.subarray(instructionCountOffset + 1)
  ]);
  assert.throws(
    () => validateUnsignedJupiterTransaction(malformed.toString("base64"), BOT_WALLET),
    /compact length exceeds u16/
  );
});

test("SOL/USD quote is fetched and timestamped by the server", async () => {
  const quote = await fetchTrustedSolUsdQuote(async (url, options) => {
    assert.match(String(url), /api\.coinbase\.com\/v2\/prices\/SOL-USD\/spot/);
    assert.equal(options.redirect, "error", "trusted upstream fetches must reject redirects");
    return Response.json({ data: { base: "SOL", currency: "USD", amount: "205.25" } });
  });
  assert.equal(quote.provider, "Coinbase");
  assert.equal(quote.pair, "SOL/USD");
  assert.equal(quote.price, 205.25);
  assert.ok(Number.isFinite(quote.fetchedAt));
  assert.match(quote.quoteId, /^coinbase-sol-usd-/);
});

test("trusted upstream fetches reject a response marked as redirected", async () => {
  await assert.rejects(
    fetchTrustedSolUsdQuote(async () => {
      const response = Response.json({
        data: { base: "SOL", currency: "USD", amount: "205.25" }
      });
      Object.defineProperty(response, "redirected", { value: true });
      return response;
    }),
    /returned a redirected provider response/
  );
});

test("trusted upstream fetches reject redirects", async () => {
  await assert.rejects(
    fetchTrustedSolUsdQuote(async (_url, options) => {
      assert.equal(options.redirect, "error");
      throw new TypeError("redirect mode error");
    }),
    /redirect mode error/
  );
});

test("SOL/USD quote rejects wrong pair and invalid prices", async () => {
  await assert.rejects(
    fetchTrustedSolUsdQuote(async () => Response.json({
      data: { base: "BTC", currency: "USD", amount: "205.25" }
    })),
    /unexpected SOL\/USD quote/
  );
  await assert.rejects(
    fetchTrustedSolUsdQuote(async () => Response.json({
      data: { base: "SOL", currency: "USD", amount: "0" }
    })),
    /missing or invalid/
  );
});

test("risk inspection rejects non-canonical mint keys before external requests", async () => {
  for (const invalidMint of ["not-a-mint", "z".repeat(32), "1".repeat(31), "1".repeat(33)]) {
    await assert.rejects(fetchTrustedTokenRisk(invalidMint, async () => {
      throw new Error("network should not be called");
    }), /valid non-SOL output mint/);
  }
});

test("risk inspection pages the complete Alchemy holder census and reconciles supply", async () => {
  const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const firstPage = Array.from({ length: 100 }, (_, i) => ({
    address: publicKey(i + 1),
    mint, owner: "11111111111111111111111111111111", amount: "10"
  }));
  let holderPages = 0;
  let jupiterResponseOverride = null;
  let holderRowsOverride = null;
  let holderErrorsOverride = null;
  let mintAccountDataOverride = null;
  let clock = 1000;
  const originalNow = Date.now;
  Date.now = () => clock;
  const mockFetch = async (url, options = {}) => {
    // Simulate slow upstream requests. Evidence freshness must remain anchored
    // to the start of collection, not be refreshed after these requests finish.
    clock += 1000;
    const value = String(url);
    if (value.includes("dexscreener.com")) return Response.json({ pairs: [{
      chainId: "solana", baseToken: { address: mint }, liquidity: { usd: 50000 },
      volume: { h24: 5000 }, priceUsd: "1", txns: { h24: { sells: 20 } }
    }] });
    if (value.includes("rugcheck.xyz")) return Response.json({ score: 100 });
    if (value.includes("api.jup.ag/swap/v2/build")) {
      assert.equal(options.redirect, "error", "Jupiter build requests must reject redirects");
      assert.equal(options.headers["x-api-key"], "test-jupiter-api-key-123456");
      const params = new URL(value).searchParams;
      assert.equal(params.get("taker"), "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy");
      assert.equal(params.get("slippageBps"), "50");
      assert.equal(params.get("platformFeeBps"), "0");
      assert.equal(params.get("transactionVersion"), "0");
      const amount = params.get("amount");
      return Response.json(jupiterResponseOverride || {
        inputMint: mint,
        outputMint: "So11111111111111111111111111111111111111112",
        inAmount: amount,
        outAmount: "1000000",
        otherAmountThreshold: "990000",
        slippageBps: 50,
        swapMode: "ExactIn",
        routePlan: [{
          swapInfo: {
            ammKey: publicKey(222),
            label: "test-amm",
            inputMint: mint,
            outputMint: "So11111111111111111111111111111111111111112",
            inAmount: amount,
            outAmount: "1000000"
          },
    percent: 100,
    bps: 10000
        }],
        computeBudgetInstructions: [],
        setupInstructions: [],
        swapInstruction: {
          programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
          accounts: [],
          data: "AQID"
        },
        cleanupInstruction: null,
        otherInstructions: [],
        tipInstruction: null,
        addressesByLookupTableAddress: {},
        transactionVersion: 0,
        blockhashWithMetadata: {
          blockhash: Array(32).fill(1),
          lastValidBlockHeight: 100
        },
        // Provider-supplied trust claims must never override the local fail-closed result.
        cpiVerification: true,
        semanticInstructionVerification: true,
        routeVerification: "semantically-verified"
      });
    }
    const request = JSON.parse(options.body);
    if (value.includes("solana-mainnet.g.alchemy.com")) {
      assert.equal(request.method, "getTokenAccounts");
      holderPages++;
      return Response.json({ jsonrpc: "2.0", id: request.id, result: {
        token_accounts: request.params.page === 1 ? (holderRowsOverride || firstPage) : [{
          address: publicKey(101),
          mint, owner: "11111111111111111111111111111112", amount: "1"
        }],
        errors: holderErrorsOverride ?? []
      } });
    }
    if (request.method === "getAccountInfo") {
      assert.equal(request.params[1].commitment, "finalized");
      assert.equal(request.params[1].encoding, "base64",
        "Token-2022 safety must inspect raw account bytes, not incomplete jsonParsed extension metadata");
      // Simulate a Token-2022 mint with a TransferHook TLV extension. A
      // jsonParsed response omitting this extension must not be able to pass
      // the safety check; the raw account length forces the gate closed.
      const mintBytes = Buffer.alloc(171);
      mintBytes[165] = 1; // Token-2022 Mint account type
      mintBytes.writeUInt16LE(14, 166); // TransferHook extension type
      mintBytes.writeUInt16LE(1, 168);
      mintBytes[170] = 1;
      return Response.json({ jsonrpc: "2.0", id: 1, result: {
        context: { slot: 500 },
        value: {
          owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
          data: mintAccountDataOverride ?? [mintBytes.toString("base64"), "base64"]
        }
      } });
    }
    if (request.method === "getTokenSupply") {
      assert.equal(request.params[1].commitment, "finalized");
      return Response.json({ jsonrpc: "2.0", id: 1, result: {
        value: { amount: "1001", decimals: 0 }
      } });
    }
    throw new Error("Unexpected RPC method " + request.method);
  };
  let risk;
  try {
    risk = await fetchTrustedTokenRisk(
      mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"
    );
    jupiterResponseOverride = {
      inputMint: mint,
      outputMint: "So11111111111111111111111111111111111111112",
      inAmount: "3",
      outAmount: "1000000",
      otherAmountThreshold: "990000",
      slippageBps: 50,
      swapMode: "ExactIn",
      routePlan: [{
        swapInfo: {
          ammKey: publicKey(222),
          label: "test-amm",
          inputMint: mint,
          outputMint: "So11111111111111111111111111111111111111112",
          inAmount: "3",
          outAmount: "1000000"
        },
    percent: 100,
    bps: 10000
      }],
      computeBudgetInstructions: [],
      setupInstructions: [],
      swapInstruction: null,
      cleanupInstruction: null,
      otherInstructions: [],
      tipInstruction: null,
      addressesByLookupTableAddress: {},
      transactionVersion: 0,
      blockhashWithMetadata: { blockhash: Array(32).fill(1), lastValidBlockHeight: 100 }
    };
    await assert.rejects(
      fetchTrustedTokenRisk(mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"),
      /Jupiter build swap instruction is malformed/
    );
    jupiterResponseOverride = {
      inputMint: mint,
      outputMint: "So11111111111111111111111111111111111111112",
      inAmount: "3",
      outAmount: "1000000",
      otherAmountThreshold: "990000",
      slippageBps: 50,
      swapMode: "ExactIn",
      routePlan: [{ swapInfo: { label: "malformed-route" }, percent: 100, bps: 10000 }],
      computeBudgetInstructions: [],
      setupInstructions: [],
      swapInstruction: { programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", accounts: [], data: "AQID" },
      cleanupInstruction: null,
      otherInstructions: [],
      tipInstruction: null,
      addressesByLookupTableAddress: {},
      transactionVersion: 0,
      blockhashWithMetadata: { blockhash: Array(32).fill(1), lastValidBlockHeight: 100 }
    };
    await assert.rejects(
      fetchTrustedTokenRisk(mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"),
      /Jupiter build routePlan\[0\] is malformed/
    );
    jupiterResponseOverride = {
      inputMint: mint,
      outputMint: "So11111111111111111111111111111111111111112",
      inAmount: "3",
      outAmount: "1000000",
      otherAmountThreshold: "990000",
      slippageBps: 50,
      swapMode: "ExactIn",
      routePlan: [{
        swapInfo: {
          ammKey: publicKey(222), label: "test-amm",
          inputMint: mint,
          outputMint: "So11111111111111111111111111111111111111112",
          inAmount: "3", outAmount: "1000000"
        },
        percent: 100, bps: 10000
      }],
      computeBudgetInstructions: [],
      setupInstructions: [],
      swapInstruction: {
        programId: "11111111111111111111111111111111",
        accounts: [], data: "AQID"
      },
      cleanupInstruction: null,
      otherInstructions: [],
      tipInstruction: null,
      addressesByLookupTableAddress: {},
      transactionVersion: 0,
      blockhashWithMetadata: { blockhash: Array(32).fill(1), lastValidBlockHeight: 100 }
    };
    await assert.rejects(
      fetchTrustedTokenRisk(mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"),
      /unsupported router program/
    );
  } finally {
    Date.now = originalNow;
  }
  assert.equal(risk.fetchedAt, 1000);
  assert.ok(clock > risk.fetchedAt);
  // Four full evidence fetches run: one valid build envelope and three malformed build regressions.
  // Each must still page both holder-census pages completely.
  assert.equal(holderPages, 8);
  assert.equal(risk.holderSampleOnly, false);
  assert.equal(risk.holderCensusComplete, true);
  assert.equal(risk.holderCensusSnapshotVerified, false);
  assert.equal(risk.holderCensusSnapshotStatus,
    "unverified-provider-pagination-has-no-shared-finalized-context-slot");
  assert.equal(risk.holderCensusSnapshotBlocker,
    "token-2022-holder-layout-and-extension-semantics-not-supported");
  assert.equal(risk.holderAccountCount, 101);
  assert.equal(risk.holderOwnerCount, 2);
  assert.ok(risk.top10OwnerConcentrationPct > 99);
  assert.equal(risk.checks.token2022ExtensionsSafe, false);
  assert.equal(risk.checks.holderConcentrationSafe, false);
  assert.equal(risk.checks.sellRouteAvailable, false);
  assert.equal(risk.sellRoute.provider, "Jupiter Swap API V2 Build");
  assert.equal(risk.sellRoute.requestId, null);
  assert.equal(risk.sellRoute.semanticInstructionVerification, false);
  assert.equal(risk.sellRoute.signatureCount, null);
  assert.equal(risk.sellRoute.walletTokenBalance, undefined);
  assert.equal(risk.sellRoute.routeVerification, "build-envelope-only");
  assert.equal(risk.sellRoute.instructionCount, 1);
  assert.equal(risk.mintAccountContextSlot, 500);
  assert.equal(risk.mintAccountStateScope,
    "latest-finalized-mint-account-observation-not-transaction-slot-history");
  assert.deepEqual(risk.sellRoute.instructionProgramIds, ["JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"]);
  assert.equal(risk.sellRoute.cpiVerification, false);
  assert.equal(risk.passed, false);

  // The RPC account-data tuple is part of the trust boundary: accept only
  // exactly [encodedBytes, "base64"], not truncated, relabeled, or extended tuples.
  const encodedMintFixture = Buffer.alloc(171).toString("base64");
  for (const [label, malformedData] of [
    ["missing encoding label", [encodedMintFixture]],
    ["wrong encoding label", [encodedMintFixture, "jsonParsed"]],
    ["extra tuple element", [encodedMintFixture, "base64", "unexpected"]]
  ]) {
    mintAccountDataOverride = malformedData;
    await assert.rejects(
      fetchTrustedTokenRisk(
        mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"
      ),
      error => {
        assert.match(error.message, /Mint account encoding is unsupported/, label);
        return true;
      }
    );
  }
  mintAccountDataOverride = ["!".repeat(10000), "base64"];
  // Restore the valid Jupiter response before this independent mint-payload case.
  jupiterResponseOverride = null;
  const oversizedMintRisk = await fetchTrustedTokenRisk(
    mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"
  );
  assert.equal(oversizedMintRisk.checks.token2022ExtensionsSafe, false,
    "oversized mint account data must fail closed before base64 decoding");
  assert.equal(oversizedMintRisk.passed, false);
  mintAccountDataOverride = null;

  // Even a low calculated concentration must not pass while the paginated
  // Alchemy census lacks one independently verified finalized snapshot slot.
  jupiterResponseOverride = null;
  holderRowsOverride = Array.from({ length: 100 }, (_, index) => ({
    address: publicKey(index + 1),
    mint,
    owner: publicKey(index + 101),
    amount: "10"
  }));
  const lowConcentrationRisk = await fetchTrustedTokenRisk(
    mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"
  );
  assert.ok(lowConcentrationRisk.top10OwnerConcentrationPct < 50);
  assert.equal(lowConcentrationRisk.holderCensusComplete, true);
  assert.equal(lowConcentrationRisk.holderCensusSnapshotVerified, false);
  assert.equal(lowConcentrationRisk.holderCensusSnapshotStatus,
    "unverified-provider-pagination-has-no-shared-finalized-context-slot");
  assert.equal(lowConcentrationRisk.holderCensusSnapshotBlocker,
    "token-2022-holder-layout-and-extension-semantics-not-supported");
  assert.equal(lowConcentrationRisk.checks.holderConcentrationSafe, false);
  holderRowsOverride = null;

  // Alchemy holder rows are untrusted input: reject malformed addresses/owners,
  // non-canonical decimal forms, and values outside the SPL u64 range.
  jupiterResponseOverride = null;
  const validHolderRow = {
    address: publicKey(102),
    mint,
    owner: "11111111111111111111111111111111",
    amount: "1"
  };
  for (const [label, patch, pattern] of [
    ["account address", { address: "not-a-public-key" }, /incomplete, duplicate, or mismatched/],
    ["owner", { owner: "not-a-public-key" }, /incomplete, duplicate, or mismatched/],
    ["leading-zero amount", { amount: "01" }, /incomplete, duplicate, or mismatched/],
    ["u64 overflow", { amount: "18446744073709551616" }, /incomplete, duplicate, or mismatched/]
  ]) {
    holderRowsOverride = [{ ...validHolderRow, ...patch }];
    await assert.rejects(
      fetchTrustedTokenRisk(
        mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"
      ),
      error => {
        assert.match(error.message, pattern, label);
        return true;
      }
    );
  }
  holderRowsOverride = Array.from({ length: 101 }, (_, index) => ({
    ...validHolderRow,
    address: publicKey((index % 250) + 1)
  }));
  await assert.rejects(
    fetchTrustedTokenRisk(
      mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"
    ),
    /Alchemy holder page has an invalid response shape/
  );
  holderRowsOverride = null;
  holderErrorsOverride = { indexing: "partial" };
  await assert.rejects(
    fetchTrustedTokenRisk(
      mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"
    ),
    /invalid or non-empty indexing errors/
  );
  holderErrorsOverride = null;
});

 
test("v0 transaction with address lookup tables remains structurally parsed but semantically untrusted", () => {
  const signer = decodeBase58(BOT_WALLET);
  const message = Uint8Array.from([
    0x80, // versioned message, version 0
    1, 0, 1, // one required signer, writable signer, one readonly unsigned account
    2, // two static account keys
    ...signer,
    ...new Array(32).fill(17),
    ...new Array(32).fill(0), // recent blockhash
    1, // one compiled instruction
    1, // program id index (static key 1)
    1, 2, // one account index (first ALT-loaded writable key)
    0, // empty instruction data
    1, // one address lookup table
    ...new Array(32).fill(42), // lookup table account address
    1, 3, // one writable lookup index
    1, 4 // one readonly lookup index
  ]);
  const transaction = Buffer.from(Uint8Array.from([
    1, ...new Array(64).fill(0), ...message
  ])).toString("base64");

  const parsed = validateUnsignedJupiterTransaction(transaction, BOT_WALLET);
  assert.equal(parsed.messageVersion, 0);
  assert.equal(parsed.addressLookupCount, 1);
  assert.equal(parsed.instructionCount, 1);
  assert.equal(parsed.semanticInstructionVerification, false);
});


test("v0 instruction account indexes may reference loaded ALT keys", () => {
  const signer = decodeBase58(BOT_WALLET);
  const message = Uint8Array.from([
    0x80, 1, 0, 1,
    2, ...signer, ...new Array(32).fill(17),
    ...new Array(32).fill(0),
    1, 1, 1, 2, 0,
    1, ...new Array(32).fill(42),
    1, 3,
    1, 4
  ]);
  const transaction = Buffer.from(Uint8Array.from([
    1, ...new Array(64).fill(0), ...message
  ])).toString("base64");
  const parsed = validateUnsignedJupiterTransaction(transaction, BOT_WALLET);
  assert.equal(parsed.messageVersion, 0);
  assert.equal(parsed.addressLookupCount, 1);
  assert.equal(parsed.semanticInstructionVerification, false);
});

test("truncated v0 address lookup readonly indexes are rejected", () => {
  const signer = decodeBase58(BOT_WALLET);
  const message = Uint8Array.from([
    0x80, 1, 0, 1,
    2, ...signer, ...new Array(32).fill(17),
    ...new Array(32).fill(0),
    1, 1, 1, 0, 0,
    1, ...new Array(32).fill(42),
    1, 3,
    1, 4
  ]);
  const transaction = Buffer.from(Uint8Array.from([
    1, ...new Array(64).fill(0), ...message
  ])).toString("base64");
  const malformedBytes = Buffer.from(transaction, "base64");
  // The penultimate byte is the readonly lookup index count; claim two indexes
  // while supplying only one so the base64 encoding remains canonical.
  malformedBytes[malformedBytes.length - 2] = 2;
  const malformed = malformedBytes.toString("base64");

  assert.throws(
    () => validateUnsignedJupiterTransaction(malformed, BOT_WALLET),
    /Jupiter readonly lookup indexes are truncated/
  );
});


test("truncated v0 address lookup writable indexes are rejected", () => {
  const signer = decodeBase58(BOT_WALLET);
  const message = Uint8Array.from([
    0x80, 1, 0, 1,
    2, ...signer, ...new Array(32).fill(17),
    ...new Array(32).fill(0),
    1, 1, 1, 0, 0,
    1, ...new Array(32).fill(42),
    2, 3
  ]);
  const transaction = Buffer.from(Uint8Array.from([
    1, ...new Array(64).fill(0), ...message
  ])).toString("base64");

  assert.throws(
    () => validateUnsignedJupiterTransaction(transaction, BOT_WALLET),
    /Jupiter writable lookup indexes are truncated/
  );
});


test("Jupiter transaction requiring an additional signer is rejected", () => {
  const original = Buffer.from(validUnsignedTransaction(), "base64");
  const message = Buffer.from(original.subarray(65));
  // Add a second all-zero signature and declare both static keys as signers.
  message[0] = 2; // required signatures
  message[2] = 0; // no readonly unsigned signer accounts
  const transaction = Buffer.concat([
    Buffer.from([2]),
    Buffer.alloc(128),
    message
  ]);
  assert.throws(
    () => validateUnsignedJupiterTransaction(transaction.toString("base64"), BOT_WALLET),
    /signer header is inconsistent/
  );
});


test("settlement proof requires finalized status and exact owner-scoped balance deltas", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(7));
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const computeBudgetInstructionData = [
    encodeBase58(Buffer.from([2, 0xc0, 0xd6, 0x12, 0])), // SetComputeUnitLimit: 1,234,624
    encodeBase58(Buffer.from([3, 0xa8, 0x61, 0, 0, 0, 0, 0, 0])), // SetComputeUnitPrice: 25,000 micro-lamports/CU
    encodeBase58(Buffer.from([4, 0, 0, 16, 0])), // SetLoadedAccountsDataSizeLimit: 1 MiB
    encodeBase58(Buffer.from([1, 0, 0, 1, 0])) // RequestHeapFrame: 65,536 bytes
  ];
  let includeTopLevelComputeBudget = false;
  let finalizedTransactionVersion = 0;
  let finalizedTransactionConfigOverride = null;
  let omitFinalizedTransactionConfig = false;
  let addV1AddressLookup = false;
  let includeV1Precompile = false;
  let transactionRequestConfig;
  let innerStackHeights = [2, 3];
  let innerProgramAccountIndexes = [2, 2];
  let closeAccountCpiFixture = false;
  let closeAccountToken2022Fixture = false;
  let closeAccountMultisigFixture = false;
  let omitInnerStackHeights = false;
  let addUntracedJupiterInstruction = false;
  let addOtherInnerGroup = false;
  let reverseInnerGroups = false;
  let malformedOuterInstruction = false;
  let nativeBalanceOverride;
  let feeOverride;
  let computeUnitsConsumedOverride = null;
  let innerDataOverride;
  let innerAccountIndexesOverride;
  let checkedTransferFixture = false;
  let wrongCheckedMintFixture = false;
  let duplicateCheckedDestinationPre = false;
  let wrongCheckedDestinationProgram = false;
  let checkedDestinationDecimalsMismatch = false;
  let checkedTransferBalanceMismatch = false;
  let checkedInstructionDecimalsMismatch = false;
  let malformedSignerHeader = false;
  let omitFinalizedSignerHeader = false;
  let finalizedSignerHeaderOverride = null;
  let additionalRequiredSigner = false;
  const secondSigner = encodeBase58(new Uint8Array(32).fill(31));
  let signatureStatusSlotOverride = 123;
  let finalizedRecentBlockhashOverride = null;
  const fetchImpl = async (_url, options) => {
    assert.equal(options.redirect, "error", "finalized settlement RPC must reject redirects");
    const { method, params } = JSON.parse(options.body);
    if (method === "getTransaction") transactionRequestConfig = params[1];
    const result = method === "getSignatureStatuses"
      ? { value: [{ err: null, confirmationStatus: "finalized", ...(signatureStatusSlotOverride === null ? {} : { slot: signatureStatusSlotOverride }) }] }
      : {
          slot: 123,
          version: finalizedTransactionVersion,
          transaction: {
            signatures: additionalRequiredSigner
              ? [signature, encodeBase58(new Uint8Array(64).fill(8))]
              : [signature],
            message: {
              recentBlockhash: finalizedRecentBlockhashOverride ??
                encodeBase58(new Uint8Array(32).fill(42)),
              accountKeys: finalizedTransactionVersion === 1
                ? [BOT_WALLET, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
                    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
                    "So11111111111111111111111111111111111111112", outputMint,
                    ...(includeV1Precompile ? [PRECOMPILE_ED25519] : [])]
                : (additionalRequiredSigner
                  ? [BOT_WALLET, secondSigner, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"]
                  : [BOT_WALLET, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"]),
              ...(finalizedTransactionVersion === 1 && !omitFinalizedTransactionConfig
                ? { transactionConfig: finalizedTransactionConfigOverride ?? {
                    priorityFee: 2500, computeUnitLimit: 20000,
                    loadedAccountsDataSizeLimit: 4 * 1024 * 1024, heapSize: null
                  } }
                : {}),
              ...(omitFinalizedSignerHeader ? {} : { header: finalizedSignerHeaderOverride ?? { numRequiredSignatures: malformedSignerHeader ? 2 : 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: finalizedTransactionVersion === 1 ? (includeV1Precompile ? 5 : 4) : 1 } }),
              addressTableLookups: finalizedTransactionVersion === 1
                ? (addV1AddressLookup ? [{
                    accountKey: "AddressLookupTab1e1111111111111111111111111",
                    writableIndexes: [], readonlyIndexes: [0]
                  }] : [])
                : [{
                accountKey: "AddressLookupTab1e1111111111111111111111111",
                writableIndexes: [],
                readonlyIndexes: checkedTransferFixture ? [0, 1, 2, 3, 4] : (includeTopLevelComputeBudget ? [0, 1, 2] : (closeAccountCpiFixture ? (closeAccountMultisigFixture ? [0, 1, 2, 3] : [0, 1, 2]) : [0, 1]))
              }],
              instructions: [
                ...(includeTopLevelComputeBudget ? computeBudgetInstructionData.map(data => ({ programIdIndex: 4, accounts: [], data })) : []),
                { programIdIndex: malformedOuterInstruction ? 99 : (additionalRequiredSigner ? 2 : 1), accounts: [0], data: makeFinalizedJupiterRouteData() },
                ...(addUntracedJupiterInstruction
                  ? [{ programIdIndex: 1, accounts: [0], data: makeFinalizedJupiterRouteData() }]
                  : []),
                ...(addOtherInnerGroup
                  ? [{ programIdIndex: 2, accounts: [0], data: "11111111" }]
                  : []),
                ...(finalizedTransactionVersion === 1 && includeV1Precompile
                  ? [{ programIdIndex: 5, accounts: [],
                      data: encodeBase58(Uint8Array.from([1, 0, ...new Array(14).fill(0)])) }]
                  : [])
              ]
            }
          },
          meta: {
            err: null,
            fee: feeOverride ?? 5000,
            ...(computeUnitsConsumedOverride === null ? {} : { computeUnitsConsumed: computeUnitsConsumedOverride }),
            preBalances: nativeBalanceOverride?.pre ?? [
              ...(checkedTransferFixture ? [100_000_000, 0, 0, 0, 0, 0, 0]
                : finalizedTransactionVersion === 1 ? [100_000_000, 0, 0, 0, 0, ...(includeV1Precompile ? [0] : [])]
                : includeTopLevelComputeBudget || additionalRequiredSigner ? [100_000_000, 0, 0, 0, 0]
                : [100_000_000, 0, 0, 0]),
              ...(closeAccountCpiFixture ? [2_039_280, ...(closeAccountMultisigFixture ? [0] : [])] : [])
            ],
            postBalances: nativeBalanceOverride?.post ?? [
              ...(checkedTransferFixture ? [89_995_000, 0, 0, 0, 0, 0, 0]
                : finalizedTransactionVersion === 1 ? [89_992_500, 0, 0, 0, 0, ...(includeV1Precompile ? [0] : [])]
                : includeTopLevelComputeBudget || additionalRequiredSigner ? [89_995_000, 0, 0, 0, 0]
                : closeAccountCpiFixture ? [92_034_280, 0, 0, 0] : [89_995_000, 0, 0, 0]),
              ...(closeAccountCpiFixture ? [0, ...(closeAccountMultisigFixture ? [0] : [])] : [])
            ],
            loadedAddresses: finalizedTransactionVersion === 1 ? { writable: [], readonly: [] } : {
              writable: [],
              readonly: [
                closeAccountToken2022Fixture
                  ? "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
                  : "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
                checkedTransferFixture ? (wrongCheckedMintFixture ? encodeBase58(new Uint8Array(32).fill(24)) : "So11111111111111111111111111111111111111112") : encodeBase58(new Uint8Array(32).fill(20)),
                ...(checkedTransferFixture ? [encodeBase58(new Uint8Array(32).fill(21)), encodeBase58(new Uint8Array(32).fill(22)), encodeBase58(new Uint8Array(32).fill(23))] : []),
                ...(includeTopLevelComputeBudget ? ["ComputeBudget111111111111111111111111111111"] : []),
                ...(closeAccountCpiFixture ? [encodeBase58(new Uint8Array(32).fill(27)), ...(closeAccountMultisigFixture ? [encodeBase58(new Uint8Array(32).fill(28))] : [])] : [])
              ]
            },
            innerInstructions: [
              { index: includeTopLevelComputeBudget ? computeBudgetInstructionData.length : 0, instructions: innerStackHeights.map((stackHeight, index) => ({
                programIdIndex: innerProgramAccountIndexes[index] ?? innerProgramAccountIndexes[0],
                // Close the dedicated token-account key at index 4, refund to the
                // fee payer at index 0, and use the wallet as close authority.
                accounts: closeAccountCpiFixture && index === 2
                  ? [4, 0, 0, ...(closeAccountMultisigFixture ? [5] : [])]
                  : (innerAccountIndexesOverride ?? [0]),
                data: closeAccountCpiFixture && index === 2
                  ? encodeBase58(Uint8Array.from([9]))
                  : (innerDataOverride ?? makeFinalizedJupiterRouteData()),
                ...(omitInnerStackHeights ? {} : { stackHeight })
              })) },
              ...(addOtherInnerGroup ? [{
                index: 1,
                instructions: [{ programIdIndex: 2, accounts: [0], data: "", stackHeight: 2 }]
              }] : [])
            ].sort((left, right) => reverseInnerGroups
              ? right.index - left.index
              : left.index - right.index),
            preTokenBalances: checkedTransferFixture ? [
              { accountIndex: 4, mint: "So11111111111111111111111111111111111111112", programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 9 } },
              { accountIndex: 5, mint: "So11111111111111111111111111111111111111112", programId: wrongCheckedDestinationProgram ? encodeBase58(new Uint8Array(32).fill(26)) : "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: encodeBase58(new Uint8Array(32).fill(25)), uiTokenAmount: { amount: "0", decimals: 9 } },
              ...(duplicateCheckedDestinationPre ? [{ accountIndex: 5, mint: "So11111111111111111111111111111111111111112", programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: encodeBase58(new Uint8Array(32).fill(25)), uiTokenAmount: { amount: "0", decimals: 9 } }] : []),
              { accountIndex: 6, mint: outputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "0", decimals: 6 } }
            ] : [{
              accountIndex: finalizedTransactionVersion === 1 ? 3 : (additionalRequiredSigner ? 3 : 2),
              mint: "So11111111111111111111111111111111111111112", programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
              owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 9 }
            }],
            postTokenBalances: checkedTransferFixture ? [
              { accountIndex: 4, mint: "So11111111111111111111111111111111111111112", programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "0", decimals: 9 } },
              { accountIndex: 5, mint: "So11111111111111111111111111111111111111112", programId: wrongCheckedDestinationProgram ? encodeBase58(new Uint8Array(32).fill(26)) : "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: encodeBase58(new Uint8Array(32).fill(25)), uiTokenAmount: { amount: checkedTransferBalanceMismatch ? "9999999" : "10000000", decimals: checkedDestinationDecimalsMismatch ? 8 : 9 } },
              { accountIndex: 6, mint: outputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "12345", decimals: 6 } }
            ] : [
              {
                accountIndex: finalizedTransactionVersion === 1 ? 3 : (additionalRequiredSigner ? 3 : 2),
                mint: "So11111111111111111111111111111111111111112", programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
                owner: BOT_WALLET, uiTokenAmount: { amount: "0", decimals: 9 }
              },
              {
                accountIndex: finalizedTransactionVersion === 1 ? 4 : (additionalRequiredSigner ? 4 : 3), mint: outputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET,
                uiTokenAmount: { amount: "12345", decimals: 6 }
              }
            ]
          }
        };
    return new Response(JSON.stringify({
      jsonrpc: "2.0", id: 1, result
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const proof = await verifyFinalizedJupiterSettlement({
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint,
    inputAmount: "10000000",
    outputAmount: "12345"
  }, fetchImpl);
  assert.equal(proof.verified, true);
  assert.equal(proof.confirmationStatus, "finalized");
  assert.equal(proof.slot, 123);
  assert.equal(proof.tokenBalanceEvidenceScope, "rpc-ui-token-amount-owner-scoped-base-units-only");
  assert.equal(proof.token2022WithheldTransferFeesVerified, false);
  signatureStatusSlotOverride = null;
  await assert.rejects(
    verifyFinalizedJupiterSettlement({
      signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
      inputAmount: "10000000", outputAmount: "12345"
    }, fetchImpl),
    /signature status slot is missing or malformed/
  );
  signatureStatusSlotOverride = 124;
  await assert.rejects(
    verifyFinalizedJupiterSettlement({
      signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
      inputAmount: "10000000", outputAmount: "12345"
    }, fetchImpl),
    /signature status slot does not match the fetched transaction slot/
  );
  signatureStatusSlotOverride = 123;
  assert.deepEqual(proof.cpiTrace.programIds, ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"]);
  assert.deepEqual(proof.cpiTrace.programInvocations, [
    {
      index: 0,
      outerInstructionIndex: 0,
      programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
      stackHeight: 2
    },
    {
      index: 1,
      outerInstructionIndex: 0,
      programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      parentProgramId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      stackHeight: 3
    }
  ]);
  assert.equal(proof.cpiTrace.cpiProgramIdsVerified, false);
  assert.equal(proof.cpiTrace.outerInstructions.length, 1);
  assert.equal(proof.cpiTrace.outerInstructions[0].programId, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
  assert.deepEqual(proof.cpiTrace.outerInstructions[0].accountPubkeys, [BOT_WALLET]);
  assert.equal(proof.cpiTrace.outerInstructions[0].dataBase58, makeFinalizedJupiterRouteData());
  includeTopLevelComputeBudget = true;
  const computeBudgetTransactionProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.equal(computeBudgetTransactionProof.cpiTrace.outerInstructions.length, 5);
  assert.equal(computeBudgetTransactionProof.cpiTrace.outerInstructions[4].programId, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
  assert.deepEqual(computeBudgetTransactionProof.cpiTrace.computeBudgetObservations, [
    { scope: "outer", outerInstructionIndex: 0, programId: "ComputeBudget111111111111111111111111111111", instruction: "SetComputeUnitLimit", computeUnitLimit: 1_234_624, configurationValueValid: true, duplicateTopLevelSetting: false, effectiveTransactionConfigCandidate: true },
    { scope: "outer", outerInstructionIndex: 1, programId: "ComputeBudget111111111111111111111111111111", instruction: "SetComputeUnitPrice", microLamportsPerComputeUnit: "25000", configurationValueValid: true, duplicateTopLevelSetting: false, effectiveTransactionConfigCandidate: true },
    { scope: "outer", outerInstructionIndex: 2, programId: "ComputeBudget111111111111111111111111111111", instruction: "SetLoadedAccountsDataSizeLimit", loadedAccountsDataSizeLimit: 1_048_576, configurationValueValid: true, duplicateTopLevelSetting: false, effectiveTransactionConfigCandidate: true },
    { scope: "outer", outerInstructionIndex: 3, programId: "ComputeBudget111111111111111111111111111111", instruction: "RequestHeapFrame", heapFrameBytes: 65_536, configurationValueValid: true, duplicateTopLevelSetting: false, effectiveTransactionConfigCandidate: true }
  ]);
  assert.equal(computeBudgetTransactionProof.cpiTrace.computeBudgetObservationsComplete, false);
  assert.equal(computeBudgetTransactionProof.computeBudgetConfigurationVerified, true,
    "explicit unique limit, price, loaded-data and heap settings reconstruct the legacy/v0 budget");
  assert.equal(computeBudgetTransactionProof.priorityFeeLamports, "30866");
  assert.equal(computeBudgetTransactionProof.priorityFeeSource, "legacy-v0-compute-budget");
  assert.equal(computeBudgetTransactionProof.priorityFeeVerified, false,
    "the reported total fee is too small to cover the computed priority fee and base fee");
  feeOverride = 35866;
  const verifiedLegacyPriorityFeeProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.equal(verifiedLegacyPriorityFeeProof.priorityFeeLamports, "30866");
  assert.equal(verifiedLegacyPriorityFeeProof.priorityFeeSource, "legacy-v0-compute-budget");
  assert.equal(verifiedLegacyPriorityFeeProof.baseFeeLamports, "5000");
  assert.equal(verifiedLegacyPriorityFeeProof.priorityFeeVerified, true);
  assert.equal(verifiedLegacyPriorityFeeProof.feeBreakdownVerified, true);
  assert.equal(verifiedLegacyPriorityFeeProof.baseFeeRateVerified, false,
    "the exact fee residual is known without asserting a historical signature rate");

  // Runtime accepts u32 CU/data-size requests and clamps the effective limits.
  const originalLimitInstruction = computeBudgetInstructionData[0];
  const originalLoadedLimitInstruction = computeBudgetInstructionData[2];
  computeBudgetInstructionData[0] = encodeBase58(Buffer.from([2, 0xff, 0xff, 0xff, 0xff]));
  computeBudgetInstructionData[2] = encodeBase58(Buffer.from([4, 0xff, 0xff, 0xff, 0xff]));
  feeOverride = 40000;
  const clampedLegacyBudgetProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.equal(clampedLegacyBudgetProof.computeBudgetConfigurationVerified, true,
    "u32::MAX limit requests are valid and clamped by the runtime");
  assert.equal(clampedLegacyBudgetProof.priorityFeeLamports, "35000",
    "priority fee uses the 1.4M effective CU cap, not the unbounded requested u32");
  assert.equal(clampedLegacyBudgetProof.baseFeeLamports, "5000");
  assert.equal(clampedLegacyBudgetProof.priorityFeeVerified, true);
  assert.equal(clampedLegacyBudgetProof.feeBreakdownVerified, true);
  assert.equal(clampedLegacyBudgetProof.baseFeeRateVerified, false);
  computeBudgetInstructionData[0] = originalLimitInstruction;
  computeBudgetInstructionData[2] = originalLoadedLimitInstruction;

  // Without an explicit CU limit, the default depends on builtin migration
  // status at the transaction slot; this RPC proof has no trusted feature-set
  // snapshot, so a nonzero CU price cannot be converted into a fee estimate.
  const omittedLimitInstruction = computeBudgetInstructionData.shift();
  feeOverride = 35866;
  const missingDefaultLimitProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.equal(missingDefaultLimitProof.computeBudgetConfigurationVerified, false);
  assert.equal(missingDefaultLimitProof.priorityFeeLamports, null);
  assert.equal(missingDefaultLimitProof.priorityFeeVerified, false,
    "do not infer the default CU limit from consumed units or program IDs alone");
  assert.equal(missingDefaultLimitProof.feeBreakdownVerified, false);
  const omittedPriceInstruction = computeBudgetInstructionData.shift();
  feeOverride = 5000;
  const missingLimitZeroPriceProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.equal(missingLimitZeroPriceProof.computeBudgetConfigurationVerified, false,
    "default resource limit remains unresolved without runtime builtin-migration evidence");
  assert.equal(missingLimitZeroPriceProof.priorityFeeLamports, "0",
    "the protocol's absent CU-price default is zero independent of the CU limit");
  assert.equal(missingLimitZeroPriceProof.baseFeeLamports, "5000");
  assert.equal(missingLimitZeroPriceProof.priorityFeeVerified, true);
  assert.equal(missingLimitZeroPriceProof.feeBreakdownVerified, true);
  assert.equal(missingLimitZeroPriceProof.baseFeeRateVerified, false);
  computeBudgetInstructionData.unshift(omittedPriceInstruction, omittedLimitInstruction);
  feeOverride = null;
  finalizedTransactionVersion = 1;
  includeTopLevelComputeBudget = false;
  feeOverride = 7500;
  const versionOneComputeBudgetProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.equal(versionOneComputeBudgetProof.cpiTrace.computeBudgetTransactionVersion, 1);
  assert.equal(versionOneComputeBudgetProof.cpiTrace.computeBudgetObservations.length, 0,
    "v1 transactions use message config and do not use Compute Budget instructions");
  assert.equal(versionOneComputeBudgetProof.computeBudgetConfigurationVerified, true);
  assert.equal(versionOneComputeBudgetProof.priorityFeeLamports, "2500");
  assert.equal(versionOneComputeBudgetProof.priorityFeeSource, "v1-message-config");
  assert.equal(versionOneComputeBudgetProof.nativeCostEvidence.computeUnitLimit, 20000);
  assert.equal(versionOneComputeBudgetProof.nativeCostEvidence.computeUnitPriceMicroLamports, null,
    "V1 absolute lamport priority fee must not be converted into a CU price");
  assert.equal(versionOneComputeBudgetProof.nativeCostEvidence.priorityFeeLamports, "2500");
  assert.equal(versionOneComputeBudgetProof.baseFeeLamports, "5000");
  assert.equal(versionOneComputeBudgetProof.baseFeeSignatureCount, 1);
  assert.equal(versionOneComputeBudgetProof.precompileSignatureCount, 0);
  assert.equal(versionOneComputeBudgetProof.priorityFeeVerified, true);
  assert.equal(versionOneComputeBudgetProof.feeBreakdownVerified, true);
  assert.equal(versionOneComputeBudgetProof.baseFeeRateVerified, false);
  includeV1Precompile = true;
  feeOverride = 12500;
  const v1PrecompileFeeProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.equal(v1PrecompileFeeProof.precompileSignatureCount, 1);
  assert.equal(v1PrecompileFeeProof.baseFeeLamports, "10000");
  assert.equal(v1PrecompileFeeProof.baseFeeSignatureCount, 2);
  assert.equal(v1PrecompileFeeProof.priorityFeeLamports, "2500");
  assert.equal(v1PrecompileFeeProof.priorityFeeVerified, true);
  assert.equal(v1PrecompileFeeProof.feeBreakdownVerified, true);
  assert.equal(v1PrecompileFeeProof.baseFeeRateVerified, false,
    "the exact residual is reported without claiming the historical per-signature rate");
  feeOverride = 12499;
  const underpaidPrecompileFeeProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.equal(underpaidPrecompileFeeProof.precompileSignatureCount, 1);
  assert.equal(underpaidPrecompileFeeProof.baseFeeLamports, "9999");
  assert.equal(underpaidPrecompileFeeProof.baseFeeSignatureCount, 2);
  assert.equal(underpaidPrecompileFeeProof.priorityFeeVerified, true);
  assert.equal(underpaidPrecompileFeeProof.feeBreakdownVerified, true);
  assert.equal(underpaidPrecompileFeeProof.baseFeeRateVerified, false,
    "the lower exact residual is observed; historical rate compliance remains unverified");
  includeV1Precompile = false;
  feeOverride = 7500;
  assert.equal(versionOneComputeBudgetProof.feeBreakdownVerified, true);
  addV1AddressLookup = true;
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /V1 transaction must not use address lookup tables/);
  addV1AddressLookup = false;
  omitFinalizedTransactionConfig = true;
  const missingV1ConfigProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.equal(missingV1ConfigProof.computeBudgetConfigurationVerified, false);
  assert.equal(missingV1ConfigProof.priorityFeeLamports, null);
  assert.equal(missingV1ConfigProof.priorityFeeVerified, false,
    "missing v1 transactionConfig must fail closed");
  omitFinalizedTransactionConfig = false;
  finalizedTransactionConfigOverride = {
    priorityFee: "2500", computeUnitLimit: 20000,
    loadedAccountsDataSizeLimit: 4 * 1024 * 1024, heapSize: null
  };
  feeOverride = 7499;
  const underfundedFeeProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.equal(underfundedFeeProof.computeBudgetConfigurationVerified, true);
  assert.equal(underfundedFeeProof.priorityFeeLamports, "2500");
  assert.equal(underfundedFeeProof.baseFeeLamports, "4999");
  assert.equal(underfundedFeeProof.priorityFeeVerified, true);
  assert.equal(underfundedFeeProof.feeBreakdownVerified, true);
  assert.equal(underfundedFeeProof.baseFeeRateVerified, false,
    "the RPC-reported total and priority fee give an exact residual, not a historical-rate assertion");
  finalizedTransactionConfigOverride = {
    priorityFee: null, computeUnitLimit: 20000,
    loadedAccountsDataSizeLimit: 4 * 1024 * 1024, heapSize: null
  };
  feeOverride = 5000;
  const zeroPriorityFeeProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.equal(zeroPriorityFeeProof.computeBudgetConfigurationVerified, true);
  assert.equal(zeroPriorityFeeProof.priorityFeeLamports, "0");
  assert.equal(zeroPriorityFeeProof.baseFeeLamports, "5000");
  assert.equal(zeroPriorityFeeProof.priorityFeeVerified, true);
  assert.equal(zeroPriorityFeeProof.feeBreakdownVerified, true);
  assert.equal(zeroPriorityFeeProof.baseFeeRateVerified, false);
  finalizedTransactionConfigOverride = null;
  feeOverride = null;
  finalizedTransactionVersion = 0;
  includeTopLevelComputeBudget = false;
  assert.equal(proof.cpiTrace.innerInstructions.length, 2);
  assert.equal(proof.cpiTrace.innerInstructions[0].programId, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
  assert.equal(proof.cpiTrace.innerInstructions[0].parentProgramId, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
  assert.deepEqual(proof.cpiTrace.innerInstructions[0].accountPubkeys, [BOT_WALLET]);
  assert.equal(proof.cpiTrace.innerInstructions[0].dataBase58, makeFinalizedJupiterRouteData());
  assert.equal(proof.cpiTrace.accountPrivilegeEvidenceScope,
    "transaction-message-signer-and-writable-ceilings-only-not-effective-cpi-privileges");
  assert.deepEqual(proof.cpiTrace.transactionAccountPrivilegeCeilings[0], {
    accountIndex: 0,
    pubkey: BOT_WALLET,
    transactionSignerCeiling: true,
    transactionWritableCeiling: true,
    source: "static-message-header"
  });
  assert.deepEqual(proof.cpiTrace.transactionAccountPrivilegeCeilings[1], {
    accountIndex: 1,
    pubkey: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
    transactionSignerCeiling: false,
    transactionWritableCeiling: false,
    source: "static-message-header"
  });
  assert.deepEqual(proof.cpiTrace.transactionAccountPrivilegeCeilings[2], {
    accountIndex: 2,
    pubkey: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    transactionSignerCeiling: false,
    transactionWritableCeiling: false,
    source: "lookup-readonly"
  });
  assert.deepEqual(proof.cpiTrace.innerInstructions[0].transactionAccountPrivilegeCeilings,
    [proof.cpiTrace.transactionAccountPrivilegeCeilings[0]]);
  assert.ok(proof.cpiTrace.evidenceDataBytes > 0);
  assert.ok(Object.isFrozen(proof.cpiTrace.outerInstructions));
  assert.ok(Object.isFrozen(proof.cpiTrace.innerInstructions));
  assert.ok(proof.cpiTrace.innerInstructions.every(Object.isFrozen));
  assert.equal(proof.cpiTrace.dexProgramIdentityVerified, false);
  assert.equal(proof.cpiTrace.semanticInstructionVerification, false);
  assert.ok(Object.isFrozen(proof.cpiTrace.semanticInstructionBlockers));
  for (const blocker of [
    "program-binary-identity-not-verified",
    "account-privileges-and-authority-not-verified",
    "token-account-roles-and-authority-not-verified",
    "effective-cpi-privileges-not-exposed-by-finalized-rpc",
    "transaction-slot-account-state-not-verified",
    "pool-ownership-and-vault-mint-relationships-not-verified",
    "complete-native-and-token-value-flow-not-verified",
    "token-2022-extension-lifecycle-not-verified",
    "cpi-trace-provider-authenticity-not-independently-verified",
    "instruction-semantic-decoder-incomplete"
  ]) {
    assert.ok(proof.cpiTrace.semanticInstructionBlockers.includes(blocker), blocker);
  }
  assert.equal(proof.cpiTrace.token2022ExtensionInstructionCoverageComplete, false);
  assert.equal(proof.cpiTrace.token2022ExtensionAccountBalancesVerified, false);
  assert.equal(proof.cpiTrace.token2022WithheldFeeLifecycleVerified, false);
  assert.equal(proof.cpiTrace.confidentialTransferSemanticsVerified, false);
  assert.equal(proof.cpiTrace.interestBearingUiAmountsVerified, false);
  innerDataOverride = encodeBase58(Uint8Array.from([12, 0x87, 0xd6, 0x12, 0, 0, 0, 0, 0, 6]));
  const decodedTransferProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.deepEqual(decodedTransferProof.cpiTrace.innerInstructions[0].decoded, {
    decoder: "spl-token-transfer-checked-v1", instruction: "TransferChecked",
    amountRaw: "1234567", decimals: 6,
    accountLayout: { observedAccountCount: 1, minimumAccountCount: 4, minimumSatisfied: false },
    tokenAccountBalanceEvidence: [{ position: 0, pubkey: BOT_WALLET, accountIndex: 0, preTokenBalanceRecordState: "absent", postTokenBalanceRecordState: "absent", lifecycleObservation: "no-record-on-either-side", preTokenBalances: [], postTokenBalances: [], mintMatchesInstruction: null, decimalsMatchInstruction: false, balanceDeltaRaw: null, balanceDeltaAvailable: false }],
    semanticVerification: false
  });
  assert.equal(decodedTransferProof.cpiTrace.semanticInstructionVerification, false);
  innerAccountIndexesOverride = [2, 3, 3, 0];
  const correlatedTokenAccountsProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.deepEqual(correlatedTokenAccountsProof.cpiTrace.innerInstructions[0].decoded.tokenAccountBalanceEvidence, [
    {
      position: 0, pubkey: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", accountIndex: 2,
      preTokenBalanceRecordState: "single", postTokenBalanceRecordState: "single", lifecycleObservation: "record-on-both-sides",
      preTokenBalances: [{
        accountIndex: 2, mint: "So11111111111111111111111111111111111111112",
        owner: BOT_WALLET, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
        amount: "10000000", decimals: 9
      }],
      postTokenBalances: [{
        accountIndex: 2, mint: "So11111111111111111111111111111111111111112",
        owner: BOT_WALLET, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
        amount: "0", decimals: 9
      }],
      mintMatchesInstruction: false, decimalsMatchInstruction: false, balanceDeltaRaw: null, balanceDeltaAvailable: false
    },
    {
      position: 1, pubkey: encodeBase58(new Uint8Array(32).fill(20)), accountIndex: 3,
      preTokenBalanceRecordState: "absent", postTokenBalanceRecordState: "single", lifecycleObservation: "post-only-record-observed",
      preTokenBalances: [],
      postTokenBalances: [{
        accountIndex: 3, mint: outputMint, owner: BOT_WALLET,
        programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
        amount: "12345", decimals: 6
      }],
      mintMatchesInstruction: false, decimalsMatchInstruction: false, balanceDeltaRaw: null, balanceDeltaAvailable: false
    }
  ]);
  assert.equal(correlatedTokenAccountsProof.cpiTrace.semanticInstructionVerification, false);

  // A separate valid-layout TransferChecked fixture: source, mint, destination,
  // and authority occupy their documented account positions. This remains
  // balance/mint observation only; it does not prove authority or semantics.
  checkedTransferFixture = true;
  innerAccountIndexesOverride = [4, 3, 5, 0];
  innerDataOverride = encodeBase58(Uint8Array.from([12, 0x80, 0x96, 0x98, 0, 0, 0, 0, 0, checkedInstructionDecimalsMismatch ? 8 : 9]));
  const validCheckedTransferProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  const checkedTransfer = validCheckedTransferProof.cpiTrace.innerInstructions[0].decoded;
  assert.equal(checkedTransfer.instruction, "TransferChecked");
  const checkedTransferRoles = validCheckedTransferProof.cpiTrace.innerInstructions[0].observedTokenAccountRoles;
  assert.deepEqual(checkedTransferRoles.map(row => row.candidateRole), [
    "source-token-account", "mint-account", "destination-token-account", "authority"
  ]);
  assert.equal(checkedTransferRoles[0].tokenBalanceMetadataObservation.ownerStableAcrossSnapshotsObserved, true);
  assert.equal(checkedTransferRoles[0].tokenBalanceMetadataObservation.mintStableAcrossSnapshotsObserved, true);
  assert.equal(checkedTransferRoles[0].tokenBalanceMetadataObservation.balanceDeltaRaw, "-10000000");
  assert.equal(checkedTransferRoles[2].tokenBalanceMetadataObservation.balanceDeltaRaw, "10000000");
  assert.equal(checkedTransferRoles[3].tokenBalanceMetadataObservation, null);
  assert.equal(checkedTransferRoles[0].accountOwnerVerified, false);
  assert.equal(checkedTransferRoles[0].authorityVerified, false);
  assert.ok(Object.isFrozen(checkedTransferRoles));
  assert.ok(checkedTransferRoles.every(Object.isFrozen));
  assert.equal(checkedTransfer.amountRaw, "10000000");
  assert.equal(checkedTransfer.decimals, 9);
  assert.deepEqual(checkedTransfer.accountLayout, {
    observedAccountCount: 4, minimumAccountCount: 4, minimumSatisfied: true
  });
  assert.deepEqual(checkedTransfer.tokenAccountBalanceEvidence.map(row => ({
    accountIndex: row.accountIndex,
    mintMatchesInstruction: row.mintMatchesInstruction,
    decimalsMatchInstruction: row.decimalsMatchInstruction,
    balanceDeltaRaw: row.balanceDeltaRaw,
    balanceDeltaAvailable: row.balanceDeltaAvailable
  })), [
    { accountIndex: 4, mintMatchesInstruction: true, decimalsMatchInstruction: true, balanceDeltaRaw: "-10000000", balanceDeltaAvailable: true },
    { accountIndex: 5, mintMatchesInstruction: true, decimalsMatchInstruction: true, balanceDeltaRaw: "10000000", balanceDeltaAvailable: true }
  ]);
  assert.equal(validCheckedTransferProof.verified, true);
  assert.deepEqual(validCheckedTransferProof.messageSignerEvidence, {
    available: true,
    requiredSignerCount: 1,
    signerPubkeys: [BOT_WALLET],
    expectedOwnerIsSigner: true,
    botIsSoleRequiredSigner: true
  });
  assert.equal(validCheckedTransferProof.cpiAuthorityVerified, false);
  assert.equal(checkedTransfer.semanticVerification, false);
  const checkedBalanceFlowObservation = validCheckedTransferProof.nativeCostEvidence.observedTokenTransfers
    .find(row => row.decoded.instruction === "TransferChecked")?.balanceFlowObservation;
  assert.equal(checkedBalanceFlowObservation.matchesInstructionAmount, false,
    "reused token accounts make the per-instruction balance attribution ambiguous");
  assert.equal(checkedBalanceFlowObservation.sourceTokenAccountPubkey, checkedTransferRoles[0].pubkey);
  assert.equal(checkedBalanceFlowObservation.destinationTokenAccountPubkey, checkedTransferRoles[2].pubkey);
  assert.equal(checkedBalanceFlowObservation.sourceDeltaRaw, "-10000000");
  assert.equal(checkedBalanceFlowObservation.destinationDeltaRaw, "10000000");
  assert.equal(checkedBalanceFlowObservation.verified, false);
  assert.equal(checkedBalanceFlowObservation.ambiguity,
    "token-account-is-used-by-multiple-observed-transfer-instructions");
  assert.equal(validCheckedTransferProof.semanticInstructionVerification, false);

  innerStackHeights = [2, 3, 4];
  innerProgramAccountIndexes = [2, 2, 2];
  const sharedAccountTransferProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.equal(sharedAccountTransferProof.nativeCostEvidence.observedTokenTransfers.length, 3);
  assert.ok(sharedAccountTransferProof.nativeCostEvidence.observedTokenTransfers.every(row =>
    row.balanceFlowObservation.matchesInstructionAmount === false &&
    row.balanceFlowObservation.verified === false &&
    row.balanceFlowObservation.ambiguity ===
      "token-account-is-used-by-multiple-observed-transfer-instructions"
  ));
  innerStackHeights = [2, 3];
  innerProgramAccountIndexes = [2, 2];

  checkedTransferBalanceMismatch = true;
  const mismatchedBalanceFlowProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  const mismatchedBalanceFlow = mismatchedBalanceFlowProof.nativeCostEvidence.observedTokenTransfers
    .find(row => row.decoded.instruction === "TransferChecked")?.balanceFlowObservation;
  assert.equal(mismatchedBalanceFlow.matchesInstructionAmount, false);
  assert.equal(mismatchedBalanceFlow.sourceDeltaRaw, "-10000000");
  assert.equal(mismatchedBalanceFlow.destinationDeltaRaw, "9999999");
  assert.equal(mismatchedBalanceFlow.verified, false);
  checkedTransferBalanceMismatch = false;

  malformedSignerHeader = true;
  await assert.rejects(
    verifyFinalizedJupiterSettlement({
      signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
      inputAmount: "10000000", outputAmount: "12345"
    }, fetchImpl),
    /signer header is inconsistent/
  );
  malformedSignerHeader = false;
  for (const invalidHeader of [
    { numRequiredSignatures: 1, numReadonlySignedAccounts: 1, numReadonlyUnsignedAccounts: 0 },
    { numRequiredSignatures: 1, numReadonlySignedAccounts: 2, numReadonlyUnsignedAccounts: 0 },
    { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 2 }
  ]) {
    finalizedSignerHeaderOverride = invalidHeader;
    await assert.rejects(
      verifyFinalizedJupiterSettlement({
        signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
        inputAmount: "10000000", outputAmount: "12345"
      }, fetchImpl),
      /signer header is inconsistent/
    );
  }
  finalizedSignerHeaderOverride = null;
  omitFinalizedSignerHeader = true;
  await assert.rejects(
    verifyFinalizedJupiterSettlement({
      signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
      inputAmount: "10000000", outputAmount: "12345"
    }, fetchImpl),
    /signer evidence is unavailable or does not identify the bot as the sole required signer/
  );
  omitFinalizedSignerHeader = false;

  // The unsigned-message validator permits only the bot wallet as required signer.
  // Settlement must enforce the same authorization boundary even if RPC reports
  // a valid finalized transaction containing an additional required signer.
  additionalRequiredSigner = true;
  finalizedSignerHeaderOverride = {
    numRequiredSignatures: 2,
    numReadonlySignedAccounts: 0,
    numReadonlyUnsignedAccounts: 1
  };
  innerProgramAccountIndexes = [3, 3];
  await assert.rejects(
    verifyFinalizedJupiterSettlement({
      signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
      inputAmount: "10000000", outputAmount: "12345"
    }, fetchImpl),
    /bot as the sole required signer/
  );
  additionalRequiredSigner = false;
  finalizedSignerHeaderOverride = null;
  innerProgramAccountIndexes = [2, 2];

  assert.equal(validCheckedTransferProof.cpiTrace.semanticInstructionVerification, false);

  checkedInstructionDecimalsMismatch = true;
  innerDataOverride = encodeBase58(Uint8Array.from([12, 0x80, 0x96, 0x98, 0, 0, 0, 0, 0, 8]));
  const instructionDecimalsMismatchProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  const instructionDecimalsMismatchEvidence = instructionDecimalsMismatchProof.cpiTrace.innerInstructions[0].decoded.tokenAccountBalanceEvidence;
  assert.equal(instructionDecimalsMismatchEvidence[0].decimalsMatchInstruction, false);
  assert.equal(instructionDecimalsMismatchEvidence[0].balanceDeltaRaw, null);
  assert.equal(instructionDecimalsMismatchEvidence[0].balanceDeltaAvailable, false);
  assert.equal(instructionDecimalsMismatchEvidence[1].decimalsMatchInstruction, false);
  assert.equal(instructionDecimalsMismatchEvidence[1].balanceDeltaRaw, null);
  assert.equal(instructionDecimalsMismatchEvidence[1].balanceDeltaAvailable, false);
  assert.equal(instructionDecimalsMismatchProof.cpiTrace.semanticInstructionVerification, false);
  checkedInstructionDecimalsMismatch = false;
  innerDataOverride = encodeBase58(Uint8Array.from([12, 0x80, 0x96, 0x98, 0, 0, 0, 0, 0, 9]));

  wrongCheckedMintFixture = true;
  const wrongCheckedMintProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  const wrongMintEvidence = wrongCheckedMintProof.cpiTrace.innerInstructions[0].decoded.tokenAccountBalanceEvidence;
  assert.equal(wrongMintEvidence[0].mintMatchesInstruction, false);
  assert.equal(wrongMintEvidence[0].balanceDeltaRaw, "-10000000");
  assert.equal(wrongMintEvidence[1].mintMatchesInstruction, false);
  assert.equal(wrongMintEvidence[1].balanceDeltaRaw, "10000000");
  assert.equal(wrongCheckedMintProof.cpiTrace.semanticInstructionVerification, false);
  const wrongMintBalanceFlowObservation = wrongCheckedMintProof.nativeCostEvidence.observedTokenTransfers
    .find(row => row.decoded.instruction === "TransferChecked")?.balanceFlowObservation;
  assert.equal(wrongMintBalanceFlowObservation.matchesInstructionAmount, false);
  assert.equal(wrongMintBalanceFlowObservation.verified, false);
  wrongCheckedMintFixture = false;

  duplicateCheckedDestinationPre = true;
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /duplicate token balance account rows/);
  duplicateCheckedDestinationPre = false;

  wrongCheckedDestinationProgram = true;
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /unsupported or missing token program ID/);
  wrongCheckedDestinationProgram = false;

  checkedDestinationDecimalsMismatch = true;
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /inconsistent token balance decimals for a mint/);
  checkedDestinationDecimalsMismatch = false;

  checkedTransferFixture = false;
  innerAccountIndexesOverride = undefined;
  innerDataOverride = encodeBase58(Uint8Array.from([3, 0x40, 0x42, 0x0f, 0, 0, 0, 0, 0]));
  const uncheckedTransferProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.deepEqual(uncheckedTransferProof.cpiTrace.innerInstructions[0].decoded, {
    decoder: "spl-token-transfer-v1", instruction: "Transfer",
    amountRaw: "1000000",
    accountLayout: { observedAccountCount: 1, minimumAccountCount: 3, minimumSatisfied: false },
    tokenAccountBalanceEvidence: [{
      position: 0, pubkey: BOT_WALLET, accountIndex: 0,
      preTokenBalanceRecordState: "absent", postTokenBalanceRecordState: "absent",
      lifecycleObservation: "no-record-on-either-side", preTokenBalances: [], postTokenBalances: [],
      mintMatchesInstruction: null, balanceDeltaRaw: null, balanceDeltaAvailable: false
    }],
    semanticVerification: false
  });
  innerDataOverride = encodeBase58(Uint8Array.from([12, 1, 2, 3]));
  const malformedTransferProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112", outputMint,
    inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.deepEqual(malformedTransferProof.cpiTrace.innerInstructions[0].decoded, {
    decoder: "unrecognized", instruction: null, semanticVerification: false
  });
  assert.equal(malformedTransferProof.cpiTrace.semanticInstructionVerification, false);
  assert.equal(malformedTransferProof.cpiTrace.innerInstructions[0].decoded.accountLayout, undefined);
  innerDataOverride = undefined;
  assert.deepEqual(proof.cpiTrace.unclassifiedInvokedProgramIds, []);
  assert.deepEqual(proof.cpiTrace.jupiterInvokedProgramIds,
    ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"]);
  assert.deepEqual(proof.cpiTrace.unclassifiedJupiterInvokedProgramIds, []);
  assert.deepEqual(proof.cpiTrace.unclassifiedJupiterChildProgramIds, []);
  innerProgramAccountIndexes = [3, 2];
  const unclassifiedProgramProof = await verifyFinalizedJupiterSettlement({
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint,
    inputAmount: "10000000",
    outputAmount: "12345"
  }, fetchImpl);
  assert.deepEqual(unclassifiedProgramProof.cpiTrace.unclassifiedInvokedProgramIds,
    [encodeBase58(new Uint8Array(32).fill(20))]);
  assert.deepEqual(unclassifiedProgramProof.cpiTrace.unclassifiedJupiterChildProgramIds,
    [encodeBase58(new Uint8Array(32).fill(20))]);
  assert.deepEqual(unclassifiedProgramProof.cpiTrace.unclassifiedJupiterInvokedProgramIds,
    [encodeBase58(new Uint8Array(32).fill(20))]);
  assert.equal(unclassifiedProgramProof.cpiTrace.dexProgramIdentityVerified, false);
  assert.ok(unclassifiedProgramProof.cpiTrace.semanticInstructionBlockers.includes(
    "unclassified-invoked-program-identity"
  ));
  assert.ok(unclassifiedProgramProof.cpiTrace.semanticInstructionBlockers.includes(
    "unclassified-jupiter-descendant-program-identity"
  ));
  assert.equal(unclassifiedProgramProof.cpiTrace.semanticInstructionVerification, false);
  // An unknown program nested below a known direct Jupiter child must remain
  // visible as a Jupiter descendant even though it is not a direct child.
  innerProgramAccountIndexes = [2, 3];
  const nestedUnknownProgramProof = await verifyFinalizedJupiterSettlement({
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint,
    inputAmount: "10000000",
    outputAmount: "12345"
  }, fetchImpl);
  assert.deepEqual(nestedUnknownProgramProof.cpiTrace.unclassifiedJupiterChildProgramIds, []);
  // Program index 3 resolves to the second loaded readonly key in this fixture,
  // not the wrapped-SOL mint at a different transaction account index.
  assert.deepEqual(nestedUnknownProgramProof.cpiTrace.unclassifiedJupiterInvokedProgramIds,
    [encodeBase58(new Uint8Array(32).fill(20))]);
  assert.ok(nestedUnknownProgramProof.cpiTrace.semanticInstructionBlockers.includes(
    "unclassified-jupiter-descendant-program-identity"
  ));
  innerProgramAccountIndexes = [2, 2];
  assert.equal(proof.cpiVerification, false);
  assert.equal(proof.semanticInstructionVerification, false);
  addOtherInnerGroup = true;
  const orderedGroupsProof = await verifyFinalizedJupiterSettlement({
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint,
    inputAmount: "10000000",
    outputAmount: "12345"
  }, fetchImpl);
  assert.deepEqual(orderedGroupsProof.cpiTrace.outerInstructionIndexes, [0, 1]);
  reverseInnerGroups = true;
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint,
    inputAmount: "10000000",
    outputAmount: "12345"
  }, fetchImpl), /out-of-order instruction group/);
  reverseInnerGroups = false;
  addOtherInnerGroup = false;
  addUntracedJupiterInstruction = true;
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint,
    inputAmount: "10000000",
    outputAmount: "12345"
  }, fetchImpl), /exactly one supported Jupiter V6 route invocation/);
  addUntracedJupiterInstruction = false;
  malformedOuterInstruction = true;
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint,
    inputAmount: "10000000",
    outputAmount: "12345"
  }, fetchImpl), /malformed outer instruction/);
  malformedOuterInstruction = false;
  nativeBalanceOverride = { pre: [Number.MAX_SAFE_INTEGER + 1, 0, 0, 0], post: [89_995_000, 0, 0, 0] };
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112",
    outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /invalid or unsafe native lamport balance/);
  nativeBalanceOverride = { pre: [-1, 0, 0, 0], post: [89_995_000, 0, 0, 0] };
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112",
    outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /invalid or unsafe native lamport balance/);
  nativeBalanceOverride = { pre: [100_000_000, 0, 5, 9], post: [89_995_000, 0, 15, 3] };
  const observedNativeDeltas = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112",
    outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.deepEqual(observedNativeDeltas.nativeBalanceDeltas.map(row => row.deltaLamports),
    ["-10005000", "0", "10", "-6"]);
  assert.equal(observedNativeDeltas.nativeCostReconciliationComplete, false,
    "raw balance deltas must not be misrepresented as classified costs");
  nativeBalanceOverride = {
    pre: [100_000_000, 0, 5, 9],
    post: [100_005_000, 0, 5, 9]
  };
  const incomingLamportsProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112",
    outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.equal(incomingLamportsProof.feePayerNativeBalanceDeltaLamports, "5000",
    "positive fee-payer movement must remain signed when incoming SOL offsets the transaction fee");
  assert.equal(incomingLamportsProof.feePayerDeltaExcludingTransactionFeeLamports, "10000",
    "excluding the fee is arithmetic only and does not classify the incoming SOL as a refund");
  assert.equal(incomingLamportsProof.nativeCostReconciliationComplete, false);
  assert.equal(incomingLamportsProof.allInCostsVerified, false);
  nativeBalanceOverride = undefined;
  innerStackHeights = [2, 4];
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint,
    inputAmount: "10000000",
    outputAmount: "12345"
  }, fetchImpl), /invalid invocation stack height/);
  innerStackHeights = [2, 2];
  const siblingProof = await verifyFinalizedJupiterSettlement({
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint,
    inputAmount: "10000000",
    outputAmount: "12345"
  }, fetchImpl);
  assert.deepEqual(siblingProof.cpiTrace.programInvocations.map(invocation => ({
    parentProgramId: invocation.parentProgramId,
    stackHeight: invocation.stackHeight
  })), [
    { parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", stackHeight: 2 },
    { parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", stackHeight: 2 }
  ]);
  innerStackHeights = [3, 2];
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint,
    inputAmount: "10000000",
    outputAmount: "12345"
  }, fetchImpl), /invalid invocation stack height/);
  innerStackHeights = [2, 3, 2];
  const nestedSiblingProof = await verifyFinalizedJupiterSettlement({
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint,
    inputAmount: "10000000",
    outputAmount: "12345"
  }, fetchImpl);
  assert.deepEqual(nestedSiblingProof.cpiTrace.programInvocations.map(invocation => ({
    parentProgramId: invocation.parentProgramId,
    stackHeight: invocation.stackHeight
  })), [
    { parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", stackHeight: 2 },
    { parentProgramId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", stackHeight: 3 },
    { parentProgramId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", stackHeight: 2 }
  ]);
  innerStackHeights = [2, 3];
  omitInnerStackHeights = true;
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint,
    inputAmount: "10000000",
    outputAmount: "12345"
  }, fetchImpl), /missing required invocation stack height metadata/);
  omitInnerStackHeights = false;
  assert.equal(transactionRequestConfig.maxSupportedTransactionVersion, 1);
  assert.equal(transactionRequestConfig.commitment, "finalized");
  // Expose the RPC-reported total transaction fee and signed fee-payer delta.
  // Priority fee is reported separately; rent, tips, and all-in costs remain unresolved.
  assert.equal(proof.transactionFeeLamports, "5000");
  assert.equal(proof.computeUnitsConsumed, null);
  assert.equal(proof.computeBudgetConfigurationVerified, false);
  assert.equal(proof.priorityFeeLamports, "0");
  assert.equal(proof.priorityFeeSource, "legacy-v0-compute-budget");
  assert.equal(proof.baseFeeLamports, "5000");
  assert.equal(proof.baseFeeRateVerified, false);
  assert.equal(proof.baseFeeSignatureCount, 1);
  assert.equal(proof.precompileSignatureCount, 0);
  assert.equal(proof.priorityFeeVerified, true,
    "the absent CU-price instruction establishes a zero priority fee and the RPC total supplies the exact residual base fee");
  assert.equal(proof.feeBreakdownVerified, true);
  computeUnitsConsumedOverride = 180_000;
  const withComputeUnits = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112",
    outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.equal(withComputeUnits.computeUnitsConsumed, 180_000);
  assert.equal(withComputeUnits.computeBudgetConfigurationVerified, false);
  assert.equal(withComputeUnits.priorityFeeLamports, "0");
  assert.equal(withComputeUnits.baseFeeLamports, "5000");
  assert.equal(withComputeUnits.priorityFeeVerified, true);
  assert.equal(withComputeUnits.transactionFeeLamports, "5000");
  assert.equal(withComputeUnits.feeBreakdownVerified, true);
  computeUnitsConsumedOverride = -1;
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112",
    outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /metadata is incomplete or indicates failure/);
  computeUnitsConsumedOverride = null;
  assert.equal(proof.feePayerNativeBalanceDeltaLamports, "-10005000");
  assert.equal(proof.feePayerDeltaExcludingTransactionFeeLamports, "-10000000");
  assert.equal(proof.nativeBalanceDeltaScope, "all-resolved-transaction-accounts-observation-only");
  assert.equal(proof.nativeBalanceDeltas[0].pubkey, BOT_WALLET);
  assert.equal(proof.nativeBalanceDeltas[0].preBalanceLamports, "100000000");
  assert.equal(proof.nativeBalanceDeltas[0].postBalanceLamports, "89995000");
  assert.equal(proof.nativeBalanceDeltas[0].deltaLamports, "-10005000");
  assert.equal(proof.nativeBalanceDeltas.length, 4, "include static and ALT-loaded accounts");
  assert.deepEqual(proof.nativeBalanceDeltas.map(row => row.accountIndex), [0, 1, 2, 3]);
  assert.equal(proof.nativeBalanceDeltas[2].pubkey, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
  assert.equal(proof.nativeBalanceDeltas[3].preBalanceLamports, "0");
  assert.equal(proof.nativeBalanceDeltas[3].postBalanceLamports, "0");
  assert.equal(proof.nativeBalanceDeltas[3].deltaLamports, "0");
  assert.deepEqual(proof.tokenCloseDestinationBalanceComparison, []);
  assert.deepEqual(proof.nativeAccountCreationFundingComparisons, []);
  assert.equal(proof.nativeAccountCreationFundingComparisonScope,
    "observed-system-create-account-funding-versus-created-account-native-balance-delta-residual-only-not-rent-proof");
  assert.equal(proof.nativeAccountCreationFundingComparisonsComplete, false);
  assert.deepEqual(proof.associatedTokenAccountCreationComparisons, []);
  assert.equal(proof.associatedTokenAccountCreationComparisonScope,
    "ata-instruction-correlated-with-nested-system-create-account-cpi-and-finalized-account-balance-delta-observation-only-not-rent-proof");
  assert.equal(proof.associatedTokenAccountCreationComparisonsComplete, false);
  assert.equal(proof.nativeCostReconciliationComplete, false);
  assert.equal(proof.allInCostsVerified, false);
  assert.equal(Object.hasOwn(proof, "costs"), false,
    "observation-only settlement evidence must never expose coordinator-usable all-in costs");
  closeAccountCpiFixture = true;
  // Each token-program CPI is a direct child of the Jupiter route invocation.
  innerStackHeights = [2, 2, 2];
  innerProgramAccountIndexes = [2, 2, 2];
  const closeAccountProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112",
    outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.equal(closeAccountProof.tokenCloseDestinationBalanceComparison.length, 1);
  const closeRoleEvidence = closeAccountProof.cpiTrace.innerInstructions.find(item =>
    item.decoded?.decoder === "spl-token-close-account-v1"
  );
  assert.deepEqual(closeRoleEvidence.observedTokenAccountRoles.map(item => item.candidateRole), [
    "closed-token-account", "lamport-destination", "close-authority"
  ]);
  assert.equal(closeRoleEvidence.observedTokenAccountRoles[0].roleVerified, false);
  assert.equal(closeRoleEvidence.observedTokenAccountRoles[2].authorityVerified, false);
  assert.ok(Object.isFrozen(closeRoleEvidence.observedTokenAccountRoles));
  assert.ok(closeRoleEvidence.observedTokenAccountRoles.every(Object.isFrozen));
  assert.equal(closeAccountProof.tokenCloseDestinationBalanceComparison[0].scope, "cpi");
  assert.equal(closeAccountProof.tokenCloseDestinationBalanceComparison[0].lamportDestinationPubkey, BOT_WALLET);
  assert.equal(closeAccountProof.tokenCloseDestinationBalanceComparison[0].destinationBalanceDeltaObserved, true);
  assert.equal(closeAccountProof.tokenCloseDestinationBalanceComparison[0].destinationBalanceDeltaLamports, "-7965720");
  assert.equal(closeAccountProof.nativeBalanceDeltas[4].preBalanceLamports, "2039280");
  assert.equal(closeAccountProof.nativeBalanceDeltas[4].postBalanceLamports, "0");
  assert.equal(closeAccountProof.nativeBalanceDeltas[4].deltaLamports, "-2039280");
  assert.equal(closeAccountProof.tokenCloseDestinationBalanceComparison[0].rentRefundLamports, null);
  assert.equal(closeAccountProof.tokenCloseDestinationBalanceComparison[0].rentRefundMatchedToBalanceDelta, false);
  assert.equal(closeAccountProof.tokenCloseDestinationBalanceComparison[0].rentRefundVerified, false);
  assert.equal(closeAccountProof.nativeCostReconciliationComplete, false);
  closeAccountMultisigFixture = true;
  const multisigCloseAccountProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112",
    outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.equal(multisigCloseAccountProof.cpiTrace.tokenCloseObservations.length, 1);
  assert.deepEqual(multisigCloseAccountProof.cpiTrace.tokenCloseObservations[0].multisigSignerPubkeys,
    [encodeBase58(new Uint8Array(32).fill(28))]);
  assert.equal(multisigCloseAccountProof.cpiTrace.tokenCloseObservations[0].closeAuthorityVerified, false);
  assert.equal(multisigCloseAccountProof.cpiTrace.tokenCloseObservations[0].rentRefundVerified, false);
  assert.equal(multisigCloseAccountProof.nativeCostReconciliationComplete, false);
  closeAccountMultisigFixture = false;
  closeAccountToken2022Fixture = true;
  const token2022CloseAccountProof = await verifyFinalizedJupiterSettlement({
    signature, inputMint: "So11111111111111111111111111111111111111112",
    outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl);
  assert.equal(token2022CloseAccountProof.cpiTrace.tokenCloseObservations.length, 1);
  assert.equal(token2022CloseAccountProof.cpiTrace.tokenCloseObservations[0].tokenProgramKind, "token-2022");
  assert.equal(token2022CloseAccountProof.cpiTrace.tokenCloseObservations[0].rentRefundVerified, false);
  assert.equal(token2022CloseAccountProof.tokenCloseDestinationBalanceComparison.length, 1);
  assert.equal(token2022CloseAccountProof.tokenCloseDestinationBalanceComparison[0].scope, "cpi");
  assert.equal(token2022CloseAccountProof.tokenCloseDestinationBalanceComparison[0].destinationBalanceDeltaObserved, true);
  assert.equal(token2022CloseAccountProof.tokenCloseDestinationBalanceComparison[0].rentRefundVerified, false);
  assert.equal(token2022CloseAccountProof.nativeCostReconciliationComplete, false);
  closeAccountToken2022Fixture = false;
  closeAccountCpiFixture = false;
  innerStackHeights = [2, 3];
  innerProgramAccountIndexes = [2, 2];
  assert.equal(proof.tokenCloseDestinationBalanceComparisonScope,
    "close-account-destination-native-balance-movement-observation-only-not-rent-refund-proof");
  assert.ok(Object.isFrozen(proof.tokenCloseDestinationBalanceComparison));
  assert.ok(Object.isFrozen(proof.nativeBalanceDeltas));
  assert.ok(proof.nativeBalanceDeltas.every(Object.isFrozen));
  assert.equal(proof.nativeCostEvidence.schema, "solana-native-cost-evidence/v1");
  assert.equal(proof.nativeCostEvidence.status, "observation-only-incomplete");
  assert.equal(proof.nativeCostEvidence.verified, false);
  assert.equal(proof.nativeCostEvidence.signature, signature);
  assert.equal(proof.nativeCostEvidence.slot, proof.slot);
  assert.equal(proof.nativeCostEvidence.feePayer, BOT_WALLET);
  assert.equal(proof.nativeCostEvidence.inputMint, proof.inputMint);
  assert.equal(proof.nativeCostEvidence.inputAmount, proof.inputAmount);
  assert.equal(proof.nativeCostEvidence.outputMint, proof.outputMint);
  assert.equal(proof.nativeCostEvidence.outputAmount, proof.outputAmount);
  assert.equal(proof.nativeCostEvidence.transactionBlockhash,
    encodeBase58(new Uint8Array(32).fill(42)));
  assert.equal(proof.nativeCostEvidence.transactionVersion, finalizedTransactionVersion);
  assert.equal(proof.nativeCostEvidence.transactionFeeLamports, proof.transactionFeeLamports);
  assert.equal(proof.nativeCostEvidence.baseFeeLamports, proof.baseFeeLamports);
  assert.equal(proof.nativeCostEvidence.baseFeeRateVerified, false);
  assert.equal(proof.nativeCostEvidence.nativeTransferBalanceComparison,
    proof.nativeTransferBalanceComparison);
  assert.equal(proof.nativeCostEvidence.nativeAccountCreationFundingComparisons,
    proof.nativeAccountCreationFundingComparisons);
  assert.equal(proof.nativeCostEvidence.associatedTokenAccountCreationComparisons,
    proof.associatedTokenAccountCreationComparisons);
  assert.equal(proof.nativeCostEvidence.seededNativeAddressVerifications,
    proof.seededNativeAddressVerifications);
  assert.deepEqual(proof.nativeCostEvidence.tokenCloseDestinationBalanceComparison,
    proof.tokenCloseDestinationBalanceComparison);
  assert.equal(proof.nativeCostEvidence.priorityFeeLamports, proof.priorityFeeLamports);
  assert.equal(proof.nativeCostEvidence.priorityFeeSource, proof.priorityFeeSource);
  assert.equal(proof.nativeCostEvidence.priorityFeeVerified, proof.priorityFeeVerified);
  assert.equal(proof.nativeCostEvidence.feeBreakdownVerified, proof.feeBreakdownVerified);
  assert.equal(proof.nativeCostEvidence.computeBudgetConfigurationVerified,
    proof.computeBudgetConfigurationVerified);
  assert.equal(proof.nativeCostEvidence.computeUnitLimit, null,
    "legacy transactions without a verified explicit CU limit must not invent one");
  assert.equal(proof.nativeCostEvidence.computeUnitPriceMicroLamports, null,
    "legacy transactions without a recognized CU-price setting must not invent one");
  assert.equal(proof.nativeCostEvidence.feePayerNativeBalanceDeltaLamports,
    proof.feePayerNativeBalanceDeltaLamports);
  assert.equal(proof.nativeCostEvidence.feePayerDeltaExcludingTransactionFeeLamports,
    proof.feePayerDeltaExcludingTransactionFeeLamports);
  assert.equal(proof.nativeCostEvidence.transactionAccountCount, proof.nativeBalanceDeltas.length);
  assert.deepEqual(proof.nativeCostEvidence.resolvedAccountKeys,
    proof.nativeBalanceDeltas.map(row => row.pubkey));
  assert.ok(Object.isFrozen(proof.nativeCostEvidence.resolvedAccountKeys));
  assert.ok(Object.isFrozen(proof.nativeCostEvidence.observedTokenTransfers));
  assert.ok(proof.nativeCostEvidence.observedTokenTransfers.every(row =>
    Object.isFrozen(row) && row.decoded.semanticVerification === false &&
    Array.isArray(row.decoded.tokenAccountBalanceEvidence)
  ));
  assert.equal(proof.nativeCostEvidence.accountOwnershipEvidence, null);
  assert.equal(proof.nativeCostEvidence.accountAuthorityEvidence, null);
  assert.equal(proof.nativeCostEvidence.principalEvidence, null);
  assert.equal(proof.nativeCostEvidence.classifiedMovements, null);
  assert.equal(proof.nativeCostEvidence.coverage, null);
  assert.equal(proof.nativeCostEvidence.nativeBalanceDeltas, proof.nativeBalanceDeltas);
  assert.equal(proof.nativeCostEvidence.blockers, proof.nativeCostReconciliationBlockers);
  assert.ok(Object.isFrozen(proof.nativeCostEvidence));
  assert.deepEqual(proof.nativeCostReconciliationBlockers, [
    "base-fee-rate-not-independently-verified",
    "native-transfer-flow-coverage-incomplete",
    "native-account-creation-rent-not-verified",
    "associated-token-account-rent-not-verified",
    "token2022-withheld-fee-lifecycle-not-verified",
    "historical-token-account-state-at-transaction-slot-not-verified",
    "native-account-owner-and-authority-at-transaction-slot-not-verified",
    "wsol-principal-source-destination-flow-not-verified",
    "wrapped-sol-funding-and-unwrapping-not-reconciled",
    "semantic-cpi-and-route-value-flow-not-verified",
    "tip-and-other-native-outflows-not-fully-classified"
  ]);
  assert.ok(Object.isFrozen(proof.nativeCostReconciliationBlockers));
  assert.equal(proof.nativeCostReconciliationComplete, false);
  assert.equal(proof.allInCostsVerified, false);
  assert.equal(Object.hasOwn(proof, "priorityFeeLamports"), true);
  assert.equal(proof.priorityFeeLamports, "0");
  assert.equal(proof.priorityFeeVerified, true,
    "the absent priority-fee setting is independently observable as zero");
  for (const field of ["rentLamports", "tipLamports", "totalLamports"]) {
    assert.equal(Object.hasOwn(proof, field), false, field);
  }
  omitInnerStackHeights = false;
  feeOverride = 5000;
  finalizedRecentBlockhashOverride = "not-a-canonical-blockhash";
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint,
    inputAmount: "10000000",
    outputAmount: "12345"
  }, fetchImpl), /Finalized transaction metadata is incomplete or indicates failure/);
  finalizedRecentBlockhashOverride = null;
  feeOverride = 100_000_001;
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint,
    inputAmount: "10000000",
    outputAmount: "12345"
  }, fetchImpl), /transaction fee exceeds the fee payer's pre-transaction native balance/);
});

test("settlement proof rejects native balance arrays that omit ALT-loaded keys", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(33));
  const inputMint = "So11111111111111111111111111111111111111112";
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkGwyTDt1v";
  const fetchImpl = async (_url, options) => {
    const { method } = JSON.parse(options.body);
    const result = method === "getSignatureStatuses"
      ? { value: [{ err: null, confirmationStatus: "finalized", slot: 135 }] }
      : {
          slot: 135,
          transaction: { signatures: [signature], message: {
            recentBlockhash: encodeBase58(new Uint8Array(32).fill(42)),
            header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
            accountKeys: [BOT_WALLET, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"],
            addressTableLookups: [{
              accountKey: "AddressLookupTab1e1111111111111111111111111",
              writableIndexes: [], readonlyIndexes: [0, 1]
            }],
            instructions: [{ programIdIndex: 1, accounts: [0], data: makeFinalizedJupiterRouteData() }]
          } },
          meta: {
            err: null, fee: 5000,
            preBalances: [100_000_000, 0], postBalances: [89_995_000, 0],
            loadedAddresses: { writable: [], readonly: [
              "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
              encodeBase58(new Uint8Array(32).fill(34))
            ] },
            innerInstructions: [{ index: 0, instructions: [
              { programIdIndex: 2, accounts: [0], data: makeFinalizedJupiterRouteData(), stackHeight: 2 }
            ] }],
            preTokenBalances: [], postTokenBalances: []
          }
        };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
  };
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint, outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /native balance arrays do not match the resolved account-key layout/);
});

test("settlement proof rejects missing loaded address metadata for versioned CPI keys", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(10));
  const inputMint = "So11111111111111111111111111111111111111112";
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const fetchImpl = async (_url, options) => {
    const { method } = JSON.parse(options.body);
    const result = method === "getSignatureStatuses"
      ? { value: [{ err: null, confirmationStatus: "finalized", slot: 132 }] }
      : {
          slot: 132,
          transaction: { signatures: [signature], message: {
            recentBlockhash: encodeBase58(new Uint8Array(32).fill(42)),
            header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
            accountKeys: [BOT_WALLET, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"],
            addressTableLookups: [{
              accountKey: "AddressLookupTab1e1111111111111111111111111",
              writableIndexes: [],
              readonlyIndexes: [0]
            }],
            instructions: [{ programIdIndex: 1, accounts: [0], data: makeFinalizedJupiterRouteData() }]
          } },
          meta: {
            err: null, fee: 5000, preBalances: [100_000_000, 0], postBalances: [89_995_000, 0],
            innerInstructions: [{ index: 0, instructions: [
              { programIdIndex: 1, accounts: [0], data: "", stackHeight: 2 }
            ] }],
            preTokenBalances: [], postTokenBalances: []
          }
        };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
  };
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint, outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /missing loaded address metadata/);
});

test("settlement proof rejects duplicate finalized static and ALT account keys", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(8));
  let includeLookupDescriptor = true;
  let sparseLookupIndexField = null;
  const inputMint = "So11111111111111111111111111111111111111112";
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const fetchImpl = async (_url, options) => {
    const { method } = JSON.parse(options.body);
    const result = method === "getSignatureStatuses"
      ? { value: [{ err: null, confirmationStatus: "finalized", slot: 131 }] }
      : {
          slot: 131,
          transaction: { signatures: [signature], message: {
            recentBlockhash: encodeBase58(new Uint8Array(32).fill(42)),
            header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
            accountKeys: [
              BOT_WALLET, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
              encodeBase58(new Uint8Array(32).fill(22)),
              encodeBase58(new Uint8Array(32).fill(23))
            ],
            ...(includeLookupDescriptor ? { addressTableLookups: [{
              accountKey: "AddressLookupTab1e1111111111111111111111111",
              writableIndexes: sparseLookupIndexField === "writableIndexes" ? new Array(1) : [0],
              readonlyIndexes: sparseLookupIndexField === "readonlyIndexes" ? new Array(1) : []
            }] } : {}),
            instructions: [{ programIdIndex: 1, accounts: [0], data: makeFinalizedJupiterRouteData() }]
          } },
          meta: {
            err: null, fee: 5000, preBalances: [100_000_000, 0, 0, 0], postBalances: [89_995_000, 0, 0, 0],
            loadedAddresses: { writable: [BOT_WALLET], readonly: [] },
            innerInstructions: [{ index: 0, instructions: [
              { programIdIndex: 1, accounts: [0], data: "", stackHeight: 2 }
            ] }],
            preTokenBalances: [], postTokenBalances: []
          }
        };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
  };
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint, outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /invalid or duplicate addresses/);

  includeLookupDescriptor = false;
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint, outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /loaded addresses without lookup descriptors/);

  includeLookupDescriptor = true;
  sparseLookupIndexField = "writableIndexes";
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint, outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /malformed address lookup descriptors/);
  sparseLookupIndexField = "readonlyIndexes";
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint, outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /malformed address lookup descriptors/);
});

test("settlement proof rejects duplicate owner-scoped token balance account rows", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(11));
  const inputMint = "So11111111111111111111111111111111111111112";
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const fetchImpl = async (_url, options) => {
    const { method } = JSON.parse(options.body);
    const result = method === "getSignatureStatuses"
      ? { value: [{ err: null, confirmationStatus: "finalized", slot: 133 }] }
      : {
          slot: 133,
          transaction: { signatures: [signature], message: {
            recentBlockhash: encodeBase58(new Uint8Array(32).fill(42)),
            header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
            accountKeys: [BOT_WALLET, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"],
            addressTableLookups: [{
              accountKey: "AddressLookupTab1e1111111111111111111111111",
              writableIndexes: [], readonlyIndexes: [0, 1]
            }],
            instructions: [{ programIdIndex: 1, accounts: [0], data: makeFinalizedJupiterRouteData() }]
          } },
          meta: {
            err: null, fee: 5000, preBalances: [100_000_000, 0, 0, 0], postBalances: [89_995_000, 0, 0, 0],
            loadedAddresses: { writable: [], readonly: [
              "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
              encodeBase58(new Uint8Array(32).fill(21))
            ] },
            innerInstructions: [{ index: 0, instructions: [
              { programIdIndex: 2, accounts: [0], data: makeFinalizedJupiterRouteData(), stackHeight: 2 }
            ] }],
            preTokenBalances: [
              { accountIndex: 2, mint: inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 9 } },
              { accountIndex: 2, mint: outputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 9 } },
              { accountIndex: 3, mint: outputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "0", decimals: 6 } }
            ],
            postTokenBalances: [
              { accountIndex: 2, mint: inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "0", decimals: 9 } },
              { accountIndex: 3, mint: outputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "12345", decimals: 6 } }
            ]
          }
        };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
  };
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint, outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /duplicate token balance account rows/);
});

test("settlement proof rejects missing and out-of-range owned token account indexes", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(12));
  const inputMint = "So11111111111111111111111111111111111111112";
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const invalidRows = [
    { mint: inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 9 } },
    { accountIndex: -1, mint: inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 9 } },
    { accountIndex: 256, mint: inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 9 } },
    { accountIndex: 1.5, mint: inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 9 } },
    { accountIndex: 3, mint: inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 9 } },
    { accountIndex: 2, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 9 } }
  ];
  for (const invalidRow of invalidRows) {
    const fetchImpl = async (_url, options) => {
      const { method } = JSON.parse(options.body);
      const result = method === "getSignatureStatuses"
        ? { value: [{ err: null, confirmationStatus: "finalized", slot: 134 }] }
        : {
            slot: 134,
            transaction: { signatures: [signature], message: {
            recentBlockhash: encodeBase58(new Uint8Array(32).fill(42)),
              header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
              accountKeys: [BOT_WALLET, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"],
              addressTableLookups: [{
                accountKey: "AddressLookupTab1e1111111111111111111111111",
                writableIndexes: [], readonlyIndexes: [0]
              }],
              instructions: [{ programIdIndex: 1, accounts: [0], data: makeFinalizedJupiterRouteData() }]
            } },
            meta: {
              err: null, fee: 5000, preBalances: [100_000_000, 0, 0], postBalances: [89_995_000, 0, 0],
              loadedAddresses: { writable: [], readonly: ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"] },
              innerInstructions: [{ index: 0, instructions: [
                { programIdIndex: 2, accounts: [0], data: makeFinalizedJupiterRouteData(), stackHeight: 2 }
              ] }],
              preTokenBalances: invalidRow.uiTokenAmount?.decimals === 8
                ? [invalidRow, {
                    ...invalidRow, accountIndex: 3,
                    uiTokenAmount: { amount: "1", decimals: 9 }
                  }]
                : [invalidRow],
              postTokenBalances: [
                { accountIndex: 2, mint: inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "0", decimals: 9 } },
                { accountIndex: 3, mint: outputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "12345", decimals: 6 } }
              ]
            }
          };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
    };
    await assert.rejects(() => verifyFinalizedJupiterSettlement({
      signature, inputMint, outputMint, inputAmount: "10000000", outputAmount: "12345"
    }, fetchImpl), /Finalized transaction contains/);
  }
});

test("settlement proof rejects mint-scoped token rows with missing owner or invalid decimals", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(41));
  const inputMint = "So11111111111111111111111111111111111111112";
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkGwyTDt1v";
  const invalidRows = [
    { accountIndex: 2, mint: inputMint, owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 9 } },
    { accountIndex: 2, mint: inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", uiTokenAmount: { amount: "10000000", decimals: 9 } },
    { accountIndex: 2, mint: inputMint, programId: "TokenkegQfeZyiNwAJbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 9 } },
    { accountIndex: 2, mint: "not-a-canonical-mint", programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 9 } },
    { accountIndex: 2, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 9 } },
    { accountIndex: 2, mint: inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: -1 } },
    { accountIndex: 2, mint: inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 256 } },
    { accountIndex: 2, mint: inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 7 } },
    { accountIndex: 2, mint: inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 8 } },
    { accountIndex: 2, mint: inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: 10000000, decimals: 9 } }
  ];
  for (const invalidRow of invalidRows) {
    const fetchImpl = async (_url, options) => {
      const { method } = JSON.parse(options.body);
      const result = method === "getSignatureStatuses"
        ? { value: [{ err: null, confirmationStatus: "finalized", slot: 136 }] }
        : {
            slot: 136,
            transaction: { signatures: [signature], message: {
            recentBlockhash: encodeBase58(new Uint8Array(32).fill(42)),
              header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
              accountKeys: [BOT_WALLET, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"],
              addressTableLookups: [{
                accountKey: "AddressLookupTab1e1111111111111111111111111",
                writableIndexes: [], readonlyIndexes: [0, 1]
              }],
              instructions: [{ programIdIndex: 1, accounts: [0], data: makeFinalizedJupiterRouteData() }]
            } },
            meta: {
              err: null, fee: 5000,
              preBalances: [100_000_000, 0, 0, 0], postBalances: [89_995_000, 0, 0, 0],
              loadedAddresses: { writable: [], readonly: [
                "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
                encodeBase58(new Uint8Array(32).fill(42))
              ] },
              innerInstructions: [{ index: 0, instructions: [
                { programIdIndex: 2, accounts: [0], data: makeFinalizedJupiterRouteData(), stackHeight: 2 }
              ] }],
              preTokenBalances: [invalidRow],
              postTokenBalances: [
                { accountIndex: 2, mint: inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "0", decimals: 9 } },
                { accountIndex: 3, mint: outputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "12345", decimals: 6 } }
              ]
            }
          };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
    };
    await assert.rejects(() => verifyFinalizedJupiterSettlement({
      signature, inputMint, outputMint, inputAmount: "10000000", outputAmount: "12345"
    }, fetchImpl), /invalid mint|invalid owner|unsupported or missing token program ID|invalid token balance amount or decimals|inconsistent token balance decimals|mint decimals changed/);
  }
});

test("settlement proof rejects a transaction where the bot wallet is not the fee payer", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(9));
  const inputMint = "So11111111111111111111111111111111111111112";
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const fetchImpl = async (_url, options) => {
    const { method } = JSON.parse(options.body);
    const result = method === "getSignatureStatuses"
      ? { value: [{ err: null, confirmationStatus: "finalized", slot: 125 }] }
      : {
          slot: 125,
          transaction: {
            signatures: [signature],
            message: { recentBlockhash: encodeBase58(new Uint8Array(32).fill(42)), header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 3 }, accountKeys: ["11111111111111111111111111111111", BOT_WALLET, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "SysvarRent111111111111111111111111111111111"] }
          },
          meta: {
            err: null, fee: 5000,
            preBalances: [1, 100_000_000, 1, 1], postBalances: [1, 89_995_000, 1, 1],
            preTokenBalances: [
              { accountIndex: 2, mint: inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 9 } }
            ],
            postTokenBalances: [
              { accountIndex: 2, mint: inputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "0", decimals: 9 } },
              { accountIndex: 3, mint: outputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET, uiTokenAmount: { amount: "12345", decimals: 6 } }
            ]
          }
        };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), {
      status: 200, headers: { "Content-Type": "application/json" }
    });
  };
  await assert.rejects(
    verifyFinalizedJupiterSettlement({
      signature, inputMint, outputMint, inputAmount: "10000000", outputAmount: "12345"
    }, fetchImpl),
    /not the finalized transaction fee payer/
  );
});

test("settlement proof requires the requested signature to be the bot fee-payer signature", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(31));
  const otherSignerSignature = encodeBase58(new Uint8Array(64).fill(32));
  const inputMint = "So11111111111111111111111111111111111111112";
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const fetchImpl = async (_url, options) => {
    const { method } = JSON.parse(options.body);
    const result = method === "getSignatureStatuses"
      ? { value: [{ err: null, confirmationStatus: "finalized", slot: 127 }] }
      : {
          slot: 127,
          transaction: {
            signatures: [otherSignerSignature, signature],
            message: { recentBlockhash: encodeBase58(new Uint8Array(32).fill(42)), header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 }, accountKeys: [
              BOT_WALLET,
              "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"
            ] }
          },
          meta: {
            err: null, fee: 5000,
            preBalances: [100_000_000, 0],
            postBalances: [89_995_000, 0],
            preTokenBalances: [], postTokenBalances: []
          }
        };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), {
      status: 200, headers: { "Content-Type": "application/json" }
    });
  };
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint, outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /not the bot fee-payer signature/);
});

test("settlement proof rejects a finalized transaction with mismatched output", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(8));
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  let outputBalanceAmount = "12344";
  const fetchImpl = async (_url, options) => {
    const { method } = JSON.parse(options.body);
    const result = method === "getSignatureStatuses"
      ? { value: [{ err: null, confirmationStatus: "finalized", slot: 124 }] }
      : {
          slot: 124,
          transaction: { signatures: [signature], message: {
            recentBlockhash: encodeBase58(new Uint8Array(32).fill(42)),
            header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
            accountKeys: [
              BOT_WALLET, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
              encodeBase58(new Uint8Array(32).fill(24)),
              encodeBase58(new Uint8Array(32).fill(25))
            ],
            instructions: [{ programIdIndex: 1, accounts: [0], data: makeFinalizedJupiterRouteData() }]
          } },
          meta: {
            err: null, fee: 5000, preBalances: [100_000_000, 0, 0, 0], postBalances: [89_995_000, 0, 0, 0],
            innerInstructions: [{ index: 0, instructions: [
              { programIdIndex: 1, accounts: [0], data: makeFinalizedJupiterRouteData(), stackHeight: 2 }
            ] }],
            preTokenBalances: [{
              accountIndex: 2, mint: "So11111111111111111111111111111111111111112", programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
              owner: BOT_WALLET, uiTokenAmount: { amount: "10000000", decimals: 9 }
            }],
            postTokenBalances: [
              {
                accountIndex: 2, mint: "So11111111111111111111111111111111111111112", programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
                owner: BOT_WALLET, uiTokenAmount: { amount: "0", decimals: 9 }
              },
              {
                accountIndex: 3, mint: outputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", owner: BOT_WALLET,
                uiTokenAmount: { amount: outputBalanceAmount, decimals: 6 }
              }
            ]
          }
        };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
  };
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint,
    inputAmount: "10000000",
    outputAmount: "12345"
  }, fetchImpl), /output token balance delta does not match/);

  for (const malformedAmount of [
    "01",
    "18446744073709551616",
    "9".repeat(100000)
  ]) {
    outputBalanceAmount = malformedAmount;
    await assert.rejects(() => verifyFinalizedJupiterSettlement({
      signature,
      inputMint: "So11111111111111111111111111111111111111112",
      outputMint,
      inputAmount: "10000000",
      outputAmount: "12345"
    }, fetchImpl), /invalid token balance amount or decimals/);
  }
});

test("settlement proof fails closed when finalized CPI inner instructions are unavailable", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(7));
  const inputMint = "So11111111111111111111111111111111111111112";
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const fetchImpl = async (_url, options) => {
    const { method } = JSON.parse(options.body);
    const result = method === "getSignatureStatuses"
      ? { value: [{ err: null, confirmationStatus: "finalized", slot: 126 }] }
      : {
          slot: 126,
          transaction: { signatures: [signature], message: {
            recentBlockhash: encodeBase58(new Uint8Array(32).fill(42)),
            header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
            accountKeys: [BOT_WALLET, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"],
            instructions: [{ programIdIndex: 1, accounts: [0], data: makeFinalizedJupiterRouteData() }]
          } },
          meta: {
            err: null, fee: 5000, preBalances: [100_000_000, 0], postBalances: [89_995_000, 0],
            preTokenBalances: [], postTokenBalances: []
          }
        };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
  };
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint, outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /inner instructions are required/);
});

test("settlement proof rejects unknown Jupiter outer instruction discriminators", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(4));
  const inputMint = "So11111111111111111111111111111111111111112";
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const fetchImpl = async (_url, options) => {
    const { method } = JSON.parse(options.body);
    const result = method === "getSignatureStatuses"
      ? { value: [{ err: null, confirmationStatus: "finalized", slot: 129 }] }
      : {
          slot: 129,
          transaction: { signatures: [signature], message: {
            recentBlockhash: encodeBase58(new Uint8Array(32).fill(42)),
            header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
            accountKeys: [BOT_WALLET, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"],
            instructions: [{ programIdIndex: 1, accounts: [0], data: "11111111" }]
          } },
          meta: {
            err: null, fee: 5000, preBalances: [100_000_000, 0], postBalances: [89_995_000, 0],
            innerInstructions: [{ index: 0, instructions: [
              { programIdIndex: 1, accounts: [0], data: "", stackHeight: 2 }
            ] }],
            preTokenBalances: [], postTokenBalances: []
          }
        };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
  };
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint, outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /not a supported V6 route instruction/);
});

test("settlement proof rejects CPI metadata unrelated to a Jupiter V6 route", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(5));
  const inputMint = "So11111111111111111111111111111111111111112";
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const fetchImpl = async (_url, options) => {
    const { method } = JSON.parse(options.body);
    const result = method === "getSignatureStatuses"
      ? { value: [{ err: null, confirmationStatus: "finalized", slot: 128 }] }
      : {
          slot: 128,
          transaction: { signatures: [signature], message: {
            recentBlockhash: encodeBase58(new Uint8Array(32).fill(42)),
            header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
            accountKeys: [BOT_WALLET, "11111111111111111111111111111111"],
            instructions: [{ programIdIndex: 1, accounts: [0], data: "11111111" }]
          } },
          meta: {
            err: null, fee: 5000, preBalances: [100_000_000, 0], postBalances: [89_995_000, 0],
            innerInstructions: [{ index: 0, instructions: [
              { programIdIndex: 1, accounts: [0], data: "", stackHeight: 2 }
            ] }],
            preTokenBalances: [], postTokenBalances: []
          }
        };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
  };
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint, outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /exactly one supported Jupiter V6 route invocation/);
});

test("settlement proof rejects finalized Jupiter route amounts that differ from the reservation", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(3));
  const inputMint = "So11111111111111111111111111111111111111112";
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const fetchImpl = async (_url, options) => {
    const { method } = JSON.parse(options.body);
    const result = method === "getSignatureStatuses"
      ? { value: [{ err: null, confirmationStatus: "finalized", slot: 130 }] }
      : {
          slot: 130,
          transaction: { signatures: [signature], message: {
            recentBlockhash: encodeBase58(new Uint8Array(32).fill(42)),
            header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
            accountKeys: [BOT_WALLET, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"],
            instructions: [{ programIdIndex: 1, accounts: [0], data: makeFinalizedJupiterRouteData({ amount: 10000001n }) }]
          } },
          meta: {
            err: null, fee: 5000, preBalances: [100_000_000, 0], postBalances: [89_995_000, 0],
            innerInstructions: [{ index: 0, instructions: [
              { programIdIndex: 1, accounts: [0], data: "", stackHeight: 2 }
            ] }],
            preTokenBalances: [], postTokenBalances: []
          }
        };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
  };
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint, outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /does not match reserved amounts or policy/);
});

test("settlement proof rejects malformed finalized CPI account indexes", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(6));
  const inputMint = "So11111111111111111111111111111111111111112";
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const fetchImpl = async (_url, options) => {
    const { method } = JSON.parse(options.body);
    const result = method === "getSignatureStatuses"
      ? { value: [{ err: null, confirmationStatus: "finalized", slot: 127 }] }
      : {
          slot: 127,
          transaction: { signatures: [signature], message: {
            recentBlockhash: encodeBase58(new Uint8Array(32).fill(42)),
            header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
            accountKeys: [BOT_WALLET, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"],
            instructions: [{ programIdIndex: 1, accounts: [0], data: makeFinalizedJupiterRouteData() }]
          } },
          meta: {
            err: null, fee: 5000, preBalances: [100_000_000, 0], postBalances: [89_995_000, 0],
            innerInstructions: [{ index: 0, instructions: [
              { programIdIndex: 1, accounts: [2], data: "", stackHeight: 2 }
            ] }],
            preTokenBalances: [], postTokenBalances: []
          }
        };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
  };
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature, inputMint, outputMint, inputAmount: "10000000", outputAmount: "12345"
  }, fetchImpl), /malformed inner instruction/);
});

test("settlement proof rejects noncanonical or out-of-range request amounts before RPC", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(12));
  const base = {
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkGwyTDt1v",
    inputAmount: "10000000",
    outputAmount: "12345"
  };
  const fetchImpl = async () => {
    throw new Error("RPC must not be called for an invalid settlement amount");
  };
  const invalidAmounts = [
    "0",
    "01",
    "18446744073709551616",
    "9".repeat(100000)
  ];
  for (const field of ["inputAmount", "outputAmount"]) {
    for (const value of invalidAmounts) {
      await assert.rejects(
        () => verifyFinalizedJupiterSettlement({ ...base, [field]: value }, fetchImpl),
        /Settlement proof request is incomplete or invalid/
      );
    }
  }
});

test("settlement proof rejects a finalized status slot that differs from transaction slot", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(13));
  const fetchImpl = async (_url, options) => {
    const { method } = JSON.parse(options.body);
    const result = method === "getSignatureStatuses"
      ? { value: [{ err: null, confirmationStatus: "finalized", slot: 131 }] }
      : { slot: 130 };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
  };
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkGwyTDt1v",
    inputAmount: "10000000",
    outputAmount: "12345"
  }, fetchImpl), /status slot does not match the fetched transaction slot/);
});

test("settlement proof rejects malformed signature-status result collections", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(15));
  const malformedValues = [
    { 0: { err: null, confirmationStatus: "finalized", slot: 130 } },
    [{ err: null, confirmationStatus: "finalized", slot: 130 },
      { err: null, confirmationStatus: "finalized", slot: 130 }]
  ];
  for (const value of malformedValues) {
    let transactionRequested = false;
    const fetchImpl = async (_url, options) => {
      const { method } = JSON.parse(options.body);
      if (method === "getTransaction") transactionRequested = true;
      const result = method === "getSignatureStatuses" ? { value } : null;
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
    };
    await assert.rejects(() => verifyFinalizedJupiterSettlement({
      signature,
      inputMint: "So11111111111111111111111111111111111111112",
      outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      inputAmount: "10000000",
      outputAmount: "12345"
    }, fetchImpl), /exactly one requested signature result/);
    assert.equal(transactionRequested, false);
  }
});

test("settlement proof rejects malformed finalized status slots before fetching transaction", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(14));
  for (const slot of [0, -1, 1.5, "131"]) {
    let transactionRequested = false;
    const fetchImpl = async (_url, options) => {
      const { method } = JSON.parse(options.body);
      if (method === "getTransaction") transactionRequested = true;
      const result = method === "getSignatureStatuses"
        ? { value: [{ err: null, confirmationStatus: "finalized", slot }] }
        : null;
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
    };
    await assert.rejects(() => verifyFinalizedJupiterSettlement({
      signature,
      inputMint: "So11111111111111111111111111111111111111112",
      outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      inputAmount: "10000000",
      outputAmount: "12345"
    }, fetchImpl), /status slot is missing or malformed/);
    assert.equal(transactionRequested, false);
  }
});

test("settlement proof rejects confirmed but non-finalized signatures", async () => {
  const signature = encodeBase58(new Uint8Array(64).fill(9));
  const fetchImpl = async (_url, options) => {
    const { method } = JSON.parse(options.body);
    const result = method === "getSignatureStatuses"
      ? { value: [{ err: null, confirmationStatus: "confirmed" }] }
      : null;
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
  };
  await assert.rejects(() => verifyFinalizedJupiterSettlement({
    signature,
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inputAmount: "10000000",
    outputAmount: "12345"
  }, fetchImpl), /not successfully finalized/);
});


function validBuildResponse(overrides = {}) {
  return {
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    inAmount: "1000000",
    outAmount: "250000",
    otherAmountThreshold: "240000",
    swapMode: "ExactIn",
    slippageBps: 100,
    routePlan: [{ percent: 100, bps: 10000, swapInfo: {
      ammKey: "11111111111111111111111111111111",
      label: "untrusted-test-label",
      inputMint: "So11111111111111111111111111111111111111112",
      outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      inAmount: "1000000", outAmount: "250000"
    }}],
    transactionVersion: 0,
    computeBudgetInstructions: [],
    setupInstructions: [],
    swapInstruction: {
      programId: "11111111111111111111111111111111",
      accounts: [],
      data: ""
    },
    cleanupInstruction: null,
    otherInstructions: [],
    tipInstruction: null,
    addressesByLookupTableAddress: {},
    blockhashWithMetadata: { blockhash: new Array(32).fill(1), lastValidBlockHeight: 123456 },
    ...overrides
  };
}

function makeFinalizedJupiterRouteData({ amount = 10000000n, outAmount = 12345n,
  percent = 100, inputIndex = 0, outputIndex = 1, platformFeeBps = 0, trailing = [] } = {}) {
  const u64 = value => Array.from({ length: 8 }, (_, i) =>
    Number((BigInt(value) >> BigInt(i * 8)) & 255n));
  const bytes = [
    0xe5, 0x17, 0xcb, 0x97, 0x7a, 0xe3, 0xad, 0x2a,
    1, 0, 0, 0, 7, percent, inputIndex, outputIndex,
    ...u64(amount), ...u64(outAmount), 50, 0, platformFeeBps, ...trailing
  ];
  return encodeBase58(Uint8Array.from(bytes));
}

function makeV6RouteInstruction({ shared = false, amount = 1000000n, outAmount = 12345n,
  slippageBps = 50, platformFeeBps = 0, percent = 100, inputIndex = 0, outputIndex = 1,
  swapVariant = 7, variantData = [], authority = BOT_WALLET, authoritySigner = true,
  destinationMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  discriminator, trailing = [] } = {}) {
  const u64 = value => Array.from({ length: 8 }, (_, i) =>
    Number((BigInt(value) >> BigInt(i * 8)) & 255n));
  const data = [
    ...(discriminator || (shared
      ? [0xc1, 0x20, 0x9b, 0x33, 0x41, 0xd6, 0x9c, 0x81]
      : [0xe5, 0x17, 0xcb, 0x97, 0x7a, 0xe3, 0xad, 0x2a])),
    ...(shared ? [1] : []),
    1, 0, 0, 0,
    swapVariant, ...variantData, percent, inputIndex, outputIndex,
    ...u64(amount), ...u64(outAmount),
    slippageBps & 255, (slippageBps >> 8) & 255,
    platformFeeBps, ...trailing
  ];
  const accounts = shared ? [
    { pubkey: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", isSigner: false, isWritable: false },
    { pubkey: "SysvarRent111111111111111111111111111111111", isSigner: false, isWritable: false },
    { pubkey: authority, isSigner: authoritySigner, isWritable: false },
    { pubkey: "So11111111111111111111111111111111111111112", isSigner: false, isWritable: true },
    { pubkey: "SysvarC1ock11111111111111111111111111111111", isSigner: false, isWritable: true },
    { pubkey: "ComputeBudget111111111111111111111111111111", isSigner: false, isWritable: true },
    { pubkey: "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy", isSigner: false, isWritable: true },
    { pubkey: "So11111111111111111111111111111111111111112", isSigner: false, isWritable: false },
    { pubkey: destinationMint, isSigner: false, isWritable: false },
    { pubkey: "11111111111111111111111111111111", isSigner: false, isWritable: true },
    { pubkey: "11111111111111111111111111111111", isSigner: false, isWritable: false }
  ] : [
    { pubkey: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", isSigner: false, isWritable: false },
    { pubkey: authority, isSigner: authoritySigner, isWritable: false },
    { pubkey: "So11111111111111111111111111111111111111112", isSigner: false, isWritable: true },
    { pubkey: "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy", isSigner: false, isWritable: true },
    { pubkey: "ComputeBudget111111111111111111111111111111", isSigner: false, isWritable: true },
    { pubkey: destinationMint, isSigner: false, isWritable: false },
    { pubkey: "11111111111111111111111111111111", isSigner: false, isWritable: true }
  ];
  return { programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
    accounts, data: Buffer.from(data).toString("base64") };
}

const v6Expected = {
  inputMint: "So11111111111111111111111111111111111111112",
  outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  amount: "1000000", outAmount: "12345", slippageBps: 50, taker: BOT_WALLET
};

// Swap enum ordinals and argument layouts are pinned to Jupiter's published
// IDL snapshot: jup-ag/instruction-parser@e6f77951377847c579112e6a16d8c17c5c092485.
test("Jupiter V6 route decoder matches every pinned swap enum payload layout", () => {
  const payloadFor = variant => {
    if ([8, 17, 18, 21, 23, 58, 60, 61].includes(variant)) return [1];
    if ([12, 15, 16, 24, 27, 28, 39].includes(variant)) return [1];
    if (variant === 29) return new Array(16).fill(0);
    if ([33, 41].includes(variant)) return new Array(4).fill(0);
    if (variant === 42) return [0, 1, 0];
    if (variant === 43) return new Array(10).fill(0);
    if ([44, 45].includes(variant)) return new Array(5).fill(0);
    if (variant === 47) return [1, 1, 1, 0, 0, 0, 0, 1];
    return [];
  };
  for (let swapVariant = 0; swapVariant <= 61; swapVariant++) {
    const decoded = decodeJupiterV6ExactInInstruction(
      makeV6RouteInstruction({ swapVariant, variantData: payloadFor(swapVariant) }),
      v6Expected
    );
    assert.equal(decoded.swapVariant, swapVariant, `variant ${swapVariant}`);
    assert.equal(decoded.semanticInstructionVerification, false, `variant ${swapVariant}`);
  }
  assert.throws(() => decodeJupiterV6ExactInInstruction(
    makeV6RouteInstruction({ swapVariant: 62 }), v6Expected
  ), /unknown swap enum variant/);
});

test("Jupiter V6 parameterized swap variants reject malformed enum payloads", () => {
  const invalidPayloads = [
    [8, [2]], [17, [2]], [18, [2]], [21, [2]], [23, [2]],
    [58, [2]], [60, [2]], [61, [2]],
    [12, [2]], [15, [2]], [16, [2]], [24, [2]], [27, [2]], [28, [2]], [39, [2]],
    [42, [0, 2, 0]], [42, [0, 1, 2]],
    [47, [2, 0]], [47, [1, 2]],
    [47, [1, 1, 65, 0, 0, 0]],
    [47, [1, 1, 1, 0, 0, 0, 0, 0]],
    [47, [1, 1, 1, 2, 1]],
    [47, [1, 1, 1, 0, 0]]
  ];
  for (const [swapVariant, variantData] of invalidPayloads) {
    assert.throws(() => decodeJupiterV6ExactInInstruction(
      makeV6RouteInstruction({ swapVariant, variantData }), v6Expected
    ), `variant ${swapVariant} must reject malformed payload ${variantData}`);
  }
});

test("Jupiter V6 exact-in route decoder checks discriminator, amounts, topology and signer roles", () => {
  const decoded = decodeJupiterV6ExactInInstruction(makeV6RouteInstruction(), v6Expected);
  assert.throws(() => decodeJupiterV6ExactInInstruction(makeV6RouteInstruction(), {}),
    /expected quote context is invalid/);
  assert.throws(() => decodeJupiterV6ExactInInstruction({
    ...makeV6RouteInstruction(), data: "not-base64!"
  }, v6Expected), /expected quote context is invalid/);
  assert.equal(decoded.instructionName, "route");
  assert.equal(decoded.inAmount, "1000000");
  assert.equal(decoded.quotedOutAmount, "12345");
  assert.equal(decoded.transferAuthority, BOT_WALLET);
  assert.equal(decoded.platformFeeBps, 0);
  assert.equal(decoded.semanticInstructionVerification, false);
  assert.equal(decoded.cpiVerification, false);
});

test("Jupiter V6 sharedAccountsRoute decoder checks both mint accounts and taker authority", () => {
  const decoded = decodeJupiterV6ExactInInstruction(
    makeV6RouteInstruction({ shared: true }), v6Expected
  );
  assert.equal(decoded.instructionName, "sharedAccountsRoute");
  assert.equal(decoded.sourceMint, v6Expected.inputMint);
  assert.equal(decoded.destinationMint, v6Expected.outputMint);
});

test("Jupiter V6 route decoder rejects unknown variants, mismatched amounts and fee-bearing routes", () => {
  const invalid = [
    makeV6RouteInstruction({ discriminator: [1,2,3,4,5,6,7,8] }),
    makeV6RouteInstruction({ amount: 1000001n }),
    makeV6RouteInstruction({ outAmount: 12346n }),
    makeV6RouteInstruction({ slippageBps: 51 }),
    makeV6RouteInstruction({ platformFeeBps: 1 }),
    makeV6RouteInstruction({ inputIndex: 1 }),
    makeV6RouteInstruction({ outputIndex: 2 }),
    makeV6RouteInstruction({ trailing: [0] }),
    makeV6RouteInstruction({ authoritySigner: false }),
    makeV6RouteInstruction({ authority: "11111111111111111111111111111111" })
  ];
  for (const instruction of invalid) {
    assert.throws(() => decodeJupiterV6ExactInInstruction(instruction, v6Expected));
  }
});

test("Jupiter V6 route decoder rejects account privilege escalation and wrong destination mint", () => {
  const writableAuthority = makeV6RouteInstruction();
  writableAuthority.accounts[1] = { ...writableAuthority.accounts[1], isWritable: true };
  assert.throws(() => decodeJupiterV6ExactInInstruction(writableAuthority, v6Expected),
    /account role mismatch/);
  const wrongMint = makeV6RouteInstruction({ destinationMint: "11111111111111111111111111111111" });
  assert.throws(() => decodeJupiterV6ExactInInstruction(wrongMint, v6Expected),
    /account role mismatch/);

  const invalidAddress = makeV6RouteInstruction();
  invalidAddress.accounts[2] = { ...invalidAddress.accounts[2], pubkey: "not-a-public-key" };
  assert.throws(() => decodeJupiterV6ExactInInstruction(invalidAddress, v6Expected),
    /swap instruction or expected quote context is invalid/);

  const sparseAccounts = makeV6RouteInstruction();
  sparseAccounts.accounts = new Array(7);
  assert.throws(() => decodeJupiterV6ExactInInstruction(sparseAccounts, v6Expected),
    /swap instruction or expected quote context is invalid/);

  const oversizedData = makeV6RouteInstruction();
  oversizedData.data = "A".repeat(16388);
  assert.throws(() => decodeJupiterV6ExactInInstruction(oversizedData, v6Expected),
    /swap instruction or expected quote context is invalid/);
});

test("Jupiter /build response envelope is structurally validated without semantic trust", () => {
  const parsed = validateJupiterBuildResponse(validBuildResponse(), {
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amount: "1000000"
  });
  assert.equal(parsed.transactionVersion, 0);
  assert.equal(parsed.swapInstruction.programId, "11111111111111111111111111111111");
  assert.equal(parsed.semanticInstructionVerification, false);
  assert.equal(parsed.routeVerification, "build-envelope-only");
});

test("Jupiter /build ammKey metadata never establishes DEX identity or semantic trust", () => {
  const ammKey = "So11111111111111111111111111111111111111112";
  const parsed = validateJupiterBuildResponse(validBuildResponse({
    routePlan: [{
      percent: 100,
      bps: 10000,
      swapInfo: {
        ...validBuildResponse().routePlan[0].swapInfo,
        ammKey,
        label: "untrusted-provider-label"
      }
    }]
  }), {
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amount: "1000000"
  });
  assert.equal(parsed.routePlan[0].swapInfo.ammKey, ammKey);
  assert.equal(parsed.routePlan[0].swapInfo.label, undefined, "provider labels are discarded");
  assert.equal(parsed.routeVerification, "build-envelope-only");
  assert.equal(parsed.semanticInstructionVerification, false);
  assert.notEqual(parsed.cpiVerification, true, "build envelope must never claim CPI verification");
});

test("Jupiter /build v1 requires inline-account response shape and compute unit price", () => {
  const parsed = validateJupiterBuildResponse(validBuildResponse({
    transactionVersion: 1,
    computeUnitPrice: "12000"
  }));
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    transactionVersion: undefined
  })), /response envelope/);
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    transactionVersion: "0"
  })), /response envelope/);
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    transactionVersion: 1,
    computeUnitPrice: "12000"
  }), { transactionVersion: 0 }), /does not match the requested version/);
  assert.equal(parsed.transactionVersion, 1);
  assert.equal(parsed.computeUnitPrice, "12000");
  assert.deepEqual(parsed.addressesByLookupTableAddress, {});
  assert.equal(parsed.computeBudgetInstructions.length, 0);
  assert.equal(parsed.semanticInstructionVerification, false);
  for (const invalidPrice of [undefined, 12000, "01", "18446744073709551616"]) {
    assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
      transactionVersion: 1,
      computeUnitPrice: invalidPrice
    })), /v1 build response has invalid/);
  }
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    transactionVersion: 1,
    computeBudgetInstructions: [{ programId: "11111111111111111111111111111111", accounts: [], data: "" }],
    computeUnitPrice: "12000"
  })), /v1 build response has invalid/);
});

test("Jupiter /build rejects oversized route, instruction, account, and lookup-table collections", () => {
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    routePlan: new Array(65).fill(validBuildResponse().routePlan[0])
  })), /response envelope/);
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    otherInstructions: new Array(65).fill(validBuildResponse().swapInstruction)
  })), /response envelope/);
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    swapInstruction: {
      ...validBuildResponse().swapInstruction,
      accounts: new Array(257).fill({
        pubkey: "11111111111111111111111111111111",
        isSigner: false, isWritable: false
      })
    }
  })), /instruction is malformed/);
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    addressesByLookupTableAddress: Object.fromEntries(
      new Array(65).fill(0).map((_, index) => [
        encodeBase58(new Uint8Array(32).fill(index + 1)),
        []
      ])
    )
  })), /too many lookup tables/);
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    addressesByLookupTableAddress: {
      "11111111111111111111111111111111": new Array(257).fill("11111111111111111111111111111111")
    }
  })), /lookup-table addresses are malformed/);
});

test("Jupiter /build rejects token amounts outside the Solana u64 range", () => {
  for (const field of ["inAmount", "outAmount", "otherAmountThreshold"]) {
    assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
      [field]: "18446744073709551616"
    })), /response envelope/);
    assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
      [field]: "9".repeat(100000)
    })), /response envelope/);
  }
});


test("Jupiter /build rejects numeric or non-canonical amount values without coercion", () => {
  for (const field of ["inAmount", "outAmount", "otherAmountThreshold"]) {
    assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
      [field]: 9007199254740992
    })), /response envelope/);
    assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
      [field]: "01"
    })), /response envelope/);
  }
});

test("Jupiter route-plan amounts must be exact decimal strings", () => {
  for (const field of ["inAmount", "outAmount", "feeAmount"]) {
    const swapInfo = {
      ...validBuildResponse().routePlan[0].swapInfo,
      ...(field === "feeAmount" ? { feeMint: "So11111111111111111111111111111111111111112" } : {}),
      [field]: 9007199254740992
    };
    assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
      routePlan: [{ ...validBuildResponse().routePlan[0], swapInfo }]
    })), /routePlan\[0\] is malformed/);
  }
});

test("Jupiter /build validates route-plan entries and swap mode", () => {
  const valid = validBuildResponse();
  assert.equal(validateJupiterBuildResponse(valid).routePlan.length, 1);
  for (const routePlan of [
    [{}],
    [{ ...valid.routePlan[0], percent: 101 }],
    [{ ...valid.routePlan[0], swapInfo: { ...valid.routePlan[0].swapInfo, inputMint: "bad" } }],
    [{ ...valid.routePlan[0], swapInfo: { ...valid.routePlan[0].swapInfo, inAmount: "18446744073709551616" } }]
  ]) {
    assert.throws(() => validateJupiterBuildResponse(validBuildResponse({ routePlan })),
      /routePlan\[0\] is malformed/);
  }
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({ swapMode: "Unknown" })),
    /response envelope/);
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({ swapMode: "ExactOut" })),
    /response envelope/);
});

test("Jupiter /build rejects sparse route and instruction collections", () => {
  const sparseRoute = new Array(2);
  sparseRoute[0] = validBuildResponse().routePlan[0];
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    routePlan: sparseRoute
  })), /routePlan\[1\] is malformed/);

  const sparseAccounts = new Array(1);
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    swapInstruction: {
      ...validBuildResponse().swapInstruction,
      accounts: sparseAccounts
    }
  })), /instruction account is malformed/);

  const sparseInstructionList = new Array(1);
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    otherInstructions: sparseInstructionList
  })), /instruction is malformed/);
});

test("Jupiter /build rejects array-shaped blockhash metadata", () => {
  const metadata = [];
  metadata.blockhash = new Array(32).fill(1);
  metadata.lastValidBlockHeight = 123456;
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    blockhashWithMetadata: metadata
  })), /response envelope/);
});

test("Jupiter /build rejects sparse blockhash and lookup-table arrays", () => {
  const sparseBlockhash = new Array(32).fill(1);
  delete sparseBlockhash[7];
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    blockhashWithMetadata: { blockhash: sparseBlockhash, lastValidBlockHeight: 123456 }
  })), /response envelope/);

  const sparseAddresses = new Array(2);
  sparseAddresses[0] = "11111111111111111111111111111111";
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    addressesByLookupTableAddress: {
      "SysvarRent111111111111111111111111111111111": sparseAddresses
    }
  })), /lookup-table addresses are malformed/);
});

test("Jupiter /build bounds aggregate lookup-table address resources", () => {
  const addresses = Array.from({ length: 256 }, (_, index) =>
    encodeBase58(new Uint8Array(32).fill(index + 1)));
  const tables = Object.fromEntries(Array.from({ length: 17 }, (_, index) => [
    encodeBase58(new Uint8Array(32).fill(index + 100)),
    addresses
  ]));
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    addressesByLookupTableAddress: tables
  })), /lookup-table address bundle exceeds aggregate resource limits/);
});

test("Jupiter /build bounds aggregate instruction bundle resources", () => {
  const valid = validBuildResponse();
  const largeDataInstruction = { ...valid.swapInstruction, data: "A".repeat(4100) };
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    otherInstructions: Array.from({ length: 64 }, () => largeDataInstruction)
  })), /aggregate resource limits/);
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    otherInstructions: Array.from({ length: 64 }, () => ({
      ...valid.swapInstruction,
      accounts: Array.from({ length: 65 }, () => ({
        pubkey: "11111111111111111111111111111111",
        isSigner: false,
        isWritable: false
      }))
    }))
  })), /aggregate resource limits/);
});

test("Jupiter V2 /build requires bps and validates optional percent consistency", () => {
  const step = validBuildResponse().routePlan[0];
  const parsed = validateJupiterBuildResponse(validBuildResponse({ routePlan: [step] }));
  assert.equal(parsed.routePlan[0].bps, 10000);
  assert.equal(parsed.routePlan[0].percent, 100);

  for (const routePlan of [
    [{ ...step, bps: undefined }],
    [{ ...step, percent: 99 }],
    [{ ...step, percent: 99.99, bps: 9999 }],
    [{ ...step, bps: 0 }],
    [{ ...step, bps: 10001 }],
    [
      { ...step, percent: 50, bps: 5000 },
      { ...step, percent: 40, bps: 4000 }
    ],
    [
      { ...step, percent: 50, bps: 9000 },
      { ...step, percent: 50, bps: 1000 }
    ]
  ]) {
    assert.throws(
      () => validateJupiterBuildResponse(validBuildResponse({ routePlan })),
      /routePlan/
    );
  }
});
test("Jupiter Swap API V2 bps-only route plans are accepted and normalized", () => {
  const routePlan = validBuildResponse().routePlan.map(({ percent, ...step }) => step);
  const parsed = validateJupiterBuildResponse(validBuildResponse({ routePlan }));
  assert.equal(parsed.routePlan[0].bps, 10000);
  assert.equal(parsed.routePlan[0].percent, 100);
  assert.equal(parsed.routeVerification, "build-envelope-only");
  assert.equal(parsed.semanticInstructionVerification, false);
});

test("Jupiter /build enforces route split totals, aggregate amounts, and top-level token mints", () => {
  const step = validBuildResponse().routePlan[0];
  const split = [
    { ...step, percent: 33.33, bps: 3333, swapInfo: {
      ...step.swapInfo, inAmount: "333333", outAmount: "83333"
    }},
    { ...step, percent: 66.67, bps: 6667, swapInfo: {
      ...step.swapInfo, inAmount: "666667", outAmount: "166667"
    }}
  ];
  assert.equal(validateJupiterBuildResponse(validBuildResponse({ routePlan: split })).routePlan.length, 2);

  const mismatchedInput = [{ ...step, swapInfo: { ...step.swapInfo, inAmount: "999999" } }];
  const mismatchedOutput = [{ ...step, swapInfo: { ...step.swapInfo, outAmount: "999999" } }];
  for (const routePlan of [
    [{ ...step, percent: 99.99, bps: 9999 }],
    [
      { ...step, percent: 40, bps: 4000 },
      { ...step, percent: 40, bps: 4000 }
    ],
    [
      { ...step, percent: 30, bps: 5000 },
      { ...step, percent: 60, bps: 5000 }
    ],
    [{ ...step, swapInfo: {
      ...step.swapInfo,
      inputMint: "11111111111111111111111111111111"
    }}],
    mismatchedInput,
    mismatchedOutput
  ]) {
    assert.throws(() => validateJupiterBuildResponse(validBuildResponse({ routePlan })),
      /routePlan|aggregate quote amounts/);
  }
});

test("Jupiter V2 /build accepts split multi-hop route plans and reconciles intermediate token flow", () => {
  const step = validBuildResponse().routePlan[0];
  const intermediateMint = publicKey(777);
  const routePlan = [
    { ...step, percent: 11, bps: 1100, swapInfo: {
      ...step.swapInfo, outputMint: intermediateMint,
      inAmount: "110000000", outAmount: "871037494"
    }},
    { ...step, percent: 100, bps: 10000, swapInfo: {
      ...step.swapInfo, inputMint: intermediateMint,
      inAmount: "871037494", outAmount: "570375124"
    }},
    { ...step, percent: 89, bps: 8900, swapInfo: {
      ...step.swapInfo, inAmount: "890000000", outAmount: "4614714580"
    }}
  ];
  const parsed = validateJupiterBuildResponse(validBuildResponse({
    inAmount: "1000000000",
    outAmount: "5185089704",
    otherAmountThreshold: "5000000000",
    routePlan
  }));
  assert.equal(parsed.routePlan.length, 3);
  assert.equal(parsed.routeVerification, "build-envelope-only");
  assert.equal(parsed.semanticInstructionVerification, false);

  const brokenIntermediateFlow = routePlan.map((entry, index) => index === 1
    ? { ...entry, swapInfo: { ...entry.swapInfo, inAmount: "871037493" } }
    : entry);
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    inAmount: "1000000000",
    outAmount: "5185089704",
    otherAmountThreshold: "5000000000",
    routePlan: brokenIntermediateFlow
  })), /intermediate token flow/);
});

test("Jupiter /build rejects balanced route-plan legs disconnected from the quoted input/output", () => {
  const base = validBuildResponse();
  const step = base.routePlan[0];
  const mintA = publicKey(901);
  const mintB = publicKey(902);
  const disconnectedCycle = [
    { ...step, swapInfo: {
      ...step.swapInfo, inputMint: mintA, outputMint: mintB,
      inAmount: "10", outAmount: "10"
    }},
    { ...step, swapInfo: {
      ...step.swapInfo, inputMint: mintB, outputMint: mintA,
      inAmount: "10", outAmount: "10"
    }}
  ];
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    routePlan: [...base.routePlan, ...disconnectedCycle]
  })), /disconnected swap leg/);
});

test("Jupiter /build rejects connected cyclic route plans even when mint flows balance", () => {
  const base = validBuildResponse();
  const inputMint = base.inputMint;
  const outputMint = base.outputMint;
  const intermediateMint = publicKey(903);
  const cycleMint = publicKey(904);
  const step = base.routePlan[0];
  const routePlan = [
    { ...step, percent: 100, bps: 10000, swapInfo: {
      ...step.swapInfo, inputMint, outputMint: intermediateMint,
      inAmount: "1000000", outAmount: "900000"
    }},
    { ...step, percent: 90, bps: 9000, swapInfo: {
      ...step.swapInfo, inputMint: intermediateMint, outputMint,
      inAmount: "900000", outAmount: "900000"
    }},
    { ...step, percent: 10, bps: 1000, swapInfo: {
      ...step.swapInfo, inputMint: intermediateMint, outputMint: cycleMint,
      inAmount: "100000", outAmount: "100000"
    }},
    { ...step, percent: 100, bps: 10000, swapInfo: {
      ...step.swapInfo, inputMint: cycleMint, outputMint: intermediateMint,
      inAmount: "100000", outAmount: "100000"
    }}
  ];
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    outAmount: "900000",
    otherAmountThreshold: "890000",
    routePlan
  })), /cyclic swap route/);
});

test("Jupiter /build rejects malformed account metadata and unexpected quote parameters", () => {
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    swapInstruction: { programId: "11111111111111111111111111111111", accounts: [{
      pubkey: "11111111111111111111111111111111", isSigner: "false", isWritable: false
    }], data: "" }
  })), /instruction account is malformed/);
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse(), { amount: "1000001" }),
    /input amount does not match/);
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({ slippageBps: 500 }), {
    slippageBps: 50
  }), /slippage does not match the requested value/);
  assert.throws(() => validateJupiterBuildResponse(validBuildResponse({
    outAmount: "100", otherAmountThreshold: "101"
  })), /response envelope/);
  assert.doesNotThrow(() => validateJupiterBuildResponse(validBuildResponse(), {
    amount: "1000000", slippageBps: 100, transactionVersion: 0
  }));
});

test("trusted evidence rejects oversized declared external responses before JSON parsing", async () => {
  await assert.rejects(
    fetchTrustedSolUsdQuote(async () => new Response("{}", {
      status: 200,
      headers: { "content-length": String(2 * 1024 * 1024 + 1) }
    })),
    /exceeds the .*byte limit/
  );
});

test("trusted evidence rejects oversized streamed external responses", async () => {
  await assert.rejects(
    fetchTrustedSolUsdQuote(async () => new Response(" ".repeat(2 * 1024 * 1024 + 1), {
      status: 200
    })),
    /exceeds the .*byte limit/
  );
});


test("trusted evidence rejects malformed Content-Length instead of parsing provider JSON", async () => {
  await assert.rejects(
    fetchTrustedSolUsdQuote(async () => new Response(
      JSON.stringify({ data: { base: "SOL", currency: "USD", amount: "150" } }),
      { status: 200, headers: { "content-length": "unknown" } }
    )),
    /exceeds the .*byte limit/
  );
});

test("trusted evidence rejects malformed UTF-8 provider responses", async () => {
  await assert.rejects(
    fetchTrustedSolUsdQuote(async () => new Response(
      new Uint8Array([0x7b, 0x22, 0x64, 0x61, 0x74, 0x61, 0x22, 0x3a, 0xff, 0x7d]),
      { status: 200 }
    )),
    /not valid UTF-8/
  );
});


test("production trusted evidence integration never claims semantic trust or all-in costs", async () => {
  const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const solMint = "So11111111111111111111111111111111111111112";
  const owner = "11111111111111111111111111111111";
  const mockFetch = async (url, options = {}) => {
    const value = String(url);
    if (value.includes("coinbase.com/v2/prices/SOL-USD/spot")) {
      return Response.json({ data: { base: "SOL", currency: "USD", amount: "150" } });
    }
    if (value.includes("dexscreener.com/latest/dex/tokens/")) {
      return Response.json({ pairs: [{
        chainId: "solana", baseToken: { address: mint },
        liquidity: { usd: 50000 }, volume: { h24: 5000 },
        priceUsd: "1", txns: { h24: { sells: 20 } }
      }] });
    }
    if (value.includes("rugcheck.xyz/v1/tokens/")) {
      return Response.json({ score: 100 });
    }
    if (value.includes("api.jup.ag/swap/v2/build")) {
      const params = new URL(value).searchParams;
      assert.equal(params.get("taker"), "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy");
      assert.equal(params.get("inputMint"), mint);
      assert.equal(params.get("outputMint"), solMint);
      return Response.json({
        inputMint: mint,
        outputMint: solMint,
        inAmount: params.get("amount"),
        outAmount: "1000000",
        otherAmountThreshold: "990000",
        slippageBps: 50,
        swapMode: "ExactIn",
        routePlan: [{
          swapInfo: {
            ammKey: publicKey(222),
            label: "test-amm",
            inputMint: mint,
            outputMint: solMint,
            inAmount: params.get("amount"),
            outAmount: "1000000"
          },
    percent: 100,
    bps: 10000
        }],
        computeBudgetInstructions: [],
        setupInstructions: [],
        swapInstruction: {
          programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
          accounts: [],
          data: "AQID"
        },
        cleanupInstruction: null,
        otherInstructions: [],
        tipInstruction: null,
        addressesByLookupTableAddress: {},
        transactionVersion: 0,
        blockhashWithMetadata: {
          blockhash: Array(32).fill(1),
          lastValidBlockHeight: 100
        }
      });
    }
    const request = JSON.parse(options.body);
    if (value.includes("solana-mainnet.g.alchemy.com")) {
      assert.equal(request.method, "getTokenAccounts");
      assert.equal(request.params.mintAddress, mint);
      return Response.json({
        jsonrpc: "2.0", id: request.id,
        result: { token_accounts: [{
          address: publicKey(103),
          mint, owner, amount: "1001"
        }], errors: [] }
      });
    }
    if (request.method === "getAccountInfo") {
      return Response.json({
        jsonrpc: "2.0", id: request.id,
        result: { context: { slot: 501 }, value: {
          owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
          data: [Buffer.alloc(171).toString("base64"), "base64"]
        } }
      });
    }
    if (request.method === "getTokenSupply") {
      return Response.json({
        jsonrpc: "2.0", id: request.id,
        result: { value: { amount: "1001", decimals: 0 } }
      });
    }
    throw new Error("Unexpected integration mock request: " + value);
  };

  const evidence = await fetchTrustedLiveEvidence(
    mint, mockFetch, "test-alchemy-api-key-123456", "test-jupiter-api-key-123456"
  );

  assert.equal(evidence.quote.provider, "Coinbase");
  assert.equal(evidence.quote.pair, "SOL/USD");
  assert.equal(evidence.risk.mint, mint);
  assert.equal(evidence.risk.sellRoute.semanticInstructionVerification, false);
  assert.equal(evidence.risk.sellRoute.routeVerification, "build-envelope-only");
  assert.equal(evidence.risk.sellRoute.semanticInstructionVerification, false);
  assert.equal(evidence.risk.sellRoute.cpiVerification, false);
  assert.equal(evidence.risk.checks.sellRouteAvailable, false);
  assert.equal(evidence.risk.passed, false);
  assert.equal(evidence.passed, false);
  assert.equal(evidence.costs, null);
  assert.equal(evidence.nativeCostReconciliationComplete, false);
  assert.equal(evidence.allInCostsVerified, false);
  assert.equal(evidence.costEvidenceStatus,
    "unavailable-finalized-transaction-evidence-required");
  assert.deepEqual(evidence.costEvidenceBlockers, [
    "no-finalized-transaction-cost-inventory",
    "native-movement-account-roles-not-independently-verified",
    "instruction-and-cpi-semantic-coverage-incomplete"
  ]);
  assert.ok(Object.isFrozen(evidence.costEvidenceBlockers));
});

test("finalized BPF binary observation rejects sparse, accessor, custom, and hostile program ID arrays", async () => {
  const programId = publicKey(9);
  const sparse = new Array(1);
  const accessor = [];
  Object.defineProperty(accessor, "0", {
    enumerable: true,
    configurable: true,
    get() { throw new Error("program ID getter must not execute"); }
  });
  accessor.length = 1;
  const customProperty = [programId];
  customProperty.extra = true;
  class ProgramIdArray extends Array {}
  const subclass = new ProgramIdArray(programId);
  const hostileProxy = new Proxy([programId], {
    ownKeys() { throw new Error("hostile array reflection"); }
  });
  const noRpc = async () => {
    assert.fail("invalid program ID input must be rejected before RPC");
  };

  for (const input of [sparse, accessor, customProperty, subclass, hostileProxy]) {
    await assert.rejects(
      inspectFinalizedBpfProgramBinaryIdentities(input, noRpc),
      /requires 1-16 unique canonical program IDs in a plain dense array/
    );
  }
  await assert.rejects(
    inspectFinalizedBpfProgramBinaryIdentities([programId, programId], noRpc),
    /requires 1-16 unique canonical program IDs in a plain dense array/
  );
});

test("finalized BPF binary observation hashes bytes but never approves binary or CPI identity", async () => {
  const programId = publicKey(9);
  const programDataAddress = (await deriveUpgradeableProgramDataAddress(programId)).address;
  const loaderId = "BPFLoaderUpgradeab1e11111111111111111111111";
  const binary = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1, 2, 3, 4]);
  const programState = Buffer.alloc(36);
  programState.writeUInt32LE(2, 0);
  Buffer.from(decodeBase58(programDataAddress)).copy(programState, 4);
  const programDataPadding = Buffer.alloc(4);
  const programDataState = Buffer.alloc(45 + binary.length + programDataPadding.length);
  programDataState.writeUInt32LE(3, 0);
  programDataState.writeBigUInt64LE(80n, 4);
  programDataState[12] = 0; // immutable upgrade authority
  binary.copy(programDataState, 45);
  programDataPadding.copy(programDataState, 45 + binary.length);

  let requestCount = 0;
  const observed = await inspectFinalizedBpfProgramBinaryIdentities([programId], async (url, options) => {
    assert.equal(options.redirect, "error");
    assert.match(String(url), /api\.mainnet-beta\.solana\.com/);
    assert.equal(options.method, "POST");
    const request = JSON.parse(options.body);
    assert.equal(request.method, "getMultipleAccounts");
    assert.deepEqual(request.params[1], { commitment: "finalized", encoding: "base64" });
    requestCount++;
    const account = requestCount === 1
      ? { owner: loaderId, executable: true, lamports: 1,
          data: [programState.toString("base64"), "base64"] }
      : { owner: loaderId, executable: false, lamports: 1,
          data: [programDataState.toString("base64"), "base64"] };
    return Response.json({ jsonrpc: "2.0", id: 1, result: {
      context: { slot: 100 }, value: [account]
    } });
  });

  const expectedHash = createHash("sha256").update(Buffer.concat([binary, programDataPadding])).digest("hex");
  assert.equal(requestCount, 2);
  assert.equal(observed.commitment, "finalized");
  assert.equal(observed.scope, "upgradeable-bpf-program-and-binary-observation-only");
  assert.equal(observed.programCount, 1);
  assert.equal(observed.observations[0].programId, programId);
  assert.equal(observed.observations[0].programDataAddress, programDataAddress);
  assert.equal(observed.observations[0].programDataPayloadSha256, expectedHash);
  assert.equal(observed.observations[0].status, "finalized-bpf-binary-observed-unreviewed");
  assert.equal(observed.observations[0].binaryIdentityVerified, false);
  assert.equal(observed.observations[0].approved, false);
  assert.equal(observed.observations[0].cpiVerification, false);
  assert.equal(observed.observations[0].semanticInstructionVerification, false);
  assert.equal(observed.binaryIdentityVerified, false);
  assert.equal(observed.approved, false);
  assert.equal(observed.cpiVerification, false);
  assert.equal(observed.semanticInstructionVerification, false);
});


test("finalized BPF observation rejects Program and ProgramData reads from different slots", async () => {
  const programId = publicKey(10);
  const programDataAddress = (await deriveUpgradeableProgramDataAddress(programId)).address;
  const loaderId = "BPFLoaderUpgradeab1e11111111111111111111111";
  const programState = Buffer.alloc(36);
  programState.writeUInt32LE(2, 0);
  Buffer.from(decodeBase58(programDataAddress)).copy(programState, 4);
  const programDataState = Buffer.alloc(46);
  programDataState.writeUInt32LE(3, 0);
  programDataState.writeBigUInt64LE(80n, 4);
  programDataState[12] = 0;
  programDataState[45] = 0x7f;

  let requestCount = 0;
  await assert.rejects(
    inspectFinalizedBpfProgramBinaryIdentities([programId], async (_url, options) => {
      const request = JSON.parse(options.body);
      assert.equal(request.method, "getMultipleAccounts");
      requestCount++;
      const account = requestCount === 1
        ? { owner: loaderId, executable: true, lamports: 1,
            data: [programState.toString("base64"), "base64"] }
        : { owner: loaderId, executable: false, lamports: 1,
            data: [programDataState.toString("base64"), "base64"] };
      return Response.json({ jsonrpc: "2.0", id: 1, result: {
        context: { slot: requestCount === 1 ? 100 : 101 }, value: [account]
      } });
    }),
    /Finalized Program and ProgramData RPC contexts must match exactly/
  );
  assert.equal(requestCount, 2);
});

test("seeded account creation funding stays outside transfer and rent reconciliation", () => {
  const payer = BOT_WALLET;
  const createdAccount = publicKey(152);
  const base = publicKey(153);
  const ownerProgram = publicKey(154);
  const programId = "11111111111111111111111111111111";
  const decoded = {
    decoder: "solana-system-create-account-with-seed-v1",
    instruction: "CreateAccountWithSeed",
    basePubkey: base,
    seed: "vault-seed-02",
    lamports: "2039280",
    spaceBytes: "165",
    newAccountOwnerProgramId: ownerProgram,
    accountLayout: {
      observedAccountCount: 3,
      minimumAccountCount: 2,
      minimumSatisfied: true
    },
    semanticVerification: false
  };
  const [observation] = collectObservedSeededNativeEvidence([{
    outerInstructionIndex: 8,
    programId,
    accountPubkeys: [payer, createdAccount, base],
    decoded
  }], []);

  assert.equal(observation.instruction, "CreateAccountWithSeed");
  assert.equal(observation.payerPubkey, payer);
  assert.equal(observation.newAccountPubkey, createdAccount);
  assert.equal(observation.lamports, "2039280");
  assert.equal(observation.payerRoleVerified, false);
  assert.equal(observation.newAccountRoleVerified, false);
  assert.equal(observation.rentDebitVerified, false);

  const finalizedDeltas = [
    { accountIndex: 0, pubkey: payer,
      preBalanceLamports: "10000000", postBalanceLamports: "7960720",
      deltaLamports: "-2039280" },
    { accountIndex: 1, pubkey: createdAccount,
      preBalanceLamports: "0", postBalanceLamports: "2039280",
      deltaLamports: "2039280" }
  ];
  assert.deepEqual(compareObservedNativeTransfersToBalanceDeltas([], finalizedDeltas), [],
    "seeded account-creation funding is not a recognized transfer-flow observation");
  assert.equal(Object.hasOwn(observation, "rentLamports"), false);
  assert.equal(Object.hasOwn(observation, "rentDebitAmountLamports"), false);
  assert.equal(finalizedDeltas[0].deltaLamports, "-2039280");
  assert.equal(finalizedDeltas[1].deltaLamports, "2039280");
});

test("SyncNative observations never infer wrapped-SOL mint or synchronized amount", () => {
  const tokenAccount = publicKey(155);
  const splToken = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const token2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  const decoded = decodeSyncNativeInstructionData(encodeBase58(Uint8Array.from([17])), 1);
  assert.equal(decoded.instruction, "SyncNative");
  assert.equal(decoded.semanticVerification, false);

  const rows = collectObservedSyncNativeEvidence([
    { outerInstructionIndex: 9, programId: splToken,
      accountIndexes: [7], accountPubkeys: [tokenAccount],
      decoded: { ...decoded, tokenAccountBalanceEvidence: [{
        accountIndex: 7, pubkey: tokenAccount, balanceDeltaAvailable: true,
        balanceDeltaRaw: "2500000", mintMatchesInstruction: true,
        decimalsMatchInstruction: true
      }] } },
    { outerInstructionIndex: 10, programId: token2022,
      accountIndexes: [7], accountPubkeys: [tokenAccount],
      decoded: { ...decoded, tokenAccountBalanceEvidence: [{
        accountIndex: 7, pubkey: tokenAccount, balanceDeltaAvailable: true,
        balanceDeltaRaw: "2500000", mintMatchesInstruction: true,
        decimalsMatchInstruction: true
      }] } }
  ], []);
  assert.deepEqual(rows.map(row => row.tokenProgramKind), ["spl-token", "token-2022"]);
  assert.ok(rows.every(row =>
    row.tokenAccountPubkey === tokenAccount &&
    row.tokenAccountIndex === 7 &&
    row.tokenAccountBalanceEvidence[0].balanceDeltaRaw === "2500000" &&
    row.nativeMintVerified === false &&
    row.synchronizedLamports === null &&
    row.wrappedSolAmountVerified === false
  ));
  assert.equal(decodeSyncNativeInstructionData(encodeBase58(Uint8Array.from([17, 0])), 1), null);
  assert.throws(() => collectObservedSyncNativeEvidence([{
    outerInstructionIndex: 11, programId: splToken,
    accountPubkeys: [], decoded
  }], []), /malformed or bound to an unexpected program/);
});

test("associated token account funding deltas are not promoted to verified rent", () => {
  const ataProgram = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
  const payer = BOT_WALLET;
  const ata = publicKey(156);
  const wallet = publicKey(157);
  const mint = publicKey(158);
  const system = "11111111111111111111111111111111";
  const tokenProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const decoded = decodeAssociatedTokenAccountCreationInstructionData(
    encodeBase58(Uint8Array.from([0])), 6
  );
  const [observation] = collectObservedAssociatedTokenAccountCreationEvidence([{
    outerInstructionIndex: 12,
    programId: ataProgram,
    accountPubkeys: [payer, ata, wallet, mint, system, tokenProgram],
    decoded: {
      ...decoded,
      accountLayout: { observedAccountCount: 6, minimumAccountCount: 6, minimumSatisfied: true }
    }
  }], []);

  const finalizedDeltas = [
    { accountIndex: 0, pubkey: payer,
      preBalanceLamports: "10000000", postBalanceLamports: "7960720",
      deltaLamports: "-2039280" },
    { accountIndex: 1, pubkey: ata,
      preBalanceLamports: "0", postBalanceLamports: "2039280",
      deltaLamports: "2039280" }
  ];
  assert.equal(observation.funderPubkey, payer);
  assert.equal(observation.associatedTokenAccountPubkey, ata);
  assert.equal(observation.funderRoleVerified, false);
  assert.equal(observation.associatedTokenAccountVerified, false);
  assert.equal(observation.creationOutcomeVerified, false);
  assert.equal(observation.rentLamports, null);
  assert.equal(observation.rentDebitVerified, false);
  assert.equal(observation.rentRefundVerified, false);
  assert.deepEqual(compareObservedNativeTransfersToBalanceDeltas([], finalizedDeltas), []);
  assert.equal(finalizedDeltas[0].deltaLamports, "-2039280");
  assert.equal(finalizedDeltas[1].deltaLamports, "2039280");
});

test("CloseAccount collector and finalized destination deltas stay separate from rent proof", () => {
  const tokenProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const token2022Program = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  const closedSpl = publicKey(159);
  const closed2022 = publicKey(160);
  const destination = publicKey(161);
  const authority = publicKey(162);
  const decoded = {
    decoder: "spl-token-close-account-v1",
    instruction: "CloseAccount",
    accountLayout: { observedAccountCount: 3, minimumAccountCount: 3, minimumSatisfied: true },
    semanticVerification: false
  };
  const observations = collectObservedTokenCloseAccountEvidence([
    { outerInstructionIndex: 13, programId: tokenProgram,
      accountPubkeys: [closedSpl, destination, authority], decoded },
    { outerInstructionIndex: 14, programId: token2022Program,
      accountPubkeys: [closed2022, destination, authority], decoded }
  ], []);
  const comparisons = compareObservedTokenCloseDestinationsToBalanceDeltas(
    observations,
    [
      { accountIndex: 0, pubkey: closedSpl, preBalanceLamports: "2039280",
        postBalanceLamports: "0", deltaLamports: "-2039280" },
      { accountIndex: 1, pubkey: closed2022, preBalanceLamports: "2039280",
        postBalanceLamports: "0", deltaLamports: "-2039280" },
      { accountIndex: 2, pubkey: destination, preBalanceLamports: "1000000",
        postBalanceLamports: "5078560", deltaLamports: "4078560" }
    ]
  );
  assert.deepEqual(comparisons.map(row => ({
    matchingCloseObservationCount: row.matchingCloseObservationCount,
    closedAccountBalanceDeltaLamports: row.closedAccountBalanceDeltaLamports,
    closedAccountNativeBalanceDeltaObserved: row.closedAccountNativeBalanceDeltaObserved,
    closedAccountNativeBalanceDrainedToZeroObserved: row.closedAccountNativeBalanceDrainedToZeroObserved,
    uniqueCloseDestinationBalanceObservation: row.uniqueCloseDestinationBalanceObservation,
    destinationBalanceDeltaLamports: row.destinationBalanceDeltaLamports,
    destinationBalanceDeltaObserved: row.destinationBalanceDeltaObserved,
    rentRefundLamports: row.rentRefundLamports,
    rentRefundMatchedToBalanceDelta: row.rentRefundMatchedToBalanceDelta,
    rentRefundVerified: row.rentRefundVerified
  })), [
    { matchingCloseObservationCount: 2, closedAccountBalanceDeltaLamports: "-2039280",
      closedAccountNativeBalanceDeltaObserved: true, closedAccountNativeBalanceDrainedToZeroObserved: true,
      uniqueCloseDestinationBalanceObservation: false, destinationBalanceDeltaLamports: "4078560",
      destinationBalanceDeltaObserved: true, rentRefundLamports: null,
      rentRefundMatchedToBalanceDelta: false, rentRefundVerified: false },
    { matchingCloseObservationCount: 2, closedAccountBalanceDeltaLamports: "-2039280",
      closedAccountNativeBalanceDeltaObserved: true, closedAccountNativeBalanceDrainedToZeroObserved: true,
      uniqueCloseDestinationBalanceObservation: false, destinationBalanceDeltaLamports: "4078560",
      destinationBalanceDeltaObserved: true, rentRefundLamports: null,
      rentRefundMatchedToBalanceDelta: false, rentRefundVerified: false }
  ]);
  assert.ok(observations.every(row =>
    row.accountClosureVerified === false &&
    row.refundRecipientRoleVerified === false &&
    row.rentRefundVerified === false
  ));
});


const nativeCostCoverage = Object.freeze({
  instructionCoverageComplete: true,
  accountRolesVerified: true,
  accountOwnershipVerified: true,
  wrappedSolLifecycleVerified: true,
  rentLifecycleVerified: true,
  tipClassificationVerified: true,
  otherOutflowsClassified: true,
  baseFeeRateVerified: true,
  computeBudgetVerified: true,
  semanticCpiVerified: true,
  routeValueFlowVerified: true,
  noUnknownInstructions: true
});

function nativeCostFixture(overrides = {}) {
  const payer = overrides.feePayer ?? BOT_WALLET;
  const wrappedSolSource = publicKey(163);
  const wrappedSolDestination = publicKey(164);
  const wrappedSolMint = "So11111111111111111111111111111111111111112";
  const tipRecipient = publicKey(165);
  const rentAccount = publicKey(166);
  const closedRentAccount = publicKey(167);
  const otherRecipient = publicKey(168);
  const unrelatedSource = publicKey(169);
  const movements = [
    { evidenceId: "route-principal-1", kind: "token-principal", sourcePubkey: wrappedSolSource,
      destinationPubkey: wrappedSolDestination, amountLamports: "1000000", verified: true },
    { evidenceId: "wsol-funding-1", kind: "wsol-funding", sourcePubkey: payer,
      destinationPubkey: wrappedSolSource, amountLamports: "1000000", verified: true },
    { evidenceId: "tip-1", kind: "tip", sourcePubkey: payer,
      destinationPubkey: tipRecipient, amountLamports: "1000", verified: true },
    { evidenceId: "rent-deposit-1", kind: "rent-deposit", rentId: "rent-1",
      sourcePubkey: payer, destinationPubkey: rentAccount,
      amountLamports: "2039280", verified: true },
    { evidenceId: "rent-refund-1", kind: "rent-refund", rentId: "rent-1",
      sourcePubkey: rentAccount, destinationPubkey: payer,
      amountLamports: "500000", verified: true },
    { evidenceId: "other-outflow-1", kind: "other-outflow", sourcePubkey: payer,
      destinationPubkey: otherRecipient, amountLamports: "2000", verified: true },
    { evidenceId: "unrelated-inflow-1", kind: "unrelated-inflow",
      sourcePubkey: unrelatedSource, destinationPubkey: payer,
      amountLamports: "7000", verified: true }
  ];
  const expected = new Map([
    [payer, -2540280n],
    [wrappedSolSource, 1000000n],
    [wrappedSolDestination, 0n],
    [tipRecipient, 1000n],
    [rentAccount, 1539280n],
    [closedRentAccount, 0n],
    [otherRecipient, 2000n],
    [unrelatedSource, -7000n]
  ]);
  const nativeBalanceDeltas = [...expected.entries()].map(([pubkey, deltaLamports], accountIndex) => ({
    accountIndex, pubkey, deltaLamports: deltaLamports.toString()
  }));
  return {
    amountLamports: "1000000",
    feePayer: payer,
    transactionFeeLamports: "5000",
    baseFeeLamports: "4998",
    priorityFeeLamports: "2",
    computeUnitPriceMicroLamports: "1000000",
    computeUnitLimit: 2,
    transactionAccountCount: nativeBalanceDeltas.length,
    resolvedAccountKeys: nativeBalanceDeltas.map(row => row.pubkey),
    nativeBalanceDeltas,
    movements,
    principalEvidence: {
      evidenceId: "route-principal-1",
      inputMint: wrappedSolMint,
      sourceTokenAccountPubkey: wrappedSolSource,
      destinationTokenAccountPubkey: wrappedSolDestination,
      ownerPubkey: payer,
      amountLamports: "1000000",
      verified: true,
      semanticVerification: true
    },
    coverage: nativeCostCoverage,
    ...overrides
  };
}

test("Native Cost Reconciler rejects Base58 strings that do not decode to 32-byte Solana public keys", () => {
  const invalidFeePayer = nativeCostFixture({ feePayer: "1".repeat(33) });
  assert.throws(() => reconcileNativeCosts(invalidFeePayer), /decode to exactly 32 bytes/);

  const invalidMovementAccount = nativeCostFixture();
  invalidMovementAccount.movements[2] = {
    ...invalidMovementAccount.movements[2],
    destinationPubkey: "z".repeat(44)
  };
  assert.throws(() => reconcileNativeCosts(invalidMovementAccount), /decode to exactly 32 bytes/);
});

test("Native Cost Reconciler counts leading Base58 zero bytes when validating 32-byte keys", () => {
  const zeroPubkey = "1".repeat(32);
  const fixture = nativeCostFixture({ feePayer: zeroPubkey });
  fixture.nativeBalanceDeltas[0] = {
    ...fixture.nativeBalanceDeltas[0],
    pubkey: zeroPubkey
  };
  fixture.principalEvidence = {
    ...fixture.principalEvidence,
    ownerPubkey: zeroPubkey
  };
  fixture.movements = fixture.movements.map(movement => ({
    ...movement,
    sourcePubkey: movement.sourcePubkey === BOT_WALLET ? zeroPubkey : movement.sourcePubkey,
    destinationPubkey: movement.destinationPubkey === BOT_WALLET ? zeroPubkey : movement.destinationPubkey
  }));
  const result = reconcileNativeCosts(fixture);
  assert.equal(result.nativeCostReconciliationComplete, true);
  assert.equal(result.allInCostsVerified, true);
});

test("Native Cost Reconciler accounts for principal, fees, tips, net rent, other outflows and unrelated inflows exactly once", () => {
  const result = reconcileNativeCosts(nativeCostFixture());
  assert.equal(result.nativeCostReconciliationComplete, true);
  assert.equal(result.allInCostsVerified, true);
  assert.deepEqual(result.costs, {
    priorityFeeSource: "compute-unit-price",
    computeUnitPriceMicroLamports: "1000000",
    computeUnitLimit: 2,
    maxPriorityFeeLamports: 2,
    baseFeeLamports: 4998,
    tipLamports: 1000,
    rentLamports: 1539280,
    otherOutflowLamports: 2000,
    totalFeeLamports: 1547280,
    totalLamports: 2547280
  });
  assert.deepEqual(result.blockers, []);
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.costs));
});

test("Native Cost Reconciler never treats unrelated incoming SOL as a cost offset", () => {
  const fixture = nativeCostFixture();
  const withNoInflow = {
    ...fixture,
    movements: fixture.movements.filter(row => row.kind !== "unrelated-inflow"),
    nativeBalanceDeltas: fixture.nativeBalanceDeltas.map(row => row.pubkey === BOT_WALLET
      ? { ...row, deltaLamports: "-2547280" }
      : row.pubkey === publicKey(169)
        ? { ...row, deltaLamports: "0" } : row)
  };
  const result = reconcileNativeCosts(withNoInflow);
  assert.equal(result.costs.totalLamports, 2547280);
  assert.equal(result.costs.otherOutflowLamports, 2000);
});

test("Native Cost Reconciler withholds costs when any independent coverage attestation is missing", () => {
  const result = reconcileNativeCosts(nativeCostFixture({
    coverage: { ...nativeCostCoverage, accountOwnershipVerified: false }
  }));
  assert.equal(result.nativeCostReconciliationComplete, false);
  assert.equal(result.allInCostsVerified, false);
  assert.equal(result.costs, null);
  assert.deepEqual(result.blockers, ["missing-accountOwnershipVerified"]);
});

test("Native Cost Reconciler rejects duplicate movement evidence and unbalanced account deltas", () => {
  const duplicate = nativeCostFixture();
  duplicate.movements[1] = { ...duplicate.movements[1], evidenceId: duplicate.movements[0].evidenceId };
  assert.throws(() => reconcileNativeCosts(duplicate), /unverified, malformed, or duplicated/);
  const unbalanced = nativeCostFixture();
  unbalanced.nativeBalanceDeltas[0] = {
    ...unbalanced.nativeBalanceDeltas[0],
    deltaLamports: "-2540279"
  };
  assert.throws(() => reconcileNativeCosts(unbalanced), /does not reconcile/);
});

test("Native Cost Reconciler rejects duplicate or excessive rent refunds and mismatched wrapped-SOL principal", () => {
  const excessRefund = nativeCostFixture();
  excessRefund.movements[3] = { ...excessRefund.movements[3], amountLamports: "2039281" };
  excessRefund.nativeBalanceDeltas[0] = {
    ...excessRefund.nativeBalanceDeltas[0], deltaLamports: "-2039279"
  };
  excessRefund.nativeBalanceDeltas[4] = {
    ...excessRefund.nativeBalanceDeltas[4], deltaLamports: "-2039281"
  };
  assert.throws(() => reconcileNativeCosts(excessRefund), /does not reconcile/);
  const wrongRefundSource = nativeCostFixture();
  wrongRefundSource.movements[4] = {
    ...wrongRefundSource.movements[4],
    sourcePubkey: publicKey(167)
  };
  assert.throws(() => reconcileNativeCosts(wrongRefundSource), /Rent refund is unmatched or exceeds its verified deposit/);

  // The CloseAccount destination may differ from the original rent funder;
  // the movement must still reconcile against that exact account's balance delta.
  const alternateRefundRecipient = nativeCostFixture();
  alternateRefundRecipient.movements[4] = {
    ...alternateRefundRecipient.movements[4],
    destinationPubkey: publicKey(168)
  };
  alternateRefundRecipient.nativeBalanceDeltas = alternateRefundRecipient.nativeBalanceDeltas.map(row =>
    row.pubkey === BOT_WALLET
      ? { ...row, deltaLamports: "-3040280" }
      : row.pubkey === publicKey(168)
        ? { ...row, deltaLamports: "502000" }
        : row
  );
  const alternateRecipientResult = reconcileNativeCosts(alternateRefundRecipient);
  assert.equal(alternateRecipientResult.nativeCostReconciliationComplete, true);
  assert.equal(alternateRecipientResult.allInCostsVerified, true);
  // A refund paid to another account reconciles, but cannot reduce the fee payer's cost.
  assert.equal(alternateRecipientResult.costs.rentLamports, 2039280);
  assert.equal(alternateRecipientResult.costs.totalLamports, 3047280);
  const mismatchedPrincipal = nativeCostFixture();
  mismatchedPrincipal.movements[0] = {
    ...mismatchedPrincipal.movements[0], amountLamports: "999999"
  };
  assert.throws(() => reconcileNativeCosts(mismatchedPrincipal), /token principal must reconcile exactly once/);
});

test("Native Cost Reconciler requires fee and compute-budget arithmetic to agree", () => {
  assert.throws(() => reconcileNativeCosts(nativeCostFixture({
    priorityFeeLamports: "3"
  })), /fee breakdown does not reconcile/);
  assert.throws(() => reconcileNativeCosts(nativeCostFixture({
    computeUnitPriceMicroLamports: "500000"
  })), /fee breakdown does not reconcile/);
});


test("Native Cost Reconciler binds WSOL principal to the verified source and destination token accounts", () => {
  const fixture = nativeCostFixture();
  assert.equal(reconcileNativeCosts(fixture).allInCostsVerified, true);
  const wrongOwner = nativeCostFixture();
  wrongOwner.principalEvidence = {
    ...wrongOwner.principalEvidence,
    ownerPubkey: publicKey(170)
  };
  assert.throws(() => reconcileNativeCosts(wrongOwner), /does not bind the reserved input/);
  const wrongDestination = nativeCostFixture();
  wrongDestination.principalEvidence = {
    ...wrongDestination.principalEvidence,
    destinationTokenAccountPubkey: publicKey(166)
  };
  assert.throws(() => reconcileNativeCosts(wrongDestination), /token principal must reconcile exactly once/);
  const missingFunding = nativeCostFixture();
  missingFunding.movements = missingFunding.movements.filter(row => row.kind !== "wsol-funding");
  assert.throws(() => reconcileNativeCosts(missingFunding), /native funding must reconcile exactly once/);
  const misdirectedFunding = nativeCostFixture();
  misdirectedFunding.movements[1] = {
    ...misdirectedFunding.movements[1],
    destinationPubkey: publicKey(166)
  };
  assert.throws(() => reconcileNativeCosts(misdirectedFunding), /native funding must reconcile exactly once/);
  const duplicateFunding = nativeCostFixture();
  duplicateFunding.movements.push({
    ...duplicateFunding.movements[1],
    evidenceId: "wsol-funding-duplicate"
  });
  assert.throws(() => reconcileNativeCosts(duplicateFunding), /native funding must reconcile exactly once/);
  const wrongTokenSource = nativeCostFixture();
  wrongTokenSource.principalEvidence = {
    ...wrongTokenSource.principalEvidence,
    sourceTokenAccountPubkey: publicKey(166)
  };
  assert.throws(() => reconcileNativeCosts(wrongTokenSource), /token principal must reconcile exactly once/);
  const missingEvidence = nativeCostFixture();
  delete missingEvidence.principalEvidence;
  assert.throws(() => reconcileNativeCosts(missingEvidence), /principal evidence is missing/);
  const accessorEvidence = nativeCostFixture();
  Object.defineProperty(accessorEvidence.principalEvidence, "amountLamports", {
    configurable: true,
    get() { throw new Error("untrusted principal accessor executed"); }
  });
  assert.throws(() => reconcileNativeCosts(accessorEvidence), /only enumerable own data fields/);

  const proxyEvidence = nativeCostFixture();
  let prototypeReads = 0;
  let ownKeysReads = 0;
  proxyEvidence.principalEvidence = new Proxy(proxyEvidence.principalEvidence, {
    getPrototypeOf(target) {
      prototypeReads++;
      return Reflect.getPrototypeOf(target);
    },
    ownKeys(target) {
      ownKeysReads++;
      return Reflect.ownKeys(target);
    }
  });
  assert.equal(reconcileNativeCosts(proxyEvidence).allInCostsVerified, true);
  assert.equal(prototypeReads, 1,
    "principal evidence prototype must be checked from one stable reflection pass");
  assert.equal(ownKeysReads, 1,
    "principal evidence own keys must be captured exactly once");
});

test("Native Cost Reconciler does not accept inherited or accessor-backed coverage attestations", () => {
  const inheritedCoverage = Object.create(nativeCostCoverage);
  const inherited = reconcileNativeCosts(nativeCostFixture({ coverage: inheritedCoverage }));
  assert.equal(inherited.nativeCostReconciliationComplete, false);
  assert.equal(inherited.allInCostsVerified, false);
  assert.equal(inherited.costs, null);
  assert.equal(inherited.blockers.length, 12);

  const accessorCoverage = { ...nativeCostCoverage };
  Object.defineProperty(accessorCoverage, "semanticCpiVerified", {
    configurable: true,
    get() { throw new Error("untrusted coverage accessor executed"); }
  });
  const accessorResult = reconcileNativeCosts(nativeCostFixture({ coverage: accessorCoverage }));
  assert.equal(accessorResult.nativeCostReconciliationComplete, false);
  assert.equal(accessorResult.allInCostsVerified, false);
  assert.equal(accessorResult.costs, null);
  assert.ok(accessorResult.blockers.includes("missing-semanticCpiVerified"));

  const proxyCoverage = nativeCostFixture();
  let prototypeReads = 0;
  let ownKeysReads = 0;
  proxyCoverage.coverage = new Proxy({ ...nativeCostCoverage }, {
    getPrototypeOf(target) {
      prototypeReads++;
      return Reflect.getPrototypeOf(target);
    },
    ownKeys(target) {
      ownKeysReads++;
      return Reflect.ownKeys(target);
    }
  });
  assert.equal(reconcileNativeCosts(proxyCoverage).allInCostsVerified, true);
  assert.equal(prototypeReads, 1,
    "coverage prototype must be checked exactly once");
  assert.equal(ownKeysReads, 1,
    "coverage own keys must be captured exactly once");
});


test("Native Cost Reconciler requires the complete finalized transaction account count", () => {
  const missingTrailingAccount = nativeCostFixture();
  missingTrailingAccount.nativeBalanceDeltas.pop();
  assert.throws(() => reconcileNativeCosts(missingTrailingAccount), /does not cover every finalized transaction account/);

  const omittedAccountCount = nativeCostFixture();
  delete omittedAccountCount.transactionAccountCount;
  assert.throws(() => reconcileNativeCosts(omittedAccountCount), /transactionAccountCount is invalid/);
});

test("Native Cost Reconciler rejects sparse arrays and accessor-backed inventory records", () => {
  const sparse = nativeCostFixture();
  delete sparse.nativeBalanceDeltas[3];
  assert.throws(() => reconcileNativeCosts(sparse), /sparse, decorated, or outside/);
  const missingIndex = nativeCostFixture();
  missingIndex.nativeBalanceDeltas = missingIndex.nativeBalanceDeltas.filter(row => row.accountIndex !== 3);
  assert.throws(() => reconcileNativeCosts(missingIndex), /does not cover every finalized transaction account/);

  const balanceAccessor = nativeCostFixture();
  Object.defineProperty(balanceAccessor.nativeBalanceDeltas[1], "deltaLamports", {
    configurable: true,
    get() { throw new Error("untrusted balance accessor executed"); }
  });
  assert.throws(() => reconcileNativeCosts(balanceAccessor), /own data fields/);

  const movementAccessor = nativeCostFixture();
  Object.defineProperty(movementAccessor.movements[0], "amountLamports", {
    configurable: true,
    get() { throw new Error("untrusted movement accessor executed"); }
  });
  assert.throws(() => reconcileNativeCosts(movementAccessor), /own data fields/);
});


test("Jupiter Build instructions must exactly match unsigned transaction structure and privileges", () => {
  const build = validBuildResponse({
    swapInstruction: {
      programId: "11111111111111111111111111111111",
      accounts: [
        { pubkey: BOT_WALLET, isSigner: true, isWritable: true },
        { pubkey: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", isSigner: false, isWritable: true }
      ],
      data: Buffer.from([1, 2, 3]).toString("base64")
    }
  });
  const transaction = {
    requiredSignatures: 1,
    recentBlockhash: encodeBase58(new Uint8Array(32).fill(1)),
    staticAccountKeys: [
      BOT_WALLET,
      "11111111111111111111111111111111",
      "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
    ],
    resolvedAccountKeys: [
      BOT_WALLET,
      "11111111111111111111111111111111",
      "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
    ],
    resolvedAccountMetas: [
      { index: 0, pubkey: BOT_WALLET, isSigner: true, isWritable: true },
      { index: 1, pubkey: "11111111111111111111111111111111", isSigner: false, isWritable: false },
      { index: 2, pubkey: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", isSigner: false, isWritable: true }
    ],
    compiledInstructions: [{
      instructionIndex: 0,
      programIdIndex: 1,
      programId: "11111111111111111111111111111111",
      accounts: [
        { index: 0, pubkey: BOT_WALLET, isSigner: true, isWritable: true },
        { index: 2, pubkey: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", isSigner: false, isWritable: true }
      ],
      dataBase64: Buffer.from([1, 2, 3]).toString("base64")
    }],
    addressLookups: [],
    addressLookupCount: 0,
    resolvedWritableAddresses: [],
    resolvedReadonlyAddresses: []
  };
  const result = compareJupiterBuildInstructionsToTransaction(build, transaction);
  assert.equal(result.verified, true);
  assert.equal(result.semanticInstructionVerification, false);
  assert.equal(result.cpiVerification, false);

  assert.throws(() => compareJupiterBuildInstructionsToTransaction(build, {
    ...transaction,
    recentBlockhash: encodeBase58(new Uint8Array(32).fill(2))
  }), /blockhash does not match/);

  assert.throws(() => compareJupiterBuildInstructionsToTransaction(build, {
    ...transaction,
    compiledInstructions: transaction.compiledInstructions.map(item => ({
      ...item, dataBase64: Buffer.from([9, 9, 9]).toString("base64")
    }))
  }), /instruction 0 differs/);

  assert.throws(() => compareJupiterBuildInstructionsToTransaction(build, {
    ...transaction,
    compiledInstructions: transaction.compiledInstructions.map(item => ({
      ...item, accounts: [...item.accounts].reverse()
    }))
  }), /account order or privileges differ/);

  assert.throws(() => compareJupiterBuildInstructionsToTransaction(build, {
    ...transaction,
    resolvedAccountMetas: transaction.resolvedAccountMetas.map(meta =>
      meta.pubkey === "11111111111111111111111111111111"
        ? { ...meta, isWritable: true }
        : meta)
  }), /account privileges differ/);


  assert.throws(() => compareJupiterBuildInstructionsToTransaction(build, {
    ...transaction,
    compiledInstructions: transaction.compiledInstructions.map(item => ({
      ...item, programIdIndex: 0
    }))
  }), /instruction 0 differs/);

  assert.throws(() => compareJupiterBuildInstructionsToTransaction(build, {
    ...transaction,
    compiledInstructions: transaction.compiledInstructions.map(item => ({
      ...item, accounts: item.accounts.map((account, index) =>
        index === 0 ? { ...account, index: 2 } : account)
    }))
  }), /account order or privileges differ/);

  assert.throws(() => compareJupiterBuildInstructionsToTransaction(build, {
    ...transaction,
    resolvedAccountMetas: transaction.resolvedAccountMetas.map((meta, index) =>
      index === 1 ? null : meta)
  }), /account metadata is malformed/);

  assert.throws(() => compareJupiterBuildInstructionsToTransaction(build, {
    ...transaction,
    addressLookups: [{ accountKey: "11111111111111111111111111111111",
      writableIndexes: [1, 1], readonlyIndexes: [] }],
    addressLookupCount: 1
  }), /lookup-table descriptor is malformed/);

  const lookupTable = "SysvarRent111111111111111111111111111111111";
  const substitutedLookupAddress = "SysvarC1ock11111111111111111111111111111111";
  const lookupBuild = {
    ...build,
    addressesByLookupTableAddress: { [lookupTable]: [substitutedLookupAddress] }
  };
  assert.throws(() => compareJupiterBuildInstructionsToTransaction(lookupBuild, {
    ...transaction,
    addressLookups: [{ accountKey: lookupTable, writableIndexes: [0], readonlyIndexes: [] }],
    addressLookupCount: 1,
    resolvedWritableAddresses: [substitutedLookupAddress]
  }), /lookup addresses do not match the transaction account-key layout/);

  assert.throws(() => compareJupiterBuildInstructionsToTransaction(build, {
    ...transaction,
    resolvedAccountKeys: [...transaction.resolvedAccountKeys, "SysvarRent111111111111111111111111111111111"],
    resolvedAccountMetas: [...transaction.resolvedAccountMetas, {
      index: 3, pubkey: "SysvarRent111111111111111111111111111111111",
      isSigner: false, isWritable: false
    }]
  }), /account-key inventories differ/);
});
