import test from "node:test";
import assert from "node:assert/strict";
import { isValidSolanaPublicKey, reconcileWalletReadOnly } from "../solana-wallet-reconciliation.js";

const owner = "11111111111111111111111111111111";
const mint = "So11111111111111111111111111111111111111112";
const classicProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const token2022Program = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
function account(program, accountOwner, tokenMint, amount, decimals, pubkey = owner) {
  return { pubkey, account: { owner: program, data: {
    program: program === classicProgram ? "spl-token" : "spl-token-2022",
    parsed: { type: "account", info: {
      mint: tokenMint, owner: accountOwner, state: "initialized", isNative: false,
      ...(program === token2022Program ? { extensions: [] } : {}),
      tokenAmount: { amount, decimals }
    } }
  } } };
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
          account(program, owner, mint, "9007199254740993", 9, owner),
          account(program, owner, mint, "7", 9, mint)
        ] : [
          account(program, owner, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "1000", 6, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v")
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
  assert.equal(result.slots.minimum, 300);
  assert.equal(result.slots.maximum, 302);
});

test("fails closed when any finalized wallet response lacks a valid context slot", async () => {
  for (const missing of ["native", "classic", "token2022"]) {
    const result = await reconcileWalletReadOnly({
      owner,
      getBalance: async () => missing === "native"
        ? { value: 5 }
        : { context: { slot: 10 }, value: 5 },
      getTokenAccountsByOwner: async (_, program) => {
        const isClassic = program === classicProgram;
        return {
          ...(missing === (isClassic ? "classic" : "token2022") ? {} : { context: { slot: 10 } }),
          value: []
        };
      }
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /context slot/);
  }
});

test("rejects malformed and negative wallet context slots", async () => {
  for (const slot of [undefined, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "10"]) {
    const result = await reconcileWalletReadOnly({
      owner,
      getBalance: async () => ({ context: { slot: 10 }, value: 5 }),
      getTokenAccountsByOwner: async (_, program) => ({
        context: { slot: program === classicProgram ? slot : 10 },
        value: []
      })
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /context slot/);
  }
});

test("fails closed without leaking provider errors when any wallet RPC call rejects", async () => {
  for (const failing of ["native", "classic", "token2022"]) {
    const result = await reconcileWalletReadOnly({
      owner,
      getBalance: async () => {
        if (failing === "native") throw new Error("private native provider endpoint");
        return { context: { slot: 10 }, value: 5 };
      },
      getTokenAccountsByOwner: async (_, program) => {
        if (failing === (program === classicProgram ? "classic" : "token2022")) {
          throw new Error("private token provider endpoint");
        }
        return { context: { slot: 10 }, value: [] };
      }
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /RPC reconciliation unavailable/);
    assert.doesNotMatch(result.reason, /private .*provider endpoint/);
    assert.equal(Object.hasOwn(result, "positions"), false);
  }
});

test("rejects duplicate token account addresses instead of double-counting balances", async () => {
  const duplicate = account(classicProgram, owner, mint, "25", 9, owner);
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async () => ({ context: { slot: 10 }, value: 5 }),
    getTokenAccountsByOwner: async (_, program) => ({
      context: { slot: 10 },
      value: program === classicProgram ? [duplicate] : [
        account(token2022Program, owner, mint, "25", 9, owner)
      ]
    })
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /duplicated/);
  assert.equal(Object.hasOwn(result, "positions"), false);
});

test("rejects token account records without a valid account address", async () => {
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async () => ({ context: { slot: 10 }, value: 5 }),
    getTokenAccountsByOwner: async (_, program) => ({
      context: { slot: 10 },
      value: [account(program, owner, mint, "25", 9, "not-a-public-key")]
    })
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /address is invalid/);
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


test("rejects malformed extension metadata on classic Token accounts", async () => {
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async () => ({ context: { slot: 20 }, value: 99 }),
    getTokenAccountsByOwner: async (_, program) => {
      const row = account(program, owner, mint, "10", 9, mint);
      if (program === classicProgram) row.account.data.parsed.info.extensions = { unknown: true };
      return { context: { slot: 20 }, value: program === classicProgram ? [row] : [] };
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /state, program, extensions/);
});


test("marks validated token-account state and Token-2022 extension policy explicitly", async () => {
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async () => ({ context: { slot: 20 }, value: 99 }),
    getTokenAccountsByOwner: async (_, program) => ({
      context: { slot: 20 },
      value: [account(program, owner, mint, "10", 9, program === classicProgram ? owner : mint)]
    })
  });
  assert.equal(result.ok, true);
  assert.equal(result.tokenAccountStateVerified, true);
  assert.match(result.token2022ExtensionPolicy, /immutableOwner only/);
});

test("rejects frozen or uninitialized token accounts without returning a partial wallet", async () => {
  for (const state of ["frozen", "uninitialized", undefined]) {
    const result = await reconcileWalletReadOnly({
      owner,
      getBalance: async () => ({ context: { slot: 20 }, value: 99 }),
      getTokenAccountsByOwner: async (_, program) => {
        const row = account(program, owner, mint, "10", 9, mint);
        if (program === classicProgram) row.account.data.parsed.info.state = state;
        return { context: { slot: 20 }, value: program === classicProgram ? [row] : [] };
      }
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /state, program, extensions/);
    assert.equal(Object.hasOwn(result, "positions"), false);
  }
});

test("rejects Token-2022 extensions that alter transfer behavior or are unknown", async () => {
  for (const extension of ["transferFeeAmount", "permanentDelegate", "transferHookAccount", "memoTransfer", "unknownExtension"]) {
    const result = await reconcileWalletReadOnly({
      owner,
      getBalance: async () => ({ context: { slot: 20 }, value: 99 }),
      getTokenAccountsByOwner: async (_, program) => {
        const row = account(program, owner, mint, "10", 9, mint);
        if (program === token2022Program) {
          row.account.data.parsed.info.extensions = [{ extension, state: {} }];
        }
        return { context: { slot: 20 }, value: program === token2022Program ? [row] : [] };
      }
    });
    assert.equal(result.ok, false, extension);
    assert.match(result.reason, /state, program, extensions/);
    assert.equal(Object.hasOwn(result, "positions"), false);
  }
});

test("allows only the immutable-owner Token-2022 account extension", async () => {
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async () => ({ context: { slot: 20 }, value: 99 }),
    getTokenAccountsByOwner: async (_, program) => {
      const row = account(program, owner, mint, "10", 9, mint);
      if (program === token2022Program) {
        row.account.data.parsed.info.extensions = [{ extension: "immutableOwner", state: {} }];
      }
      return { context: { slot: 20 }, value: program === token2022Program ? [row] : [] };
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.positions[0].amountAtomic, "10");
});

test("rejects mismatched parsed program, account type, and absent Token-2022 extension metadata", async () => {
  const cases = [
    row => { row.account.data.program = "spl-token"; },
    row => { row.account.data.parsed.type = "mint"; },
    row => { delete row.account.data.parsed.info.extensions; }
  ];
  for (let index = 0; index < cases.length; index++) {
    const result = await reconcileWalletReadOnly({
      owner,
      getBalance: async () => ({ context: { slot: 20 }, value: 99 }),
      getTokenAccountsByOwner: async (_, program) => {
        const row = account(program, owner, mint, "10", 9, mint);
        if (program === token2022Program) cases[index](row);
        return { context: { slot: 20 }, value: program === token2022Program ? [row] : [] };
      }
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /state, program, extensions/);
  }
});

test("rejects oversized token atomic amounts before BigInt aggregation", async () => {
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async () => ({ context: { slot: 20 }, value: 99 }),
    getTokenAccountsByOwner: async (_, program) => ({
      context: { slot: 20 },
      value: program === classicProgram
        ? [account(program, owner, mint, "9".repeat(41), 9, mint)]
        : []
    })
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /state, program, extensions/);
});
