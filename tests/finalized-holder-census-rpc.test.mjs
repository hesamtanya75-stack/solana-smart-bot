import test from "node:test";
import assert from "node:assert/strict";
import { fetchFinalizedHolderCensusSnapshot } from "../trusted-live-evidence.mjs";

const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function encodeBase58(bytes) {
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let result = "";
  while (value > 0n) {
    result = ALPHABET[Number(value % 58n)] + result;
    value /= 58n;
  }
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  return "1".repeat(zeros) + result;
}

function key(seed) {
  return encodeBase58(Uint8Array.from({ length: 32 }, (_, index) => (seed + index + 1) & 255));
}

function decodeBase58(value) {
  let number = 0n;
  for (const char of value) number = number * 58n + BigInt(ALPHABET.indexOf(char));
  const bytes = [];
  while (number > 0n) {
    bytes.unshift(Number(number & 255n));
    number >>= 8n;
  }
  let zeros = 0;
  while (value[zeros] === "1") zeros++;
  return Uint8Array.from([...new Array(zeros).fill(0), ...bytes]);
}

function fixtures(slot = 700) {
  const mint = key(3);
  const mintBytes = Buffer.alloc(82);
  mintBytes.writeBigUInt64LE(110n, 36);
  mintBytes[44] = 0;
  mintBytes[45] = 1;

  const rows = [60n, 50n].map((amount, index) => {
    const bytes = Buffer.alloc(165);
    Buffer.from(decodeBase58(mint)).copy(bytes, 0);
    Buffer.from(decodeBase58(key(80 + index))).copy(bytes, 32);
    bytes.writeBigUInt64LE(amount, 64);
    bytes[108] = 1;
    return {
      pubkey: key(140 + index),
      account: {
        owner: TOKEN_PROGRAM_ID,
        executable: false,
        lamports: 2_039_280,
        space: 165,
        data: [bytes.toString("base64"), "base64"]
      }
    };
  });

  return {
    mint,
    mintAccount: {
      owner: TOKEN_PROGRAM_ID,
      executable: false,
      lamports: 1_461_600,
      data: [mintBytes.toString("base64"), "base64"]
    },
    rows,
    slot
  };
}

function mockRpc(fixture, { mintSlot = fixture.slot, supplySlot = fixture.slot } = {}) {
  const calls = [];
  const fetchImpl = async (_url, options) => {
    const request = JSON.parse(options.body);
    calls.push(request);
    let result;
    if (request.method === "getProgramAccounts") {
      assert.equal(request.params[0], TOKEN_PROGRAM_ID);
      assert.deepEqual(request.params[1], {
        commitment: "finalized",
        encoding: "base64",
        withContext: true,
        filters: [{ memcmp: { offset: 0, bytes: fixture.mint } }]
      });
      result = { context: { slot: fixture.slot }, value: fixture.rows };
    } else if (request.method === "getAccountInfo") {
      assert.deepEqual(request.params[1], {
        commitment: "finalized",
        encoding: "base64",
        minContextSlot: fixture.slot
      });
      result = { context: { slot: mintSlot }, value: fixture.mintAccount };
    } else if (request.method === "getTokenSupply") {
      assert.deepEqual(request.params[1], {
        commitment: "finalized",
        minContextSlot: fixture.slot
      });
      result = {
        context: { slot: supplySlot },
        value: { amount: "110", decimals: 0, uiAmount: 110, uiAmountString: "110" }
      };
    } else {
      throw new Error("Unexpected RPC method: " + request.method);
    }
    return Response.json({ jsonrpc: "2.0", id: 1, result });
  };
  return { fetchImpl, calls };
}

test("finalized holder census uses one getProgramAccounts response and exact finalized context slots", async () => {
  const fixture = fixtures();
  const { fetchImpl, calls } = mockRpc(fixture);
  const snapshot = await fetchFinalizedHolderCensusSnapshot(fixture.mint, fetchImpl);

  assert.equal(calls.length, 3);
  assert.equal(calls[0].method, "getProgramAccounts");
  assert.deepEqual(calls.slice(1).map(call => call.method).sort(), [
    "getAccountInfo", "getTokenSupply"
  ]);
  assert.equal(snapshot.status, "validated-finalized-rpc-observation");
  assert.equal(snapshot.snapshotCoherent, true);
  assert.equal(snapshot.holderConcentrationEvidenceUsable, true);
  assert.equal(snapshot.productionTrustEnabled, false);
  assert.equal(snapshot.contextSlot, fixture.slot);
  assert.equal(snapshot.tokenAccountCount, 2);
  assert.equal(snapshot.positiveBalanceOwnerCount, 2);
  assert.equal(snapshot.totalSupplyRaw, "110");
  assert.equal(snapshot.decimals, 0);
  assert.equal(snapshot.mintAuthority, null);
  assert.equal(snapshot.freezeAuthority, null);
  assert.equal(snapshot.mintAuthoritySafe, true);
  assert.equal(snapshot.freezeAuthoritySafe, true);
  assert.equal(snapshot.topTenOwnerConcentrationPct, 100);
});

test("finalized holder census rejects any mint or supply context slot that advances", async () => {
  const fixture = fixtures();
  for (const options of [
    { mintSlot: fixture.slot + 1 },
    { supplySlot: fixture.slot + 1 }
  ]) {
    const { fetchImpl } = mockRpc(fixture, options);
    await assert.rejects(
      fetchFinalizedHolderCensusSnapshot(fixture.mint, fetchImpl),
      /context slots do not match exactly/
    );
  }
});

test("finalized holder census rejects malformed RPC envelopes and missing census context", async () => {
  const fixture = fixtures();
  const missingContext = async (_url, options) => {
    const request = JSON.parse(options.body);
    assert.equal(request.method, "getProgramAccounts");
    return Response.json({
      jsonrpc: "2.0", id: 1,
      result: { value: fixture.rows }
    });
  };
  await assert.rejects(
    fetchFinalizedHolderCensusSnapshot(fixture.mint, missingContext),
    /RPC context slot is unavailable/
  );

  const rpcError = async (_url, options) => {
    const request = JSON.parse(options.body);
    return Response.json({
      jsonrpc: "2.0", id: 1,
      error: { code: -32005, message: "response too large" }
    });
  };
  await assert.rejects(
    fetchFinalizedHolderCensusSnapshot(fixture.mint, rpcError),
    /RPC response envelope or result is invalid/
  );
});
