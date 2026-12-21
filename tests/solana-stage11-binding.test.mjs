import test from "node:test";
import assert from "node:assert/strict";
import stage11 from "../solana-stage11-binding.js";

const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TABLE = "AddressLookupTab1e1111111111111111111111111";
const A = "SysvarRent111111111111111111111111111111111";
const B = "SysvarC1ock11111111111111111111111111111111";
const SIGNATURE = "1".repeat(64);
const U64_MAX = 0xffffffffffffffffn;
const ALT_PROGRAM = "AddressLookupTab1e1111111111111111111111111";

function u64(bytes, offset, value) {
  let n = BigInt(value);
  for (let i = 0; i < 8; i++) { bytes[offset + i] = Number(n & 255n); n >>= 8n; }
}
function base58Bytes(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const ch of value) n = n * 58n + BigInt(alphabet.indexOf(ch));
  let hex = n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = hex === "00" ? [] : hex.match(/.{2}/g).map(x => parseInt(x, 16));
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros++;
  return Uint8Array.from([...new Array(zeros).fill(0), ...body]);
}
function altAccountData({ deactivationSlot = U64_MAX, lastExtendedSlot = 5n } = {}) {
  const bytes = new Uint8Array(56 + 64);
  u64(bytes, 0, deactivationSlot);
  u64(bytes, 8, lastExtendedSlot);
  bytes[16] = 0;
  bytes.set(base58Bytes(A), 56);
  bytes.set(base58Bytes(B), 88);
  return Buffer.from(bytes).toString("base64");
}
function fixture({ loadedWritable = [A], loadedReadonly = [B], lastExtendedSlot = 5n,
  rpcSlot = 11, deactivationSlot = U64_MAX, cpiProgram = TOKEN, signature = SIGNATURE } = {}) {
  const transaction = {
    slot: 10,
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: [SYSTEM, TOKEN],
        instructions: [{ programIdIndex: 0, accounts: [], data: "" }],
        addressTableLookups: [{ accountKey: TABLE, writableIndexes: [0], readonlyIndexes: [1] }]
      }
    },
    meta: {
      err: null,
      loadedAddresses: { writable: loadedWritable, readonly: loadedReadonly },
      innerInstructions: [{ index: 0, instructions: [{ programId: cpiProgram, accounts: [0], stackHeight: 2 }] }]
    }
  };
  const data = altAccountData({ lastExtendedSlot, deactivationSlot });
  const rpcRequest = async (method, params) => {
    if (method === "getTransaction") return { result: transaction };
    if (method === "getAccountInfo") return {
      result: { context: { slot: rpcSlot }, value: {
        owner: ALT_PROGRAM, executable: false, lamports: 1000000,
        data: [data, "base64"]
      } }
    };
    throw new Error("unexpected RPC method");
  };
  return { transaction, rpcRequest };
}
async function verify(input, overrides = {}) {
  return stage11.fetchAndVerifyStage11Evidence({
    rpcRequest: input.rpcRequest,
    signature: SIGNATURE,
    allowedCpiProgramIds: [TOKEN],
    expectedCpiProgramIds: [TOKEN],
    ...overrides
  });
}

test("Stage 11 binds CPI and ALT indexes to the same confirmed RPC transaction", async () => {
  const result = await verify(fixture());
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.transactionSlot, 10);
  assert.deepEqual(result.alt.loadedWritableAddresses, [A]);
  assert.deepEqual(result.alt.loadedReadonlyAddresses, [B]);
  assert.deepEqual(result.cpi.observedProgramIds, [TOKEN]);
  assert.equal(result.source, "solana-json-rpc");
  assert.equal(stage11.isVerifiedStage11Evidence(result), true);
  assert.equal(stage11.isVerifiedStage11Evidence({ ...result }), false);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.cpi.observedProgramIds), true);
  assert.throws(() => { result.transactionSlot = 999; }, TypeError);
});

test("Stage 11 rejects loaded writable or readonly addresses differing from on-chain ALT resolution", async () => {
  const result = await verify(fixture({ loadedWritable: [B] }));
  assert.equal(result.ok, false);
  assert.match(result.reason, /does not match resolved ALT addresses/);
});

test("Stage 11 rejects future ALT extension and an RPC snapshot older than the transaction", async () => {
  assert.equal((await verify(fixture({ lastExtendedSlot: 11n }))).ok, false);
  assert.equal((await verify(fixture({ rpcSlot: 9 }))).ok, false);
});

test("Stage 11 rejects a failed, deactivated, or unreviewed ALT account", async () => {
  assert.equal((await verify(fixture({ deactivationSlot: 9n }))).ok, false);
  const badOwner = fixture();
  const badOwnerRpc = async (method, params) => {
    const result = await badOwner.rpcRequest(method, params);
    if (method === "getAccountInfo") result.result.value.owner = SYSTEM;
    return result;
  };
  assert.equal((await verify({ ...badOwner, rpcRequest: badOwnerRpc })).ok, false);
});

test("Stage 11 rejects signature mismatch and unsuccessful confirmed transactions", async () => {
  assert.equal((await verify(fixture(), { signature: "2".repeat(64) })).ok, false);
  const failed = fixture();
  failed.transaction.meta.err = { InstructionError: [0, "failed"] };
  assert.equal((await verify(failed)).ok, false);
});

test("Stage 11 rejects unreviewed CPI and absent CPI allowlist", async () => {
  assert.equal((await verify(fixture({ cpiProgram: SYSTEM }))).ok, false);
  assert.equal((await verify(fixture(), { allowedCpiProgramIds: [] })).ok, false);
});

test("Stage 11 rejects caller-forged ALT evidence without RPC provenance", () => {
  const input = fixture();
  const forged = {
    ok: true, source: "solana-json-rpc", commitment: "confirmed",
    tableAddress: TABLE, slot: 11, lastExtendedSlot: "5",
    deactivationSlot: U64_MAX.toString(), addresses: [A, B]
  };
  const result = stage11.bindAddressLookupTables({
    transaction: input.transaction,
    altEvidenceByTable: { [TABLE]: forged }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /ALT evidence is missing/);
});


test("Stage 11 verified transaction evidence cannot be forged or cloned", async () => {
  const genuine = await verify(fixture());
  assert.equal(stage11.isVerifiedStage11Evidence(genuine), true);
  assert.equal(stage11.isVerifiedStage11Evidence({ ...genuine }), false);
  assert.equal(stage11.isVerifiedStage11Evidence({ ok: true, source: "solana-json-rpc", commitment: "confirmed" }), false);
  assert.equal(stage11.isVerifiedStage11Evidence(await verify(fixture({ cpiProgram: SYSTEM }))), false);
});
