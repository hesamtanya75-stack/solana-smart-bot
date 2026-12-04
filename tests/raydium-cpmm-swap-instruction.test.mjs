import test from "node:test";
import assert from "node:assert/strict";
import { decodeRaydiumCpmmSwapBaseInputInstruction, observeRaydiumCpmmSwapBaseInputTransferCheckedCpis } from "../raydium-cpmm-swap-instruction.mjs";

const PROGRAM = "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C";
const ACCOUNTS = [
  "So11111111111111111111111111111111111111112",
  "Vote111111111111111111111111111111111111111",
  "SysvarRent111111111111111111111111111111111",
  "SysvarC1ock11111111111111111111111111111111",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  "Stake11111111111111111111111111111111111111",
  "ComputeBudget111111111111111111111111111111",
  "AddressLookupTab1e1111111111111111111111111",
  "BPFLoaderUpgradeab1e11111111111111111111111",
  "SysvarEpochSchedu1e111111111111111111111111",
  "Sysvar1nstructions1111111111111111111111111",
  "Config1111111111111111111111111111111111111"
];
const DATA = "5Xy2XcJxg9z";

function input(overrides = {}) {
  return {
    cluster: "mainnet-beta",
    invokedProgramId: PROGRAM,
    accountPubkeys: ACCOUNTS,
    dataBase58: DATA,
    ...overrides
  };
}

test("decodes the pinned swap_base_input discriminator, amounts, and exact 13 account roles", () => {
  // Canonical base58 for discriminator 8fbe5adac41e33de and LE u64 values 7 and 5.
  const bytes = Uint8Array.of(
    0x8f,0xbe,0x5a,0xda,0xc4,0x1e,0x33,0xde,
    7,0,0,0,0,0,0,0,
    5,0,0,0,0,0,0,0
  );
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const byte of bytes) n = (n << 8n) | BigInt(byte);
  let encoded = "";
  while (n > 0n) { encoded = alphabet[Number(n % 58n)] + encoded; n /= 58n; }
  const result = decodeRaydiumCpmmSwapBaseInputInstruction(input({ dataBase58: encoded }));
  assert.equal(result.instruction, "swap_base_input");
  assert.equal(result.amountIn, "7");
  assert.equal(result.minimumAmountOut, "5");
  assert.equal(result.accountCount, 13);
  assert.deepEqual(result.accounts.map(row => row.index), Array.from({ length: 13 }, (_, i) => i));
  assert.deepEqual(result.accounts.map(row => row.role), [
    "payer","authority","ammConfig","poolState","inputTokenAccount","outputTokenAccount",
    "inputVault","outputVault","inputTokenProgram","outputTokenProgram",
    "inputTokenMint","outputTokenMint","observationState"
  ]);
  assert.equal(result.accounts[0].expectedTransactionSignerCeiling, true);
  assert.equal(result.accounts[0].expectedTransactionWritableCeiling, false);
  assert.equal(result.accounts[3].expectedTransactionWritableCeiling, true);
  assert.equal(result.accounts[12].expectedTransactionWritableCeiling, true);
  assert.equal(result.effectiveCpiPrivilegesVerified, false);
  assert.equal(result.semanticInstructionVerification, false);
  assert.equal(result.approved, false);
});

test("rejects wrong cluster program IDs, account counts, aliases, and malformed public keys", () => {
  assert.throws(() => decodeRaydiumCpmmSwapBaseInputInstruction(input({
    cluster: "devnet"
  })), /does not match the selected cluster/);
  assert.throws(() => decodeRaydiumCpmmSwapBaseInputInstruction(input({
    accountPubkeys: ACCOUNTS.slice(1)
  })), /exactly 13 dense account metas/);
  assert.throws(() => decodeRaydiumCpmmSwapBaseInputInstruction(input({
    accountPubkeys: ACCOUNTS.map((key, index) => index === 12 ? ACCOUNTS[0] : key)
  })), /must not alias/);
  assert.throws(() => decodeRaydiumCpmmSwapBaseInputInstruction(input({
    accountPubkeys: ACCOUNTS.map((key, index) => index === 0 ? "not-a-key" : key)
  })), /malformed or zero public key/);
});

test("allows the two token-program roles to share one classic SPL Token program ID", () => {
  const shared = [...ACCOUNTS];
  shared[9] = shared[8];
  const bytes = Uint8Array.of(
    0x8f,0xbe,0x5a,0xda,0xc4,0x1e,0x33,0xde,
    7,0,0,0,0,0,0,0,
    5,0,0,0,0,0,0,0
  );
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const byte of bytes) n = (n << 8n) | BigInt(byte);
  let encoded = "";
  while (n > 0n) { encoded = alphabet[Number(n % 58n)] + encoded; n /= 58n; }
  const result = decodeRaydiumCpmmSwapBaseInputInstruction(input({
    accountPubkeys: shared, dataBase58: encoded
  }));
  assert.equal(result.accounts[8].pubkey, result.accounts[9].pubkey);
});

test("rejects wrong instruction discriminators, malformed lengths, and zero input", () => {
  assert.throws(() => decodeRaydiumCpmmSwapBaseInputInstruction(input({
    dataBase58: "1"
  })), /not the pinned swap_base_input wire layout/);
  const zeroInput = Uint8Array.of(
    0x8f,0xbe,0x5a,0xda,0xc4,0x1e,0x33,0xde,
    0,0,0,0,0,0,0,0,
    5,0,0,0,0,0,0,0
  );
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const byte of zeroInput) n = (n << 8n) | BigInt(byte);
  let encoded = "";
  while (n > 0n) { encoded = alphabet[Number(n % 58n)] + encoded; n /= 58n; }
  assert.throws(() => decodeRaydiumCpmmSwapBaseInputInstruction(input({
    dataBase58: encoded
  })), /amount_in must be nonzero/);
});

test("rejects accessor-backed arrays and object fields without invoking getters", () => {
  let getterCalls = 0;
  const accountPubkeys = [...ACCOUNTS];
  Object.defineProperty(accountPubkeys, "0", {
    enumerable: true,
    get() { getterCalls++; return ACCOUNTS[0]; }
  });
  assert.throws(() => decodeRaydiumCpmmSwapBaseInputInstruction(input({ accountPubkeys })),
    /dense data array/);
  assert.equal(getterCalls, 0);

  const hostile = Object.defineProperty(input(), "cluster", {
    enumerable: true,
    get() { getterCalls++; return "mainnet-beta"; }
  });
  assert.throws(() => decodeRaydiumCpmmSwapBaseInputInstruction(hostile),
    /cannot contain accessors/);
  assert.equal(getterCalls, 0);
});


function validSwap() {
  const bytes = Uint8Array.of(
    0x8f,0xbe,0x5a,0xda,0xc4,0x1e,0x33,0xde,
    7,0,0,0,0,0,0,0,
    5,0,0,0,0,0,0,0
  );
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const byte of bytes) n = (n << 8n) | BigInt(byte);
  let encoded = "";
  while (n > 0n) { encoded = alphabet[Number(n % 58n)] + encoded; n /= 58n; }
  return decodeRaydiumCpmmSwapBaseInputInstruction(input({ dataBase58: encoded }));
}

function transferChild(programId, accountPubkeys, amountRaw) {
  return {
    programId,
    accountPubkeys,
    decoded: {
      decoder: "spl-token-transfer-checked-v1",
      instruction: "TransferChecked",
      amountRaw,
      decimals: 9
    }
  };
}

function expectedTransferChildren(swap) {
  const account = role => swap.accounts.find(item => item.role === role).pubkey;
  return [
    transferChild(account("inputTokenProgram"), [
      account("inputTokenAccount"), account("inputTokenMint"),
      account("inputVault"), account("payer")
    ], "7"),
    transferChild(account("outputTokenProgram"), [
      account("outputVault"), account("outputTokenMint"),
      account("outputTokenAccount"), account("authority")
    ], "5")
  ];
}

test("correlates the two direct Raydium TransferChecked CPI children in input-then-output order", () => {
  const swap = validSwap();
  const result = observeRaydiumCpmmSwapBaseInputTransferCheckedCpis(
    swap, expectedTransferChildren(swap)
  );
  assert.equal(result.status, "two-transfer-checked-cpis-correlated");
  assert.equal(result.observedDirectChildCount, 2);
  assert.equal(result.transferCheckedCpiCount, 2);
  assert.equal(result.sequenceMatched, true);
  assert.equal(result.grossOutputAtLeastMinimum, true);
  assert.equal(result.netOutputMinimumVerified, false);
  assert.equal(result.amountConstraintsMatched, false);
  assert.equal(result.cpiVerification, false);
  assert.equal(result.effectiveCpiPrivilegesVerified, false);
  assert.equal(result.approved, false);
});

test("rejects output TransferChecked amounts below Raydium minimum_amount_out", () => {
  const swap = validSwap();
  const children = expectedTransferChildren(swap);
  const belowMinimum = {
    ...children[1],
    decoded: { ...children[1].decoded, amountRaw: "4" }
  };
  const result = observeRaydiumCpmmSwapBaseInputTransferCheckedCpis(
    swap, [children[0], belowMinimum]
  );
  assert.equal(result.sequenceMatched, false);
  assert.equal(result.grossOutputAtLeastMinimum, false);
  assert.equal(result.netOutputMinimumVerified, false);
  assert.equal(result.amountConstraintsMatched, false);
  assert.equal(result.cpiVerification, false);
  assert.equal(result.approved, false);
});

test("rejects malformed or out-of-range Raydium amount bounds", () => {
  const swap = validSwap();
  const children = expectedTransferChildren(swap);
  for (const minimumAmountOut of ["", "-1", "01", "18446744073709551616"]) {
    const result = observeRaydiumCpmmSwapBaseInputTransferCheckedCpis(
      { ...swap, minimumAmountOut }, children
    );
    assert.equal(result.sequenceMatched, false);
    assert.equal(result.status, "invalid-swap-amount-bounds");
  }
});

test("rejects swapped, missing, extra, wrong-account, and amount-mismatched Raydium transfer CPIs", () => {
  const swap = validSwap();
  const children = expectedTransferChildren(swap);
  assert.equal(observeRaydiumCpmmSwapBaseInputTransferCheckedCpis(
    swap, [...children].reverse()
  ).sequenceMatched, false);
  assert.equal(observeRaydiumCpmmSwapBaseInputTransferCheckedCpis(
    swap, children.slice(0, 1)
  ).sequenceMatched, false);
  assert.equal(observeRaydiumCpmmSwapBaseInputTransferCheckedCpis(
    swap, [...children, children[1]]
  ).sequenceMatched, false);
  const wrongAccount = { ...children[0], accountPubkeys: [...children[0].accountPubkeys] };
  wrongAccount.accountPubkeys[2] = ACCOUNTS[3];
  assert.equal(observeRaydiumCpmmSwapBaseInputTransferCheckedCpis(
    swap, [wrongAccount, children[1]]
  ).sequenceMatched, false);
  const wrongAmount = { ...children[0], decoded: { ...children[0].decoded, amountRaw: "8" } };
  assert.equal(observeRaydiumCpmmSwapBaseInputTransferCheckedCpis(
    swap, [wrongAmount, children[1]]
  ).sequenceMatched, false);
});
