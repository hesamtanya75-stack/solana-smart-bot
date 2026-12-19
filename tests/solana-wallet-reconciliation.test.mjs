import test from "node:test";
import assert from "node:assert/strict";
import { isValidSolanaPublicKey, reconcileWalletReadOnly, verifyFinalizedTokenSettlement } from "../solana-wallet-reconciliation.js";

const owner = "11111111111111111111111111111111";
const mint = "So11111111111111111111111111111111111111112";
const classicProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const token2022Program = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
function account(program, accountOwner, tokenMint, amount, decimals) {
  return { account: { owner: program, data: { parsed: { info: {
    mint: tokenMint, owner: accountOwner, tokenAmount: { amount, decimals }
  } } } } };
}

test("validates public keys as 32-byte base58 values", () => {
  assert.equal(isValidSolanaPublicKey(owner), true);
  assert.equal(isValidSolanaPublicKey(mint), true);
  assert.equal(isValidSolanaPublicKey("not-a-wallet-address"), false);
  assert.equal(isValidSolanaPublicKey("111111111111111111111111111111111111111111111111"), false);
  assert.equal(isValidSolanaPublicKey("0OIl"), false);
});

test("reports finalized native balance and aggregates token accounts exactly", async () => {
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async (_, config) => {
      assert.equal(config.commitment, "finalized");
      return { context: { slot: 300 }, value: 1_234_567_890 };
    },
    getTokenAccountsByOwner: async (_, program, config) => {
      assert.equal(config.commitment, "finalized");
      const isClassic = program === classicProgram;
      return {
        context: { slot: isClassic ? 301 : 302 },
        value: isClassic ? [
          account(program, owner, mint, "9007199254740993", 9),
          account(program, owner, mint, "7", 9)
        ] : [
          account(program, owner, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "1000", 6)
        ]
      };
    }
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.native.amountAtomic, "1234567890");
  assert.equal(result.native.amount, "1.234567890");
  assert.equal(result.positions.find(x => x.mint === mint).amountAtomic, "9007199254741000");
  assert.equal(result.positions.length, 2);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.slots.token2022, 302);
});

test("fails closed on malformed token account and never returns partial snapshot", async () => {
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async () => ({ context: { slot: 1 }, value: 5 }),
    getTokenAccountsByOwner: async () => ({ context: { slot: 1 }, value: [
      account(classicProgram, owner, mint, "NaN", 9)
    ] })
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /parsing failed/);
});

test("rejects token account with wrong owner or token program", async () => {
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async () => ({ context: { slot: 1 }, value: 5 }),
    getTokenAccountsByOwner: async (_, program) => ({
      context: { slot: 1 },
      value: [account(program, "SysvarRent111111111111111111111111111111111", mint, "5", 9)]
    })
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /parsing failed/);
});

test("rejects invalid owner before making RPC calls", async () => {
  let calls = 0;
  const result = await reconcileWalletReadOnly({
    owner: "bad",
    getBalance: async () => { calls++; },
    getTokenAccountsByOwner: async () => { calls++; }
  });
  assert.equal(result.ok, false);
  assert.equal(calls, 0);
});

test("requests finalized token snapshots with monotonic minContextSlot bounds", async () => {
  const calls = [];
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async (_, config) => {
      calls.push(["native", config]);
      return { context: { slot: 500 }, value: 1 };
    },
    getTokenAccountsByOwner: async (_, program, config) => {
      calls.push([program, config]);
      return {
        context: { slot: program === classicProgram ? 503 : 507 },
        value: []
      };
    }
  });
  assert.equal(result.ok, true);
  assert.equal(calls[0][1].commitment, "finalized");
  assert.equal(calls[1][1].minContextSlot, 500);
  assert.equal(calls[2][1].minContextSlot, 503);
  assert.deepEqual(result.slots, { native: 500, classicToken: 503, token2022: 507 });
  assert.match(result.consistency, /monotonic minContextSlot; not an atomic snapshot/);
});

test("fails closed when a finalized RPC response regresses below the required context slot", async () => {
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async () => ({ context: { slot: 500 }, value: 1 }),
    getTokenAccountsByOwner: async (_, program, config) => ({
      context: { slot: program === classicProgram ? 499 : 507 },
      value: []
    })
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /regressed below the native finalized context slot/);
});

test("fails closed when finalized RPC context slots are missing", async () => {
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async () => ({ value: 1 }),
    getTokenAccountsByOwner: async () => ({ context: { slot: 1 }, value: [] })
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /missing a valid context slot/);
});


const TOKEN_2022_MINT = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
function tokenBalance(accountIndex, owner, tokenMint, amount, decimals = 6) {
  const programId = tokenMint === TOKEN_2022_MINT
    ? "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" : "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  return { accountIndex, owner, mint: tokenMint, programId, uiTokenAmount: { amount, decimals } };
}
const inputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const outputMint = "So11111111111111111111111111111111111111112";

test("verifies exact finalized SPL input spend and minimum output receipt across multiple accounts", () => {
  const result = verifyFinalizedTokenSettlement({
    owner, inputMint, outputMint,
    inputAmountAtomic: "1000",
    minOutputAmountAtomic: "750",
    transactionMeta: {
      err: null,
      preTokenBalances: [
        tokenBalance(2, owner, inputMint, "700"),
        tokenBalance(3, owner, inputMint, "500"),
        tokenBalance(4, owner, outputMint, "100")
      ],
      postTokenBalances: [
        tokenBalance(2, owner, inputMint, "200"),
        tokenBalance(3, owner, inputMint, "0"),
        tokenBalance(4, owner, outputMint, "900")
      ]
    }
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.inputSpentAtomic, "1000");
  assert.equal(result.outputReceivedAtomic, "800");
  assert.equal(result.execution, "not-authorized");
});

test("fails closed when finalized token deltas do not match the order expectation", () => {
  const result = verifyFinalizedTokenSettlement({
    owner, inputMint, outputMint,
    inputAmountAtomic: "1000",
    minOutputAmountAtomic: "750",
    transactionMeta: {
      err: null,
      preTokenBalances: [tokenBalance(2, owner, inputMint, "2000"), tokenBalance(3, owner, outputMint, "100")],
      postTokenBalances: [tokenBalance(2, owner, inputMint, "1200"), tokenBalance(3, owner, outputMint, "800")]
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /do not satisfy/);
});

test("fails closed on missing owner evidence, malformed balances, and duplicate account indexes", () => {
  const base = {
    owner, inputMint, outputMint,
    inputAmountAtomic: "1000",
    minOutputAmountAtomic: "750"
  };
  const cases = [
    { err: null, preTokenBalances: [], postTokenBalances: [] },
    {
      err: null,
      preTokenBalances: [tokenBalance(2, owner, inputMint, "2000"), tokenBalance(3, owner, outputMint, "100")],
      postTokenBalances: [tokenBalance(2, owner, inputMint, "1000"), tokenBalance(3, owner, outputMint, "800")]
    },
    {
      err: null,
      preTokenBalances: [tokenBalance(2, owner, inputMint, "2000"), tokenBalance(3, owner, outputMint, "100")],
      postTokenBalances: [tokenBalance(2, owner, inputMint, "1000"), tokenBalance(2, owner, inputMint, "1000"), tokenBalance(3, owner, outputMint, "900")]
    }
  ];
  for (const transactionMeta of cases) {
    const result = verifyFinalizedTokenSettlement({ ...base, transactionMeta });
    assert.equal(result.ok, false);
  }
});

test("fails closed when a matching-mint transaction balance omits its owner", () => {
  const result = verifyFinalizedTokenSettlement({
    owner, inputMint, outputMint,
    inputAmountAtomic: "1000",
    minOutputAmountAtomic: "750",
    transactionMeta: {
      err: null,
      preTokenBalances: [
        tokenBalance(2, owner, inputMint, "2000"),
        { accountIndex: 3, mint: outputMint, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", uiTokenAmount: { amount: "100", decimals: 6 } }
      ],
      postTokenBalances: [
        tokenBalance(2, owner, inputMint, "1000"),
        tokenBalance(3, owner, outputMint, "900")
      ]
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /missing a valid owner/);
});

test("rejects native SOL settlement, invalid expectations, and failed transaction metadata", () => {
  const base = {
    owner, inputMint, outputMint,
    inputAmountAtomic: "1000",
    minOutputAmountAtomic: "750",
    transactionMeta: { err: null, preTokenBalances: [], postTokenBalances: [] }
  };
  assert.equal(verifyFinalizedTokenSettlement({ ...base, inputMint: "So11111111111111111111111111111111111111112" }).ok, false);
  assert.equal(verifyFinalizedTokenSettlement({ ...base, inputAmountAtomic: "0" }).ok, false);
  assert.equal(verifyFinalizedTokenSettlement({ ...base, inputMint: owner }).ok, false);
  assert.equal(verifyFinalizedTokenSettlement({ ...base, transactionMeta: { ...base.transactionMeta, err: { InstructionError: [0, "Custom"] } } }).ok, false);
});


test("settlement accepts newly created output accounts and closed input accounts using zero-side deltas", () => {
  const result = verifyFinalizedTokenSettlement({
    owner, inputMint, outputMint,
    inputAmountAtomic: "1000",
    minOutputAmountAtomic: "750",
    transactionMeta: {
      err: null,
      // The output associated token account did not exist before the swap.
      preTokenBalances: [tokenBalance(2, owner, inputMint, "1000", 6)],
      // The input account was closed; the new output account received 750.
      postTokenBalances: [tokenBalance(3, owner, outputMint, "750", 9)]
    }
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.inputSpentAtomic, "1000");
  assert.equal(result.outputReceivedAtomic, "750");
  assert.equal(result.inputDecimals, 6);
  assert.equal(result.outputDecimals, 9);
});

test("settlement verifier accepts Token-2022 mints from finalized token balance metadata", () => {
  // Transaction token-balance metadata includes programId; settlement must
  // bind the mint to the correct classic Token or Token-2022 program.
  const token2022Mint = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
  const result = verifyFinalizedTokenSettlement({
    owner,
    inputMint: token2022Mint,
    outputMint,
    inputAmountAtomic: "2500",
    minOutputAmountAtomic: "900",
    transactionMeta: {
      err: null,
      preTokenBalances: [
        tokenBalance(5, owner, token2022Mint, "5000", 6),
        tokenBalance(6, owner, outputMint, "0", 9)
      ],
      postTokenBalances: [
        tokenBalance(5, owner, token2022Mint, "2500", 6),
        tokenBalance(6, owner, outputMint, "950", 9)
      ]
    }
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.inputSpentAtomic, "2500");
  assert.equal(result.outputReceivedAtomic, "950");
});


test("rejects a token account index reused across different mints", () => {
  const result = verifyFinalizedTokenSettlement({
    owner, inputMint, outputMint,
    inputAmountAtomic: "1000",
    minOutputAmountAtomic: "750",
    transactionMeta: {
      err: null,
      preTokenBalances: [
        tokenBalance(2, owner, inputMint, "2000"),
        tokenBalance(3, owner, outputMint, "100")
      ],
      postTokenBalances: [
        tokenBalance(2, owner, inputMint, "1000"),
        tokenBalance(2, owner, outputMint, "900")
      ]
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /indexes or mints are malformed or duplicated/);
});


test("Token-2022 transfer-fee settlement compares the net spendable wallet receipt", () => {
  // getTransaction pre/post token balances expose the recipient's spendable
  // token amount; withheld transfer fees are not spendable wallet balance.
  // A gross route output of 1,100 with 100 withheld therefore settles as 1,000.
  const token2022Mint = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
  const transactionMeta = {
    err: null,
    preTokenBalances: [
      tokenBalance(2, owner, inputMint, "5000", 6),
      tokenBalance(3, owner, token2022Mint, "200", 6)
    ],
    postTokenBalances: [
      tokenBalance(2, owner, inputMint, "4000", 6),
      tokenBalance(3, owner, token2022Mint, "1200", 6)
    ]
  };
  const accepted = verifyFinalizedTokenSettlement({
    owner, inputMint, outputMint: token2022Mint,
    inputAmountAtomic: "1000",
    minOutputAmountAtomic: "1000",
    transactionMeta
  });
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.outputReceivedAtomic, "1000");

  const rejected = verifyFinalizedTokenSettlement({
    owner, inputMint, outputMint: token2022Mint,
    inputAmountAtomic: "1000",
    minOutputAmountAtomic: "1001",
    transactionMeta
  });
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /do not satisfy/);
});


test("settlement requires recognized and consistent token program ownership", () => {
  const valid = {
    err: null,
    preTokenBalances: [
      tokenBalance(2, owner, inputMint, "2000"),
      tokenBalance(3, owner, outputMint, "100")
    ],
    postTokenBalances: [
      tokenBalance(2, owner, inputMint, "1000"),
      tokenBalance(3, owner, outputMint, "900")
    ]
  };
  const base = {
    owner, inputMint, outputMint,
    inputAmountAtomic: "1000",
    minOutputAmountAtomic: "750"
  };
  const missingProgram = {
    ...valid,
    preTokenBalances: [
      { ...tokenBalance(2, owner, inputMint, "2000"), programId: undefined },
      tokenBalance(3, owner, outputMint, "100")
    ]
  };
  assert.equal(verifyFinalizedTokenSettlement({
    ...base, transactionMeta: missingProgram
  }).ok, false);

  const changedProgram = {
    ...valid,
    postTokenBalances: [
      tokenBalance(2, owner, inputMint, "1000"),
      { ...tokenBalance(3, owner, outputMint, "900"), programId: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" }
    ]
  };
  const mismatch = verifyFinalizedTokenSettlement({
    ...base, transactionMeta: changedProgram
  });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.reason, /changed token program ownership/);
});
