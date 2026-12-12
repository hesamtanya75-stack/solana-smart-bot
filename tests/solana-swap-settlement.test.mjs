import test from "node:test";
import assert from "node:assert/strict";
import { fetchFinalizedSwapTransaction, reconcileFinalizedSwapSettlement, verifyFinalizedSwapSettlement } from "../solana-swap-settlement.js";

const owner = "11111111111111111111111111111111";
const inputMint = "So11111111111111111111111111111111111111112";
const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const signature = "z".repeat(87);
const accountKeys = [
  { pubkey: owner, signer: true },
  { pubkey: inputMint, signer: false },
  { pubkey: outputMint, signer: false }
];
const balance = (accountIndex, mint, amount, decimals) => ({
  accountIndex, mint, owner, uiTokenAmount: { amount, decimals, uiAmount: null, uiAmountString: "0" }
});
function transaction(overrides = {}) {
  return {
    slot: 900,
    transaction: { signatures: [signature], message: { accountKeys } },
    meta: {
      err: null,
      fee: 5000,
      preTokenBalances: [
        balance(1, inputMint, "5000", 9),
        balance(2, outputMint, "100", 6)
      ],
      postTokenBalances: [
        balance(1, inputMint, "4000", 9),
        balance(2, outputMint, "2600", 6)
      ]
    },
    ...overrides
  };
}
const expected = {
  signature, owner, inputMint, outputMint,
  inputAmountAtomic: "1000",
  minimumOutputAtomic: "2000"
};

test("rejects Base58 signature strings that do not decode to exactly 64 bytes", async () => {
  for (const invalidSignature of ["S".repeat(64), "z".repeat(86), "z".repeat(88)]) {
    assert.equal(verifyFinalizedSwapSettlement({
      transaction: transaction(),
      expected: { ...expected, signature: invalidSignature }
    }).ok, false);
    let called = false;
    await assert.rejects(fetchFinalizedSwapTransaction({
      signature: invalidSignature,
      rpcUrl: "https://rpc.example.invalid",
      fetchImpl: async () => { called = true; throw new Error("must not call"); }
    }), /signature/i);
    assert.equal(called, false);
  }
});

test("verifies finalized BUY-side quote debit and minimum output credit", () => {
  const result = verifyFinalizedSwapSettlement({ transaction: transaction(), expected });
  assert.equal(result.ok, true);
  assert.equal(result.inputDebitAtomic, "1000");
  assert.equal(result.outputCreditAtomic, "2500");
  assert.equal(result.slot, 900);
  assert.equal(result.execution, "not-authorized");
  assert.equal(result.swapInstructionVerified, false);
  assert.equal(result.providerCompletenessVerified, false);
  assert.equal(result.accountOwnershipCryptographicallyVerified, false);
  assert.match(result.proofScope, /no swap-program execution or CPI-route verification/);
});

test("verifies SELL-side token debit and quote-asset credit using the same directional binding", () => {
  const sellExpected = { ...expected, inputMint: outputMint, outputMint: inputMint,
    inputAmountAtomic: "100", minimumOutputAtomic: "1000" };
  const sellTx = transaction({
    meta: {
      err: null, fee: 5000,
      preTokenBalances: [balance(2, outputMint, "500", 6), balance(1, inputMint, "1000", 9)],
      postTokenBalances: [balance(2, outputMint, "400", 6), balance(1, inputMint, "2500", 9)]
    }
  });
  const result = verifyFinalizedSwapSettlement({ transaction: sellTx, expected: sellExpected });
  assert.equal(result.ok, true);
  assert.equal(result.inputDebitAtomic, "100");
  assert.equal(result.outputCreditAtomic, "1500");
});

test("supports a newly created output token account when pre-balance entry is absent", () => {
  const tx = transaction({
    meta: {
      err: null, fee: 5000,
      preTokenBalances: [balance(1, inputMint, "5000", 9)],
      postTokenBalances: [balance(1, inputMint, "4000", 9), balance(2, outputMint, "2500", 6)]
    }
  });
  assert.equal(verifyFinalizedSwapSettlement({ transaction: tx, expected }).ok, true);
});

test("rejects an expected wallet that appears in account keys but is not a transaction signer", () => {
  const unsignedOwner = transaction({
    transaction: {
      signatures: [signature],
      message: { accountKeys: accountKeys.map(key => ({ ...key, signer: false })) }
    }
  });
  assert.equal(verifyFinalizedSwapSettlement({ transaction: unsignedOwner, expected }).ok, false);
});

test("rejects wrong signature, wrong wallet, invalid slot and on-chain error", () => {
  const invalid = [
    transaction({ transaction: { signatures: ["T".repeat(64)], message: { accountKeys } } }),
    transaction({ transaction: { signatures: ["T".repeat(64), signature], message: { accountKeys } } }),
    transaction({ transaction: { signatures: [signature], message: { accountKeys: ["Vote111111111111111111111111111111111111111"] } } }),
    transaction({ slot: 0 }),
    transaction({ meta: { ...transaction().meta, err: { InstructionError: [0, "Custom"] } } })
  ];
  for (const tx of invalid) {
    assert.equal(verifyFinalizedSwapSettlement({ transaction: tx, expected }).ok, false);
  }
});

test("rejects insufficient output, wrong input debit, malformed or duplicate token rows", () => {
  const insufficient = transaction({
    meta: { ...transaction().meta, postTokenBalances: [
      balance(1, inputMint, "4000", 9), balance(2, outputMint, "1500", 6)
    ] }
  });
  const wrongDebit = transaction({
    meta: { ...transaction().meta, postTokenBalances: [
      balance(1, inputMint, "3999", 9), balance(2, outputMint, "2600", 6)
    ] }
  });
  const duplicate = transaction({
    meta: { ...transaction().meta, preTokenBalances: [
      balance(1, inputMint, "5000", 9), balance(1, inputMint, "5000", 9)
    ] }
  });
  for (const tx of [insufficient, wrongDebit, duplicate]) {
    assert.equal(verifyFinalizedSwapSettlement({ transaction: tx, expected }).ok, false);
  }
});

test("rejects token-account mint or owner identity changes between pre- and post-balances", () => {
  const changedMint = transaction({
    meta: { ...transaction().meta, postTokenBalances: [
      balance(1, outputMint, "4000", 9),
      balance(2, outputMint, "2600", 6)
    ] }
  });
  const changedOwner = transaction({
    meta: { ...transaction().meta, postTokenBalances: [
      { ...balance(1, inputMint, "4000", 9), owner: outputMint },
      balance(2, outputMint, "2600", 6)
    ] }
  });
  assert.equal(verifyFinalizedSwapSettlement({ transaction: changedMint, expected }).ok, false);
  assert.equal(verifyFinalizedSwapSettlement({ transaction: changedOwner, expected }).ok, false);
});

test("rejects token-balance account indexes that do not resolve to a valid transaction account key", () => {
  const invalidIndex = transaction({
    meta: { ...transaction().meta, postTokenBalances: [
      balance(99, inputMint, "4000", 9),
      balance(2, outputMint, "2600", 6)
    ] }
  });
  const malformedKey = transaction({
    transaction: {
      signatures: [signature],
      message: { accountKeys: [accountKeys[0], { pubkey: "not-a-public-key", signer: false }, accountKeys[2]] }
    }
  });
  assert.equal(verifyFinalizedSwapSettlement({ transaction: invalidIndex, expected }).ok, false);
  assert.equal(verifyFinalizedSwapSettlement({ transaction: malformedKey, expected }).ok, false);
});

test("fails closed when token balance metadata is absent or amounts are unsafe", () => {
  const missing = transaction({ meta: { ...transaction().meta, preTokenBalances: undefined } });
  const malformed = transaction({
    meta: { ...transaction().meta, postTokenBalances: [
      balance(1, inputMint, "4e3", 9), balance(1, outputMint, "2600", 6)
    ] }
  });
  assert.equal(verifyFinalizedSwapSettlement({ transaction: missing, expected }).ok, false);
  assert.equal(verifyFinalizedSwapSettlement({ transaction: malformed, expected }).ok, false);
});


test("fetches getTransaction with finalized commitment and exact response binding", async () => {
  let sent;
  const payload = transaction();
  const fetched = await fetchFinalizedSwapTransaction({
    signature, rpcUrl: "https://rpc.example.invalid",
    fetchImpl: async (url, init) => {
      sent = { url, init, body: JSON.parse(init.body) };
      return {
        ok: true, status: 200,
        headers: { get: () => "64" },
        text: async () => JSON.stringify({
          jsonrpc: "2.0", id: "finalized-swap-settlement", result: payload
        })
      };
    }
  });
  assert.deepEqual(fetched, payload);
  assert.equal(sent.body.method, "getTransaction");
  assert.deepEqual(sent.body.params, [signature, {
    commitment: "finalized", encoding: "jsonParsed", maxSupportedTransactionVersion: 0
  }]);
  assert.equal(sent.init.redirect, "error");
});

test("streams finalized transaction responses and stops reading beyond the byte limit", async () => {
  const payload = transaction();
  const valid = await fetchFinalizedSwapTransaction({
    signature, rpcUrl: "https://rpc.example.invalid",
    fetchImpl: async () => new Response(JSON.stringify({
      jsonrpc: "2.0", id: "finalized-swap-settlement", result: payload
    }), { status: 200 })
  });
  assert.deepEqual(valid, payload);

  let cancelled = false;
  const oversized = new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(1_048_577)); },
    cancel() { cancelled = true; }
  }), { status: 200 });
  await assert.rejects(fetchFinalizedSwapTransaction({
    signature, rpcUrl: "https://rpc.example.invalid", fetchImpl: async () => oversized
  }), /size limit/);
  assert.equal(cancelled, true);
});

test("rejects unsafe RPC URLs, mismatched envelopes and oversized responses", async () => {
  await assert.rejects(fetchFinalizedSwapTransaction({
    signature, rpcUrl: "http://rpc.example.invalid", fetchImpl: async () => { throw new Error("must not call"); }
  }), /public HTTPS endpoint/);
  await assert.rejects(fetchFinalizedSwapTransaction({
    signature, rpcUrl: "https://user:pass@rpc.example.invalid",
    fetchImpl: async () => { throw new Error("must not call"); }
  }), /public HTTPS endpoint/);
  for (const rpcUrl of [
    "https://localhost",
    "https://127.0.0.1",
    "https://rpc.example.invalid:8443",
    "https://rpc.example.local",
    "https://rpc.example.internal",
    "https://service.internal.",
    "https://localhost.",
    "https://127.0.0.1."
  ]) {
    let called = false;
    await assert.rejects(fetchFinalizedSwapTransaction({
      signature, rpcUrl,
      fetchImpl: async () => { called = true; throw new Error("must not call"); }
    }), /public HTTPS endpoint/);
    assert.equal(called, false);
  }
  await assert.rejects(fetchFinalizedSwapTransaction({
    signature, rpcUrl: "https://rpc.example.invalid",
    fetchImpl: async () => ({
      ok: true, status: 200, headers: { get: () => null },
      text: async () => JSON.stringify({ jsonrpc: "2.0", id: "wrong", result: transaction() })
    })
  }), /envelope is invalid/);
  await assert.rejects(fetchFinalizedSwapTransaction({
    signature, rpcUrl: "https://rpc.example.invalid",
    fetchImpl: async () => ({
      ok: true, status: 200, headers: { get: () => "1048577" }, text: async () => "{}"
    })
  }), /size limit/);
});


test("composes finalized signature status with the matching finalized transaction", async () => {
  const calls = [];
  const tx = transaction();
  const result = await reconcileFinalizedSwapSettlement({
    signature, rpcUrl: "https://rpc.example.invalid", now: () => 1_800_000_000_100,
    fetchImpl: async (_url, init) => {
      const request = JSON.parse(init.body);
      calls.push(request.method);
      if (request.method === "getSignatureStatuses") {
        return {
          ok: true, status: 200,
          headers: { get: () => null },
          text: async () => JSON.stringify({
            jsonrpc: "2.0", id: "signature-reconcile",
            result: { value: [{ slot: 900, confirmationStatus: "finalized", err: null }] }
          })
        };
      }
      return {
        ok: true, status: 200,
        headers: { get: () => null },
        text: async () => JSON.stringify({
          jsonrpc: "2.0", id: "finalized-swap-settlement", result: tx
        })
      };
    }
  });
  assert.deepEqual(calls, ["getSignatureStatuses", "getTransaction"]);
  assert.equal(result.outcome, "confirmed");
  assert.equal(result.slot, tx.slot);
  assert.deepEqual(result.transaction, tx);
});

test("does not fetch transaction details for pending or failed signatures", async () => {
  for (const status of [
    { slot: 900, confirmationStatus: "confirmed", err: null },
    { slot: 900, confirmationStatus: "finalized", err: { InstructionError: [0, "Custom"] } }
  ]) {
    const result = await reconcileFinalizedSwapSettlement({
      signature, rpcUrl: "https://rpc.example.invalid", now: () => 1_800_000_000_100,
      fetchImpl: async () => ({
        ok: true, status: 200,
        headers: { get: () => null },
        text: async () => JSON.stringify({
          jsonrpc: "2.0", id: "signature-reconcile",
          result: { value: [status] }
        })
      })
    });
    assert.equal(result.outcome, status.confirmationStatus === "finalized" ? "failed" : "pending");
    assert.equal(result.transaction, undefined);
  }
});


test("validates settlement RPC URL before making the first status request", async () => {
  for (const rpcUrl of [
    "http://rpc.example.invalid",
    "https://user:pass@rpc.example.invalid",
    "https://rpc.example.invalid/#fragment",
    "https://localhost",
    "https://127.0.0.1",
    "https://rpc.example.invalid:8443",
    "https://rpc.example.local",
    "https://rpc.example.internal",
    "not-a-url"
  ]) {
    let called = false;
    await assert.rejects(reconcileFinalizedSwapSettlement({
      signature, rpcUrl,
      fetchImpl: async () => { called = true; throw new Error("must not call"); }
    }), /RPC URL/);
    assert.equal(called, false);
  }
});


test("refuses finalized transaction details from a different slot", async () => {
  await assert.rejects(reconcileFinalizedSwapSettlement({
    signature, rpcUrl: "https://rpc.example.invalid", now: () => 1_800_000_000_100,
    fetchImpl: async (_url, init) => {
      const request = JSON.parse(init.body);
      if (request.method === "getSignatureStatuses") {
        return {
          ok: true, status: 200, headers: { get: () => null },
          text: async () => JSON.stringify({
            jsonrpc: "2.0", id: "signature-reconcile",
            result: { value: [{ slot: 900, confirmationStatus: "finalized", err: null }] }
          })
        };
      }
      return {
        ok: true, status: 200, headers: { get: () => null },
        text: async () => JSON.stringify({
          jsonrpc: "2.0", id: "finalized-swap-settlement",
          result: transaction({ slot: 901 })
        })
      };
    }
  }), /slot does not match/);
});

test("public settlement verifier contains a hostile top-level Proxy without throwing", () => {
  const hostile = new Proxy({}, {
    get() { throw new Error("hostile settlement input getter"); }
  });
  const result = verifyFinalizedSwapSettlement(hostile);
  assert.equal(result.ok, false);
  assert.match(result.reason, /failed closed/i);
  assert.equal(result.execution, undefined);
});

test("settlement verifier contains accessor-backed expected bindings without granting authority", () => {
  let invoked = false;
  const hostileExpected = new Proxy({}, {
    get() {
      invoked = true;
      throw new Error("hostile expected binding getter");
    }
  });
  const result = verifyFinalizedSwapSettlement({ transaction: transaction(), expected: hostileExpected });
  assert.equal(result.ok, false);
  assert.match(result.reason, /failed closed/i);
  assert.equal(invoked, true);
  assert.equal(result.execution, undefined);
});

test("enforces the optional immutable maximum transaction fee", () => {
  const atLimit = verifyFinalizedSwapSettlement({
    transaction: transaction(),
    expected: { ...expected, maxFeeLamports: "5000" }
  });
  assert.equal(atLimit.ok, true);
  assert.equal(atLimit.feeLamports, 5000);

  const overLimit = verifyFinalizedSwapSettlement({
    transaction: transaction(),
    expected: { ...expected, maxFeeLamports: "4999" }
  });
  assert.equal(overLimit.ok, false);
  assert.match(overLimit.reason, /fee exceeds the order fee limit/i);

  for (const maxFeeLamports of ["0", 5000, "9".repeat(41)]) {
    assert.equal(verifyFinalizedSwapSettlement({
      transaction: transaction(),
      expected: { ...expected, maxFeeLamports }
    }).ok, false);
  }
});
