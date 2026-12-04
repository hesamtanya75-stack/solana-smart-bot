import test from "node:test";
import assert from "node:assert/strict";
import { fetchFinalizedPoolVaultAccountSnapshot } from "../finalized-pool-vault-snapshot.mjs";

const PROGRAM = "So11111111111111111111111111111111111111112";
const POOL = "11111111111111111111111111111111";
const VAULT_A = "Vote111111111111111111111111111111111111111";
const VAULT_B = "SysvarRent111111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const b64 = bytes => {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.slice(offset, offset + 8192));
  }
  return btoa(binary);
};

function rpcResult(overrides = {}) {
  return {
    context: { slot: 900 },
    value: [
      { owner: PROGRAM, executable: false, lamports: 10, data: [b64([1, 2, 3]), "base64"] },
      { owner: TOKEN, executable: false, lamports: 11, data: [b64(new Array(165).fill(0)), "base64"] },
      { owner: TOKEN_2022, executable: false, lamports: 12, data: [b64(new Array(165).fill(1)), "base64"] }
    ],
    ...overrides
  };
}

function request(rpc) {
  return fetchFinalizedPoolVaultAccountSnapshot({
    programId: PROGRAM,
    poolAddress: POOL,
    vaultAddresses: [VAULT_A, VAULT_B],
    rpc
  });
}

test("fetches one bounded finalized common-context pool and vault snapshot", async () => {
  let calls = 0;
  const result = await request(async (method, params) => {
    calls++;
    assert.equal(method, "getMultipleAccounts");
    assert.deepEqual(params[0], [POOL, VAULT_A, VAULT_B]);
    assert.deepEqual(params[1], { commitment: "finalized", encoding: "base64" });
    return rpcResult();
  });
  assert.equal(calls, 1);
  assert.equal(result.status, "finalized-account-snapshot-unverified");
  assert.equal(result.contextSlot, 900);
  assert.equal(result.pool.ownerProgramId, PROGRAM);
  assert.equal(result.vaults[0].ownerProgramId, TOKEN);
  assert.equal(result.vaults[1].ownerProgramId, TOKEN_2022);
  assert.equal(result.vaults[0].dataLength, 165);
  assert.equal(result.authenticatedRpcProvenance, false);
  assert.equal(result.poolStateLayoutVerified, false);
  assert.equal(result.vaultMintMatching, false);
  assert.equal(result.vaultAuthorityMatching, false);
  assert.equal(result.approved, false);
  assert.equal(result.cpiVerification, false);
  assert.equal(result.semanticInstructionVerification, false);
});

test("rejects invalid request keys, duplicate accounts, and decorated vault arrays", async () => {
  const rpc = async () => rpcResult();
  await assert.rejects(() => fetchFinalizedPoolVaultAccountSnapshot({
    programId: "bad", poolAddress: POOL, vaultAddresses: [VAULT_A, VAULT_B], rpc
  }), /canonical DEX program/);
  await assert.rejects(() => fetchFinalizedPoolVaultAccountSnapshot({
    programId: PROGRAM, poolAddress: POOL, vaultAddresses: [POOL, VAULT_B], rpc
  }), /must be distinct/);
  const decorated = [VAULT_A, VAULT_B];
  decorated.extra = true;
  await assert.rejects(() => fetchFinalizedPoolVaultAccountSnapshot({
    programId: PROGRAM, poolAddress: POOL, vaultAddresses: decorated, rpc
  }), /dense, undecorated/);
  await assert.rejects(() => fetchFinalizedPoolVaultAccountSnapshot({
    programId: PROGRAM, poolAddress: POOL, vaultAddresses: [VAULT_A, VAULT_B]
  }), /trusted RPC function/);
});

test("snapshots request fields and vault address descriptors without Proxy get-trap reads", async () => {
  const vaultAddresses = new Proxy([VAULT_A, VAULT_B], {
    get(target, property, receiver) {
      getTrapReads++;
      if (property === "0") return POOL;
      if (property === "1") return PROGRAM;
      if (property === "length") return 0;
      return Reflect.get(target, property, receiver);
    }
  });
  let getTrapReads = 0;
  const requestInput = new Proxy({ programId: PROGRAM, poolAddress: POOL, vaultAddresses, rpc: async () => rpcResult() }, {
    get(target, property, receiver) {
      getTrapReads++;
      if (property === "programId") return POOL;
      if (property === "poolAddress") return PROGRAM;
      if (property === "rpc") return undefined;
      return Reflect.get(target, property, receiver);
    }
  });
  const result = await fetchFinalizedPoolVaultAccountSnapshot(requestInput);
  assert.equal(result.programId, PROGRAM);
  assert.equal(result.pool.address, POOL);
  assert.equal(result.vaults[0].address, VAULT_A);
  assert.equal(result.vaults[1].address, VAULT_B);
  assert.equal(getTrapReads, 0);
});

test("rejects missing, malformed, or unsafe RPC context and account arrays", async () => {
  for (const result of [
    null,
    {},
    { context: { slot: 0 }, value: [] },
    { context: { slot: Number.MAX_SAFE_INTEGER + 1 }, value: [] },
    { context: { slot: 10 }, value: [] },
    { context: { slot: 10 }, value: [null, null, null] }
  ]) {
    await assert.rejects(() => request(async () => result));
  }
});

test("snapshots RPC result, account list, and nested data tuples without Proxy get-trap reads", async () => {
  const base = rpcResult();
  let getTrapReads = 0;
  const proxyArray = (array, replacements = {}) => new Proxy(array, {
    get(target, property, receiver) {
      getTrapReads++;
      if (Object.hasOwn(replacements, property)) return replacements[property];
      return Reflect.get(target, property, receiver);
    }
  });
  const accounts = base.value.map((account, index) => {
    const next = { ...account };
    next.data = proxyArray(account.data, { 0: "AAAA", 1: "jsonParsed", length: 0 });
    if (index === 1) {
      return new Proxy(next, {
        get(target, property, receiver) {
          getTrapReads++;
          if (property === "owner") return PROGRAM;
          return Reflect.get(target, property, receiver);
        }
      });
    }
    return next;
  });
  const raw = {
    context: new Proxy({ slot: 900 }, {
      get(target, property, receiver) {
        getTrapReads++;
        if (property === "slot") return 1;
        return Reflect.get(target, property, receiver);
      }
    }),
    value: proxyArray(accounts, { length: 0, 0: null, 1: null, 2: null })
  };
  const result = await request(async () => raw);
  assert.equal(result.contextSlot, 900);
  assert.equal(result.vaults[0].ownerProgramId, TOKEN);
  assert.equal(result.vaults[0].dataBase64, b64(new Array(165).fill(0)));
  assert.equal(getTrapReads, 0);
});

test("rejects sparse and decorated account lists and account-data tuples", async () => {
  const sparseAccounts = rpcResult();
  sparseAccounts.value.length = 4;
  await assert.rejects(() => request(async () => sparseAccounts), /dense, undecorated/);

  const decoratedTuple = rpcResult();
  decoratedTuple.value[0].data.extra = true;
  await assert.rejects(() => request(async () => decoratedTuple), /dense, undecorated/);
});

test("rejects pool owner substitution, executable accounts, and invalid lamports", async () => {
  const wrongPoolOwner = rpcResult();
  wrongPoolOwner.value[0].owner = TOKEN;
  await assert.rejects(() => request(async () => wrongPoolOwner), /Pool account/);

  const executable = rpcResult();
  executable.value[1].executable = true;
  await assert.rejects(() => request(async () => executable), /Input vault account/);

  const zeroLamports = rpcResult();
  zeroLamports.value[2].lamports = 0;
  await assert.rejects(() => request(async () => zeroLamports), /Output vault account/);
});

test("rejects unsupported vault owners and malformed or non-canonical base64", async () => {
  const unsupported = rpcResult();
  unsupported.value[1].owner = PROGRAM;
  await assert.rejects(() => request(async () => unsupported), /Input vault account/);

  for (const data of ["%%%", "AQI", "AR==", ""]) {
    const malformed = rpcResult();
    malformed.value[0].data[0] = data;
    await assert.rejects(() => request(async () => malformed));
  }
});

test("bounds pool and token account data independently", async () => {
  const oversizedPool = rpcResult();
  oversizedPool.value[0].data[0] = b64(new Array(1024 * 1024 + 1).fill(0));
  await assert.rejects(() => request(async () => oversizedPool), /Pool account data/);

  const oversizedVault = rpcResult();
  oversizedVault.value[1].data[0] = b64(new Array(4097).fill(0));
  await assert.rejects(() => request(async () => oversizedVault), /Input vault account data/);
});
