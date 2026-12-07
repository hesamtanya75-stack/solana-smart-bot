import test from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { createReadOnlyTokenAccountResolver } from "../solana-readonly-token-account-rpc.js";

const MAX_RESPONSE_BYTES = 256 * 1024;
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const address = new PublicKey("So11111111111111111111111111111111111111112");
const mint = new PublicKey("SysvarRent111111111111111111111111111111111");
const owner = new PublicKey("11111111111111111111111111111111");

function tokenAccountData({ mintKey = mint, ownerKey = owner, amount = 1234n, state = 1 } = {}) {
  const bytes = Buffer.alloc(165);
  Buffer.from(mintKey.toBytes()).copy(bytes, 0);
  Buffer.from(ownerKey.toBytes()).copy(bytes, 32);
  bytes.writeBigUInt64LE(amount, 64);
  bytes[108] = state;
  return bytes.toString("base64");
}

function mintData({ decimals = 9, initialized = 1, supply = 1000000n } = {}) {
  const bytes = Buffer.alloc(82);
  bytes.writeBigUInt64LE(supply, 36);
  bytes[44] = decimals;
  bytes[45] = initialized;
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

function response(values, { slot = 100, id = 1, contentLength = null } = {}) {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id,
    result: { context: { slot }, value: values }
  });
  return {
    ok: true,
    headers: {
      get: name => name.toLowerCase() === "content-length" ? contentLength : null
    },
    body: streamBody(body)
  };
}

test("resolves initialized SPL token accounts and mints at finalized commitment", async () => {
  let request;
  const descriptors = [
    { address: address.toBase58(), kind: "token-account", tokenProgram: TOKEN_PROGRAM },
    { address: mint.toBase58(), kind: "mint", tokenProgram: TOKEN_PROGRAM }
  ];
  const resolve = createReadOnlyTokenAccountResolver({
    rpcUrl: "https://rpc.example.invalid",
    fetchImpl: async (url, init) => {
      request = { url, init };
      return response([
        { executable: false, owner: TOKEN_PROGRAM, data: [tokenAccountData(), "base64"] },
        { executable: false, owner: TOKEN_PROGRAM, data: [mintData(), "base64"] }
      ]);
    }
  });
  const [account, mintState] = await resolve(descriptors);
  assert.equal(account.address, address.toBase58());
  assert.equal(account.mint, mint.toBase58());
  assert.equal(account.owner, owner.toBase58());
  assert.equal(account.amountAtomic, "1234");
  assert.equal(account.slot, 100);
  assert.equal(mintState.decimals, 9);
  assert.equal(mintState.supplyAtomic, "1000000");
  assert.equal(request.url, "https://rpc.example.invalid/");
  assert.equal(request.init.method, "POST");
  assert.equal(request.init.redirect, "error");
  const body = JSON.parse(request.init.body);
  assert.equal(body.method, "getMultipleAccounts");
  assert.equal(body.params[1].commitment, "finalized");
});

test("rejects non-HTTPS or credential-bearing RPC endpoints", () => {
  for (const rpcUrl of [
    "http://rpc.example.invalid",
    "https://user:secret@rpc.example.invalid",
    "not a URL"
  ]) {
    assert.throws(() => createReadOnlyTokenAccountResolver({ rpcUrl }));
  }
});

test("fails closed for wrong token program owner, executable, missing, or malformed accounts", async () => {
  const descriptor = [{ address: address.toBase58(), kind: "token-account", tokenProgram: TOKEN_PROGRAM }];
  const cases = [
    { executable: false, owner: TOKEN_2022_PROGRAM, data: [tokenAccountData(), "base64"] },
    { executable: true, owner: TOKEN_PROGRAM, data: [tokenAccountData(), "base64"] },
    null,
    { executable: false, owner: TOKEN_PROGRAM, data: [tokenAccountData(), "base64url"] }
  ];
  for (const item of cases) {
    const resolve = createReadOnlyTokenAccountResolver({
      rpcUrl: "https://rpc.example.invalid",
      fetchImpl: async () => response([item])
    });
    await assert.rejects(resolve(descriptor));
  }
});

test("rejects uninitialized token accounts and unsupported Token-2022 extensions", async () => {
  for (const data of [
    tokenAccountData({ state: 0 }),
    Buffer.alloc(166).toString("base64")
  ]) {
    const resolve = createReadOnlyTokenAccountResolver({
      rpcUrl: "https://rpc.example.invalid",
      fetchImpl: async () => response([{
        executable: false, owner: TOKEN_2022_PROGRAM, data: [data, "base64"]
      }])
    });
    await assert.rejects(resolve([{
      address: address.toBase58(), kind: "token-account", tokenProgram: TOKEN_2022_PROGRAM
    }]));
  }
});

test("rejects malformed RPC envelopes, wrong IDs, and missing account results", async () => {
  for (const fetchImpl of [
    async () => response([null], { id: 2 }),
    async () => ({ ok: true, headers: { get: () => null }, body: streamBody("{bad json") }),
    async () => response([])
  ]) {
    const resolve = createReadOnlyTokenAccountResolver({
      rpcUrl: "https://rpc.example.invalid", fetchImpl
    });
    await assert.rejects(resolve([{
      address: address.toBase58(), kind: "token-account", tokenProgram: TOKEN_PROGRAM
    }]));
  }
});

test("accepts a valid numeric Content-Length and rejects malformed or oversized lengths", async () => {
  const descriptor = [{
    address: address.toBase58(),
    kind: "token-account",
    tokenProgram: TOKEN_PROGRAM
  }];
  const values = [{
    executable: false,
    owner: TOKEN_PROGRAM,
    data: [tokenAccountData(), "base64"]
  }];
  const rawBody = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    result: { context: { slot: 100 }, value: values }
  });
  const resolveValid = createReadOnlyTokenAccountResolver({
    rpcUrl: "https://rpc.example.invalid",
    fetchImpl: async () => response(values, {
      contentLength: String(Buffer.byteLength(rawBody, "utf8"))
    })
  });
  const [account] = await resolveValid(descriptor);
  assert.equal(account.amountAtomic, "1234");

  for (const contentLength of ["unknown", "1e3", "-1", "262145"]) {
    const resolveInvalid = createReadOnlyTokenAccountResolver({
      rpcUrl: "https://rpc.example.invalid",
      fetchImpl: async () => response(values, { contentLength })
    });
    await assert.rejects(resolveInvalid(descriptor));
  }
});

test("reads response chunks incrementally and cancels when the actual byte limit is exceeded", async () => {
  let cancelled = false;
  const resolve = createReadOnlyTokenAccountResolver({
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
  await assert.rejects(resolve([{
    address: address.toBase58(), kind: "token-account", tokenProgram: TOKEN_PROGRAM
  }]), /malformed JSON/);
  assert.equal(cancelled, true);
});
