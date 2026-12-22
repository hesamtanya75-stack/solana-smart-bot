import test from "node:test";
import assert from "node:assert/strict";
import stage11 from "../solana-stage11-binding.js";
import stage16 from "../solana-stage16-route-binding.js";
import accountEvidence from "../solana-account-evidence.js";
import txGuard from "../tx-guard.js";
import transactionTime from "../solana-transaction-time-evidence.js";

const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TABLE = "AddressLookupTab1e1111111111111111111111111";
const A = "SysvarRent111111111111111111111111111111111";
const B = "SysvarC1ock11111111111111111111111111111111";
const SIGNATURE = "1".repeat(64);
const U64_MAX = 0xffffffffffffffffn;
const ALT_PROGRAM = "AddressLookupTab1e1111111111111111111111111";
const JUPITER = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";

function u64(bytes, offset, value) {
  let n = BigInt(value);
  for (let i = 0; i < 8; i++) { bytes[offset + i] = Number(n & 255n); n >>= 8n; }
}
function base58Bytes(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const ch of value) n = n * 58n + BigInt(alphabet.indexOf(ch));
  let hex = n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? [] : hex.match(/.{2}/g).map(x => parseInt(x, 16));
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros++;
  return Uint8Array.from([...new Array(zeros).fill(0), ...body]);
}
function altAccountData({ deactivationSlot = U64_MAX, lastExtendedSlot = 5n } = {}) {
  const bytes = new Uint8Array(56 + 64);
  u64(bytes, 0, deactivationSlot);
  u64(bytes, 8, lastExtendedSlot);
  bytes[16] = 0;
  bytes.set(base58Bytes(A), 56);
  bytes.set(base58Bytes(B), 88);
  return Buffer.from(bytes).toString("base64");
}
function fixture({ loadedWritable = [A], loadedReadonly = [B], lastExtendedSlot = 5n,
  rpcSlot = 11, deactivationSlot = U64_MAX, cpiProgram = TOKEN, signature = SIGNATURE, jupiterInstruction = null, cpiAccounts = [0], cpiGroupIndex = null, jupiterAccounts = [0, 1, 0, 1, 0, 1, 0, 1, 2], staticAccountKeys = null, messageHeader = null, cpiInstructions = null, blockTime = 1700000000, noAlt = false } = {}) {
  const transaction = {
    slot: 10,
    blockTime,
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: staticAccountKeys || (jupiterInstruction ? [SYSTEM, TOKEN, JUPITER] : [SYSTEM, TOKEN]),
        ...(messageHeader ? { header: messageHeader } : {}),
        instructions: jupiterInstruction
          ? [{ programIdIndex: 0, accounts: [], data: "" }, { programIdIndex: staticAccountKeys ? staticAccountKeys.indexOf(JUPITER) : 2, accounts: jupiterAccounts, data: jupiterInstruction }]
          : [{ programIdIndex: 0, accounts: [], data: "" }],
        addressTableLookups: noAlt ? [] : [{ accountKey: TABLE, writableIndexes: [0], readonlyIndexes: [1] }]
      }
    },
    meta: {
      err: null,
      loadedAddresses: { writable: noAlt ? [] : loadedWritable, readonly: noAlt ? [] : loadedReadonly },
      innerInstructions: [{ index: cpiGroupIndex === null ? (jupiterInstruction ? 1 : 0) : cpiGroupIndex, instructions: cpiInstructions || [{ programId: cpiProgram, accounts: cpiAccounts, stackHeight: 2 }] }]
    }
  };
  const data = altAccountData({ lastExtendedSlot, deactivationSlot });
  const rpcRequest = async (method, params) => {
    if (method === "getTransaction") return { result: transaction };
    if (method === "getBlockTime") return { result: blockTime };
    if (method === "getAccountInfo") return {
      result: { context: { slot: rpcSlot }, value: {
        owner: ALT_PROGRAM, executable: false, lamports: 1000000,
        data: [data, "base64"]
      } }
    };
    throw new Error("unexpected RPC method");
  };
  return { transaction, rpcRequest };
}
async function verify(input, overrides = {}) {
  return stage11.fetchAndVerifyStage11Evidence({
    rpcRequest: input.rpcRequest,
    signature: SIGNATURE,
    allowedCpiProgramIds: [TOKEN],
    expectedCpiProgramIds: [TOKEN],
    ...overrides
  });
}

test("Stage 11 binds CPI and ALT indexes to the same confirmed RPC transaction", async () => {
  const result = await verify(fixture());
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.transactionSlot, 10);
  assert.deepEqual(result.alt.loadedWritableAddresses, [A]);
  assert.deepEqual(result.alt.loadedReadonlyAddresses, [B]);
  assert.deepEqual(result.cpi.observedProgramIds, [TOKEN]);
  assert.equal(result.source, "solana-json-rpc");
  assert.equal(stage11.isVerifiedStage11Evidence(result), true);
  assert.equal(stage11.isVerifiedStage11Evidence({ ...result }), false);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.cpi.observedProgramIds), true);
  assert.throws(() => { result.transactionSlot = 999; }, TypeError);
});

test("Stage 11 accepts a confirmed CPI transaction with no ALT and proves the empty lookup set", async () => {
  const input = fixture({ noAlt: true });
  const result = await verify(input);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.alt.lookupTablesPresent, false);
  assert.deepEqual(result.alt.tableBindings, []);
  assert.deepEqual(result.alt.loadedWritableAddresses, []);
  assert.deepEqual(result.alt.loadedReadonlyAddresses, []);
  assert.equal(stage11.isVerifiedStage11Evidence(result), true);
});

test("Stage 11 rejects loaded writable or readonly addresses differing from on-chain ALT resolution", async () => {
  const result = await verify(fixture({ loadedWritable: [B] }));
  assert.equal(result.ok, false);
  assert.match(result.reason, /does not match resolved ALT addresses/);
});

test("Stage 11 rejects future ALT extension and an RPC snapshot older than the transaction", async () => {
  assert.equal((await verify(fixture({ lastExtendedSlot: 11n }))).ok, false);
  assert.equal((await verify(fixture({ rpcSlot: 9 }))).ok, false);
});

test("Stage 11 rejects a failed, deactivated, or unreviewed ALT account", async () => {
  assert.equal((await verify(fixture({ deactivationSlot: 9n }))).ok, false);
  const badOwner = fixture();
  const badOwnerRpc = async (method, params) => {
    const result = await badOwner.rpcRequest(method, params);
    if (method === "getAccountInfo") result.result.value.owner = SYSTEM;
    return result;
  };
  assert.equal((await verify({ ...badOwner, rpcRequest: badOwnerRpc })).ok, false);
});

test("Stage 11 rejects signature mismatch and unsuccessful confirmed transactions", async () => {
  assert.equal((await verify(fixture(), { signature: "2".repeat(64) })).ok, false);
  const failed = fixture();
  failed.transaction.meta.err = { InstructionError: [0, "failed"] };
  assert.equal((await verify(failed)).ok, false);
});

test("Stage 11 rejects unreviewed CPI and absent CPI allowlist", async () => {
  assert.equal((await verify(fixture({ cpiProgram: SYSTEM }))).ok, false);
  assert.equal((await verify(fixture(), { allowedCpiProgramIds: [] })).ok, false);
});

test("Stage 11 rejects caller-forged ALT evidence without RPC provenance", () => {
  const input = fixture();
  const forged = {
    ok: true, source: "solana-json-rpc", commitment: "confirmed",
    tableAddress: TABLE, slot: 11, lastExtendedSlot: "5",
    deactivationSlot: U64_MAX.toString(), addresses: [A, B]
  };
  const result = stage11.bindAddressLookupTables({
    transaction: input.transaction,
    altEvidenceByTable: { [TABLE]: forged }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /ALT evidence is missing/);
});


test("Stage 11 verified transaction evidence cannot be forged or cloned", async () => {
  const genuine = await verify(fixture());
  assert.equal(stage11.isVerifiedStage11Evidence(genuine), true);
  assert.equal(stage11.isVerifiedStage11Evidence({ ...genuine }), false);
  assert.equal(stage11.isVerifiedStage11Evidence({ ok: true, source: "solana-json-rpc", commitment: "confirmed" }), false);
  assert.equal(stage11.isVerifiedStage11Evidence(await verify(fixture({ cpiProgram: SYSTEM }))), false);
});


function jupiterRouteInstruction(variantTag = 7) {
  const discriminator = Buffer.from("e517cb977ae3ad2a", "hex");
  const planHeader = Buffer.alloc(4);
  planHeader.writeUInt32LE(1, 0);
  const plan = Buffer.from([variantTag, 100, 0, 1]); // exact Jupiter swap variant, 100%, input index 0, output index 1
  const amounts = Buffer.alloc(19);
  amounts.writeBigUInt64LE(1000n, 0);
  amounts.writeBigUInt64LE(900n, 8);
  amounts.writeUInt16LE(50, 16);
  amounts.writeUInt8(0, 18);
  return Buffer.concat([discriminator, planHeader, plan, amounts]).toString("base64");
}

function routeQuote(overrides = {}) {
  return {
    router: "metis",
    signature: SIGNATURE,
    inputMint: A,
    outputMint: B,
    inAmount: "1000",
    outAmount: "900",
    routePlan: [{
      percent: 100,
      swapInfo: {
        label: "Raydium",
        ammKey: A,
        inputMint: A,
        outputMint: B,
        inAmount: "1000",
        outAmount: "900"
      }
    }],
    ...overrides
  };
}

test("Stage 16 binds Jupiter route hops and aggregate amounts to the exact opaque Stage 11 transaction", async () => {
  const evidence = await verify(fixture({ jupiterInstruction: jupiterRouteInstruction(), cpiAccounts: [3] }));
  assert.equal(stage11.isVerifiedStage11Evidence(evidence), true);
  const result = stage16.evaluateRouteBinding({ stage11Evidence: evidence, routeQuote: routeQuote() });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.routeBindingVerified, true);
  assert.equal(result.signature, SIGNATURE);
  assert.equal(result.transactionSlot, 10);
  assert.equal(result.boundHops.length, 1);
  assert.equal(result.boundHops[0].protocolVariant, "Raydium");
  assert.equal(result.boundHops[0].poolAccountObservedInCpi, true);
  assert.equal(result.boundHops[0].poolCpiAssociationObserved, true);
  assert.equal(result.boundHops[0].poolCpiAssociationVerified, false);
  assert.equal(result.boundHops[0].poolCpiInvocationCount, 1);
  assert.equal(result.boundHops[0].poolCpiProgramId, TOKEN);
  assert.equal(result.poolAccountsObservedInCpi, true);
  assert.equal(result.poolCpiAssociationObserved, true);
  assert.equal(result.poolCpiAssociationVerified, false);
  assert.equal(result.quoteMintPathConsistent, true);
  assert.equal(result.poolIdentityVerified, false);
  assert.equal(result.mintBindingVerified, false);
  assert.equal(result.executionApproval, "BLOCKED");
});

test("Stage 16 verifies Raydium CLMM CPI-program association only for the exact CLMM route variant", async () => {
  const raydiumProgram = "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK";
  const evidence = await verify(fixture({
    jupiterInstruction: jupiterRouteInstruction(26),
    cpiProgram: raydiumProgram,
    cpiAccounts: [3]
  }), {
    allowedCpiProgramIds: [TOKEN, raydiumProgram],
    expectedCpiProgramIds: [raydiumProgram]
  });
  assert.equal(evidence.ok, true, evidence.reason);
  const quote = routeQuote({
    routePlan: [{
      percent: 100,
      swapInfo: { label: "RaydiumClmm", ammKey: A, inputMint: A, outputMint: B }
    }]
  });
  const result = stage16.evaluateRouteBinding({ stage11Evidence: evidence, routeQuote: quote });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.boundHops[0].poolCpiAssociationObserved, true);
  assert.equal(result.boundHops[0].poolCpiAssociationVerified, true);
  assert.equal(result.boundHops[0].poolCpiProgramId, raydiumProgram);
  assert.equal(result.poolCpiAssociationVerified, true);
  assert.equal(result.poolIdentityVerified, false);
  assert.equal(result.executionApproval, "BLOCKED");
});

test("Stage 16 rejects cloned evidence, wrong signature, and mismatched route amounts", async () => {
  const evidence = await verify(fixture({ jupiterInstruction: jupiterRouteInstruction() }));
  assert.equal(stage16.evaluateRouteBinding({
    stage11Evidence: { ...evidence }, routeQuote: routeQuote()
  }).ok, false);
  assert.equal(stage16.evaluateRouteBinding({
    stage11Evidence: evidence, routeQuote: routeQuote({ signature: "2".repeat(64) })
  }).ok, false);
  assert.equal(stage16.evaluateRouteBinding({
    stage11Evidence: evidence, routeQuote: routeQuote({ outAmount: "901" })
  }).ok, false);
});

test("Stage 16 rejects altered hop protocol, split, unsupported router, and absent Jupiter instruction", async () => {
  const evidence = await verify(fixture({ jupiterInstruction: jupiterRouteInstruction() }));
  const alteredHop = routeQuote();
  alteredHop.routePlan[0].swapInfo.label = "Meteora";
  assert.equal(stage16.evaluateRouteBinding({ stage11Evidence: evidence, routeQuote: alteredHop }).ok, false);
  const alteredSplit = routeQuote();
  alteredSplit.routePlan[0].percent = 99;
  assert.equal(stage16.evaluateRouteBinding({ stage11Evidence: evidence, routeQuote: alteredSplit }).ok, false);
  const alteredPool = routeQuote();
  alteredPool.routePlan[0].swapInfo.ammKey = TABLE;
  assert.equal(stage16.evaluateRouteBinding({ stage11Evidence: evidence, routeQuote: alteredPool }).ok, false);
  assert.equal(stage16.evaluateRouteBinding({
    stage11Evidence: evidence, routeQuote: routeQuote({ router: "jupiterz" })
  }).ok, false);
  const noRoute = await verify(fixture());
  assert.equal(stage16.evaluateRouteBinding({ stage11Evidence: noRoute, routeQuote: routeQuote() }).ok, false);
  const duplicatePoolInvocation = await verify(fixture({
    jupiterInstruction: jupiterRouteInstruction(),
    cpiInstructions: [
      { programId: TOKEN, accounts: [3], stackHeight: 2 },
      { programId: TOKEN, accounts: [3], stackHeight: 2 }
    ]
  }));
  assert.equal(stage16.evaluateRouteBinding({
    stage11Evidence: duplicatePoolInvocation, routeQuote: routeQuote()
  }).ok, false);

  const unrelatedCpi = await verify(fixture({
    jupiterInstruction: jupiterRouteInstruction(), cpiAccounts: [3], cpiGroupIndex: 0
  }));
  assert.equal(stage16.evaluateRouteBinding({
    stage11Evidence: unrelatedCpi, routeQuote: routeQuote()
  }).ok, false);
});

test("Stage 16 binds legacy route account roles and compiled signer/writable privileges", async () => {
  const WALLET = "SysvarEpochSchedu1e111111111111111111111111";
  const FEE = TABLE;
  const SOURCE = "SysvarRecentB1ockHashes11111111111111111111";
  const DESTINATION = "SysvarInstructions1111111111111111111111111";
  const VAULT = "ComputeBudget111111111111111111111111111111";
  const MINT = "Vote111111111111111111111111111111111111111";
  const EVENT = "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf";
  const staticAccountKeys = [SYSTEM, WALLET, FEE, TOKEN, SOURCE, DESTINATION, VAULT, MINT, EVENT, JUPITER];
  const input = fixture({
    jupiterInstruction: jupiterRouteInstruction(),
    cpiAccounts: [3],
    staticAccountKeys,
    jupiterAccounts: [3, 1, 4, 5, 6, 7, 2, 8, 9],
    messageHeader: {
      numRequiredSignatures: 2,
      numReadonlySignedAccounts: 1,
      numReadonlyUnsignedAccounts: 7
    }
  });
  const evidence = await verify(input);
  assert.equal(evidence.ok, true, evidence.reason);
  const expected = {
    walletPublicKey: WALLET,
    sourceTokenAccount: SOURCE,
    userDestinationTokenAccount: DESTINATION,
    destinationTokenAccount: VAULT,
    destinationMint: MINT,
    platformFeeAccount: FEE
  };
  const result = stage16.evaluateRouteAccountBinding({ stage11Evidence: evidence, expected });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.routeAccountBindingVerified, true);
  assert.deepEqual(result.resolvedAccounts, [TOKEN, WALLET, SOURCE, DESTINATION, VAULT, MINT, FEE,
    EVENT, JUPITER]);
  assert.equal(result.decodedInstruction.inAmount, "1000");
  assert.equal(result.decodedInstruction.quotedOutAmount, "900");
  assert.equal(result.executionApproval, "BLOCKED");
  assert.equal(stage16.evaluateRouteAccountBinding({ stage11Evidence: evidence, expected: {
    ...expected, destinationMint: SOURCE
  }}).ok, false);
  assert.equal(stage16.evaluateRouteTokenAccountBinding({
    routeAccountBinding: { ...result },
    walletPublicKey: WALLET,
    expectedInputMint: SOURCE,
    expectedOutputMint: MINT
  }).ok, false);
  assert.equal(stage16.evaluateRouteTokenAccountBinding({
    routeAccountBinding: result,
    walletPublicKey: WALLET,
    expectedInputMint: SOURCE,
    expectedOutputMint: MINT
  }).ok, false);
  assert.equal(stage16.evaluateRouteDestinationVaultBinding({
    routeAccountBinding: result,
    expectedOutputMint: MINT,
    expectedVaultAuthority: WALLET,
    walletTokenEvidence: { ok: true, walletTokenEvidenceBound: true, sharedRpcContextSlot: 11 }
  }).ok, false);

  // Positive Stage 16.3 integration: obtain genuine Stage 11, ATA and vault
  // evidence from one confirmed RPC context, then bind it through the opaque
  // Stage 16 interfaces. No execution approval is ever granted.
  const wallet = "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy";
  const inputMint = "So11111111111111111111111111111111111111112";
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const sourceAta = await accountEvidence.deriveAssociatedTokenAddress(wallet, inputMint);
  const destinationAta = await accountEvidence.deriveAssociatedTokenAddress(wallet, outputMint);
  const vaultAddress = "9xQeWvG816bUx9EPjHmaT23yvVMqQhG5Y4M9nqR7V4m";
  const eventAuthority = "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf";
  const feeAccount = "SysvarEpochSchedu1e111111111111111111111111";
  const keys = [SYSTEM, wallet, feeAccount, TOKEN, sourceAta, destinationAta,
    vaultAddress, outputMint, eventAuthority, JUPITER];
  const txInput = fixture({
    jupiterInstruction: jupiterRouteInstruction(),
    cpiAccounts: [3],
    staticAccountKeys: keys,
    jupiterAccounts: [3, 1, 4, 5, 6, 7, 2, 8, 9],
    messageHeader: { numRequiredSignatures: 2, numReadonlySignedAccounts: 1, numReadonlyUnsignedAccounts: 7 }
  });
  const authenticStage11 = await verify(txInput);
  assert.equal(authenticStage11.ok, true, authenticStage11.reason);
  const authenticRoute = stage16.evaluateRouteAccountBinding({
    stage11Evidence: authenticStage11,
    expected: {
      walletPublicKey: wallet,
      sourceTokenAccount: sourceAta,
      userDestinationTokenAccount: destinationAta,
      destinationTokenAccount: vaultAddress,
      destinationMint: outputMint,
      platformFeeAccount: feeAccount
    }
  });
  assert.equal(authenticRoute.ok, true, authenticRoute.reason);

  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const decodeKey = value => {
    let n = 0n; for (const ch of value) n = n * 58n + BigInt(alphabet.indexOf(ch));
    let hex = n.toString(16); if (hex.length % 2) hex = "0" + hex;
    const body = hex === "00" ? [] : hex.match(/.{2}/g).map(v => parseInt(v, 16));
    let zeroes = 0; while (zeroes < value.length && value[zeroes] === "1") zeroes++;
    return Uint8Array.from([...new Array(zeroes).fill(0), ...body]);
  };
  const rpcAccount = (owner, bytes, lamports = 2039280) => ({
    owner, executable: false, lamports,
    data: [Buffer.from(bytes).toString("base64"), "base64"]
  });
  const makeToken = (mint, authority, amount) => {
    const bytes = new Uint8Array(165);
    bytes.set(decodeKey(mint), 0);
    bytes.set(decodeKey(authority), 32);
    new DataView(bytes.buffer).setBigUint64(64, BigInt(amount), true);
    bytes[108] = 1;
    return bytes;
  };
  const makeMint = () => { const bytes = new Uint8Array(82); bytes[45] = 1; return bytes; };
  const makeWsolMint = () => { const bytes = new Uint8Array(82); bytes[44] = 9; bytes[45] = 1; return bytes; };
  const makeWsolToken = (amount) => {
    const bytes = makeToken(inputMint, wallet, amount);
    const view = new DataView(bytes.buffer);
    view.setUint32(109, 1, true);
    view.setBigUint64(113, 2039280n, true);
    return rpcAccount(TOKEN, bytes, 2039280 + amount);
  };
  const rpcFor = (accounts, slot = 11) => async () => ({
    result: { context: { slot }, value: accounts }
  });
  const sourceRpc = await accountEvidence.fetchAndVerifyWrappedSolAtaEvidence({
    wallet,
    rpcRequest: rpcFor([makeWsolToken(1000), rpcAccount(TOKEN, makeWsolMint())])
  });
  const destinationRpc = await accountEvidence.fetchAndVerifyClassicSplAtaEvidence({
    wallet, mint: outputMint, expectedAmount: "0",
    rpcRequest: rpcFor([rpcAccount(TOKEN, makeToken(outputMint, wallet, 0)), rpcAccount(TOKEN, makeMint())])
  });
  assert.equal(sourceRpc.ok, true, sourceRpc.reason);
  assert.equal(accountEvidence.isVerifiedWrappedSolAtaEvidence(sourceRpc), true);
  const walletBound = stage16.evaluateRouteTokenAccountBinding({
    routeAccountBinding: authenticRoute,
    walletPublicKey: wallet,
    expectedInputMint: inputMint,
    expectedOutputMint: outputMint,
    sourceEvidence: sourceRpc,
    userDestinationEvidence: destinationRpc
  });
  assert.equal(walletBound.ok, true, walletBound.reason);
  assert.equal(walletBound.sourceBalanceCoversInput, true);
  assert.equal(walletBound.wsolAccountStateVerified, true);
  assert.equal(walletBound.wsolLamports, "2040280");
  assert.equal(walletBound.wsolRentExemptReserveLamports, "2039280");
  assert.equal(walletBound.sharedRpcContextSlot, 11);

  const insufficientSource = await accountEvidence.fetchAndVerifyWrappedSolAtaEvidence({
    wallet,
    rpcRequest: rpcFor([makeWsolToken(999), rpcAccount(TOKEN, makeWsolMint())])
  });
  assert.equal(stage16.evaluateRouteTokenAccountBinding({
    routeAccountBinding: authenticRoute, walletPublicKey: wallet,
    expectedInputMint: inputMint, expectedOutputMint: outputMint,
    sourceEvidence: insufficientSource, userDestinationEvidence: destinationRpc
  }).ok, false);
  const wrongSlotDestination = await accountEvidence.fetchAndVerifyClassicSplAtaEvidence({
    wallet, mint: outputMint, expectedAmount: "0",
    rpcRequest: rpcFor([rpcAccount(TOKEN, makeToken(outputMint, wallet, 0)), rpcAccount(TOKEN, makeMint())], 12)
  });
  assert.equal(stage16.evaluateRouteTokenAccountBinding({
    routeAccountBinding: authenticRoute, walletPublicKey: wallet,
    expectedInputMint: inputMint, expectedOutputMint: outputMint,
    sourceEvidence: sourceRpc, userDestinationEvidence: wrongSlotDestination
  }).ok, false);

  const vaultRpc = await accountEvidence.fetchAndVerifyClassicSplTokenVaultEvidence({
    tokenAccountAddress: vaultAddress,
    expectedAuthority: wallet,
    expectedMint: outputMint,
    rpcRequest: rpcFor([rpcAccount(TOKEN, makeToken(outputMint, wallet, 5000)), rpcAccount(TOKEN, makeMint())])
  });
  const vaultBound = stage16.evaluateRouteDestinationVaultBinding({
    routeAccountBinding: authenticRoute,
    expectedOutputMint: outputMint,
    expectedVaultAuthority: wallet,
    vaultEvidence: vaultRpc,
    walletTokenEvidence: walletBound
  });
  assert.equal(vaultBound.ok, false);
  assert.match(vaultBound.reason, /independent AMM vault-authority provenance is unavailable/);
  assert.equal(vaultBound.executionApproval, "BLOCKED");

  const wrongAuthorityVault = await accountEvidence.fetchAndVerifyClassicSplTokenVaultEvidence({
    tokenAccountAddress: vaultAddress,
    expectedAuthority: SYSTEM,
    expectedMint: outputMint,
    rpcRequest: rpcFor([rpcAccount(TOKEN, makeToken(outputMint, wallet, 5000)), rpcAccount(TOKEN, makeMint())])
  });
  assert.equal(wrongAuthorityVault.ok, false);
  const callerSuppliedAuthorityIsNotProof = stage16.evaluateRouteDestinationVaultBinding({
    routeAccountBinding: authenticRoute, expectedOutputMint: outputMint,
    expectedVaultAuthority: wallet, vaultEvidence: vaultRpc,
    walletTokenEvidence: walletBound
  });
  assert.equal(callerSuppliedAuthorityIsNotProof.ok, false);
  assert.match(callerSuppliedAuthorityIsNotProof.reason, /independent AMM vault-authority provenance is unavailable/);
  assert.equal(stage16.evaluateRouteDestinationVaultBinding({
    routeAccountBinding: authenticRoute, expectedOutputMint: outputMint,
    expectedVaultAuthority: wallet, vaultEvidence: wrongAuthorityVault,
    walletTokenEvidence: walletBound
  }).ok, false);

  const wrongMintVault = await accountEvidence.fetchAndVerifyClassicSplTokenVaultEvidence({
    tokenAccountAddress: vaultAddress,
    expectedAuthority: wallet,
    expectedMint: inputMint,
    rpcRequest: rpcFor([rpcAccount(TOKEN, makeToken(outputMint, wallet, 5000)), rpcAccount(TOKEN, makeMint())])
  });
  assert.equal(wrongMintVault.ok, false);
  assert.equal(stage16.evaluateRouteDestinationVaultBinding({
    routeAccountBinding: authenticRoute, expectedOutputMint: outputMint,
    expectedVaultAuthority: wallet, vaultEvidence: wrongMintVault,
    walletTokenEvidence: walletBound
  }).ok, false);
});

test("Stage 11 exposes only an immutable transaction snapshot for authentic evidence", async () => {
  const evidence = await verify(fixture());
  const transaction = stage11.getVerifiedStage11Transaction(evidence);
  assert.ok(transaction);
  assert.equal(Object.isFrozen(transaction), true);
  assert.equal(Object.isFrozen(transaction.transaction.message.instructions), true);
  assert.equal(stage11.getVerifiedStage11Transaction({ ...evidence }), null);
  assert.throws(() => { transaction.slot = 999; }, TypeError);
});


test("Stage 16 Route Account and CPI evidence bind opaquely to Transaction Guard on one signature and slot", async () => {
  const WALLET = "SysvarEpochSchedu1e111111111111111111111111";
  const FEE = TABLE;
  const SOURCE = "SysvarRecentB1ockHashes11111111111111111111";
  const DESTINATION = "SysvarInstructions1111111111111111111111111";
  const VAULT = "ComputeBudget111111111111111111111111111111";
  const MINT = "Vote111111111111111111111111111111111111111";
  const EVENT = "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf";
  const staticAccountKeys = [SYSTEM, WALLET, FEE, TOKEN, SOURCE, DESTINATION, VAULT, MINT, EVENT, JUPITER];
  const transactionFixture = fixture({
    jupiterInstruction: jupiterRouteInstruction(),
    cpiAccounts: [10],
    staticAccountKeys,
    jupiterAccounts: [3, 1, 4, 5, 6, 7, 2, 8, 9],
    messageHeader: { numRequiredSignatures: 2, numReadonlySignedAccounts: 1, numReadonlyUnsignedAccounts: 7 }
  });
  const evidence = await verify(transactionFixture);
  assert.equal(evidence.ok, true, evidence.reason);
  const expected = {
    walletPublicKey: WALLET,
    sourceTokenAccount: SOURCE,
    userDestinationTokenAccount: DESTINATION,
    destinationTokenAccount: VAULT,
    destinationMint: MINT,
    platformFeeAccount: FEE
  };
  const routeAccountBinding = stage16.evaluateRouteAccountBinding({ stage11Evidence: evidence, expected });
  assert.equal(routeAccountBinding.ok, true, routeAccountBinding.reason);
  const routeBinding = stage16.evaluateRouteBinding({ stage11Evidence: evidence, routeQuote: routeQuote() });
  assert.equal(routeBinding.ok, true, routeBinding.reason);
  const withoutTimeMetadata = stage16.createTransactionGuardEvidence({
    stage11Evidence: evidence, routeBinding, routeAccountBinding
  });
  assert.equal(withoutTimeMetadata.ok, true, withoutTimeMetadata.reason);
  assert.equal(withoutTimeMetadata.transactionBlockTimeMetadataBound, false);
  assert.equal(withoutTimeMetadata.historicalPoolStateVerified, false);

  const blockTimeEvidence = await transactionTime.fetchAndVerifyTransactionBlockTimeEvidence({
    stage11Evidence: evidence, routeBinding, rpcRequest: transactionFixture.rpcRequest
  });
  assert.equal(blockTimeEvidence.ok, true, blockTimeEvidence.reason);
  const guardEvidence = stage16.createTransactionGuardEvidence({
    stage11Evidence: evidence, routeBinding, routeAccountBinding,
    transactionBlockTimeEvidence: blockTimeEvidence
  });
  assert.equal(stage16.isVerifiedTransactionGuardEvidence(guardEvidence), true);
  assert.equal(guardEvidence.transactionBlockTimeMetadataBound, true);
  assert.equal(guardEvidence.transactionBlockTimeUnixSeconds, 1700000000);
  assert.equal(guardEvidence.historicalPoolStateVerified, false);
  assert.equal(guardEvidence.signature, SIGNATURE);
  assert.equal(guardEvidence.transactionSlot, 10);
  assert.equal(guardEvidence.cpiEvidenceVerified, true);
  assert.equal(guardEvidence.executionApproval, "BLOCKED");

  const guarded = txGuard.guardJupiterTransactionWithRouteEvidence({
    routeEvidence: guardEvidence,
    transactionBase64: "not-base64",
    config: {}
  });
  assert.equal(guarded.ok, false);
  assert.equal(guarded.routeEvidenceBound, true);
  assert.equal(guarded.cpiEvidenceBound, true);
  assert.equal(guarded.executionApproval, "BLOCKED");
  assert.match(guarded.reason, /invalid public key/);

  const forged = txGuard.guardJupiterTransactionWithRouteEvidence({
    routeEvidence: { ...guardEvidence },
    transactionBase64: "not-base64",
    config: {}
  });
  assert.equal(forged.ok, false);
  assert.equal(forged.routeEvidenceBound, undefined);
  assert.equal(forged.executionApproval, "BLOCKED");

  const mismatched = stage16.createTransactionGuardEvidence({
    stage11Evidence: evidence,
    routeBinding: { ...routeBinding },
    routeAccountBinding
  });
  assert.equal(mismatched.ok, false);
  assert.equal(mismatched.executionApproval, "BLOCKED");

  const forgedTime = stage16.createTransactionGuardEvidence({
    stage11Evidence: evidence, routeBinding, routeAccountBinding,
    transactionBlockTimeEvidence: { ...blockTimeEvidence }
  });
  assert.equal(forgedTime.ok, false);
  assert.equal(forgedTime.executionApproval, "BLOCKED");
});


test("Stage 16 binds Solana blockTime metadata to the authentic Stage 11 signature and slot", async () => {
  const input = fixture({ jupiterInstruction: jupiterRouteInstruction(), cpiAccounts: [3] });
  const stage11Evidence = await verify(input);
  assert.equal(stage11Evidence.ok, true, stage11Evidence.reason);
  const routeBinding = stage16.evaluateRouteBinding({ stage11Evidence, routeQuote: routeQuote() });
  assert.equal(routeBinding.ok, true, routeBinding.reason);

  const evidence = await transactionTime.fetchAndVerifyTransactionBlockTimeEvidence({
    stage11Evidence,
    routeBinding,
    rpcRequest: input.rpcRequest
  });
  assert.equal(evidence.ok, true, evidence.reason);
  assert.equal(transactionTime.isVerifiedTransactionBlockTimeEvidence(evidence), true);
  assert.equal(evidence.signature, SIGNATURE);
  assert.equal(evidence.transactionSlot, 10);
  assert.equal(evidence.blockTimeUnixSeconds, 1700000000);
  assert.equal(evidence.commitment, "confirmed");
  assert.equal(evidence.historicalPoolStateVerified, false);
  assert.equal(evidence.executionApproval, "BLOCKED");
  assert.equal(transactionTime.isVerifiedTransactionBlockTimeEvidence({ ...evidence }), false);
});

test("Stage 16 transaction blockTime binding rejects forged evidence, null timestamps, and RPC disagreement", async () => {
  const input = fixture({ jupiterInstruction: jupiterRouteInstruction(), cpiAccounts: [3] });
  const stage11Evidence = await verify(input);
  const routeBinding = stage16.evaluateRouteBinding({ stage11Evidence, routeQuote: routeQuote() });

  assert.equal((await transactionTime.fetchAndVerifyTransactionBlockTimeEvidence({
    stage11Evidence: { ...stage11Evidence }, routeBinding, rpcRequest: input.rpcRequest
  })).ok, false);

  const otherSignature = "2".repeat(64);
  const otherInput = fixture({ signature: otherSignature, jupiterInstruction: jupiterRouteInstruction(), cpiAccounts: [3] });
  const otherStage11 = await verify(otherInput, { signature: otherSignature });
  const otherRoute = stage16.evaluateRouteBinding({
    stage11Evidence: otherStage11, routeQuote: routeQuote({ signature: otherSignature })
  });
  assert.equal(otherRoute.ok, true, otherRoute.reason);
  assert.equal((await transactionTime.fetchAndVerifyTransactionBlockTimeEvidence({
    stage11Evidence, routeBinding: otherRoute, rpcRequest: input.rpcRequest
  })).ok, false);
  assert.equal((await transactionTime.fetchAndVerifyTransactionBlockTimeEvidence({
    stage11Evidence, routeBinding: { ...routeBinding }, rpcRequest: input.rpcRequest
  })).ok, false);

  const missingTime = fixture({ blockTime: null, jupiterInstruction: jupiterRouteInstruction(), cpiAccounts: [3] });
  const missingEvidence = await verify(missingTime);
  const missingRoute = stage16.evaluateRouteBinding({ stage11Evidence: missingEvidence, routeQuote: routeQuote() });
  assert.equal((await transactionTime.fetchAndVerifyTransactionBlockTimeEvidence({
    stage11Evidence: missingEvidence, routeBinding: missingRoute, rpcRequest: missingTime.rpcRequest
  })).ok, false);

  const mismatchRpc = async (method, params) => {
    if (method === "getBlockTime") return { result: 1700000001 };
    return input.rpcRequest(method, params);
  };
  assert.equal((await transactionTime.fetchAndVerifyTransactionBlockTimeEvidence({
    stage11Evidence, routeBinding, rpcRequest: mismatchRpc
  })).ok, false);
});
