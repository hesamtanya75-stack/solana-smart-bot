import test from "node:test";
import assert from "node:assert/strict";
import { isValidSolanaPublicKey, reconcileWalletReadOnly as reconcileWalletReadOnlyImpl } from "../solana-wallet-reconciliation.js";

const owner = "11111111111111111111111111111111";
const mint = "So11111111111111111111111111111111111111112";
const classicProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const token2022Program = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
async function reconcileWalletReadOnly(args) {
  const getMultipleAccounts = args.getMultipleAccounts || (async (addresses, config) => {
    assert.equal(config.commitment, "finalized");
    assert.equal(config.encoding, "jsonParsed");
    const [classic, token2022] = await Promise.all([
      args.getTokenAccountsByOwner(owner, classicProgram, { encoding: "jsonParsed", commitment: "finalized" }),
      args.getTokenAccountsByOwner(owner, token2022Program, { encoding: "jsonParsed", commitment: "finalized" })
    ]);
    const byMint = new Map();
    for (const [response, program] of [[classic, classicProgram], [token2022, token2022Program]]) {
      for (const row of response.value || []) {
        const info = row.account.data.parsed.info;
        byMint.set(info.mint, { owner: program, executable: false, data: {
          program: program === classicProgram ? "spl-token" : "spl-token-2022",
          parsed: { type: "mint", info: {
            mintAuthority: null, supply: "9999999999999999999999999999999999999999", decimals: info.tokenAmount.decimals,
            isInitialized: true, freezeAuthority: null,
            ...(program === token2022Program ? { extensions: [] } : {})
          } }
        } });
      }
    }
    return { context: { slot: Math.max(config.minContextSlot, 303) }, value: addresses.map(address => byMint.get(address) || null) };
  });
  return reconcileWalletReadOnlyImpl({ ...args, getMultipleAccounts });
}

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
  assert.equal(result.slots.maximum, 303);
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
      value: [account(program, owner, program === classicProgram ? mint : "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "10", 9, program === classicProgram ? owner : "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v")]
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


test("verifies finalized mint ownership, initialization, decimals, authorities, and supply", async () => {
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async () => ({ context: { slot: 20 }, value: 99 }),
    getTokenAccountsByOwner: async (_, program) => ({
      context: { slot: 21 },
      value: program === classicProgram ? [account(program, owner, mint, "10", 9, mint)] : []
    }),
    getMultipleAccounts: async (addresses, config) => {
      assert.deepEqual(addresses, [mint]);
      assert.equal(config.commitment, "finalized");
      assert.equal(config.minContextSlot, 21);
      return { context: { slot: 22 }, value: [{
        owner: classicProgram, executable: false,
        data: { program: "spl-token", parsed: { type: "mint", info: {
          mintAuthority: owner, supply: "5000000000", decimals: 9,
          isInitialized: true, freezeAuthority: null
        } } }
      }] };
    }
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.mintStateVerified, true);
  assert.equal(result.positions[0].mintSupplyAtomic, "5000000000");
  assert.equal(result.positions[0].mintAuthorityPresent, true);
  assert.equal(result.positions[0].freezeAuthorityPresent, false);
  assert.equal(result.slots.mint, 22);
});

test("rejects invalid mint owner, executable, type, decimals, authorities, and supply", async () => {
  const mutations = [
    row => { row.owner = token2022Program; },
    row => { row.executable = true; },
    row => { row.data.parsed.type = "account"; },
    row => { row.data.parsed.info.decimals = 6; },
    row => { row.data.parsed.info.mintAuthority = "invalid"; },
    row => { row.data.parsed.info.freezeAuthority = "invalid"; },
    row => { row.data.parsed.info.supply = "NaN"; },
    row => { row.data.parsed.info.supply = "9".repeat(41); },
    row => { row.data.parsed.info.isInitialized = false; }
  ];
  for (const mutate of mutations) {
    const result = await reconcileWalletReadOnly({
      owner,
      getBalance: async () => ({ context: { slot: 20 }, value: 99 }),
      getTokenAccountsByOwner: async (_, program) => ({
        context: { slot: 21 },
        value: program === classicProgram ? [account(program, owner, mint, "10", 9, mint)] : []
      }),
      getMultipleAccounts: async () => {
        const row = { owner: classicProgram, executable: false, data: {
          program: "spl-token", parsed: { type: "mint", info: {
            mintAuthority: null, supply: "5000", decimals: 9,
            isInitialized: true, freezeAuthority: null
          } }
        } };
        mutate(row);
        return { context: { slot: 22 }, value: [row] };
      }
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /Mint owner, initialization/);
    assert.equal(Object.hasOwn(result, "positions"), false);
  }
});

test("rejects Token-2022 mint extensions, including transfer-fee, hook, and permanent-delegate", async () => {
  for (const extension of ["transferFeeConfig", "transferHook", "permanentDelegate", "defaultAccountState", "unknown"]) {
    const result = await reconcileWalletReadOnly({
      owner,
      getBalance: async () => ({ context: { slot: 20 }, value: 99 }),
      getTokenAccountsByOwner: async (_, program) => ({
        context: { slot: 21 },
        value: program === token2022Program ? [account(program, owner, mint, "10", 9, mint)] : []
      }),
      getMultipleAccounts: async () => ({
        context: { slot: 22 },
        value: [{ owner: token2022Program, executable: false, data: {
          program: "spl-token-2022", parsed: { type: "mint", info: {
            mintAuthority: null, supply: "5000", decimals: 9, isInitialized: true,
            freezeAuthority: null, extensions: [{ extension, state: {} }]
          } }
        } }]
      })
    });
    assert.equal(result.ok, false, extension);
    assert.match(result.reason, /Mint owner, initialization/);
  }
});

test("rejects missing, stale, or incomplete finalized mint RPC data", async () => {
  const invalidResponses = [
    { context: { slot: 20 }, value: [] },
    { context: { slot: 20 }, value: [null] },
    { context: { slot: 21 }, value: [{ owner: classicProgram, executable: false, data: {} }] }
  ];
  for (const response of invalidResponses) {
    const result = await reconcileWalletReadOnly({
      owner,
      getBalance: async () => ({ context: { slot: 20 }, value: 99 }),
      getTokenAccountsByOwner: async (_, program) => ({
        context: { slot: 21 },
        value: program === classicProgram ? [account(program, owner, mint, "10", 9, mint)] : []
      }),
      getMultipleAccounts: async () => response
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /mint-state response|Mint owner/);
  }
});

test("fails closed when finalized mint-state RPC is unavailable", async () => {
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async () => ({ context: { slot: 20 }, value: 99 }),
    getTokenAccountsByOwner: async (_, program) => ({
      context: { slot: 21 },
      value: program === classicProgram ? [account(program, owner, mint, "10", 9, mint)] : []
    }),
    getMultipleAccounts: async () => { throw new Error("private mint RPC endpoint"); }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /mint-state RPC verification unavailable/);
  assert.equal(Object.hasOwn(result, "positions"), false);
});


test("rejects token-account totals that exceed the finalized mint supply", async () => {
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async () => ({ context: { slot: 20 }, value: 99 }),
    getTokenAccountsByOwner: async (_, program) => ({
      context: { slot: 21 },
      value: program === classicProgram ? [account(program, owner, mint, "10", 9, mint)] : []
    }),
    getMultipleAccounts: async () => ({
      context: { slot: 22 },
      value: [{
        owner: classicProgram, executable: false,
        data: { program: "spl-token", parsed: { type: "mint", info: {
          mintAuthority: null, supply: "9", decimals: 9,
          isInitialized: true, freezeAuthority: null
        } } }
      }]
    })
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /exceeds verified mint supply/);
  assert.equal(Object.hasOwn(result, "positions"), false);
});

test("verifies mint state for zero-balance token accounts without returning empty positions", async () => {
  let mintReads = 0;
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async () => ({ context: { slot: 20 }, value: 99 }),
    getTokenAccountsByOwner: async (_, program) => ({
      context: { slot: 21 },
      value: program === classicProgram ? [account(program, owner, mint, "0", 9, mint)] : []
    }),
    getMultipleAccounts: async addresses => {
      mintReads += 1;
      assert.deepEqual(addresses, [mint]);
      return {
        context: { slot: 22 },
        value: [{
          owner: classicProgram, executable: false,
          data: { program: "spl-token", parsed: { type: "mint", info: {
            mintAuthority: null, supply: "9", decimals: 9,
            isInitialized: true, freezeAuthority: null
          } } }
        }]
      };
    }
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(mintReads, 1);
  assert.equal(result.mintStateVerified, true);
  assert.deepEqual(result.positions, []);
});

function testPublicKeyFromByte(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let remaining = BigInt(value);
  let suffix = "";
  while (remaining > 0n) {
    suffix = alphabet[Number(remaining % 58n)] + suffix;
    remaining /= 58n;
  }
  return "1".repeat(31) + suffix;
}

test("batches finalized mint verification above the 100-account RPC limit", async () => {
  const entries = Array.from({ length: 101 }, (_, index) => ({
    mint: testPublicKeyFromByte(index + 1),
    accountAddress: testPublicKeyFromByte(index + 110)
  }));
  assert.equal(entries.every(entry =>
    isValidSolanaPublicKey(entry.mint) && isValidSolanaPublicKey(entry.accountAddress)
  ), true);

  const batchSizes = [];
  let mintBatchCalls = 0;
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async () => ({ context: { slot: 20 }, value: 99 }),
    getTokenAccountsByOwner: async (_, program) => ({
      context: { slot: 21 },
      value: program === classicProgram
        ? entries.map(entry => account(program, owner, entry.mint, "1", 0, entry.accountAddress))
        : []
    }),
    getMultipleAccounts: async (addresses, config) => {
      mintBatchCalls += 1;
      batchSizes.push(addresses.length);
      assert.equal(config.commitment, "finalized");
      assert.equal(config.minContextSlot, 21 + mintBatchCalls - 1);
      return {
        context: { slot: 21 + mintBatchCalls },
        value: addresses.map(() => ({
          owner: classicProgram,
          executable: false,
          data: { program: "spl-token", parsed: { type: "mint", info: {
            mintAuthority: null, supply: "10", decimals: 0,
            isInitialized: true, freezeAuthority: null
          } } }
        }))
      };
    }
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(mintBatchCalls, 2);
  assert.deepEqual(batchSizes, [100, 1]);
  assert.equal(result.mintStateVerified, true);
  assert.equal(result.positions.length, 101);
  assert.equal(result.slots.mint, 23);
  assert.equal(result.slots.maximum, 23);
});

test("rejects a mint batch whose finalized slot regresses behind the prior batch", async () => {
  const entries = Array.from({ length: 101 }, (_, index) => ({
    mint: testPublicKeyFromByte(index + 1),
    accountAddress: testPublicKeyFromByte(index + 110)
  }));
  let mintBatchCalls = 0;
  const result = await reconcileWalletReadOnly({
    owner,
    getBalance: async () => ({ context: { slot: 20 }, value: 99 }),
    getTokenAccountsByOwner: async (_, program) => ({
      context: { slot: 21 },
      value: program === classicProgram
        ? entries.map(entry => account(program, owner, entry.mint, "1", 0, entry.accountAddress))
        : []
    }),
    getMultipleAccounts: async addresses => {
      mintBatchCalls += 1;
      return {
        context: { slot: mintBatchCalls === 1 ? 23 : 22 },
        value: addresses.map(() => ({
          owner: classicProgram,
          executable: false,
          data: { program: "spl-token", parsed: { type: "mint", info: {
            mintAuthority: null, supply: "10", decimals: 0,
            isInitialized: true, freezeAuthority: null
          } } }
        }))
      };
    }
  });

  assert.equal(mintBatchCalls, 2);
  assert.equal(result.ok, false);
  assert.match(result.reason, /mint-state response is incomplete or stale/);
  assert.equal(Object.hasOwn(result, "positions"), false);
});
