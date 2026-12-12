import test from "node:test";
import assert from "node:assert/strict";
import { verifyAmmCpiAccountSemantics } from "../amm-cpi-semantic-verifier.js";
import layouts from "../amm-idl-layouts.json" with { type: "json" };

function distinctKey(index) {
  const bytes = new Uint8Array(32);
  bytes[0] = index + 1;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  let value = BigInt("0x" + hex);
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let encoded = "";
  while (value > 0n) {
    encoded = alphabet[Number(value % 58n)] + encoded;
    value /= 58n;
  }
  return encoded;
}

function fixture(protocol, instruction, absentRoles = []) {
  const definition = layouts.protocols[protocol].instructions[instruction];
  const accounts = definition.accounts.map(([role, isWritable, isSigner], index) => ({
    role,
    present: !absentRoles.includes(role),
    pubkey: absentRoles.includes(role) ? null : distinctKey(index),
    isWritable: absentRoles.includes(role) ? false : isWritable,
    isSigner: absentRoles.includes(role) ? false : isSigner
  }));
  const expectedAccounts = Object.fromEntries(
    definition.accounts.map(([role], index) => [role, absentRoles.includes(role) ? null : distinctKey(index)])
  );
  return {
    protocol,
    instruction,
    programId: layouts.protocols[protocol].programId,
    instructionData: Uint8Array.from([...definition.discriminator, 0]),
    accounts,
    expectedAccounts
  };
}

const supported = [
  ["raydiumClmm", "swap", []],
  ["raydiumClmm", "swap_v2", []],
  ["meteoraDlmm", "swap", ["bin_array_bitmap_extension", "host_fee_in"]],
  ["meteoraDlmm", "swap2", ["bin_array_bitmap_extension", "host_fee_in"]],
  ["orcaWhirlpool", "swap_v2", ["memo_program"]]
];

for (const [protocol, instruction, absent] of supported) {
  test("semantically cross-checks every supported pinned layout: " + protocol + "." + instruction, () => {
    const input = fixture(protocol, instruction, absent);
    const result = verifyAmmCpiAccountSemantics(input);
    assert.equal(result.ok, true);
    assert.equal(result.execution, "not-authorized");
    assert.equal(result.onchainReconciliation, "not-performed");
  });
}

test("fails closed when a valid key is assigned to the wrong semantic role", () => {
  const input = fixture("raydiumClmm", "swap");
  input.expectedAccounts.pool_state = "11111111111111111111111111111111";
  assert.equal(verifyAmmCpiAccountSemantics(input).ok, false);
});

test("fails closed when two actual accounts are swapped despite a complete semantic map", () => {
  const input = fixture("raydiumClmm", "swap");
  const first = input.accounts[2].pubkey;
  input.accounts[2].pubkey = input.accounts[3].pubkey;
  input.accounts[3].pubkey = first;
  assert.equal(verifyAmmCpiAccountSemantics(input).ok, false);
});

test("fails closed for a wrong pinned instruction discriminator", () => {
  const input = fixture("orcaWhirlpool", "swap_v2");
  input.instructionData[0] ^= 0xff;
  assert.equal(verifyAmmCpiAccountSemantics(input).ok, false);
});

test("fails closed when expected semantic roles are missing or extended", () => {
  const missing = fixture("meteoraDlmm", "swap");
  delete missing.expectedAccounts.user;
  assert.equal(verifyAmmCpiAccountSemantics(missing).ok, false);

  const extra = fixture("meteoraDlmm", "swap");
  extra.expectedAccounts.unclassified_remaining_account = distinctKey(30);
  assert.equal(verifyAmmCpiAccountSemantics(extra).ok, false);
});

test("fails closed when an omitted optional account is expected to be present", () => {
  const input = fixture("orcaWhirlpool", "swap_v2", ["memo_program"]);
  input.expectedAccounts.memo_program = distinctKey(2);
  assert.equal(verifyAmmCpiAccountSemantics(input).ok, false);
});

test("does not upgrade semantic cross-check into execution authorization", () => {
  const result = verifyAmmCpiAccountSemantics(fixture("raydiumClmm", "swap"));
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.signingAuthorized, undefined);
  assert.equal(result.submissionAuthorized, undefined);
});

test("fails closed for Jupiter route CPI until its current instruction and dynamic account mapping are pinned", () => {
  const input = fixture("raydiumClmm", "swap");
  input.protocol = "jupiterAggregatorV6";
  input.instruction = "shared_accounts_route_v2";
  input.programId = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
  assert.equal(verifyAmmCpiAccountSemantics(input).ok, false);
});


test("contains exceptions from a hostile top-level semantic-verifier Proxy", () => {
  const hostile = new Proxy({}, {
    get() { throw new Error("hostile getter"); },
    ownKeys() { throw new Error("hostile keys"); }
  });
  const result = verifyAmmCpiAccountSemantics(hostile);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "Malformed or hostile semantic-verifier input");
  assert.equal(result.execution, undefined);
});

test("contains exceptions from accessor-backed nested semantic evidence", () => {
  const input = fixture("raydiumClmm", "swap");
  Object.defineProperty(input.expectedAccounts, "pool_state", {
    enumerable: true,
    configurable: true,
    get() { throw new Error("hostile account accessor"); }
  });
  const result = verifyAmmCpiAccountSemantics(input);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "Malformed or hostile semantic-verifier input");
  assert.equal(result.execution, undefined);
});


test("labels a successful semantic cross-check as caller-supplied evidence only", () => {
  const result = verifyAmmCpiAccountSemantics(fixture("raydiumClmm", "swap"));
  assert.equal(result.ok, true);
  assert.equal(result.mode, "pinned-amm-idl-semantic-cross-check");
  assert.equal(result.evidenceClass, "caller-supplied-instruction-and-role-map");
  assert.equal(result.onchainReconciliation, "not-performed");
  assert.equal(result.execution, "not-authorized");
  for (const field of [
    "routeCpiVerified", "instructionDataVerified", "providerCompletenessVerified",
    "cryptographicallyVerified", "signingAuthorized", "submissionAuthorized"
  ]) assert.equal(result[field], undefined, field + " must not be inferred from this helper");
});
