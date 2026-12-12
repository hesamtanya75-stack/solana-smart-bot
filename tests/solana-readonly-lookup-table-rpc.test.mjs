import test from "node:test";
import assert from "node:assert/strict";
import { AddressLookupTableAccount, PublicKey } from "@solana/web3.js";
import { createReadOnlyAddressLookupTableResolver } from "../solana-readonly-lookup-table-rpc.js";

const tableKey = new PublicKey("AddressLookupTab1e1111111111111111111111111");
const addressA = new PublicKey("So11111111111111111111111111111111111111112");
const addressB = new PublicKey("SysvarRent111111111111111111111111111111111");
const owner = "AddressLookupTab1e1111111111111111111111111";
const maxSlot = 0xffffffffffffffffn;
const MAX_RESPONSE_BYTES = 256 * 1024;

function encodeLookupTable({ addresses = [addressA, addressB], deactivationSlot = maxSlot,
  lastExtendedSlot = 9n, lastExtendedSlotStartIndex = 0 } = {}) {
  const bytes = Buffer.alloc(56 + addresses.length * 32);
  bytes.writeUInt32LE(1, 0);
  bytes.writeBigUInt64LE(deactivationSlot, 4);
  bytes.writeBigUInt64LE(lastExtendedSlot, 12);
  bytes.writeUInt8(lastExtendedSlotStartIndex, 20);
  bytes.writeUInt8(0, 21); // no authority
  addresses.forEach((address, index) => Buffer.from(address.toBytes()).copy(bytes, 56 + index * 32));
  return bytes.toString("base64");
}

function streamBody(value, chunkSize = 37) {
  const bytes = new TextEncoder().encode(value);
  return new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        controller.enqueue(bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
      }
      controller.close();
    }
  });
}

function rpcResponse(data, { slot = 10, accountOwner = owner, executable = false } = {}) {
  return {
    ok: true,
    headers: { get: () => null },
    body: streamBody(JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: {
        context: { slot },
        value: [{
          executable,
          owner: accountOwner,
          data: [data, "base64"]
        }]
      }
    }))
  };
}

const lookup = [{
  accountKey: tableKey.toBase58(),
  writableIndexes: [0],
  readonlyIndexes: [1]
}];

test("resolves finalized ALT account data with the official Solana SDK decoder", async () => {
  let request;
  const resolve = createReadOnlyAddressLookupTableResolver({
    rpcUrl: "https://rpc.example.invalid",
    fetchImpl: async (url, init) => {
      request = { url, init };
      return rpcResponse(encodeLookupTable());
    }
  });
  const [account] = await resolve(lookup);
  assert.ok(account instanceof AddressLookupTableAccount);
  assert.equal(account.key.toBase58(), tableKey.toBase58());
  assert.equal(account.state.addresses[0].toBase58(), addressA.toBase58());
  assert.equal(account.state.addresses[1].toBase58(), addressB.toBase58());
  assert.equal(request.url, "https://rpc.example.invalid/");
  assert.equal(request.init.method, "POST");
  assert.equal(request.init.redirect, "error");
  assert.equal(JSON.parse(request.init.body).method, "getMultipleAccounts");
  assert.equal(JSON.parse(request.init.body).params[1].commitment, "finalized");
});

test("rejects HTTP, credential-bearing, and invalid RPC endpoints", () => {
  for (const rpcUrl of [
    "http://rpc.example.invalid",
    "https://user:secret@rpc.example.invalid",
    "not a URL"
  ]) {
    assert.throws(() => createReadOnlyAddressLookupTableResolver({ rpcUrl }));
  }
});

test("fails closed on wrong owner, executable accounts, and inactive tables", async () => {
  const cases = [
    { data: encodeLookupTable(), accountOwner: "11111111111111111111111111111111" },
    { data: encodeLookupTable(), executable: true },
    { data: encodeLookupTable({ deactivationSlot: 9n }) }
  ];
  for (const item of cases) {
    const resolve = createReadOnlyAddressLookupTableResolver({
      rpcUrl: "https://rpc.example.invalid",
      fetchImpl: async () => rpcResponse(item.data, item)
    });
    await assert.rejects(resolve(lookup));
  }
});

test("rejects same-slot lookup addresses and out-of-range indexes", async () => {
  const resolveWarmup = createReadOnlyAddressLookupTableResolver({
    rpcUrl: "https://rpc.example.invalid",
    fetchImpl: async () => rpcResponse(encodeLookupTable({
      lastExtendedSlot: 10n,
      lastExtendedSlotStartIndex: 1
    }), { slot: 10 })
  });
  await assert.rejects(resolveWarmup(lookup), /same-slot/);

  const resolveOutOfRange = createReadOnlyAddressLookupTableResolver({
    rpcUrl: "https://rpc.example.invalid",
    fetchImpl: async () => rpcResponse(encodeLookupTable())
  });
  await assert.rejects(resolveOutOfRange([{
    accountKey: tableKey.toBase58(),
    writableIndexes: [9],
    readonlyIndexes: []
  }]), /exceeds/);
});

test("rejects malformed RPC envelopes and missing accounts", async () => {
  const resolve = createReadOnlyAddressLookupTableResolver({
    rpcUrl: "https://rpc.example.invalid",
    fetchImpl: async () => ({
      ok: true,
      headers: { get: () => null },
      body: streamBody(JSON.stringify({ jsonrpc: "2.0", id: 2, result: {} }))
    })
  });
  await assert.rejects(resolve(lookup), /response shape/);
});
 
test("enforces the RPC response limit using UTF-8 bytes rather than character count", async () => {
  const oversizedUnicode = "é".repeat(Math.floor(MAX_RESPONSE_BYTES / 2) + 1);
  const resolve = createReadOnlyAddressLookupTableResolver({
    rpcUrl: "https://rpc.example.invalid",
    fetchImpl: async () => ({
      ok: true,
      headers: { get: () => null },
      body: streamBody(oversizedUnicode)
    })
  });
  await assert.rejects(resolve(lookup), /malformed JSON/);
});

test("cancels lookup-table response stream when actual bytes exceed the configured limit", async () => {
  let cancelled = false;
  const resolve = createReadOnlyAddressLookupTableResolver({
    rpcUrl: "https://rpc.example.invalid",
    fetchImpl: async () => ({
      ok: true,
      headers: { get: () => null },
      body: new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array(MAX_RESPONSE_BYTES + 1)); },
        cancel() { cancelled = true; }
      })
    })
  });
  await assert.rejects(resolve(lookup), /malformed JSON/);
  assert.equal(cancelled, true);
});
