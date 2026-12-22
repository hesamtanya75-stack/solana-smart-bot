import test from "node:test";
import assert from "node:assert/strict";
import decoder from "../jupiter-v6-route-v2-decoder.js";

const PROGRAM = decoder.JUPITER_V6_PROGRAM_ID;
const DISC = Buffer.from(decoder.ROUTE_V2_DISCRIMINATOR, "hex");
const u8 = n => Buffer.from([n]);
const u16 = n => { const b=Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = n => { const b=Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = n => { const b=Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
function routeV2({ steps, inAmount=1000n, outAmount=900n, slippage=50, platformFee=0, positiveSlippage=0 }={}) {
  return Buffer.concat([
    DISC, u64(inAmount), u64(outAmount), u16(slippage), u16(platformFee),
    u16(positiveSlippage), u32(steps.length), ...steps
  ]);
}
function step(swapBytes, bps=10000, input=0, output=1) {
  return Buffer.concat([swapBytes, u16(bps), u8(input), u8(output)]);
}
function decode(data, accountCount=10, programId=PROGRAM, compiledProgramId=programId) {
  return decoder.decodeJupiterV6RouteV2Instruction({
    programId, compiledProgramId, data: data.toString("base64"), accountCount
  });
}

test("decodes pinned route_v2 discriminator, exact-in arguments and RoutePlanStepV2 bps layout", () => {
  const data = routeV2({ steps: [step(u8(0))] });
  const result = decode(data);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.instruction, "route_v2");
  assert.equal(result.inAmount, "1000");
  assert.equal(result.quotedOutAmount, "900");
  assert.equal(result.slippageBps, 50);
  assert.equal(result.platformFeeBps, 0);
  assert.equal(result.positiveSlippageBps, 0);
  assert.deepEqual(result.routePlan, [{
    swap: { variant: "Saber" }, bps: 10000, inputIndex: 0, outputIndex: 1
  }]);
  assert.equal(result.accountBindingVerified, false);
  assert.equal(result.minimumOutputVerified, false);
  assert.equal(result.executionApproved, false);
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);
});

test("decodes V2 nested optional RemainingAccountsInfo and enum payloads", () => {
  // Swap::WhirlpoolSwapV2 (tag 47), a_to_b=true,
  // Some(RemainingAccountsInfo { slices: [{ accounts_type: 2, length: 3 }] }).
  const whirlpool = Buffer.concat([
    u8(47), u8(1), u8(1), u32(1), u8(2), u8(3)
  ]);
  const result = decode(routeV2({ steps: [step(whirlpool)] }), 12);
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.routePlan[0].swap, {
    variant: "WhirlpoolSwapV2",
    a_to_b: true,
    remaining_accounts_info: { slices: [{ accounts_type: 2, length: 3 }] }
  });
  assert.equal(result.remainingAccountCount, 2);
});

test("decodes JupiterRfqV2 side and bounded byte payload without scanning", () => {
  // Swap::JupiterRfqV2 (tag 120), Side::Ask (tag 1), bytes [aa,bb,cc].
  const rfq = Buffer.concat([u8(120), u8(1), u32(3), Buffer.from([0xaa,0xbb,0xcc])]);
  const result = decode(routeV2({ steps: [step(rfq)] }));
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.routePlan[0].swap, {
    variant: "JupiterRfqV2", side: { variant: "Ask" }, fill_data: "aabbcc"
  });
});

test("rejects wrong identity, discriminator, account underflow and malformed payloads", () => {
  const valid = routeV2({ steps: [step(u8(0))] });
  assert.equal(decode(valid, 10, "11111111111111111111111111111111").ok, false);
  assert.equal(decode(valid, 10, PROGRAM, "11111111111111111111111111111111").ok, false);
  assert.equal(decode(valid, 9).ok, false);
  const wrongDisc = Buffer.from(valid); wrongDisc[0] ^= 1;
  assert.equal(decode(wrongDisc).ok, false);
  assert.equal(decode(valid.subarray(0, valid.length - 1)).ok, false);
  assert.equal(decode(Buffer.concat([valid, u8(0)])).ok, false);
});

test("rejects invalid enum, invalid Option/bool tags, invalid bps and invalid aggregate bps", () => {
  assert.equal(decode(routeV2({ steps: [step(u8(250))] })).ok, false);
  const invalidBool = Buffer.concat([u8(47), u8(2), u8(0)]);
  assert.equal(decode(routeV2({ steps: [step(invalidBool)] })).ok, false);
  const invalidOption = Buffer.concat([u8(47), u8(1), u8(2)]);
  assert.equal(decode(routeV2({ steps: [step(invalidOption)] })).ok, false);
  assert.equal(decode(routeV2({ steps: [step(u8(0), 0)] })).ok, false);
  assert.equal(decode(routeV2({ steps: [step(u8(0), 9999)] })).ok, false);
  assert.equal(decode(routeV2({ steps: [step(u8(0), 10001)] })).ok, false);
});

test("rejects excessive route-plan count and out-of-range fee basis points", () => {
  const tooMany = routeV2({ steps: Array.from({length:65}, () => step(u8(0), 1)) });
  assert.equal(decode(tooMany).ok, false);
  assert.equal(decode(routeV2({ steps:[step(u8(0))], platformFee:10001 })).ok, false);
  assert.equal(decode(routeV2({ steps:[step(u8(0))], positiveSlippage:10001 })).ok, false);
});

test("route_v2 account binder accepts only the pinned base roles and non-signer remaining accounts", () => {
  const keys = [
    "wallet", "source-token-account", "destination-token-account",
    "source-mint", "destination-mint", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", PROGRAM, "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf", PROGRAM, "remaining-account"
  ];
  const privileges = [
    { signer: true, writable: true },
    { signer: false, writable: true },
    { signer: false, writable: true },
    { signer: false, writable: false },
    { signer: false, writable: false },
    { signer: false, writable: false },
    { signer: false, writable: false },
    { signer: false, writable: false },
    { signer: false, writable: false },
    { signer: false, writable: false },
    { signer: false, writable: true }
  ];
  const input = {
    programId: PROGRAM,
    feePayer: "wallet",
    accountKeys: keys,
    accountIndexes: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    accountPrivileges: privileges
  };
  const valid = decoder.validateJupiterV6RouteV2AccountBindings(input);
  assert.equal(valid.ok, true, valid.reason);
  assert.equal(valid.baseAccountBindingsVerified, true);
  assert.equal(valid.remainingAccountsBound, false);
  assert.deepEqual(valid.remainingAccounts, ["remaining-account"]);

  const noRemaining = decoder.validateJupiterV6RouteV2AccountBindings({
    ...input, accountIndexes: input.accountIndexes.slice(0, 10)
  });
  assert.equal(noRemaining.ok, true, noRemaining.reason);
  assert.equal(noRemaining.remainingAccountsBound, true);
  assert.equal(noRemaining.remainingAccountsBindingStatus, "no-remaining-accounts-present");
});

test("route_v2 account binder rejects fee-payer mismatch, mint/account aliases, writable escalation and remaining signers", () => {
  const keys = [
    "wallet", "source-token-account", "destination-token-account",
    "source-mint", "destination-mint", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", PROGRAM, "event-authority", PROGRAM, "remaining-account"
  ];
  const privileges = [
    { signer: true, writable: true },
    { signer: false, writable: true },
    { signer: false, writable: true },
    { signer: false, writable: false },
    { signer: false, writable: false },
    { signer: false, writable: false },
    { signer: false, writable: false },
    { signer: false, writable: false },
    { signer: false, writable: false },
    { signer: false, writable: false },
    { signer: false, writable: true }
  ];
  const base = {
    programId: PROGRAM, feePayer: "wallet", accountKeys: keys,
    accountIndexes: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    accountPrivileges: privileges
  };
  assert.equal(decoder.validateJupiterV6RouteV2AccountBindings({
    ...base, feePayer: "different-wallet"
  }).ok, false);
  assert.equal(decoder.validateJupiterV6RouteV2AccountBindings({
    ...base, accountIndexes: [0, 1, 2, 3, 3, 5, 6, 7, 8, 9, 10]
  }).ok, false);
  const escalated = privileges.map(p => ({ ...p }));
  escalated[3].writable = true;
  assert.equal(decoder.validateJupiterV6RouteV2AccountBindings({
    ...base, accountPrivileges: escalated
  }).ok, false);
  const remainingSigner = privileges.map(p => ({ ...p }));
  remainingSigner[10].signer = true;
  assert.equal(decoder.validateJupiterV6RouteV2AccountBindings({
    ...base, accountPrivileges: remainingSigner
  }).ok, false);
});
