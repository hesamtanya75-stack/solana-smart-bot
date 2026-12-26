import test from "node:test";
import assert from "node:assert/strict";
import decoder from "../jupiter-v6-instruction-decoder.js";

const PROGRAM = decoder.JUPITER_V6_PROGRAM_ID;
const ROUTE = Buffer.from("e517cb977ae3ad2a", "hex");
const SHARED = Buffer.from("c1209b3341d69c81", "hex");
const LEDGER = Buffer.from("96564774a75d0e68", "hex");
const SHARED_LEDGER = Buffer.from("e6798f50779f6aaa", "hex");
const EXACT_OUT = Buffer.from("b0d169a89a7d453e", "hex");

function u8(n) { return Buffer.from([n]); }
function u16(n) { const b=Buffer.alloc(2); b.writeUInt16LE(n); return b; }
function u32(n) { const b=Buffer.alloc(4); b.writeUInt32LE(n); return b; }
function u64(n) { const b=Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; }
function step(tag=0, percent=100, input=0, output=1, payload=Buffer.alloc(0)) {
  return Buffer.concat([u8(tag), payload, u8(percent), u8(input), u8(output)]);
}
function routeData({kind="route", plan=[step()], inAmount=1000n, outAmount=900n, slip=50, fee=0, id=7}={}) {
  const defs = {
    route: [ROUTE, 9, false, false, false],
    ledger: [LEDGER, 10, false, true, false],
    shared: [SHARED, 13, true, false, false],
    sharedLedger: [SHARED_LEDGER, 14, true, true, false],
    exactOut: [EXACT_OUT, 13, true, false, true]
  };
  const [disc, accountCount, hasId, ledger, exact] = defs[kind];
  const parts=[disc];
  if(hasId) parts.push(u8(id));
  parts.push(u32(plan.length), ...plan);
  if(exact) parts.push(u64(outAmount),u64(inAmount));
  else if(ledger) parts.push(u64(outAmount));
  else parts.push(u64(inAmount),u64(outAmount));
  parts.push(u16(slip),u8(fee));
  return { data: Buffer.concat(parts), accountCount };
}
function decode(built, router="metis", programId=PROGRAM) {
  return decoder.decodeJupiterV6Instruction({
    programId, compiledProgramId: programId, router, data: built.data.toString("base64"), accountCount: built.accountCount
  });
}

test("resolves Jupiter program identity and instruction accounts from compiled message indexes", () => {
  const built = routeData();
  const keys = ["11111111111111111111111111111111", PROGRAM, ...Array.from({length:9}, (_,i)=>"1111111111111111111111111111111"+(i+2))];
  const accountIndexes = Array.from({length:built.accountCount}, (_,i)=>i+2);
  const result = decoder.decodeJupiterV6CompiledInstruction({
    accountKeys: keys,
    programIdIndex: 1,
    accountIndexes,
    data: built.data.toString("base64"),
    routerHint: "metis"
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.programId, PROGRAM);
  assert.equal(result.programIdentityVerified, true);
  assert.deepEqual(result.resolvedInstructionAccounts, accountIndexes.map(i=>keys[i]));
  assert.equal(result.routerFamily, "unverified");

  const wrongProgram = decoder.decodeJupiterV6CompiledInstruction({
    accountKeys: keys,
    programIdIndex: 0,
    accountIndexes,
    data: built.data.toString("base64")
  });
  assert.equal(wrongProgram.ok, false);

  const invalidIndex = decoder.decodeJupiterV6CompiledInstruction({
    accountKeys: keys,
    programIdIndex: 1,
    accountIndexes: [999],
    data: built.data.toString("base64")
  });
  assert.equal(invalidIndex.ok, false);
});

test("compares API route-plan hop count and percentages with compiled Jupiter V6 data without approving execution", () => {
  const built = routeData({ plan: [step(0, 60, 0, 1), step(7, 40, 1, 2)] });
  const keys = ["11111111111111111111111111111111", PROGRAM,
    ...Array.from({ length: 14 }, (_, i) => "1111111111111111111111111111111" + (i + 2))];
  const accountIndexes = Array.from({ length: built.accountCount }, (_, i) => i + 2);
  const apiRoutePlan = [{ percent: 60 }, { percent: 40 }];
  const result = decoder.decodeJupiterV6CompiledInstruction({
    accountKeys: keys,
    programIdIndex: 1,
    accountIndexes,
    data: built.data.toString("base64"),
    routerHint: "metis",
    apiRoutePlan
  });
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.routePlanMetadataConsistency, {
    ok: true,
    stepCount: 2,
    percentagesMatch: true,
    poolIdentityVerified: false,
    mintBindingVerified: false,
    executionApproval: "BLOCKED"
  });

  const wrongPercent = decoder.verifyJupiterRoutePlanMetadataConsistency({
    decodedRoutePlan: result.routePlan,
    apiRoutePlan: [{ percent: 59 }, { percent: 41 }],
    router: "metis"
  });
  assert.equal(wrongPercent.ok, false);
  const wrongCount = decoder.verifyJupiterRoutePlanMetadataConsistency({
    decodedRoutePlan: result.routePlan,
    apiRoutePlan: [{ percent: 100 }],
    router: "metis"
  });
  assert.equal(wrongCount.ok, false);
  const wrongRouter = decoder.verifyJupiterRoutePlanMetadataConsistency({
    decodedRoutePlan: result.routePlan,
    apiRoutePlan,
    router: "jupiterz"
  });
  assert.equal(wrongRouter.ok, false);
});

test("derives signer and writable privileges from the compiled message header and ALT ordering", () => {
  const evidence = decoder.deriveCompiledMessagePrivileges({
    staticAccountKeys: ["wallet", "writable-static", "readonly-static"],
    loadedWritableAddresses: ["loaded-writable"],
    loadedReadonlyAddresses: ["loaded-readonly"],
    header: {
      numRequiredSignatures: 1,
      numReadonlySignedAccounts: 0,
      numReadonlyUnsignedAccounts: 1
    }
  });
  assert.equal(evidence.ok, true, evidence.reason);
  assert.deepEqual(evidence.accountKeys, [
    "wallet", "writable-static", "readonly-static", "loaded-writable", "loaded-readonly"
  ]);
  assert.deepEqual(evidence.accountPrivileges, [
    { signer: true, writable: true },
    { signer: false, writable: true },
    { signer: false, writable: false },
    { signer: false, writable: true },
    { signer: false, writable: false }
  ]);
  assert.equal(evidence.privilegeSource, "compiled-message-header-and-address-table-order");
  assert.equal(decoder.deriveCompiledMessagePrivileges({
    staticAccountKeys: ["wallet"],
    header: { numRequiredSignatures: 2, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 0 }
  }).ok, false);
  assert.equal(decoder.deriveCompiledMessagePrivileges({
    staticAccountKeys: ["wallet", "wallet"],
    header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 }
  }).ok, false);
});

test("binds Jupiter route accounts to exact compiled keys and derived signer privileges", () => {
  const built = routeData();
  // The pinned legacy route IDL marks only the optional platform fee
  // account writable; the user transfer authority is a readonly signer.
  const keys = [
    "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy",
    "Ce6TQqeHC9p8KetsN3w6u1hYjV7n2P3vXq4w5z6a7b8c",
    "EZjHMWmqMwdNkqzdE5x9RSRSDsmn3YtbvNbfXQoUMPVg",
    "8opHzTAnfzRpPEx21XtnrVTX28YQu54M4g2t9QFQx4m",
    "9xQeWvG816bUx9EPjHmaT23yvVMqQhG5Y4M9nqR7V4m",
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "So11111111111111111111111111111111111111112",
    "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf",
    PROGRAM
  ];
  const indexes = [5,0,2,3,4,6,1,7,8];
  const header = {
    numRequiredSignatures: 1,
    numReadonlySignedAccounts: 1,
    numReadonlyUnsignedAccounts: 7
  };
  const expected = {
    tokenProgramId: keys[5],
    walletPublicKey: keys[0],
    sourceTokenAccount: keys[2],
    userDestinationTokenAccount: keys[3],
    destinationTokenAccount: keys[4],
    destinationMint: keys[6],
    platformFeeAccount: keys[1],
    eventAuthority: keys[7],
    jupiterProgramId: PROGRAM
  };
  const args = {
    staticAccountKeys: keys,
    header,
    programIdIndex: 8,
    accountIndexes: indexes,
    data: built.data,
    expected
  };
  const result = decoder.validateJupiterV6RouteAccountBindings(args);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.accountBindingsVerified, true);
  assert.equal(result.signerPrivilegesVerified, true);
  assert.equal(result.messagePrivilegesDerived, true);
  assert.equal(result.writablePrivilegesVerified, true);
  assert.equal(result.executionApproved, false);

  const wrongKeys = [...keys];
  wrongKeys[2] = "DifferentSourceAccount1111111111111111111111111";
  const mismatch = decoder.validateJupiterV6RouteAccountBindings({
    ...args, staticAccountKeys: wrongKeys
  });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.reason, /sourceTokenAccount/);

  const wrongEventAuthorityKeys = [...keys];
  wrongEventAuthorityKeys[7] = "11111111111111111111111111111111";
  const wrongEventAuthority = decoder.validateJupiterV6RouteAccountBindings({
    ...args, staticAccountKeys: wrongEventAuthorityKeys
  });
  assert.equal(wrongEventAuthority.ok, false);
  assert.match(wrongEventAuthority.reason, /eventAuthority/);

  const signerMismatch = decoder.validateJupiterV6RouteAccountBindings({
    ...args,
    header: { ...header, numRequiredSignatures: 2, numReadonlySignedAccounts: 2 }
  });
  assert.equal(signerMismatch.ok, false);
  assert.match(signerMismatch.reason, /unexpected signer privilege/);

  const missingBinding = { ...expected };
  delete missingBinding.sourceTokenAccount;
  const missing = decoder.validateJupiterV6RouteAccountBindings({
    ...args, expected: missingBinding
  });
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /sourceTokenAccount/);

  const escalatedReadonly = decoder.validateJupiterV6RouteAccountBindings({
    ...args,
    header: { ...header, numReadonlyUnsignedAccounts: 6 }
  });
  assert.equal(escalatedReadonly.ok, false);
  assert.match(escalatedReadonly.reason, /writable privilege mismatch/);

  const missingWritableFee = decoder.validateJupiterV6RouteAccountBindings({
    ...args,
    header: { ...header, numReadonlyUnsignedAccounts: 8 }
  });
  assert.equal(missingWritableFee.ok, false);
  assert.match(missingWritableFee.reason, /writable privilege mismatch/);
});

test("route account binding rejects nonzero platform fees and unsupported Jupiter instruction variants", () => {
  const built = routeData({ fee: 1 });
  const keys = [
    "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy",
    "EZjHMWmqMwdNkqzdE5x9RSRSDsmn3YtbvNbfXQoUMPVg",
    "8opHzTAnfzRpPEx21XtnrVTX28YQu54M4g2t9QFQx4m",
    "9xQeWvG816bUx9EPjHmaT23yvVMqQhG5Y4M9nqR7V4m",
    "Ce6TQqeHC9p8KetsN3w6u1hYjV7n2P3vXq4w5z6a7b8c",
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "So11111111111111111111111111111111111111112",
    "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf",
    PROGRAM
  ];
  const result = decoder.validateJupiterV6RouteAccountBindings({
    staticAccountKeys: keys,
    header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 4 },
    programIdIndex: 8,
    accountIndexes: [5,0,1,2,3,6,4,7,8],
    data: built.data,
    expected: {
      tokenProgramId: keys[5], walletPublicKey: keys[0], sourceTokenAccount: keys[1],
      userDestinationTokenAccount: keys[2], destinationTokenAccount: keys[3],
      destinationMint: keys[6], platformFeeAccount: keys[4],
      eventAuthority: keys[7], jupiterProgramId: PROGRAM
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /platform fee is unsupported/);
});

test("decodes pinned Jupiter v6 route instruction and binds amounts", () => {
  const result=decode(routeData());
  assert.equal(result.ok,true,result.reason);
  assert.equal(result.instruction,"route");
  assert.equal(result.inAmount,"1000");
  assert.equal(result.quotedOutAmount,"900");
  assert.equal(result.slippageBps,50);
  assert.deepEqual(result.routePlan,[{swap:{variant:"Saber"},percent:100,inputIndex:0,outputIndex:1}]);
});
test("decodes shared, token-ledger, and exact-out instruction layouts", () => {
  const shared=decode(routeData({kind:"shared",id:9}));
  assert.equal(shared.ok,true,shared.reason);
  assert.equal(shared.id,9);
  assert.equal(shared.inAmount,"1000");
  const ledger=decode(routeData({kind:"ledger"}));
  assert.equal(ledger.ok,true,ledger.reason);
  assert.equal(ledger.inAmount,null);
  assert.equal(ledger.quotedOutAmount,"900");
  const sharedLedger=decode(routeData({kind:"sharedLedger",id:4}));
  assert.equal(sharedLedger.ok,true,sharedLedger.reason);
  const exact=decode(routeData({kind:"exactOut",id:3}));
  assert.equal(exact.ok,true,exact.reason);
  assert.equal(exact.outAmount,"900");
  assert.equal(exact.quotedInAmount,"1000");
});
test("decodes enum payloads and rejects invalid enum encodings", () => {
  const bool=decode(routeData({plan:[step(8,100,0,1,u8(1))]}));
  assert.equal(bool.ok,true,bool.reason);
  assert.deepEqual(bool.routePlan[0].swap,{variant:"Crema",value:true});
  const side=decode(routeData({plan:[step(12,100,0,1,u8(1))]}));
  assert.equal(side.ok,true,side.reason);
  assert.deepEqual(side.routePlan[0].swap,{variant:"Serum",side:"Ask"});
  const badBool=decode(routeData({plan:[step(8,100,0,1,u8(2))]}));
  assert.equal(badBool.ok,false);
  const badSide=decode(routeData({plan:[step(12,100,0,1,u8(2))]}));
  assert.equal(badSide.ok,false);
});
test("binds decoder identity to the compiled message, not an API router label", () => {
  const built=routeData();
  const metis=decode(built,"metis");
  assert.equal(metis.ok,true,metis.reason);
  assert.equal(metis.programIdentityVerified,true);
  assert.equal(metis.routerHint,"metis");
  assert.equal(metis.routerFamily,"unverified");
  const otherHint=decode(built,"jupiterz");
  assert.equal(otherHint.ok,true,otherHint.reason);
  assert.equal(otherHint.routerFamily,"unverified");
  const spoofed=decoder.decodeJupiterV6Instruction({
    programId:PROGRAM,
    compiledProgramId:"11111111111111111111111111111111",
    data:built.data,
    accountCount:9
  });
  assert.equal(spoofed.ok,false);
  assert.match(spoofed.reason,/compiled instruction program identity/);
  assert.equal(decode(built,"metis","11111111111111111111111111111111").ok,false);
  assert.equal(decoder.decodeJupiterV6Instruction({programId:PROGRAM,compiledProgramId:PROGRAM,data:built.data,accountCount:8}).ok,false);
  const unknown=Buffer.from(built.data); unknown.fill(0,0,8);
  assert.equal(decoder.decodeJupiterV6Instruction({programId:PROGRAM,compiledProgramId:PROGRAM,data:unknown,accountCount:9}).ok,false);
  assert.equal(decoder.decodeJupiterV6Instruction({programId:PROGRAM,compiledProgramId:PROGRAM,data:built.data.subarray(0,10),accountCount:9}).ok,false);
});
test("rejects malformed route-plan percentages, excessive plan length, and trailing bytes", () => {
  assert.equal(decode(routeData({plan:[step(0,90)]})).ok,false);
  const excessive=routeData({plan:Array.from({length:65},(_,i)=>step(0,i===64?100:0))});
  assert.equal(decode(excessive).ok,false);
  const built=routeData();
  const trailing={...built,data:Buffer.concat([built.data,u8(0)])};
  assert.equal(decode(trailing).ok,false);
});
test("rejects invalid basis points and malformed base64", () => {
  assert.equal(decode(routeData({slip:10001})).ok,false);
  assert.equal(decode(routeData({fee:101})).ok,false);
  assert.equal(decoder.decodeJupiterV6Instruction({programId:PROGRAM,compiledProgramId:PROGRAM,router:"metis",data:"***",accountCount:9}).ok,false);
});
