import test from "node:test";
import assert from "node:assert/strict";
import {
  AddressLookupTableAccount,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction
} from "@solana/web3.js";
import { inspectSolanaTransaction } from "../solana-sdk-transaction-inspector.js";
import { inspectBoundJupiterInnerInstructionPrograms } from "../solana-jupiter-inner-instruction-evidence.js";
import { createReadOnlyAddressLookupTableResolver } from "../solana-readonly-lookup-table-rpc.js";

const payer = new PublicKey("11111111111111111111111111111111");
const source = new PublicKey("So11111111111111111111111111111111111111112");
const mint = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const destination = new PublicKey("SysvarRent111111111111111111111111111111111");
const authority = payer;
const blockhash = "11111111111111111111111111111111";
const tokenProgram = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const token2022Program = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const jupiterV6 = new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");

function checkedTransfer(programId) {
  const data = Buffer.alloc(10);
  data[0] = 12;
  data.writeBigUInt64LE(123456n, 1);
  data[9] = 6;
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false }
    ],
    data
  });
}

function legacyBase64(instruction) {
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: [instruction]
  }).compileToLegacyMessage();
  return Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
}

function v0Base64(instruction) {
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: [instruction]
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
}

test("SDK decodes legacy transactions and SPL Token checked transfers", async () => {
  const decoded = await inspectSolanaTransaction({
    transactionBase64: legacyBase64(checkedTransfer(tokenProgram))
  });
  assert.equal(decoded.transactionVersion, "legacy");
  assert.equal(decoded.isSigned, false);
  assert.equal(decoded.feePayer, payer.toBase58());
  assert.equal(decoded.instructionCount, 1);
  assert.equal(decoded.instructions[0].classification, "spl-token");
  assert.equal(decoded.instructions[0].tokenTransfer.mint, mint.toBase58());
  assert.equal(decoded.instructions[0].tokenTransfer.amountAtomic, "123456");
  const privileges = decoded.accountKeyPrivileges;
  assert.equal(privileges.find(item => item.pubkey === payer.toBase58()).isSigner, true);
  assert.equal(privileges.find(item => item.pubkey === source.toBase58()).isWritable, true);
  assert.equal(privileges.find(item => item.pubkey === mint.toBase58()).isWritable, false);
  assert.equal(decoded.instructions[0].accountMetas[0].pubkey, source.toBase58());
  assert.equal(decoded.instructions[0].accountMetas[0].isWritable, true);
  assert.equal(decoded.instructions[0].accountMetas[0].privilegeScope, "message-effective-not-cpi-invocation");
  assert.match(decoded.instructions[0].unsupportedReason, /token-account ownership/);
  assert.equal(decoded.semanticVerification, "incomplete");
});

test("SDK decodes v0 transactions and Token-2022 checked transfers", async () => {
  const decoded = await inspectSolanaTransaction({
    transactionBase64: v0Base64(checkedTransfer(token2022Program))
  });
  assert.equal(decoded.transactionVersion, 0);
  assert.equal(decoded.isSigned, false);
  assert.equal(decoded.instructions[0].classification, "token-2022");
  assert.equal(decoded.instructions[0].tokenTransfer.decimals, 6);
  assert.equal(decoded.instructions[0].tokenTransfer.amountAtomic, "123456");
  assert.match(decoded.instructions[0].unsupportedReason, /token-account ownership/);
  assert.equal(decoded.semanticVerification, "incomplete");
});

test("identifies Jupiter v6 instructions but marks their payload semantically unverified", async () => {
  const instruction = new TransactionInstruction({
    programId: jupiterV6,
    keys: [{ pubkey: payer, isSigner: true, isWritable: false }],
    data: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])
  });
  const decoded = await inspectSolanaTransaction({
    transactionBase64: v0Base64(instruction)
  });
  assert.equal(decoded.instructions[0].classification, "jupiter-v6");
  assert.match(decoded.unsupportedInstructions[0].reason, /discriminator is not in the pinned IDL allowlist/);
  assert.equal(decoded.semanticVerification, "incomplete");
});

test("rejects v0 address lookup transactions without a trusted resolver", async () => {
  const lookupKey = new PublicKey("AddressLookupTab1e1111111111111111111111111");
  const lookupTable = new AddressLookupTableAccount({
    key: lookupKey,
    state: {
      deactivationSlot: BigInt("18446744073709551615"),
      lastExtendedSlot: 0n,
      lastExtendedSlotStartIndex: 0,
      authority: undefined,
      addresses: [source]
    }
  });
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: [new TransactionInstruction({
      programId: SystemProgram.programId,
      keys: [{ pubkey: source, isSigner: false, isWritable: true }],
      data: Buffer.alloc(0)
    })]
  }).compileToV0Message([lookupTable]);
  const encoded = Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
  await assert.rejects(inspectSolanaTransaction({ transactionBase64: encoded }), /read-only resolver/);
});

test("rejects malformed serialized transaction bytes", async () => {
  await assert.rejects(inspectSolanaTransaction({ transactionBase64: "AQ==" }), /SDK could not deserialize|account-key|signer/);
  await assert.rejects(inspectSolanaTransaction({ transactionBase64: "not base64" }), /canonical base64/);
});


test("SDK decodes v1 transactions without treating them as v0 lookup-table messages", async () => {
  const instruction = checkedTransfer(token2022Program);
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: [instruction]
  }).compileToV1Message({
    computeUnitLimit: 200000,
    loadedAccountsDataSizeLimit: 65536
  });
  const decoded = await inspectSolanaTransaction({
    transactionBase64: Buffer.from(new VersionedTransaction(message).serialize()).toString("base64")
  });
  assert.equal(decoded.transactionVersion, 1);
  assert.equal(decoded.instructions[0].classification, "token-2022");
});


test("decodes pinned Jupiter v6 route arguments and account roles without authorizing simulation", async () => {
  const accounts = [
    tokenProgram,
    payer,
    source,
    destination,
    jupiterV6,
    mint,
    jupiterV6,
    new PublicKey("SysvarRent111111111111111111111111111111111"),
    jupiterV6,
    new PublicKey("SysvarRecentB1ockHashes11111111111111111111")
  ];
  const data = Buffer.alloc(8 + 4 + 4 + 8 + 8 + 2 + 1);
  Buffer.from([229, 23, 203, 151, 122, 227, 173, 42]).copy(data, 0);
  data.writeUInt32LE(1, 8);
  data.writeUInt8(7, 12); // Raydium swap enum variant
  data.writeUInt8(100, 13);
  data.writeUInt8(0, 14);
  data.writeUInt8(1, 15);
  data.writeBigUInt64LE(123456n, 16);
  data.writeBigUInt64LE(120000n, 24);
  data.writeUInt16LE(50, 32);
  data.writeUInt8(0, 34);
  const instruction = new TransactionInstruction({
    programId: jupiterV6,
    keys: accounts.map((pubkey, index) => ({
      pubkey,
      isSigner: index === 1,
      isWritable: index === 2 || index === 3
    })),
    data
  });
  const sourceMint = new PublicKey("SysvarC1ock11111111111111111111111111111111");
  const recipient = new PublicKey("SysvarRecentB1ockHashes11111111111111111111");
  let resolverCalls = 0;
  const resolveTokenAccounts = async descriptors => {
    resolverCalls++;
    return descriptors.map(item => ({
        address: item.address,
        kind: item.kind,
        tokenProgram: item.tokenProgram,
        mint: item.kind === "token-account"
          ? (item.address === source.toBase58() ? sourceMint.toBase58() : mint.toBase58())
          : undefined,
        owner: item.kind === "token-account"
          ? (item.address === source.toBase58() ? payer.toBase58() : recipient.toBase58())
          : undefined,
        amountAtomic: item.kind === "token-account"
          ? (item.address === source.toBase58() ? "123456" : "500000")
          : undefined,
        decimals: item.kind === "mint" ? 6 : undefined,
        initialized: item.kind === "mint" ? true : undefined,
      slot: 777
    }));
  };
  const decoded = await inspectSolanaTransaction({
    transactionBase64: v0Base64(instruction),
    expectedRecipient: recipient.toBase58(),
    expectedInputMint: sourceMint.toBase58(),
    expectedOutputMint: mint.toBase58(),
    expectedInputAmountAtomic: "123456",
    expectedMinimumOutputAtomic: "110000",
    resolveTokenAccounts
  });
  const route = decoded.instructions[0].jupiterRoute;
  const groups = decoded.instructions[0].jupiterAccountGroups;
  assert.equal(groups.status, "fixed-prefix-roles-mapped-amm-account-groups-unassigned");
  assert.equal(groups.authorities[0].role, "authority");
  assert.equal(groups.tokenAccounts.some(item => item.role === "sourceTokenAccount"), true);
  assert.equal(groups.mints.some(item => item.role === "destinationMint"), true);
  assert.equal(groups.programs.some(item => item.role === "tokenProgram"), true);
  assert.equal(groups.remainingAccounts.length, 1);
  assert.equal(groups.remainingAccounts[0].cpiGroup, "unassigned-amm-account");
  assert.equal(groups.signerPrivilegesVerified, false);
  assert.equal(groups.writablePrivilegesVerified, false);
  assert.equal(groups.routeCpiVerified, false);
  assert.equal(route.instruction, "route");
  assert.equal(route.inAmountAtomic, "123456");
  assert.equal(route.quotedOutAmountAtomic, "120000");
  assert.equal(route.slippageBps, 50);
  assert.equal(route.routePlan[0].swap, "Raydium");
  assert.equal(route.sourceTokenAccount, source.toBase58());
  assert.equal(route.destinationTokenAccount, destination.toBase58());
  assert.equal(route.destinationMint, mint.toBase58());
  assert.deepEqual(route.remainingAccountKeys, [accounts[9].toBase58()]);
  assert.deepEqual(route.fixedAccountMap.slice(0, 4).map(item => item.role), [
    "tokenProgram", "authority", "sourceTokenAccount", "destinationTokenAccount"
  ]);
  assert.equal(route.fixedAccountMap.at(-1).role, "jupiterProgram");
  assert.deepEqual(route.remainingAccountMap, [{
    accountIndex: 9,
    address: accounts[9].toBase58(),
    role: "amm-hop-account-unclassified",
    hopIndex: null,
    hopIndexes: [],
    mappingStatus: "unassigned"
  }]);
  assert.deepEqual(route.routeHops.map(hop => ({
    hopIndex: hop.hopIndex,
    amm: hop.amm,
    inputTokenIndex: hop.inputTokenIndex,
    outputTokenIndex: hop.outputTokenIndex,
    mappingStatus: hop.mappingStatus
  })), [{
    hopIndex: 0, amm: "Raydium", inputTokenIndex: 0, outputTokenIndex: 1,
    mappingStatus: "amm-layout-required"
  }]);
  assert.equal(route.accountMapping.status, "partial");
  assert.equal(resolverCalls, 2);
  assert.equal(decoded.tokenAccountEvidence[0].kind, "jupiter-route-boundary");
  assert.equal(decoded.tokenAccountEvidence[0].inputMint, sourceMint.toBase58());
  assert.equal(decoded.tokenAccountEvidence[0].outputMint, mint.toBase58());
  assert.equal(decoded.tokenAccountEvidence[0].amountBinding, "exact-in-bound");
  assert.equal(decoded.tokenAccountEvidence[0].finalizedSlot, 777);
  assert.match(decoded.unsupportedInstructions[0].reason, /token-account state/);
  assert.equal(decoded.semanticVerification, "incomplete");

  // Quoted output is 120,000, but 50 bps slippage makes Jupiter's
  // enforced minimum 119,400. A 119,500 order floor must therefore fail.
  await assert.rejects(inspectSolanaTransaction({
    transactionBase64: v0Base64(instruction),
    expectedRecipient: recipient.toBase58(),
    expectedInputMint: sourceMint.toBase58(),
    expectedOutputMint: mint.toBase58(),
    expectedInputAmountAtomic: "123456",
    expectedMinimumOutputAtomic: "119500",
    resolveTokenAccounts
  }), /slippage-adjusted minimum-output binding/);

  const insufficientBalance = async descriptors => descriptors.map(item => ({
    address: item.address,
    kind: item.kind,
    tokenProgram: item.tokenProgram,
    mint: item.kind === "token-account"
      ? (item.address === source.toBase58() ? sourceMint.toBase58() : mint.toBase58())
      : undefined,
    owner: item.kind === "token-account"
      ? (item.address === source.toBase58() ? payer.toBase58() : recipient.toBase58())
      : undefined,
    amountAtomic: item.kind === "token-account"
      ? (item.address === source.toBase58() ? "123455" : "500000")
      : undefined,
    decimals: item.kind === "mint" ? 6 : undefined,
    initialized: item.kind === "mint" ? true : undefined,
    slot: 777
  }));
  await assert.rejects(inspectSolanaTransaction({
    transactionBase64: v0Base64(instruction),
    expectedRecipient: recipient.toBase58(),
    expectedInputMint: sourceMint.toBase58(),
    expectedOutputMint: mint.toBase58(),
    expectedInputAmountAtomic: "123456",
    expectedMinimumOutputAtomic: "110000",
    resolveTokenAccounts: insufficientBalance
  }), /balance is below the immutable input amount/);
});


test("preserves Jupiter Whirlpool remaining-account slice declarations without treating them as verified", async () => {
  const accounts = [
    tokenProgram, payer, source, destination, jupiterV6,
    mint, jupiterV6, new PublicKey("SysvarRent111111111111111111111111111111111"),
    jupiterV6
  ];
  const data = Buffer.alloc(8 + 4 + 1 + 1 + 1 + 4 + 1 + 1 + 3 + 8 + 8 + 2 + 1);
  let offset = 0;
  Buffer.from([229, 23, 203, 151, 122, 227, 173, 42]).copy(data, offset);
  offset += 8;
  data.writeUInt32LE(1, offset); offset += 4;
  data.writeUInt8(42, offset++); // WhirlpoolSwapV2
  data.writeUInt8(1, offset++); // boolean field
  data.writeUInt8(1, offset++); // Some(remaining-account slices)
  data.writeUInt32LE(1, offset); offset += 4;
  data.writeUInt8(0, offset++); // pinned remaining-account type variant
  data.writeUInt8(2, offset++); // two accounts in this slice
  data.writeUInt8(100, offset++);
  data.writeUInt8(0, offset++);
  data.writeUInt8(1, offset++);
  data.writeBigUInt64LE(500n, offset); offset += 8;
  data.writeBigUInt64LE(450n, offset); offset += 8;
  data.writeUInt16LE(50, offset); offset += 2;
  data.writeUInt8(0, offset++);
  assert.equal(offset, data.length);

  const instruction = new TransactionInstruction({
    programId: jupiterV6,
    keys: accounts.map((pubkey, index) => ({
      pubkey, isSigner: index === 1, isWritable: index === 2 || index === 3
    })),
    data
  });
  const decoded = await inspectSolanaTransaction({
    transactionBase64: v0Base64(instruction)
  });
  const route = decoded.instructions[0].jupiterRoute;
  assert.equal(route.routePlan[0].swap, "WhirlpoolSwapV2");
  assert.deepEqual(route.routePlan[0].remainingAccountSlices, [
    { accountType: 0, length: 2 }
  ]);
  assert.equal(route.routeHopVerification, "unverified");
  assert.match(decoded.unsupportedInstructions[0].reason, /route fields decoded/);
  assert.equal(decoded.semanticVerification, "incomplete");
});

test("rejects zero-length Jupiter remaining-account slices", async () => {
  const accounts = [
    tokenProgram, payer, source, destination, jupiterV6,
    mint, jupiterV6, new PublicKey("SysvarRent111111111111111111111111111111111"),
    jupiterV6
  ];
  const data = Buffer.alloc(8 + 4 + 1 + 1 + 1 + 4 + 1 + 1 + 3 + 8 + 8 + 2 + 1);
  let offset = 0;
  Buffer.from([229, 23, 203, 151, 122, 227, 173, 42]).copy(data, offset); offset += 8;
  data.writeUInt32LE(1, offset); offset += 4;
  data.writeUInt8(42, offset++);
  data.writeUInt8(1, offset++);
  data.writeUInt8(1, offset++);
  data.writeUInt32LE(1, offset); offset += 4;
  data.writeUInt8(0, offset++);
  data.writeUInt8(0, offset++); // invalid empty slice
  data.writeUInt8(100, offset++);
  data.writeUInt8(0, offset++);
  data.writeUInt8(1, offset++);
  data.writeBigUInt64LE(500n, offset); offset += 8;
  data.writeBigUInt64LE(450n, offset); offset += 8;
  data.writeUInt16LE(50, offset); offset += 2;
  data.writeUInt8(0, offset++);
  const instruction = new TransactionInstruction({
    programId: jupiterV6,
    keys: accounts.map((pubkey, index) => ({
      pubkey, isSigner: index === 1, isWritable: index === 2 || index === 3
    })),
    data
  });
  const decoded = await inspectSolanaTransaction({
    transactionBase64: v0Base64(instruction)
  });
  assert.equal(decoded.instructions[0].jupiterRoute, null);
  assert.match(decoded.unsupportedInstructions[0].reason, /slice length must be positive/);
  assert.equal(decoded.semanticVerification, "incomplete");
});

test("decodes Jupiter exact-out and token-ledger route variants with their distinct account layouts", async () => {
  const plan = Buffer.alloc(8);
  plan.writeUInt32LE(1, 0);
  plan.writeUInt8(7, 4); // Raydium swap enum variant
  plan.writeUInt8(100, 5);
  plan.writeUInt8(0, 6);
  plan.writeUInt8(1, 7);
  const exactOutData = Buffer.alloc(8 + plan.length + 8 + 8 + 2 + 1);
  Buffer.from([208, 51, 239, 151, 123, 43, 237, 92]).copy(exactOutData, 0);
  plan.copy(exactOutData, 8);
  exactOutData.writeBigUInt64LE(700n, 16);
  exactOutData.writeBigUInt64LE(800n, 24);
  exactOutData.writeUInt16LE(75, 32);
  exactOutData.writeUInt8(0, 34);
  const sourceMint = new PublicKey("SysvarC1ock11111111111111111111111111111111");
  const exactOutAccounts = [
    tokenProgram, payer, source, destination, jupiterV6, sourceMint, mint,
    jupiterV6, jupiterV6, new PublicKey("SysvarRent111111111111111111111111111111111"), jupiterV6
  ];
  const exactOut = new TransactionInstruction({
    programId: jupiterV6,
    keys: exactOutAccounts.map((pubkey, index) => ({
      pubkey, isSigner: index === 1, isWritable: index === 2 || index === 3
    })),
    data: exactOutData
  });
  const exactOutRecipient = new PublicKey("SysvarRecentB1ockHashes11111111111111111111");
  const exactOutResolver = async descriptors => descriptors.map(item => ({
    address: item.address,
    kind: item.kind,
    tokenProgram: item.tokenProgram,
    mint: item.kind === "token-account"
      ? (item.address === source.toBase58() ? sourceMint.toBase58() : mint.toBase58())
      : undefined,
    owner: item.kind === "token-account"
      ? (item.address === source.toBase58() ? payer.toBase58() : exactOutRecipient.toBase58())
      : undefined,
    amountAtomic: item.kind === "token-account"
      ? (item.address === source.toBase58() ? "900" : "1000")
      : undefined,
    initialized: item.kind === "mint" ? true : undefined,
    slot: 888
  }));
  const exactOutDecoded = await inspectSolanaTransaction({
    transactionBase64: v0Base64(exactOut),
    resolveTokenAccounts: exactOutResolver,
    expectedRecipient: exactOutRecipient.toBase58(),
    expectedInputMint: sourceMint.toBase58(),
    expectedOutputMint: mint.toBase58(),
    expectedInputAmountAtomic: "850",
    expectedMinimumOutputAtomic: "650"
  });
  assert.equal(exactOutDecoded.instructions[0].jupiterRoute.instruction, "exact_out_route");
  assert.equal(exactOutDecoded.instructions[0].jupiterRoute.outAmountAtomic, "700");
  assert.equal(exactOutDecoded.instructions[0].jupiterRoute.quotedInAmountAtomic, "800");
  assert.equal(exactOutDecoded.instructions[0].jupiterRoute.sourceMint, sourceMint.toBase58());
  assert.equal(exactOutDecoded.tokenAccountEvidence[0].amountBinding, "exact-out-bound");
  const insufficientExactOutResolver = async descriptors =>
    (await exactOutResolver(descriptors)).map(state => state.address === source.toBase58()
      ? { ...state, amountAtomic: "849" }
      : state);
  await assert.rejects(inspectSolanaTransaction({
    transactionBase64: v0Base64(exactOut),
    resolveTokenAccounts: insufficientExactOutResolver,
    expectedRecipient: exactOutRecipient.toBase58(),
    expectedInputMint: sourceMint.toBase58(),
    expectedOutputMint: mint.toBase58(),
    expectedInputAmountAtomic: "850",
    expectedMinimumOutputAtomic: "650"
  }), /balance is below the immutable input amount/);
  await assert.rejects(inspectSolanaTransaction({
    transactionBase64: v0Base64(exactOut),
    resolveTokenAccounts: exactOutResolver,
    expectedRecipient: exactOutRecipient.toBase58(),
    expectedInputMint: sourceMint.toBase58(),
    expectedOutputMint: mint.toBase58(),
    expectedInputAmountAtomic: "700",
    expectedMinimumOutputAtomic: "650"
  }), /exact-out amount or maximum-input binding failed/);

  const ledger = new PublicKey("SysvarStakeHistory1111111111111111111111111");
  const ledgerData = Buffer.alloc(8 + 1 + plan.length + 8 + 2 + 1);
  Buffer.from([230, 121, 143, 80, 119, 159, 106, 170]).copy(ledgerData, 0);
  ledgerData.writeUInt8(3, 8);
  plan.copy(ledgerData, 9);
  ledgerData.writeBigUInt64LE(900n, 17);
  ledgerData.writeUInt16LE(100, 25);
  ledgerData.writeUInt8(2, 27);
  const ledgerAccounts = [
    tokenProgram,
    new PublicKey("SysvarRent111111111111111111111111111111111"),
    payer,
    source,
    new PublicKey("SysvarC1ock11111111111111111111111111111111"),
    new PublicKey("SysvarEpochSchedu1e111111111111111111111111"),
    destination,
    sourceMint,
    mint,
    jupiterV6,
    jupiterV6,
    ledger,
    new PublicKey("SysvarRecentB1ockHashes11111111111111111111"),
    jupiterV6
  ];
  const sharedLedger = new TransactionInstruction({
    programId: jupiterV6,
    keys: ledgerAccounts.map((pubkey, index) => ({
      pubkey, isSigner: index === 2, isWritable: [3, 4, 5, 6, 11].includes(index)
    })),
    data: ledgerData
  });
  const ledgerDecoded = await inspectSolanaTransaction({
    transactionBase64: v0Base64(sharedLedger)
  });
  const route = ledgerDecoded.instructions[0].jupiterRoute;
  assert.equal(route.instruction, "shared_accounts_route_with_token_ledger");
  assert.equal(route.sharedRouteId, 3);
  assert.equal(route.quotedOutAmountAtomic, "900");
  assert.equal(route.tokenLedger, ledger.toBase58());
  assert.equal(route.programSourceTokenAccount, ledgerAccounts[4].toBase58());
});



test("maps multi-hop route steps and fixed accounts without guessing AMM account boundaries", async () => {
  const fixedAccounts = [
    tokenProgram, payer, source, destination, jupiterV6, mint,
    jupiterV6, new PublicKey("SysvarRent111111111111111111111111111111111"),
    jupiterV6
  ];
  const remaining = [
    new PublicKey("675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8"),
    new PublicKey("SysvarC1ock11111111111111111111111111111111"),
    new PublicKey("SysvarStakeHistory1111111111111111111111111")
  ];
  const plan = Buffer.alloc(4 + 4 * 2);
  plan.writeUInt32LE(2, 0);
  plan.set([7, 100, 0, 1, 7, 100, 1, 2], 4);
  const data = Buffer.alloc(8 + plan.length + 8 + 8 + 2 + 1);
  Buffer.from([229, 23, 203, 151, 122, 227, 173, 42]).copy(data, 0);
  plan.copy(data, 8);
  data.writeBigUInt64LE(1000n, 20);
  data.writeBigUInt64LE(900n, 28);
  data.writeUInt16LE(50, 36);
  data.writeUInt8(0, 38);
  const instruction = new TransactionInstruction({
    programId: jupiterV6,
    keys: [...fixedAccounts, ...remaining].map((pubkey, index) => ({
      pubkey,
      isSigner: index === 1,
      isWritable: [2, 3, 9, 10, 11].includes(index)
    })),
    data
  });
  const decoded = await inspectSolanaTransaction({
    transactionBase64: v0Base64(instruction)
  });
  const route = decoded.instructions[0].jupiterRoute;
  assert.equal(route.routeHops.length, 2);
  assert.deepEqual(route.routeHops.map(hop => [
    hop.hopIndex, hop.amm, hop.inputTokenIndex, hop.outputTokenIndex, hop.percent,
    hop.inputPercentTotal
  ]), [
    [0, "Raydium", 0, 1, 100, 100],
    [1, "Raydium", 1, 2, 100, 100]
  ]);
  assert.deepEqual(route.remainingAccountMap.map(item => item.accountIndex), [9, 10, 11]);
  assert.deepEqual(route.remainingAccountMap[0], {
    accountIndex: 9,
    address: remaining[0].toBase58(),
    role: "amm-program-candidate",
    hopIndex: null,
    hopIndexes: [0, 1],
    mappingStatus: "shared-program-id-ambiguous"
  });
  assert.ok(route.remainingAccountMap.slice(1).every(item =>
    item.hopIndex === null && item.hopIndexes.length === 0 &&
    item.mappingStatus === "unassigned"
  ));
  assert.deepEqual(route.routeHops.map(hop => hop.programAccountIndexes), [[9], [9]]);
  assert.ok(route.routeHops.every(hop =>
    hop.programAccountMapping === "shared-program-id-ambiguous" &&
    hop.observedProgramId === remaining[0].toBase58()
  ));
  assert.equal(route.accountMapping.ammProgramIds, "allowlisted-program-id-match-only");
  assert.equal(route.accountMapping.ammRemainingAccounts, "unassigned-until-pinned-amm-layout");
  assert.equal(route.routeHopVerification, "unverified");
  assert.equal(decoded.semanticVerification, "incomplete");
});


test("validates Jupiter route DAG percentages independently for each input token index", async () => {
  const fixedAccounts = [
    tokenProgram, payer, source, destination, jupiterV6, mint,
    jupiterV6, new PublicKey("SysvarRent111111111111111111111111111111111"),
    jupiterV6
  ];
  const makeTransaction = steps => {
    const data = Buffer.alloc(8 + 4 + steps.length * 4 + 8 + 8 + 2 + 1);
    Buffer.from([229, 23, 203, 151, 122, 227, 173, 42]).copy(data, 0);
    data.writeUInt32LE(steps.length, 8);
    let offset = 12;
    for (const step of steps) {
      data.writeUInt8(7, offset++);
      data.writeUInt8(step.percent, offset++);
      data.writeUInt8(step.inputIndex, offset++);
      data.writeUInt8(step.outputIndex, offset++);
    }
    data.writeBigUInt64LE(1000n, offset); offset += 8;
    data.writeBigUInt64LE(900n, offset); offset += 8;
    data.writeUInt16LE(50, offset); offset += 2;
    data.writeUInt8(0, offset++);
    assert.equal(offset, data.length);
    const instruction = new TransactionInstruction({
      programId: jupiterV6,
      keys: fixedAccounts.map((pubkey, index) => ({
        pubkey, isSigner: index === 1, isWritable: index === 2 || index === 3
      })),
      data
    });
    return v0Base64(instruction);
  };

  const validSplitDag = await inspectSolanaTransaction({
    transactionBase64: makeTransaction([
      { percent: 50, inputIndex: 0, outputIndex: 1 },
      { percent: 50, inputIndex: 0, outputIndex: 2 },
      { percent: 100, inputIndex: 1, outputIndex: 3 },
      { percent: 100, inputIndex: 2, outputIndex: 3 }
    ])
  });
  assert.deepEqual(
    validSplitDag.instructions[0].jupiterRoute.routePlan.map(hop => hop.inputPercentTotal),
    [100, 100, 100, 100]
  );
  assert.equal(validSplitDag.instructions[0].jupiterRoute.routeHopVerification, "unverified");
  assert.equal(validSplitDag.semanticVerification, "incomplete");

  const orphanedInput = await inspectSolanaTransaction({
    transactionBase64: makeTransaction([
      { percent: 100, inputIndex: 1, outputIndex: 2 },
      { percent: 100, inputIndex: 0, outputIndex: 1 }
    ])
  });
  assert.equal(orphanedInput.instructions[0].jupiterRoute, null);
  assert.match(orphanedInput.instructions[0].unsupportedReason, /DAG availability/);
  assert.equal(orphanedInput.semanticVerification, "incomplete");

  for (const invalidSteps of [
    [
      { percent: 50, inputIndex: 0, outputIndex: 1 },
      { percent: 49, inputIndex: 0, outputIndex: 2 }
    ],
    [
      { percent: 60, inputIndex: 0, outputIndex: 1 },
      { percent: 50, inputIndex: 0, outputIndex: 2 }
    ]
  ]) {
    const invalid = await inspectSolanaTransaction({
      transactionBase64: makeTransaction(invalidSteps)
    });
    assert.equal(invalid.instructions[0].jupiterRoute, null);
    assert.match(invalid.instructions[0].unsupportedReason, /percentages must total exactly 100/);
    assert.equal(invalid.semanticVerification, "incomplete");
  }
});


test("maps only allowlisted AMM program IDs and leaves unknown hop accounts unassigned", async () => {
  const fixedAccounts = [
    tokenProgram, payer, source, destination, jupiterV6, mint,
    jupiterV6, new PublicKey("SysvarRent111111111111111111111111111111111"),
    jupiterV6
  ];
  const meteoraProgram = new PublicKey("LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo");
  const unknown = new PublicKey("SysvarRecentB1ockHashes11111111111111111111");
  const data = Buffer.alloc(8 + 4 + 4 + 8 + 8 + 2 + 1);
  Buffer.from([229, 23, 203, 151, 122, 227, 173, 42]).copy(data, 0);
  data.writeUInt32LE(1, 8);
  data.set([38, 100, 0, 1], 12); // pinned Jupiter v6 MeteoraDlmm enum tag
  data.writeBigUInt64LE(1000n, 16);
  data.writeBigUInt64LE(900n, 24);
  data.writeUInt16LE(50, 32);
  data.writeUInt8(0, 34);
  const instruction = new TransactionInstruction({
    programId: jupiterV6,
    keys: [...fixedAccounts, unknown, meteoraProgram].map((pubkey, index) => ({
      pubkey, isSigner: index === 1, isWritable: index === 2 || index === 3 || index === 10
    })),
    data
  });
  const decoded = await inspectSolanaTransaction({
    transactionBase64: v0Base64(instruction)
  });
  const route = decoded.instructions[0].jupiterRoute;
  assert.equal(route.routeHops[0].amm, "MeteoraDlmm");
  assert.equal(route.routeHops[0].observedProgramId, meteoraProgram.toBase58());
  assert.deepEqual(route.routeHops[0].programAccountIndexes, [10]);
  assert.equal(route.remainingAccountMap[0].mappingStatus, "unassigned");
  assert.equal(route.remainingAccountMap[1].role, "amm-program");
  assert.equal(route.remainingAccountMap[1].hopIndex, 0);
  assert.equal(route.routeHopVerification, "unverified");
  assert.equal(decoded.semanticVerification, "incomplete");
});

test("resolves v0 lookup tables through a read-only finalized RPC adapter", async () => {
  const lookupKey = new PublicKey("AddressLookupTab1e1111111111111111111111111");
  const tableAddress = source;
  const tableState = new AddressLookupTableAccount({
    key: lookupKey,
    state: {
      deactivationSlot: BigInt("18446744073709551615"),
      lastExtendedSlot: 0n,
      lastExtendedSlotStartIndex: 0,
      authority: undefined,
      addresses: [tableAddress]
    }
  });
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: [new TransactionInstruction({
      programId: SystemProgram.programId,
      keys: [{ pubkey: tableAddress, isSigner: false, isWritable: true }],
      data: Buffer.alloc(0)
    })]
  }).compileToV0Message([tableState]);
  const encoded = Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");

  const tableBytes = Buffer.alloc(56 + 32);
  tableBytes.writeUInt32LE(1, 0);
  tableBytes.writeBigUInt64LE(BigInt("18446744073709551615"), 4);
  tableBytes.writeBigUInt64LE(0n, 12);
  tableBytes.writeUInt8(0, 20);
  tableBytes.writeUInt8(0, 21);
  Buffer.from(tableAddress.toBytes()).copy(tableBytes, 56);

  const resolver = createReadOnlyAddressLookupTableResolver({
    rpcUrl: "https://rpc.example.invalid",
    fetchImpl: async () => new Response(JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          context: { slot: 10 },
          value: [{
            executable: false,
            owner: "AddressLookupTab1e1111111111111111111111111",
            data: [tableBytes.toString("base64"), "base64"]
          }]
        }
      }), {
      status: 200,
      headers: { "content-type": "application/json" }
    })
  });

  const decoded = await inspectSolanaTransaction({
    transactionBase64: encoded,
    resolveAddressLookupTables: resolver
  });
  assert.equal(decoded.transactionVersion, 0);
  assert.ok(decoded.accountKeys.includes(tableAddress.toBase58()));
  const loadedPrivilege = decoded.accountKeyPrivileges.find(item => item.pubkey === tableAddress.toBase58());
  assert.equal(loadedPrivilege.isWritable, true);
  assert.equal(loadedPrivilege.isSigner, false);
  assert.equal(loadedPrivilege.privilegeScope, "message-effective-not-cpi-invocation");
});


test("binds checked token transfer source and recipient to finalized token-account state", async () => {
  const recipient = new PublicKey("SysvarC1ock11111111111111111111111111111111");
  const resolver = async descriptors => descriptors.map(item => ({
    address: item.address,
    kind: item.kind,
    tokenProgram: item.tokenProgram,
    mint: item.kind === "token-account" ? mint.toBase58() : undefined,
    owner: item.address === source.toBase58() ? payer.toBase58()
      : item.address === destination.toBase58() ? recipient.toBase58() : undefined,
    amountAtomic: "500000",
    decimals: item.kind === "mint" ? 6 : undefined,
    supplyAtomic: item.kind === "mint" ? "1000000" : undefined,
    state: item.kind === "token-account" ? "initialized" : undefined,
    initialized: item.kind === "mint" ? true : undefined,
    slot: 777
  }));
  const decoded = await inspectSolanaTransaction({
    transactionBase64: legacyBase64(checkedTransfer(tokenProgram)),
    resolveTokenAccounts: resolver,
    expectedRecipient: recipient.toBase58(),
    expectedInputMint: mint.toBase58(),
    expectedInputAmountAtomic: "123456"
  });
  assert.equal(decoded.tokenAccountEvidence.length, 1);
  assert.equal(decoded.tokenAccountEvidence[0].sourceOwner, payer.toBase58());
  assert.equal(decoded.tokenAccountEvidence[0].destinationOwner, recipient.toBase58());
  assert.equal(decoded.tokenAccountEvidence[0].mint, mint.toBase58());
  assert.equal(decoded.tokenAccountEvidence[0].amountBinding, "exact-input-amount-and-mint-bound");
  assert.equal(decoded.tokenAccountEvidence[0].finalizedSlot, 777);
  assert.equal(decoded.instructions[0].unsupportedReason, null);
  assert.deepEqual(decoded.instructions[0].semanticChecks, {
    instructionDataDecoded: true,
    requiredAuthoritySigner: true,
    tokenAccountOwnershipVerified: true,
    mintAndDecimalsVerified: true,
    finalizedSlotConsistencyVerified: true,
    amountBindingVerified: true
  });
  assert.equal(decoded.unsupportedInstructions.length, 0);
  // One verified token transfer is not proof that every transaction
  // instruction and immutable order binding has been semantically covered.
  assert.equal(decoded.semanticVerification, "partial");

  const insufficientResolver = async descriptors =>
    (await resolver(descriptors)).map(state => state.address === source.toBase58()
      ? { ...state, amountAtomic: "123455" }
      : state);
  await assert.rejects(inspectSolanaTransaction({
    transactionBase64: legacyBase64(checkedTransfer(tokenProgram)),
    resolveTokenAccounts: insufficientResolver,
    expectedRecipient: recipient.toBase58(),
    expectedInputMint: mint.toBase58(),
    expectedInputAmountAtomic: "123456"
  }), /ownership, mint, balance, decimals, or finalized-slot/);
});

test("fails closed when checked token transfer amount or mint differs from immutable order binding", async () => {
  const recipient = new PublicKey("SysvarC1ock11111111111111111111111111111111");
  const resolver = async descriptors => descriptors.map(item => ({
    address: item.address,
    kind: item.kind,
    tokenProgram: item.tokenProgram,
    mint: item.kind === "token-account" ? mint.toBase58() : undefined,
    owner: item.address === source.toBase58() ? payer.toBase58()
      : item.address === destination.toBase58() ? recipient.toBase58() : undefined,
    decimals: item.kind === "mint" ? 6 : undefined,
    initialized: item.kind === "mint" ? true : undefined,
    slot: 777
  }));
  await assert.rejects(inspectSolanaTransaction({
    transactionBase64: legacyBase64(checkedTransfer(tokenProgram)),
    resolveTokenAccounts: resolver,
    expectedRecipient: recipient.toBase58(),
    expectedInputMint: mint.toBase58(),
    expectedInputAmountAtomic: "123457"
  }), /amount or mint does not match the immutable order binding/);
  await assert.rejects(inspectSolanaTransaction({
    transactionBase64: legacyBase64(checkedTransfer(tokenProgram)),
    resolveTokenAccounts: resolver,
    expectedRecipient: recipient.toBase58(),
    expectedInputMint: mint.toBase58()
  }), /amount or mint does not match the immutable order binding/);
  await assert.rejects(inspectSolanaTransaction({
    transactionBase64: legacyBase64(checkedTransfer(tokenProgram)),
    resolveTokenAccounts: resolver,
    expectedRecipient: recipient.toBase58(),
    expectedInputMint: source.toBase58(),
    expectedInputAmountAtomic: "123456"
  }), /amount or mint does not match the immutable order binding/);
});

test("fails closed when finalized token-account ownership or mint binding mismatches", async () => {
  const recipient = new PublicKey("SysvarC1ock11111111111111111111111111111111");
  const resolver = async descriptors => descriptors.map(item => ({
    address: item.address,
    kind: item.kind,
    tokenProgram: item.tokenProgram,
    mint: item.kind === "token-account" ? destination.toBase58() : undefined,
    owner: payer.toBase58(),
    amountAtomic: item.kind === "token-account" ? "500000" : undefined,
    decimals: item.kind === "mint" ? 6 : undefined,
    initialized: item.kind === "mint" ? true : undefined,
    slot: 777
  }));
  await assert.rejects(inspectSolanaTransaction({
    transactionBase64: legacyBase64(checkedTransfer(tokenProgram)),
    resolveTokenAccounts: resolver,
    expectedRecipient: recipient.toBase58(),
    expectedInputMint: mint.toBase58(),
    expectedInputAmountAtomic: "123456"
  }), /ownership, mint, balance, decimals, or finalized-slot/);
});


async function signedJupiterRouteBase64(keypair) {
  const accounts = [
    tokenProgram, keypair.publicKey, source, destination, jupiterV6,
    mint, jupiterV6, new PublicKey("SysvarRent111111111111111111111111111111111"),
    jupiterV6
  ];
  const data = Buffer.alloc(8 + 4 + 4 + 8 + 8 + 2 + 1);
  Buffer.from([229, 23, 203, 151, 122, 227, 173, 42]).copy(data, 0);
  data.writeUInt32LE(1, 8);
  data.writeUInt8(7, 12);
  data.writeUInt8(100, 13);
  data.writeUInt8(0, 14);
  data.writeUInt8(1, 15);
  data.writeBigUInt64LE(123456n, 16);
  data.writeBigUInt64LE(120000n, 24);
  data.writeUInt16LE(50, 32);
  data.writeUInt8(0, 34);
  const instruction = new TransactionInstruction({
    programId: jupiterV6,
    keys: accounts.map((pubkey, index) => ({
      pubkey,
      isSigner: index === 1,
      isWritable: index === 2 || index === 3
    })),
    data
  });
  const message = new TransactionMessage({
    payerKey: keypair.publicKey,
    recentBlockhash: blockhash,
    instructions: [instruction]
  }).compileToV0Message();
  const transaction = new VersionedTransaction(message);
  await transaction.sign([keypair]);
  return Buffer.from(transaction.serialize()).toString("base64");
}

test("mints opaque route-plan evidence from the exact signed Jupiter outer instruction", async () => {
  const keypair = await Keypair.generate();
  const decoded = await inspectSolanaTransaction({
    transactionBase64: await signedJupiterRouteBase64(keypair)
  });
  const evidence = decoded.instructions[0].routePlanEvidence;
  assert.ok(evidence, "expected SDK-minted evidence from a signed, decoded Jupiter route instruction");
  assert.equal(decoded.transactionSignature, evidence.transactionSignature);
  assert.equal(evidence.outerInstructionIndex, 0);
  assert.equal(evidence.programId, jupiterV6.toBase58());
  assert.deepEqual(evidence.routeHops.map(hop => hop.amm), ["Raydium"]);
  assert.equal(Object.isFrozen(evidence), true);
  assert.equal(Object.isFrozen(evidence.routeHops), true);
});

test("binds inner CPI inspection to opaque decoded route evidence and finalized transaction signature", async () => {
  const keypair = await Keypair.generate();
  const decoded = await inspectSolanaTransaction({
    transactionBase64: await signedJupiterRouteBase64(keypair)
  });
  const evidence = decoded.instructions[0].routePlanEvidence;
  const finalized = {
    signatures: [decoded.transactionSignature],
    meta: {
      innerInstructions: [{
        index: 0,
        instructions: [{ programId: "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8", stackHeight: 2 }]
      }]
    }
  };
  const result = inspectBoundJupiterInnerInstructionPrograms({
    transaction: finalized,
    outerInstructionIndex: 0,
    routePlanEvidence: evidence
  });
  assert.equal(result.ok, true);
  assert.equal(result.routePlanBinding, "serialized-transaction-signature-matched-provider-metadata");
  assert.equal(result.routePlanInstructionDataBinding, "opaque-sdk-decoded-exact-outer-instruction");
  assert.equal(result.routeHopAttribution.sourceBinding, "opaque-sdk-decoded-serialized-jupiter-outer-instruction");
  assert.equal(result.routeHopAttribution.matches.length, 1);
  assert.equal(result.routeCpiVerified, false);
  assert.equal(result.providerCompletenessVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("rejects detached signatures, wrong outer indexes, and caller-forged route evidence", async () => {
  const keypair = await Keypair.generate();
  const decoded = await inspectSolanaTransaction({
    transactionBase64: await signedJupiterRouteBase64(keypair)
  });
  const evidence = decoded.instructions[0].routePlanEvidence;
  const finalized = {
    signatures: [decoded.transactionSignature],
    meta: { innerInstructions: [{ index: 0, instructions: [
      { programId: "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8", stackHeight: 2 }
    ] }] }
  };
  const wrongSignature = inspectBoundJupiterInnerInstructionPrograms({
    transaction: { ...finalized, signatures: ["11111111111111111111111111111111"] },
    outerInstructionIndex: 0,
    routePlanEvidence: evidence
  });
  const wrongIndex = inspectBoundJupiterInnerInstructionPrograms({
    transaction: finalized,
    outerInstructionIndex: 1,
    routePlanEvidence: evidence
  });
  const forged = inspectBoundJupiterInnerInstructionPrograms({
    transaction: finalized,
    outerInstructionIndex: 0,
    routePlanEvidence: { ...evidence, routeHops: [{ hopIndex: 0, amm: "MeteoraDlmm" }] }
  });
  assert.equal(wrongSignature.ok, false);
  assert.equal(wrongIndex.ok, false);
  assert.equal(forged.ok, false);
  assert.equal(wrongSignature.routeCpiVerified, false);
  assert.equal(forged.execution, "not-authorized");
});

test("does not mint opaque route evidence for unsigned serialized Jupiter transactions", async () => {
  const instruction = new TransactionInstruction({
    programId: jupiterV6,
    keys: [{ pubkey: payer, isSigner: true, isWritable: false }],
    data: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])
  });
  const decoded = await inspectSolanaTransaction({
    transactionBase64: v0Base64(instruction)
  });
  assert.equal(decoded.transactionSignature, null);
  assert.equal(decoded.instructions[0].routePlanEvidence, undefined);
});
