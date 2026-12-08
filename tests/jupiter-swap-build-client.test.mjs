import test from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { createReadOnlyAddressLookupTableResolver } from "../solana-readonly-lookup-table-rpc.js";
import { fetchJupiterSwapBuild, prepareUnsignedJupiterSwap } from "../jupiter-swap-build-client.js";

const inputMint = "So11111111111111111111111111111111111111112";
const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const taker = "11111111111111111111111111111111";
const programId = "ComputeBudget111111111111111111111111111111";
const amountAtomic = "100000000";
const limit = Buffer.alloc(5); limit[0] = 2; limit.writeUInt32LE(1_400_000, 1);
const swapInstruction = {
  programId, accounts: [{ pubkey: taker, isSigner: true, isWritable: true }],
  data: Buffer.from([1, 2, 3]).toString("base64")
};
const validBody = {
  inputMint, outputMint, inAmount: amountAtomic, outAmount: "12000000",
  otherAmountThreshold: "11800000", computeBudgetInstructions: [{
    programId, accounts: [], data: limit.toString("base64")
  }], setupInstructions: [], swapInstruction, cleanupInstruction: null,
  otherInstructions: [], addressesByLookupTableAddress: {}
};
const response = (body, status = 200, headers = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });

test("requests raw Jupiter v2 build instructions with exact order binding", async () => {
  let request;
  const result = await fetchJupiterSwapBuild({
    inputMint, outputMint, amountAtomic, taker, slippageBps: 75, apiKey: "test-key",
    fetchImpl: async (url, options) => {
      request = { url: new URL(url), options };
      return response(validBody);
    }
  });
  assert.equal(request.url.origin + request.url.pathname, "https://api.jup.ag/swap/v2/build");
  assert.equal(request.url.searchParams.get("taker"), taker);
  assert.equal(request.url.searchParams.get("slippageBps"), "75");
  assert.equal(request.options.headers["x-api-key"], "test-key");
  assert.equal(request.options.redirect, "error");
  assert.equal(result.taker, taker);
  assert.equal(result.evidenceClass, "provider-response-unverified");
  assert.equal(result.transactionAssembly, "not-performed");
  assert.equal(result.execution, "not-authorized");
});

test("rejects malformed request bindings before network access", async () => {
  let calls = 0;
  await assert.rejects(fetchJupiterSwapBuild({
    inputMint, outputMint, amountAtomic: "1e8", taker,
    fetchImpl: async () => { calls++; return response(validBody); }
  }), /request binding/);
  await assert.rejects(fetchJupiterSwapBuild({
    inputMint, outputMint, amountAtomic, taker, slippageBps: 10001,
    fetchImpl: async () => { calls++; return response(validBody); }
  }), /request binding/);
  assert.equal(calls, 0);
});

test("rejects mismatched mints, amount, taker, and minimum-output claims", async () => {
  for (const patch of [
    { inputMint: outputMint }, { outputMint: inputMint }, { inAmount: "999" },
    { taker: outputMint }, { otherAmountThreshold: "13000000" }
  ]) {
    await assert.rejects(fetchJupiterSwapBuild({
      inputMint, outputMint, amountAtomic, taker,
      fetchImpl: async () => response({ ...validBody, ...patch })
    }), /does not match/);
  }
});

test("rejects unknown compute-budget programs, malformed metas, and missing taker signer", async () => {
  await assert.rejects(fetchJupiterSwapBuild({
    inputMint, outputMint, amountAtomic, taker,
    fetchImpl: async () => response({
      ...validBody,
      computeBudgetInstructions: [{ ...validBody.computeBudgetInstructions[0], programId: taker }]
    })
  }), /instruction envelope/);
  await assert.rejects(fetchJupiterSwapBuild({
    inputMint, outputMint, amountAtomic, taker,
    fetchImpl: async () => response({
      ...validBody,
      swapInstruction: { ...swapInstruction, accounts: [{ pubkey: taker, isSigner: "yes", isWritable: true }] }
    })
  }), /account meta/);
  await assert.rejects(fetchJupiterSwapBuild({
    inputMint, outputMint, amountAtomic, taker,
    fetchImpl: async () => response({
      ...validBody,
      swapInstruction: { ...swapInstruction, accounts: [] }
    })
  }), /omit the requested taker signer/);
});

test("rejects tip instructions and malformed lookup-table addresses", async () => {
  await assert.rejects(fetchJupiterSwapBuild({
    inputMint, outputMint, amountAtomic, taker,
    fetchImpl: async () => response({ ...validBody, tipInstruction: swapInstruction })
  }), /supported schema/);
  await assert.rejects(fetchJupiterSwapBuild({
    inputMint, outputMint, amountAtomic, taker,
    fetchImpl: async () => response({
      ...validBody, addressesByLookupTableAddress: { invalid: [taker] }
    })
  }), /lookup table map/);
});

test("fails closed on HTTP, malformed JSON, and oversized responses", async () => {
  await assert.rejects(fetchJupiterSwapBuild({
    inputMint, outputMint, amountAtomic, taker,
    fetchImpl: async () => response({}, 429)
  }), /HTTP 429/);
  await assert.rejects(fetchJupiterSwapBuild({
    inputMint, outputMint, amountAtomic, taker,
    fetchImpl: async () => new Response("{", { status: 200 })
  }), /valid JSON/);
  await assert.rejects(fetchJupiterSwapBuild({
    inputMint, outputMint, amountAtomic, taker,
    fetchImpl: async () => response(" ".repeat(256 * 1024 + 1))
  }), /safe size limit/);
});

test("does not leak API keys in provider failures", async () => {
  await assert.rejects(fetchJupiterSwapBuild({
    inputMint, outputMint, amountAtomic, taker, apiKey: "sensitive-key",
    fetchImpl: async () => { throw new Error("sensitive-key network error"); }
  }), error => {
    assert.doesNotMatch(error.message, /sensitive-key/);
    return true;
  });
});


test("composes Jupiter /build with the unsigned builder without semantic or execution authorization", async () => {
  const systemProgram = "11111111111111111111111111111111";
  const buildBody = {
    inputMint, outputMint, inAmount: amountAtomic, outAmount: "12000000",
    otherAmountThreshold: "11800000",
    computeBudgetInstructions: [], setupInstructions: [],
    swapInstruction: {
      programId: systemProgram,
      accounts: [{ pubkey: taker, isSigner: true, isWritable: true }],
      data: Buffer.from([1, 2, 3]).toString("base64")
    },
    cleanupInstruction: null, otherInstructions: [],
    addressesByLookupTableAddress: {}
  };
  const result = await prepareUnsignedJupiterSwap({
    expected: {
      side: "buy", owner: taker, inputMint, outputMint,
      amountAtomic, minimumOutputAtomic: "11000000",
      maxFeeLamports: "10000", allowedProgramIds: [systemProgram]
    },
    recentBlockhash: taker,
    fetchImpl: async () => response(buildBody)
  });
  assert.equal(result.ok, true);
  assert.equal(result.semanticVerification, "incomplete");
  assert.equal(result.quoteEvidenceClass, "provider-response-unverified");
  assert.equal(result.transactionInspectionClass, "decoded-structural-only");
  assert.equal(result.transactionInspection.transactionVersion, 0);
  assert.equal(result.transactionInspection.isSigned, false);
  assert.equal(result.transactionInspection.nonZeroSignatureCount, 0);
  assert.equal(result.transactionInspection.requiredSignerCount, 1);
  assert.deepEqual(result.transactionInspection.signerPublicKeys, [taker]);
  assert.equal(result.transactionInspection.feePayer, taker);
  assert.equal(result.transactionInspection.recentBlockhash, taker);
  assert.equal(result.transactionInspection.instructionCount, result.instructionCount);
  assert.deepEqual(result.transactionInspection.programIds, [systemProgram]);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
  assert.ok(typeof result.transactionBase64 === "string");
});


test("integrates prepareUnsignedJupiterSwap, SDK inspection, and the finalized ALT resolver end to end", async () => {
  const systemProgram = "11111111111111111111111111111111";
  const tableKey = new PublicKey("AddressLookupTab1e1111111111111111111111111");
  const tableAddress = new PublicKey(inputMint);
  const tableBytes = Buffer.alloc(56 + 32);
  tableBytes.writeUInt32LE(1, 0);
  tableBytes.writeBigUInt64LE(0xffffffffffffffffn, 4);
  tableBytes.writeBigUInt64LE(9n, 12);
  tableBytes.writeUInt8(0, 20);
  tableBytes.writeUInt8(0, 21);
  Buffer.from(tableAddress.toBytes()).copy(tableBytes, 56);

  const rpcRequests = [];
  const resolveAddressLookupTables = createReadOnlyAddressLookupTableResolver({
    rpcUrl: "https://rpc.example.invalid",
    fetchImpl: async (_url, init) => {
      rpcRequests.push(JSON.parse(init.body));
      return response({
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
      });
    }
  });

  const buildBody = {
    inputMint, outputMint, inAmount: amountAtomic, outAmount: "12000000",
    otherAmountThreshold: "11800000",
    computeBudgetInstructions: [], setupInstructions: [],
    swapInstruction: {
      programId: systemProgram,
      accounts: [
        { pubkey: taker, isSigner: true, isWritable: true },
        { pubkey: inputMint, isSigner: false, isWritable: false }
      ],
      data: Buffer.from([1, 2, 3]).toString("base64")
    },
    cleanupInstruction: null,
    otherInstructions: [],
    addressesByLookupTableAddress: {
      [tableKey.toBase58()]: [inputMint]
    }
  };

  const result = await prepareUnsignedJupiterSwap({
    expected: {
      side: "buy", owner: taker, inputMint, outputMint,
      amountAtomic, minimumOutputAtomic: "11000000",
      maxFeeLamports: "10000", allowedProgramIds: [systemProgram]
    },
    recentBlockhash: taker,
    fetchImpl: async () => response(buildBody),
    resolveAddressLookupTables
  });

  assert.equal(result.ok, true);
  assert.equal(result.transactionInspectionClass, "decoded-structural-only");
  assert.equal(result.transactionInspection.transactionVersion, 0);
  assert.equal(result.transactionInspection.isSigned, false);
  assert.equal(result.transactionInspection.nonZeroSignatureCount, 0);
  assert.deepEqual(result.transactionInspection.signerPublicKeys, [taker]);
  assert.equal(result.transactionInspection.feePayer, taker);
  assert.deepEqual(result.transactionInspection.accountKeys.includes(inputMint), true);
  assert.equal(result.transactionInspection.accountKeyPrivileges.find(
    account => account.pubkey === inputMint
  ).isWritable, false);
  assert.equal(result.transactionInspection.instructionCount, 1);
  assert.equal(result.transactionInspection.programIds.includes(systemProgram), true);
  assert.equal(rpcRequests.length, 1); // builder and inspector reuse one finalized ALT snapshot
  for (const request of rpcRequests) {
    assert.equal(request.method, "getMultipleAccounts");
    assert.deepEqual(request.params[0], [tableKey.toBase58()]);
    assert.deepEqual(request.params[1], { commitment: "finalized", encoding: "base64" });
  }
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});


test("does not assemble when Jupiter build output violates the immutable minimum output", async () => {
  const systemProgram = "11111111111111111111111111111111";
  const buildBody = {
    inputMint, outputMint, inAmount: amountAtomic, outAmount: "9000000",
    otherAmountThreshold: "8000000",
    computeBudgetInstructions: [], setupInstructions: [],
    swapInstruction: {
      programId: systemProgram,
      accounts: [{ pubkey: taker, isSigner: true, isWritable: true }],
      data: Buffer.from([1, 2, 3]).toString("base64")
    },
    cleanupInstruction: null, otherInstructions: [],
    addressesByLookupTableAddress: {}
  };
  const result = await prepareUnsignedJupiterSwap({
    expected: {
      side: "sell", owner: taker, inputMint, outputMint,
      amountAtomic, minimumOutputAtomic: "10000000",
      maxFeeLamports: "10000", allowedProgramIds: [systemProgram]
    },
    recentBlockhash: taker,
    fetchImpl: async () => response(buildBody)
  });
  assert.equal(result.ok, false);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});


test("public preparation boundary contains hostile Proxy and accessor inputs", async () => {
  const hostileProxy = new Proxy({}, {
    get() { throw new Error("hostile input getter"); },
    ownKeys() { throw new Error("hostile input keys"); }
  });
  const hostileAccessor = {};
  Object.defineProperty(hostileAccessor, "expected", {
    enumerable: true,
    get() { throw new Error("hostile expected accessor"); }
  });

  for (const input of [hostileProxy, hostileAccessor]) {
    const result = await prepareUnsignedJupiterSwap(input);
    assert.equal(result.ok, false);
    assert.equal(result.mode, "unsigned-swap-construction-only");
    assert.equal(result.execution, "not-authorized");
    assert.equal(result.signed, false);
    assert.equal(result.submitted, false);
  }
});


test("requires finalized token-account ownership and amount evidence for Jupiter route construction", async () => {
  const jupiterV6 = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
  const tokenProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const sourceTokenAccount = "SysvarC1ock11111111111111111111111111111111";
  const destinationTokenAccount = "SysvarRent111111111111111111111111111111111";
  const rentSysvar = "SysvarRecentB1ockHashes11111111111111111111";
  const routeData = Buffer.alloc(35);
  Buffer.from([229, 23, 203, 151, 122, 227, 173, 42]).copy(routeData, 0);
  routeData.writeUInt32LE(1, 8);
  routeData.writeUInt8(7, 12);
  routeData.writeUInt8(100, 13);
  routeData.writeUInt8(0, 14);
  routeData.writeUInt8(1, 15);
  routeData.writeBigUInt64LE(BigInt(amountAtomic), 16);
  routeData.writeBigUInt64LE(12000000n, 24);
  routeData.writeUInt16LE(50, 32);
  routeData.writeUInt8(0, 34);

  const routeAccounts = [
    tokenProgram, taker, sourceTokenAccount, destinationTokenAccount,
    jupiterV6, outputMint, jupiterV6, rentSysvar, jupiterV6, rentSysvar
  ];
  const buildBody = {
    inputMint, outputMint, inAmount: amountAtomic, outAmount: "12000000",
    otherAmountThreshold: "11940000",
    computeBudgetInstructions: [], setupInstructions: [],
    swapInstruction: {
      programId: jupiterV6,
      accounts: routeAccounts.map((pubkey, index) => ({
        pubkey,
        isSigner: index === 1,
        isWritable: index === 2 || index === 3
      })),
      data: routeData.toString("base64")
    },
    cleanupInstruction: null, otherInstructions: [],
    addressesByLookupTableAddress: {}
  };
  const expected = {
    side: "buy", owner: taker, inputMint, outputMint, amountAtomic,
    minimumOutputAtomic: "11940000", maxFeeLamports: "10000",
    allowedProgramIds: [jupiterV6]
  };
  const input = {
    expected,
    recentBlockhash: taker,
    slippageBps: 50,
    fetchImpl: async () => response(buildBody)
  };

  const withoutResolver = await prepareUnsignedJupiterSwap(input);
  assert.equal(withoutResolver.ok, false);
  assert.match(withoutResolver.reason, /finalized token-account ownership/);

  const resolveTokenAccounts = async descriptors => descriptors.map(item => {
    if (item.kind === "token-account") {
      const isSource = item.address === sourceTokenAccount;
      return {
        address: item.address,
        kind: item.kind,
        tokenProgram: item.tokenProgram,
        mint: isSource ? inputMint : outputMint,
        owner: taker,
        amountAtomic: isSource ? "200000000" : "0",
        slot: 777
      };
    }
    return {
      address: item.address,
      kind: item.kind,
      tokenProgram: item.tokenProgram,
      decimals: item.address === inputMint ? 9 : 6,
      initialized: true,
      slot: 777
    };
  });

  const result = await prepareUnsignedJupiterSwap({
    ...input,
    resolveTokenAccounts
  });
  assert.equal(result.ok, true);
  assert.equal(result.transactionInspectionClass, "finalized-account-state-bound-structural-only");
  assert.equal(result.semanticVerification, "incomplete");
  assert.equal(result.transactionInspection.tokenAccountEvidence.length, 1);
  assert.equal(result.transactionInspection.tokenAccountEvidence[0].sourceOwner, taker);
  assert.equal(result.transactionInspection.tokenAccountEvidence[0].destinationOwner, taker);
  assert.equal(result.transactionInspection.tokenAccountEvidence[0].inputMint, inputMint);
  assert.equal(result.transactionInspection.tokenAccountEvidence[0].outputMint, outputMint);
  assert.equal(result.transactionInspection.tokenAccountEvidence[0].amountBinding, "exact-in-bound");
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.signed, false);
  assert.equal(result.submitted, false);
});


test("rejects incomplete immutable order bindings before contacting Jupiter", async () => {
  const base = {
    expected: {
      side: "buy", owner: taker, inputMint, outputMint,
      amountAtomic, minimumOutputAtomic: "11000000",
      maxFeeLamports: "10000", allowedProgramIds: [programId]
    },
    recentBlockhash: taker
  };
  const invalidCases = [
    input => { delete input.expected.minimumOutputAtomic; },
    input => { input.expected.minimumOutputAtomic = "0"; },
    input => { input.expected.maxFeeLamports = "4999"; },
    input => { input.expected.allowedProgramIds = []; },
    input => { input.expected.allowedProgramIds = ["not-a-public-key"]; },
    input => { input.recentBlockhash = "invalid-blockhash"; }
  ];
  let calls = 0;
  for (const mutate of invalidCases) {
    const input = structuredClone(base);
    mutate(input);
    const result = await prepareUnsignedJupiterSwap({
      ...input,
      fetchImpl: async () => { calls++; return response(validBody); }
    });
    assert.equal(result.ok, false);
    assert.equal(result.execution, "not-authorized");
    assert.equal(result.signed, false);
    assert.equal(result.submitted, false);
  }
  assert.equal(calls, 0);
});
