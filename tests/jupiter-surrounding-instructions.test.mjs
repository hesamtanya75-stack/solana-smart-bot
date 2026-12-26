import test from "node:test";
import assert from "node:assert/strict";
import txGuard from "../tx-guard.js";
import routeV2 from "../jupiter-v6-route-v2-decoder.js";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function encode58(bytes) {
  let zeros = 0; while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  let n = 0n; for (const b of bytes) n = (n << 8n) + BigInt(b);
  let out = "";
  while (n > 0n) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
  return "1".repeat(zeros) + out;
}
function decode58(value) {
  let n = 0n; for (const c of value) n = n * 58n + BigInt(ALPHABET.indexOf(c));
  let hex = n.toString(16); if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? [] : hex.match(/.{2}/g).map(v => parseInt(v, 16));
  let zeros = 0; while (zeros < value.length && value[zeros] === "1") zeros++;
  return [...new Array(zeros).fill(0), ...body];
}
const key = fill => encode58(new Uint8Array(32).fill(fill));
const le = (value, size) => Array.from({ length: size }, (_, i) =>
  Number((BigInt(value) >> BigInt(8 * i)) & 255n));

const JUP = routeV2.JUPITER_V6_PROGRAM_ID;
const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const BUDGET = "ComputeBudget111111111111111111111111111111";
const WSOL = "So11111111111111111111111111111111111111112";
const EVENT = "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf";
const WALLET = key(1), SOURCE = key(20), DEST = key(21), MINT = key(23), OTHER = key(40);

const routeData = Buffer.from([
  ...Buffer.from(routeV2.ROUTE_V2_DISCRIMINATOR, "hex"),
  ...le(1000, 8), ...le(900, 8), ...le(50, 2), ...le(0, 2), ...le(0, 2),
  ...le(1, 4), 0, ...le(10000, 2), 0, 1
]);
const swap = [JUP, [WALLET, SOURCE, DEST, WSOL, MINT, TOKEN, TOKEN, JUP, EVENT, JUP], [...routeData]];
const limit = (units = 200000) => [BUDGET, [], [2, ...le(units, 4)]];
const price = (microLamports = 1000) => [BUDGET, [], [3, ...le(microLamports, 8)]];
const createAta = (account = SOURCE, mint = WSOL, owner = WALLET, tokenProgram = TOKEN, data = [1]) =>
  [ATA, [WALLET, account, owner, mint, SYSTEM, tokenProgram], data];
const transfer = (amount = 1000, to = SOURCE) =>
  [SYSTEM, [WALLET, to], [...le(2, 4), ...le(amount, 8)]];
const sync = (account = SOURCE) => [TOKEN, [account], [17]];
const close = (account = SOURCE, to = WALLET) => [TOKEN, [account, to, WALLET], [9]];
const full = () => [limit(), price(), createAta(), transfer(), sync(), createAta(DEST, MINT), swap];
// Same route shape, but WSOL is the output mint: cleanup must still be rejected.
const swapWithWsolOutput = [JUP, [WALLET, SOURCE, DEST, MINT, WSOL, TOKEN, TOKEN, JUP, EVENT, JUP], [...routeData]];

function run(instructions, extraConfig = {}) {
  const writable = [SOURCE, DEST, OTHER];
  const all = [...new Set(instructions.flatMap(([program, accounts]) => [program, ...accounts]))];
  const readonly = all.filter(k => k !== WALLET && !writable.includes(k));
  const keys = [WALLET, ...writable, ...readonly];
  const body = instructions.flatMap(([program, accounts, bytes]) => [
    keys.indexOf(program), accounts.length, ...accounts.map(a => keys.indexOf(a)),
    bytes.length, ...bytes
  ]);
  const transaction = [1, ...new Array(64).fill(0), 1, 0, readonly.length, keys.length,
    ...keys.flatMap(decode58), ...new Array(32).fill(7), instructions.length, ...body];
  return txGuard.inspectJupiterV6Transaction({
    transactionBase64: Buffer.from(transaction).toString("base64"),
    config: {
      walletPublicKey: WALLET, systemProgramId: SYSTEM, allowedProgramIds: [SYSTEM],
      expectedSwapAccounts: [], ...extraConfig
    }
  });
}

test("inspects bounded compute budget, wallet ATA setup and exact WSOL wrap around route_v2", () => {
  const result = run(full());
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.surroundingInstructions, [
    "setComputeUnitLimit", "setComputeUnitPrice", "createAssociatedTokenAccountIdempotent",
    "wrapSol", "syncNative", "createAssociatedTokenAccountIdempotent"
  ]);

test("allows cleanup only for a newly-created temporary WSOL source ATA after route_v2", () => {
  const instructions = [
    limit(), price(), createAta(SOURCE, WSOL, WALLET, TOKEN, [0]),
    transfer(), sync(), createAta(DEST, MINT), swap, close(SOURCE, WALLET)
  ];
  const result = run(instructions);
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.surroundingInstructions, [
    "setComputeUnitLimit", "setComputeUnitPrice", "createTemporaryWsolSourceAta",
    "wrapSol", "syncNative", "createAssociatedTokenAccountIdempotent", "closeTemporaryWsolSource"
  ]);
  assert.equal(result.ataAddressDerivationVerified, false);
  assert.equal(result.wsolAccountStateVerified, false);
  assert.equal(result.executionApproval, "BLOCKED");
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);
});


  assert.equal(result.priorityFeeLamports, "200");
  assert.equal(result.ataAddressDerivationVerified, false);
  assert.equal(result.wsolAccountStateVerified, false);
  assert.equal(result.executionApproval, "BLOCKED");
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);
});

const rejected = {
  "SOL tip transfer to another account": [transfer(1000, OTHER), sync(OTHER), swap],
  "wrap amount above route input": [transfer(1001), sync(), swap],
  "wrap amount below route input": [transfer(999), sync(), swap],
  "wrap without immediate SyncNative": [transfer(), swap],
  "transfer after the swap": [swap, transfer()],
  "ATA for another owner": [createAta(SOURCE, WSOL, OTHER), swap],
  "ATA unrelated to route accounts": [createAta(OTHER, MINT), swap],
  "non-idempotent ATA create without complete wrap/swap/close lifecycle": [createAta(SOURCE, WSOL, WALLET, TOKEN, [0]), swap],
  "close of idempotent pre-existing WSOL source": [createAta(), transfer(), sync(), swap, close()],
  "close of temporary WSOL to a different destination": [
    createAta(SOURCE, WSOL, WALLET, TOKEN, [0]), transfer(), sync(), swap, close(SOURCE, OTHER)
  ],
  "close of temporary WSOL with another authority": [
    createAta(SOURCE, WSOL, WALLET, TOKEN, [0]), transfer(), sync(), swap,
    [TOKEN, [SOURCE, WALLET, OTHER], [9]]
  ],
  "close of output account": [swap, close(DEST)],
  "close of WSOL output account": [swapWithWsolOutput, close(DEST)],
  "token CloseAccount": [swap, close()],
  "close of output account": [swap, close(DEST)],
  "close of WSOL output account": [swapWithWsolOutput, close(DEST)],
  "token approve": [[TOKEN, [SOURCE, OTHER, WALLET], [4, ...le(1, 8)]], swap],
  "duplicate compute unit limit": [limit(), limit(), swap],
  "compute unit price without limit": [price(), swap],
  "excessive compute unit limit": [limit(1400001), swap],
  "excessive priority fee": [limit(1400000), price(10000000), swap],
  "second Jupiter instruction": [swap, swap]
};
for (const [name, instructions] of Object.entries(rejected)) {
  test("rejects " + name, () => {
    const result = run(instructions);
    assert.equal(result.ok, false);
    assert.equal(result.executionApproval, "BLOCKED");
    assert.equal(result.signingAllowed, false);
    assert.equal(result.submissionAllowed, false);
  });
}

test("enforces the configured priority fee ceiling", () => {
  assert.equal(run(full(), { maxPriorityFeeLamports: 199 }).ok, false);
  assert.equal(run(full(), { maxPriorityFeeLamports: 200 }).ok, true);
});

const LIGHTHOUSE = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
const postcondition = {
  destinationTokenAccount: DEST, destinationMint: MINT, preBalance: "100", minNetOut: "890"
};
const assertion = ({ account = DEST, amount = 990, head = [9, 0, 2], operator = 4 } = {}) =>
  [LIGHTHOUSE, [account], [...head, ...le(amount, 8), operator]];
const guarded = (instructions, override = {}) =>
  run(instructions, { netOutputPostcondition: { ...postcondition, ...override } });

test("accepts one exact minimum-balance assertion immediately after route_v2", () => {
  const result = guarded([swap, assertion()]);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.netOutputPostconditionPresent, true);
  assert.equal(result.minimumOutputVerified, false);
  assert.equal(result.token2022FeeSemanticsVerified, false);
  assert.equal(result.executionApproval, "BLOCKED");
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);
});

test("accepts the assertion between route_v2 and temporary WSOL cleanup", () => {
  const result = guarded([
    createAta(SOURCE, WSOL, WALLET, TOKEN, [0]), transfer(), sync(), createAta(DEST, MINT),
    swap, assertion(), close()
  ]);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.netOutputPostconditionPresent, true);
});

const badAssertions = {
  "missing assertion": [[swap]],
  "assertion before the swap": [[assertion(), swap]],
  "duplicate assertion": [[swap, assertion(), assertion()]],
  "assertion not immediately after the swap": [[
    createAta(SOURCE, WSOL, WALLET, TOKEN, [0]), transfer(), sync(), swap, close(), assertion()
  ]],
  "threshold one unit low": [[swap, assertion({ amount: 989 })]],
  "threshold one unit high": [[swap, assertion({ amount: 991 })]],
  "wrong account": [[swap, assertion({ account: OTHER })]],
  "wrong operator": [[swap, assertion({ operator: 5 })]],
  "wrong instruction variant": [[swap, assertion({ head: [10, 0, 2] })]],
  "wrong assertion field": [[swap, assertion({ head: [9, 0, 6] })]],
  "destination differs from policy": [[swap, assertion()], { destinationTokenAccount: OTHER }],
  "mint differs from policy": [[swap, assertion()], { destinationMint: OTHER }],
  "zero minimum": [[swap, assertion({ amount: 100 })], { minNetOut: "0" }],
  "numeric amount instead of string": [[swap, assertion()], { minNetOut: 890 }],
  "u64 overflow": [[swap, assertion()], { preBalance: "18446744073709551615" }]
};
for (const [name, [instructions, override]] of Object.entries(badAssertions)) {
  test("net output post-condition rejects " + name, () => {
    const result = guarded(instructions, override);
    assert.equal(result.ok, false);
    assert.equal(result.executionApproval, "BLOCKED");
    assert.equal(result.signingAllowed, false);
    assert.equal(result.submissionAllowed, false);
  });
}

test("still rejects a Lighthouse instruction when no post-condition is configured", () => {
  assert.equal(run([swap, assertion()]).ok, false);
});
